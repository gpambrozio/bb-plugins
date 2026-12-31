import { beforeEach, describe, expect, it } from "vitest";

import type { Played } from "../../shared/sound";
import { FakeClock, FakeWindow } from "../testing/fakes";
import { DOWN_FRAME_MS, LEAD_MS, Relay, TRUST_MS } from "./relay";

/** 16-bit samples at 24 kHz: this many bytes are one millisecond. */
const BYTES_PER_MS = 48;
/** What goes out before the window has played anything: the whole frames that fit in the lead. */
const AT_ONCE_MS = Math.floor(LEAD_MS / DOWN_FRAME_MS) * DOWN_FRAME_MS;

let clock: FakeClock;
let window: FakeWindow;
let relay: Relay;
/** What the relay sent to the voice service, oldest first. */
let toService: Array<Record<string, unknown>>;
/** What the relay told the session, one line each, oldest first. */
let told: string[];
let muted: boolean;

beforeEach(() => {
  clock = new FakeClock();
  window = new FakeWindow();
  toService = [];
  told = [];
  muted = false;
  heard = new Map();
  relay = new Relay({
    clock,
    toService: (event) => toService.push(event),
    muted: () => muted,
    connected: () => told.push("connected"),
    sound: (sound) => told.push(`${sound.what} ${sound.responseId} at ${sound.playedMs} ms, item ${sound.itemId}`),
    lost: (code) => told.push(`lost ${code}`),
    note: (title) => told.push(`note: ${title}`),
  });
});

/** `ms` of a reply's sound as the service sends it: every byte is `fill`, so a test can tell whose sound a frame holds. */
function delta(responseId: string, ms: number, fill = 1, itemId = `item_of_${responseId}`): boolean {
  const sound = Buffer.alloc(ms * BYTES_PER_MS, fill).toString("base64");
  return relay.fromService({ type: "response.output_audio.delta", response_id: responseId, item_id: itemId, delta: sound });
}

/** The service reports the reply done, which is its only word that no more of the reply's sound comes. */
function done(responseId: string, status = "completed"): boolean {
  return relay.fromService({ type: "response.done", response: { id: responseId, status } });
}

/** The window says how much of a reply it has played. */
function played(reply: number, ms: number, state: Played["state"], from = window): void {
  relay.fromWindow(from, JSON.stringify({ t: "played", reply, ms, state } satisfies Played));
}

/** 20 ms of microphone, every byte `fill`. */
function microphone(fill: number, bytes = 960): Uint8Array {
  return new Uint8Array(bytes).fill(fill);
}

/** How far the window of `plays` has played each reply. */
let heard: Map<number, number>;

/**
 * A window that plays what it has of a reply as time passes, and says so ten times a second, for `ms`.
 * Answers how far it got.
 */
async function plays(reply: number, ms: number): Promise<number> {
  let at = heard.get(reply) ?? 0;
  for (let passed = 0; passed < ms; passed += 100) {
    await clock.advance(100);
    at = Math.min(at + 100, window.soundMs(reply));
    played(reply, at, "playing");
  }
  heard.set(reply, at);
  return at;
}

describe("the window's socket", () => {
  it("is told it is ready when it is attached, and the session that sound can flow", () => {
    expect(relay.attach(window)).toBe(true);
    expect(window.told()).toEqual([{ t: "ready" }]);
    expect(told).toEqual(["connected"]);
  });

  it("takes the first connection only", () => {
    relay.attach(window);
    const second = new FakeWindow();
    expect(relay.attach(second)).toBe(false);
    expect(second.sent).toEqual([]);
    // What the second one sends is nobody's microphone, and its closing loses nothing.
    relay.fromWindow(second, microphone(7));
    relay.windowClosed(second, 1001);
    expect(toService).toEqual([]);
    expect(told).toEqual(["connected"]);
  });

  it("a window that closes is told to the session, with the close's code, and is sent nothing more", async () => {
    relay.attach(window);
    delta("resp_1", 5_000);
    expect(clock.waiting).toBe(1);
    const before = window.sent.length;
    // The window's own close: the server's side of the socket is still there to write to, and must not be.
    relay.windowClosed(window, 1006);
    relay.windowClosed(window, 1006);
    expect(told).toEqual(["connected", "lost 1006"]);
    expect(clock.waiting).toBe(0);
    delta("resp_1", 1_000);
    relay.hold("resp_1");
    relay.fromWindow(window, microphone(7));
    await clock.advance(1_000);
    expect(window.sent).toHaveLength(before);
    expect(toService).toEqual([]);
    // Nothing is left to close at the session's end.
    relay.close();
    expect(window.closedWith).toBeNull();
  });

  it("is closed normally at the session's end, and nothing is said or sent after that", async () => {
    relay.attach(window);
    delta("resp_1", 1_000);
    expect(clock.waiting).toBe(1);
    relay.close();
    expect(window.closedWith).toBe(1000);
    // The pacing timer went with it.
    expect(clock.waiting).toBe(0);
    const before = window.sent.length;
    // The socket's own close, and whatever was still on its way.
    relay.windowClosed(window, 1000);
    relay.fromWindow(window, microphone(7));
    played(1, 100, "playing");
    delta("resp_1", 100);
    relay.hold("resp_1");
    relay.cut("resp_1");
    await clock.advance(1_000);
    expect(window.sent).toHaveLength(before);
    expect(toService).toEqual([]);
    expect(told).toEqual(["connected"]);
    expect(relay.attach(new FakeWindow())).toBe(false);
  });

  it("drops what a window says that is not a report of what it played", () => {
    relay.attach(window);
    delta("resp_1", 100);
    for (const text of ["not json", "null", "[]", '{"t":"ping"}', '{"t":"played","reply":"1","ms":5,"state":"playing"}', '{"t":"played","reply":1,"ms":-5,"state":"playing"}', '{"t":"played","reply":1,"ms":5,"state":"done"}', '{"t":"played","reply":9,"ms":5,"state":"playing"}']) {
      expect(() => relay.fromWindow(window, text)).not.toThrow();
    }
    expect(told).toEqual(["connected"]);
  });
});

describe("the microphone, upward", () => {
  it("sends each frame to the service as it came, in order", () => {
    relay.attach(window);
    relay.fromWindow(window, microphone(1));
    relay.fromWindow(window, microphone(2));
    // A frame that is part of a larger buffer is sent as its own bytes only.
    const within = new Uint8Array(2_000).fill(9);
    relay.fromWindow(window, within.subarray(40, 1_000).fill(3));
    expect(toService.map((event) => event.type)).toEqual(["input_audio_buffer.append", "input_audio_buffer.append", "input_audio_buffer.append"]);
    expect(toService.map((event) => [...new Set(Buffer.from(String(event.audio), "base64"))])).toEqual([[1], [2], [3]]);
    for (const event of toService) expect(Buffer.from(String(event.audio), "base64")).toHaveLength(960);
  });

  it("M-1: sends silence of the same length while the session is muted, whatever the window sends", () => {
    relay.attach(window);
    muted = true;
    relay.fromWindow(window, microphone(5));
    muted = false;
    relay.fromWindow(window, microphone(6));
    expect(toService.map((event) => [...new Set(Buffer.from(String(event.audio), "base64"))])).toEqual([[0], [6]]);
    expect(Buffer.from(String(toService[0].audio), "base64")).toHaveLength(960);
  });

  it("drops a frame of the wrong size, and one that comes before the window is attached", () => {
    relay.fromWindow(window, microphone(1));
    relay.attach(window);
    relay.fromWindow(window, microphone(1, 959));
    relay.fromWindow(window, microphone(1, 1_920));
    relay.fromWindow(window, microphone(1, 0));
    expect(toService).toEqual([]);
  });
});

describe("a reply's sound, downward", () => {
  it("takes the service's sound, and no other event", () => {
    relay.attach(window);
    expect(delta("resp_1", 40)).toBe(true);
    expect(relay.fromService({ type: "response.output_audio.done", response_id: "resp_1" })).toBe(false);
    expect(relay.fromService({ type: "response.output_audio_transcript.delta", response_id: "resp_1", delta: "Hel" })).toBe(false);
    // The reply's end is read on its way to the core, which reads it too.
    expect(done("resp_1")).toBe(false);
  });

  it("only the reply's own end ends its sound: the end of one audio part of it does not", async () => {
    relay.attach(window);
    delta("resp_1", 200);
    // The service says this for each audio part of a reply, and a reply may have more than one.
    relay.fromService({ type: "response.output_audio.done", response_id: "resp_1" });
    expect(window.told()).toEqual([{ t: "ready" }]);
    played(1, 200, "ended");
    expect(told.filter((line) => line.startsWith("ended"))).toEqual([]);
    delta("resp_1", 400);
    done("resp_1");
    await plays(1, 700);
    expect(window.soundMs(1)).toBe(600);
    expect(window.told().at(-1)).toEqual({ t: "end", reply: 1 });
    played(1, 600, "ended");
    expect(told.at(-1)).toBe("ended resp_1 at 600 ms, item item_of_resp_1");
  });

  it("goes to the window in frames of 40 ms, each behind its reply's number, the bytes as the service sent them", () => {
    relay.attach(window);
    delta("resp_1", 50, 1);
    delta("resp_1", 70, 2);
    done("resp_1");
    expect(window.frames().map((frame) => [frame.reply, frame.ms])).toEqual([
      [1, 40],
      [1, 40],
      [1, 40],
    ]);
    const sound = Buffer.concat(window.frames().map((frame) => frame.sound));
    expect(sound.equals(Buffer.concat([Buffer.alloc(50 * BYTES_PER_MS, 1), Buffer.alloc(70 * BYTES_PER_MS, 2)]))).toBe(true);
    // The reply's number is the frame's first four bytes, the low byte first.
    expect([...(window.sent[1] as Uint8Array).subarray(0, 4)]).toEqual([1, 0, 0, 0]);
  });

  it("keeps a last piece that is not a whole frame until the service says the reply is done, and then tells the window the reply's end, once", () => {
    relay.attach(window);
    delta("resp_1", 100);
    expect(window.soundMs(1)).toBe(80);
    expect(window.told()).toEqual([{ t: "ready" }]);
    done("resp_1");
    expect(window.frames().map((frame) => frame.ms)).toEqual([40, 40, 20]);
    done("resp_1");
    expect(window.told()).toEqual([{ t: "ready" }, { t: "end", reply: 1 }]);
    // Nothing waits, so no timer runs.
    expect(clock.waiting).toBe(0);
  });

  it("numbers the replies upward from 1, and sends a later one only when the one before it has all gone out and played out", async () => {
    relay.attach(window);
    delta("resp_a", 400, 1);
    done("resp_a");
    delta("resp_b", 80, 2);
    done("resp_b");
    expect(window.frames().every((frame) => frame.reply === 1)).toBe(true);
    await plays(1, 500);
    played(1, 400, "ended");
    expect(window.soundMs(1)).toBe(400);
    expect(window.soundMs(2)).toBe(80);
    const order = window.sent.map((data) => (typeof data === "string" ? (JSON.parse(data) as { t: string; reply?: number }) : null));
    const endOfFirst = order.findIndex((word) => word?.t === "end" && word.reply === 1);
    const firstOfSecond = window.sent.findIndex((data) => typeof data !== "string" && data[0] === 2);
    expect(endOfFirst).toBeGreaterThan(0);
    expect(firstOfSecond).toBeGreaterThan(endOfFirst);
  });

  it("a reply that was held before it made a sound, and made none, keeps no later reply's sound back", () => {
    relay.attach(window);
    // Speech began while the reply was being made, and the reply turned out to call a tool and say nothing.
    relay.hold("resp_1");
    expect(done("resp_1")).toBe(false);
    relay.resume("resp_1");
    delta("resp_2", 80);
    done("resp_2");
    expect(window.soundMs(2)).toBe(80);
    expect(window.told().at(-1)).toEqual({ t: "end", reply: 2 });
    expect(clock.waiting).toBe(0);
  });

  it("a reply the service failed goes out to its last piece all the same, and the next one follows", () => {
    relay.attach(window);
    delta("resp_1", 100);
    expect(window.soundMs(1)).toBe(80);
    // Whether the window drops it is the core's to say, which reads the reply's end too.
    expect(done("resp_1", "failed")).toBe(false);
    expect(window.soundMs(1)).toBe(100);
    expect(window.told().at(-1)).toEqual({ t: "end", reply: 1 });
    played(1, 100, "ended");
    delta("resp_2", 80);
    expect(window.soundMs(2)).toBe(80);
  });

  it("sends a later reply's first sound only once the window said the one before it played out", async () => {
    relay.attach(window);
    delta("resp_a", 200, 1);
    done("resp_a");
    delta("resp_b", 80, 2);
    done("resp_b");
    // All of the first went out and its end was told, and the window still plays it: its player holds one reply
    // at a time, and the next one's first sound would drop the rest of this one.
    expect(window.told().at(-1)).toEqual({ t: "end", reply: 1 });
    await clock.advance(1_000);
    played(1, 150, "playing");
    expect(window.soundMs(2)).toBe(0);
    played(1, 200, "ended");
    expect(window.soundMs(2)).toBe(80);
    expect(window.told().at(-1)).toEqual({ t: "end", reply: 2 });
    // Nothing follows the second: once the timer that waited for the first has run, none is set again.
    await clock.advance(10);
    expect(clock.waiting).toBe(0);
  });

  it("a window that never says a reply played out keeps the next one back for two seconds from the end it was told, and no longer", async () => {
    relay.attach(window);
    delta("resp_a", 200, 1);
    done("resp_a");
    // Nothing follows it yet: no timer runs for a wait nobody is in.
    expect(clock.waiting).toBe(0);
    await clock.advance(500);
    delta("resp_b", 80, 2);
    done("resp_b");
    await clock.advance(1_490);
    expect(window.soundMs(2)).toBe(0);
    await clock.advance(10);
    expect(window.soundMs(2)).toBe(80);
    expect(clock.waiting).toBe(0);
  });

  it("a reply the session gave up after its end was told keeps the next one back no longer", () => {
    relay.attach(window);
    delta("resp_a", 200, 1);
    done("resp_a");
    delta("resp_b", 80, 2);
    expect(window.soundMs(2)).toBe(0);
    relay.cut("resp_a");
    expect(window.soundMs(2)).toBe(80);
  });

  it("a reply held after its end was told gets its two seconds from the resume", async () => {
    relay.attach(window);
    delta("resp_a", 200, 1);
    done("resp_a");
    relay.hold("resp_a");
    played(1, 100, "held");
    delta("resp_b", 80, 2);
    await clock.advance(5_000);
    relay.resume("resp_a");
    await clock.advance(1_990);
    expect(window.soundMs(2)).toBe(0);
    await clock.advance(10);
    expect(window.soundMs(2)).toBe(80);
  });

  it("keeps the sound of a reply that comes before the window is attached, and sends it then", () => {
    delta("resp_1", 80);
    expect(window.sent).toEqual([]);
    relay.attach(window);
    expect(window.told()).toEqual([{ t: "ready" }]);
    expect(window.soundMs(1)).toBe(80);
  });

  it("drops a sound event that names no reply", () => {
    relay.attach(window);
    expect(relay.fromService({ type: "response.output_audio.delta", delta: Buffer.alloc(1_920).toString("base64") })).toBe(true);
    expect(done("resp_never")).toBe(false);
    expect(window.frames()).toEqual([]);
  });
});

describe("pacing: the window's reports are the only acknowledgement", () => {
  it("sends no more than the lead at once", () => {
    expect([LEAD_MS, DOWN_FRAME_MS, TRUST_MS, AT_ONCE_MS]).toEqual([500, 40, 300, 480]);
    relay.attach(window);
    delta("resp_1", 5_000);
    expect(window.soundMs(1)).toBe(AT_ONCE_MS);
  });

  it("before any report, sends on as time passes, and stops at the lead and three tenths of a second", async () => {
    relay.attach(window);
    delta("resp_1", 5_000);
    await clock.advance(100);
    expect(window.soundMs(1)).toBe(600);
    await clock.advance(200);
    // Twenty whole frames are the lead and the three tenths of a second.
    expect(window.soundMs(1)).toBe(800);
    expect(window.soundMs(1)).toBeLessThanOrEqual(LEAD_MS + TRUST_MS);
    // A window that never reports gets no more, however long it lasts, and no timer runs for it.
    expect(clock.waiting).toBe(0);
    await clock.advance(10_000);
    expect(window.soundMs(1)).toBe(800);
    expect(clock.waiting).toBe(0);
  });

  it("stays the lead ahead of a window that reports, and stops going when its reports stop", async () => {
    relay.attach(window);
    delta("resp_1", 5_000);
    const reported = await plays(1, 2_000);
    expect(reported).toBe(2_000);
    // The lead beyond what the window said it played, in whole frames, and no more.
    expect(window.soundMs(1)).toBe(reported + AT_ONCE_MS);
    // The reports stop: what goes out after the last one is bounded.
    await clock.advance(10_000);
    expect(window.soundMs(1)).toBeGreaterThan(reported + LEAD_MS);
    expect(window.soundMs(1)).toBeLessThanOrEqual(reported + TRUST_MS + LEAD_MS);
    expect(clock.waiting).toBe(0);
    // And they come back: so does the sound.
    played(1, 2_400, "playing");
    expect(window.soundMs(1)).toBe(2_400 + AT_ONCE_MS);
  });

  it("never takes a window to have played more than it was sent", async () => {
    relay.attach(window);
    delta("resp_1", 80);
    // Long after the little that came was sent, the rest arrives: the window can only have played those 80 ms.
    await clock.advance(5_000);
    played(1, 99_999, "playing");
    delta("resp_1", 5_000);
    expect(window.soundMs(1)).toBeLessThanOrEqual(80 + LEAD_MS);
    expect(told).toContain("note: The window reported more or less of a reply played than it was sent");
  });

  it("sets no timer while nothing waits to go out", async () => {
    relay.attach(window);
    expect(clock.waiting).toBe(0);
    delta("resp_1", 30);
    // Less than a frame, and the service may send more: nothing can go yet.
    expect(clock.waiting).toBe(0);
    delta("resp_1", 130);
    expect(window.soundMs(1)).toBe(160);
    expect(clock.waiting).toBe(0);
    // More than the lead: the rest waits for the window to play on.
    delta("resp_1", 400);
    expect(window.soundMs(1)).toBe(AT_ONCE_MS);
    expect(clock.waiting).toBe(1);
  });
});

describe("what the window played", () => {
  it("says a reply's sound started at the window's first report that it plays, once", async () => {
    relay.attach(window);
    delta("resp_1", 1_000);
    expect(told).toEqual(["connected"]);
    played(1, 3, "playing");
    await plays(1, 300);
    expect(told).toEqual(["connected", "started resp_1 at 3 ms, item item_of_resp_1"]);
    expect(DOWN_FRAME_MS).toBe(40);
  });

  it("does not take a reply as started on the word of a window that was sent none of it", () => {
    relay.attach(window);
    // Held from its first sound: the relay knows the reply, and the window has nothing of it to play.
    relay.hold("resp_1");
    delta("resp_1", 1_000);
    played(1, 0, "playing");
    played(1, 40, "playing");
    expect(told).toEqual(["connected"]);
    // Otherwise a greeting would count as said, and a reply cut before any of its sound would not be asked for again.
    relay.cut("resp_1");
    expect(told).toEqual(["connected", "cut resp_1 at 0 ms, item item_of_resp_1"]);

    // The same for one that waits behind the reply before it.
    delta("resp_2", 200);
    done("resp_2");
    delta("resp_3", 80);
    expect(window.soundMs(3)).toBe(0);
    played(3, 0, "playing");
    expect(told.filter((line) => line.startsWith("started"))).toEqual([]);
  });

  it("says it ended when the service finished it, all of it was sent, and the window reported it played out", async () => {
    relay.attach(window);
    delta("resp_1", 500);
    done("resp_1");
    await plays(1, 600);
    expect(window.told().at(-1)).toEqual({ t: "end", reply: 1 });
    played(1, 500, "ended");
    played(1, 500, "ended");
    expect(told.slice(1)).toEqual(["started resp_1 at 100 ms, item item_of_resp_1", "ended resp_1 at 500 ms, item item_of_resp_1"]);
  });

  it("ignores a window that says a reply ended before all of it was sent, and notes it once", async () => {
    relay.attach(window);
    delta("resp_1", 2_000);
    played(1, 100, "playing");
    // The service has not finished the reply's sound.
    played(1, 200, "ended");
    done("resp_1");
    // It has, but most of the sound has not gone out yet.
    played(1, 200, "ended");
    expect(told.slice(1)).toEqual(["started resp_1 at 100 ms, item item_of_resp_1", "note: The window reported more or less of a reply played than it was sent"]);
    // Once it all went out and the window says so again, it ended.
    await plays(1, 2_500);
    played(1, 2_000, "ended");
    expect(told.at(-1)).toBe("ended resp_1 at 2000 ms, item item_of_resp_1");
    expect(told.filter((line) => line.startsWith("note:"))).toHaveLength(1);
  });

  it("takes a reply as played out only at the figure it sent: a window that says so short of it is ignored, and noted once", async () => {
    relay.attach(window);
    delta("resp_1", 500);
    done("resp_1");
    played(1, 0, "playing");
    await clock.advance(300);
    expect(window.told().at(-1)).toEqual({ t: "end", reply: 1 });
    // All 500 ms went out, and the window says the reply played out at less.
    played(1, 300, "ended");
    played(1, 498.9, "ended");
    expect(told.slice(2)).toEqual(["note: The window reported more or less of a reply played than it was sent"]);
    // Within a millisecond of what was sent is rounding.
    played(1, 499.2, "ended");
    expect(told.slice(3)).toEqual(["ended resp_1 at 499 ms, item item_of_resp_1"]);
  });

  it("takes a reply as played out from a window that says it played more than it was sent, at what was sent, and notes it", () => {
    relay.attach(window);
    delta("resp_1", 200);
    done("resp_1");
    played(1, 900, "ended");
    expect(told.slice(1)).toEqual(["note: The window reported more or less of a reply played than it was sent", "ended resp_1 at 200 ms, item item_of_resp_1"]);
  });

  it("never counts more as played than was sent", () => {
    relay.attach(window);
    delta("resp_1", 5_000);
    played(1, 60_000, "playing");
    relay.cut("resp_1");
    played(1, 60_000, "cut");
    // 480 ms went out at once, and the lead beyond the 480 the window was taken at its word for.
    expect(told.at(-1)).toBe("cut resp_1 at 960 ms, item item_of_resp_1");
    expect(window.soundMs(1)).toBe(960);
  });
});

describe("hold and resume", () => {
  it("tells the window to hold, sends no more of the reply, and takes it up again on resume", async () => {
    relay.attach(window);
    delta("resp_1", 5_000);
    expect(await plays(1, 500)).toBe(500);
    relay.hold("resp_1");
    played(1, 500, "held");
    const held = window.soundMs(1);
    expect(window.told().at(-1)).toEqual({ t: "hold", reply: 1 });
    await clock.advance(3_000);
    delta("resp_1", 1_000);
    expect(window.soundMs(1)).toBe(held);
    // Nothing waits to go out while it is held: no timer.
    expect(clock.waiting).toBe(0);

    relay.resume("resp_1");
    expect(window.told().at(-1)).toEqual({ t: "resume", reply: 1 });
    // The window played nothing while it held: it is still at 500 ms, so no more than the lead beyond that goes.
    expect(window.soundMs(1)).toBe(held);
    expect(held).toBeLessThanOrEqual(500 + LEAD_MS);
    await plays(1, 1_000);
    expect(window.soundMs(1)).toBeGreaterThan(held + 500);
    // A reply that was held can still be heard to its end.
    done("resp_1");
    await plays(1, 6_000);
    played(1, 6_000, "ended");
    expect(told.at(-1)).toBe("ended resp_1 at 6000 ms, item item_of_resp_1");
  });

  it("remembers a hold for a reply no sound of which has arrived, and applies it when it does", () => {
    relay.attach(window);
    relay.hold("resp_1");
    expect(window.told()).toEqual([{ t: "ready" }, { t: "hold", reply: 1 }]);
    delta("resp_1", 1_000);
    expect(window.frames()).toEqual([]);
    relay.resume("resp_1");
    expect(window.told().at(-1)).toEqual({ t: "resume", reply: 1 });
    expect(window.soundMs(1)).toBe(AT_ONCE_MS);
  });

  it("a hold that is resumed before any sound arrived holds nothing back", () => {
    relay.attach(window);
    relay.hold("resp_1");
    relay.resume("resp_1");
    delta("resp_1", 1_000);
    expect(window.soundMs(1)).toBe(AT_ONCE_MS);
  });

  it("a second hold, or a resume of a reply that is not held, tells the window nothing", () => {
    relay.attach(window);
    delta("resp_1", 1_000);
    relay.resume("resp_1");
    relay.hold("resp_1");
    relay.hold("resp_1");
    expect(window.told()).toEqual([{ t: "ready" }, { t: "hold", reply: 1 }]);
  });
});

describe("a cut", () => {
  it("drops what is kept, tells the window, and reports what was played once the window answered", async () => {
    relay.attach(window);
    delta("resp_1", 5_000);
    expect(await plays(1, 1_000)).toBe(1_000);
    relay.hold("resp_1");
    // The window has said nothing of the hold yet.
    relay.cut("resp_1");
    expect(window.told().slice(-2)).toEqual([{ t: "hold", reply: 1 }, { t: "cut", reply: 1 }]);
    // Nothing is reported until the window says how far it got.
    expect(told.filter((line) => line.startsWith("cut"))).toEqual([]);
    const sent = window.soundMs(1);
    played(1, 1_012.6, "cut");
    played(1, 1_012.6, "cut");
    expect(told.at(-1)).toBe("cut resp_1 at 1012 ms, item item_of_resp_1");
    expect(told.filter((line) => line.startsWith("cut"))).toHaveLength(1);
    // The rest is gone, the reply's later sound is dropped, and no timer runs for it.
    delta("resp_1", 1_000);
    done("resp_1");
    await clock.advance(5_000);
    expect(window.soundMs(1)).toBe(sent);
    expect(window.told().filter((word) => word.t === "end")).toEqual([]);
    expect(clock.waiting).toBe(0);
  });

  it("is answered at once when the window already said it holds the reply, with what it said it had played, and the window is still told", async () => {
    relay.attach(window);
    delta("resp_1", 5_000);
    expect(await plays(1, 1_000)).toBe(1_000);
    relay.hold("resp_1");
    // The window is silent, and says how far it got: nothing more of the reply is played from here.
    played(1, 1_012.6, "held");
    const sent = window.soundMs(1);
    relay.cut("resp_1");
    expect(told.at(-1)).toBe("cut resp_1 at 1012 ms, item item_of_resp_1");
    expect(window.told().slice(-2)).toEqual([{ t: "hold", reply: 1 }, { t: "cut", reply: 1 }]);
    // The window's own answer to the cut tells nothing new, and the rest of the reply is gone as after any cut.
    played(1, 1_012.6, "cut");
    delta("resp_1", 1_000);
    done("resp_1");
    await clock.advance(5_000);
    expect(told.filter((line) => line.startsWith("cut"))).toHaveLength(1);
    expect(window.soundMs(1)).toBe(sent);
    expect(clock.waiting).toBe(0);
  });

  it("waits for the window's answer when its word of a hold is from before a resume", async () => {
    relay.attach(window);
    delta("resp_1", 5_000);
    expect(await plays(1, 500)).toBe(500);
    relay.hold("resp_1");
    played(1, 500, "held");
    relay.resume("resp_1");
    // It played on, and is told to hold again: how far it got this time it has not said.
    expect(await plays(1, 300)).toBe(800);
    relay.hold("resp_1");
    relay.cut("resp_1");
    expect(told.filter((line) => line.startsWith("cut"))).toEqual([]);
    played(1, 812, "cut");
    expect(told.at(-1)).toBe("cut resp_1 at 812 ms, item item_of_resp_1");
  });

  it("does not take a window at its word that it holds a reply nobody told it to hold", () => {
    relay.attach(window);
    delta("resp_1", 1_000);
    played(1, 100, "playing");
    played(1, 120, "held");
    relay.cut("resp_1");
    expect(told.filter((line) => line.startsWith("cut"))).toEqual([]);
    played(1, 160, "cut");
    expect(told.at(-1)).toBe("cut resp_1 at 160 ms, item item_of_resp_1");
  });

  it("is answered at once, at 0 ms, for a reply the window never got any sound of", () => {
    relay.attach(window);
    relay.hold("resp_1");
    delta("resp_1", 1_000);
    relay.cut("resp_1");
    expect(told.at(-1)).toBe("cut resp_1 at 0 ms, item item_of_resp_1");
    expect(window.told().filter((word) => word.t === "cut")).toEqual([]);
  });

  it("is answered at once, with no item, for a reply no sound of which ever came, and that reply's sound is dropped when it does", () => {
    relay.attach(window);
    relay.cut("resp_1");
    relay.cut("resp_1");
    expect(told).toEqual(["connected", "cut resp_1 at 0 ms, item null"]);
    delta("resp_1", 1_000);
    done("resp_1");
    expect(window.sent).toHaveLength(1);
    // The next reply goes out under the next number.
    delta("resp_2", 40);
    expect(window.frames().map((frame) => frame.reply)).toEqual([2]);
  });

  it("is answered at once for a reply that already played to its end", async () => {
    relay.attach(window);
    delta("resp_1", 200);
    done("resp_1");
    played(1, 0, "playing");
    played(1, 200, "ended");
    relay.cut("resp_1");
    expect(told.slice(-2)).toEqual(["ended resp_1 at 200 ms, item item_of_resp_1", "cut resp_1 at 200 ms, item item_of_resp_1"]);
  });

  it("lets the next reply through", () => {
    relay.attach(window);
    delta("resp_1", 5_000);
    delta("resp_2", 80, 2);
    relay.cut("resp_1");
    expect(window.soundMs(2)).toBe(80);
  });

  it("a window that says cut without being asked changes nothing", () => {
    relay.attach(window);
    delta("resp_1", 1_000);
    played(1, 100, "cut");
    expect(told).toEqual(["connected"]);
  });
});
