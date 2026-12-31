import { describe, expect, it } from "vitest";

import { DOWN_HEADER_BYTES, type Played, SOUND_RATE } from "../../shared/sound";
import { WORKLETS } from "../../shared/worklets";
import { Relay, type WindowSocket } from "./relay";

// The pacing over a link, which is what it exists for: the real relay and the window's real player
// (shared/worklets.ts) with a delay between them, on a made-up clock. relay.test.ts's window reports with no
// delay at all, as a window on the server's own machine does.

/** A made-up clock that runs what falls due in order: the relay's timers, the link's deliveries, the sound thread. */
class Timeline {
  private time = 0;
  private count = 0;
  private due: Array<{ at: number; id: number; run: () => void }> = [];

  now(): number {
    return this.time;
  }

  at(ms: number, run: () => void): number {
    this.count += 1;
    this.due.push({ at: ms, id: this.count, run });
    return this.count;
  }

  setTimeout(run: () => void, ms: number): unknown {
    return this.at(this.time + ms, run);
  }

  clearTimeout(handle: unknown): void {
    this.due = this.due.filter((each) => each.id !== handle);
  }

  runTo(until: number): void {
    for (;;) {
      this.due.sort((a, b) => a.at - b.at || a.id - b.id);
      const next = this.due[0];
      if (next === undefined || next.at > until) break;
      this.due.shift();
      this.time = Math.max(this.time, next.at);
      next.run();
    }
    this.time = until;
  }
}

interface Player {
  port: { postMessage(message: { reply: number; played: number; state: Played["state"] }): void; onmessage(event: { data: unknown }): void };
  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean;
}

/** The window's player as the server hands it out, with the options app/sound.ts gives it at 24 kHz. */
function makePlayer(): Player {
  const registered = new Map<string, new (options: unknown) => Player>();
  class Base {
    readonly port = { postMessage: () => undefined, onmessage: null };
  }
  new Function("AudioWorkletProcessor", "registerProcessor", "sampleRate", WORKLETS)(Base, (name: string, made: new (options: unknown) => Player) => registered.set(name, made), SOUND_RATE);
  const Made = registered.get("vp-player");
  if (Made === undefined) throw new Error("shared/worklets.ts registers no vp-player.");
  return new Made({ processorOptions: { jitterSamples: 2880, reportEveryQuanta: 19 } });
}

/** The same numbers on every run: a failure can be played again. */
function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return state / 0x7fffffff;
  };
}

const REPLY_MS = 6_000;
/** The service makes sound this many times faster than it plays. */
const SPEED = 3;
const PIECE_MS = 100;
/** One block of the sound thread, in milliseconds. */
const BLOCK_MS = (128 / SOUND_RATE) * 1000;

/**
 * One reply of six seconds, played by the real player behind a link: each way takes half of `roundTripMs`, and
 * each delivery up to `lateMs` more, never overtaking the one before it. Answers every silence the loudspeaker
 * got between the reply's first sound and its last, in milliseconds, and what the relay told the session.
 */
function playOverLink(roundTripMs: number, lateMs: number): { gaps: number[]; told: string[] } {
  const clock = new Timeline();
  const player = makePlayer();
  const random = seeded(7);
  const told: string[] = [];
  const oneWay = (last: { at: number }): number => {
    last.at = Math.max(last.at, clock.now() + roundTripMs / 2 + random() * lateMs);
    return last.at;
  };

  const down = { at: 0 };
  const window: WindowSocket = {
    readyState: 1,
    send(data) {
      const frame = typeof data === "string" ? data : Buffer.from(data);
      clock.at(oneWay(down), () => {
        if (typeof frame === "string") {
          const said = JSON.parse(frame) as { t: string; reply?: number };
          if (said.t !== "ready") player.port.onmessage({ data: { type: said.t, reply: said.reply } });
          return;
        }
        const samples = new Float32Array((frame.length - DOWN_HEADER_BYTES) / 2);
        for (let i = 0; i < samples.length; i += 1) samples[i] = frame.readInt16LE(DOWN_HEADER_BYTES + i * 2) / 0x8000;
        player.port.onmessage({ data: { type: "audio", reply: frame.readUInt32LE(0), samples } });
      });
    },
    close: () => undefined,
  };
  const relay = new Relay({
    clock,
    toService: () => undefined,
    muted: () => false,
    connected: () => undefined,
    sound: (sound) => told.push(`${sound.what} at ${sound.playedMs} ms`),
    lost: () => undefined,
    note: (title) => told.push(`note: ${title}`),
  });
  const up = { at: 0 };
  player.port.postMessage = (message) => {
    const report = JSON.stringify({ t: "played", reply: message.reply, ms: message.played / (SOUND_RATE / 1000), state: message.state } satisfies Played);
    clock.at(oneWay(up), () => relay.fromWindow(window, report));
  };
  relay.attach(window);

  // The service: a tenth of a second of sound, three times as often as it plays, and then the reply's end.
  const piece = Buffer.alloc(PIECE_MS * (SOUND_RATE / 1000) * 2, 0x20).toString("base64");
  const pieces = REPLY_MS / PIECE_MS;
  for (let i = 0; i < pieces; i += 1) clock.at(10 + (i * PIECE_MS) / SPEED, () => relay.fromService({ type: "response.output_audio.delta", response_id: "resp_1", item_id: "item_1", delta: piece }));
  clock.at(11 + (pieces * PIECE_MS) / SPEED, () => relay.fromService({ type: "response.done", response: { id: "resp_1", status: "completed" } }));

  // The sound thread: one block after the other, and whether the loudspeaker got sound in it.
  const loud: boolean[] = [];
  const block = (): void => {
    const out = new Float32Array(128);
    player.process([], [[out]]);
    loud.push(out.some((sample) => sample !== 0));
    clock.at(clock.now() + BLOCK_MS, block);
  };
  clock.at(0, block);
  clock.runTo(REPLY_MS + 4_000);

  const gaps: number[] = [];
  let silent = 0;
  for (const sounded of loud.slice(loud.indexOf(true), loud.lastIndexOf(true) + 1)) {
    if (!sounded) silent += 1;
    else if (silent > 0) {
      gaps.push(Math.round(silent * BLOCK_MS));
      silent = 0;
    }
  }
  return { gaps, told };
}

describe("a reply played over a link", () => {
  // Measured through bb Connect on the owner's devices: a message there and back takes 111 to 150 ms, 250 ms at times.
  it.each([0, 150, 250])("never runs dry and is reported ended at its full length: a round trip of %i ms, deliveries up to 30 ms late", (roundTripMs) => {
    const { gaps, told } = playOverLink(roundTripMs, 30);
    expect(gaps).toEqual([]);
    expect(told.at(-1)).toBe(`ended at ${REPLY_MS} ms`);
    expect(told.filter((line) => line.startsWith("note:"))).toEqual([]);
  });
});
