// One session's sound, and nothing else: the microphone's frames from the holding window up to the voice service,
// and each reply's sound from the service down to the window, with what the window says it played of it.
//
// A plugin's socket cannot tell that its client falls behind, so the pacing is the acknowledgement: a reply's
// sound goes out no further ahead than LEAD_MS of what the window can have played by its own reports.
import { DOWN_HEADER_BYTES, type Played, SOUND_RATE, type ToWindow, UP_FRAME_SAMPLES } from "../../shared/sound";
import type { ServiceEvent } from "../core/types";
import type { Clock } from "../service/ports";

/** Sound goes to the window in frames of this length. */
export const DOWN_FRAME_MS = 40;
/**
 * The window is never sent more than this much beyond what it can have played. It is counted against a report
 * that is one way old, and the sound takes one way back, so the window holds the lead less a round trip and a
 * frame. Round trips through bb Connect were measured at 111 to 150 ms, with 250 ms at times.
 */
export const LEAD_MS = 500;
/** How far past its last report a window is taken to have played on. One that stops reporting gets the lead beyond this, and no more. */
export const TRUST_MS = 300;
/** How often sound that waits for the window to play on is tried again. */
const PACE_MS = 10;
/** How long a reply whose end was told may keep the next one back: a window that never says it played out must not silence the session. */
const OVER_WAIT_MS = 2_000;

const BYTES_PER_MS = (SOUND_RATE * 2) / 1000;
const UP_FRAME_BYTES = UP_FRAME_SAMPLES * 2;
const DOWN_FRAME_BYTES = DOWN_FRAME_MS * BYTES_PER_MS;
const SILENCE = Buffer.alloc(UP_FRAME_BYTES).toString("base64");
const SOCKET_OPEN = 1;
const STATES: readonly string[] = ["playing", "held", "ended", "cut"] satisfies Array<Played["state"]>;

/** The part of a plugin's socket the relay uses. */
export interface WindowSocket {
  readonly readyState: number;
  send(data: string | Uint8Array): void;
  close(code?: number, reason?: string): void;
}

/** What the relay reaches outside itself for: the session it belongs to. */
export interface RelayPorts {
  clock: Clock;
  /** Sends the service one frame of the microphone, or silence in its place. The relay sends it nothing else. */
  toService(frame: Record<string, unknown>): void;
  /** Whether the session's microphone is muted. */
  muted(): boolean;
  /** The window's sound connection is there. */
  connected(): void;
  /** What the window played of a reply: the core's event `sound` (core/types.ts). */
  sound(sound: { what: "started" | "ended" | "cut"; responseId: string; playedMs: number; itemId: string | null }): void;
  /** The window's socket closed by itself, with this code. */
  lost(code: number): void;
  note(title: string, text: string | null): void;
}

interface Reply {
  /** Its number on this connection, which is how the window knows it. */
  no: number;
  responseId: string;
  itemId: string | null;
  /** Sound the service sent that has not gone to the window yet. */
  kept: Buffer[];
  keptBytes: number;
  sentBytes: number;
  /** The service finished the reply's sound. */
  done: boolean;
  /** The window was told that all of it was sent, and since when it has been free to play it out. */
  endTold: boolean;
  endAt: number;
  held: boolean;
  /** The window answered the hold: it is silent, and what it said it had played stands until a resume. */
  silent: boolean;
  /** "asked" once the window was told to drop it, "told" once the session knows how far it got. */
  cut: "no" | "asked" | "told";
  started: boolean;
  ended: boolean;
  /** What the window had played, and when that was known: from the first frame's sending, then from its reports. */
  played: { ms: number; at: number } | null;
}

/** A text frame of the window's as its report of what it played; null for anything else. */
function playedFrom(text: string): Played | null {
  try {
    const said = JSON.parse(text) as Partial<Played> | null;
    const whole = said?.t === "played" && Number.isInteger(said.reply) && typeof said.ms === "number" && said.ms >= 0 && typeof said.state === "string" && STATES.includes(said.state);
    return whole ? (said as Played) : null;
  } catch {
    return null;
  }
}

export class Relay {
  private window: WindowSocket | null = null;
  private closed = false;
  /** The replies the relay has heard of, in that order: a reply's number is its place here, from 1. */
  private readonly replies: Reply[] = [];
  /** The first reply that is not over at the window, as far as the relay may wait for that: those behind it wait. */
  private sending = 0;
  private timer: unknown = null;
  private noted = false;

  constructor(private readonly ports: RelayPorts) {}

  /** The holding window's socket. Only the first is taken; false for any other. */
  attach(socket: WindowSocket): boolean {
    if (this.closed || this.window !== null) return false;
    this.window = socket;
    this.tell({ t: "ready" });
    this.ports.connected();
    this.drain();
    return true;
  }

  /** A frame from the window: bytes are the microphone, text is a report of what it played. */
  fromWindow(socket: WindowSocket, data: string | Uint8Array): void {
    if (this.closed || socket !== this.window) return;
    if (typeof data === "string") this.report(data);
    else this.microphone(data);
  }

  /** The window's socket closed by itself: nothing more is sent to it or taken from it, and the session is told. */
  windowClosed(socket: WindowSocket, code: number): void {
    if (this.closed || socket !== this.window) return;
    this.stop();
    this.ports.lost(code);
  }

  /**
   * Takes the service's two sound events; false for any other event, which is the core's. The service's word that
   * a reply is over is read on its way there: no more of that reply's sound comes, whether the service said so or
   * not (a reply that failed, or one held here that only called a tool), and it must not keep the next one back.
   */
  fromService(event: ServiceEvent): boolean {
    if (event.type === "response.done") this.finished((event.response as { id?: unknown } | null | undefined)?.id);
    if (event.type !== "response.output_audio.delta" && event.type !== "response.output_audio.done") return false;
    const responseId = event.response_id;
    if (this.closed || typeof responseId !== "string") return true;
    if (event.type === "response.output_audio.done") this.finished(responseId);
    else {
      this.keep(this.reply(responseId), event);
      this.drain();
    }
    return true;
  }

  /** The service has no more of the reply's sound to send: what is kept of it goes out to its last piece. */
  private finished(responseId: unknown): void {
    for (const reply of this.replies) if (reply.responseId === responseId) reply.done = true;
    this.drain();
  }

  /**
   * The window stops playing the reply and keeps it; no more of it is sent meanwhile. A reply no sound of which
   * has arrived yet is held from its first sound.
   */
  hold(responseId: string): void {
    if (this.closed) return;
    const reply = this.reply(responseId);
    if (reply.held || reply.cut !== "no") return;
    reply.held = true;
    reply.silent = false;
    this.tell({ t: "hold", reply: reply.no });
  }

  resume(responseId: string): void {
    const reply = this.replies.find((each) => each.responseId === responseId);
    if (this.closed || reply === undefined || !reply.held) return;
    reply.held = false;
    reply.silent = false;
    // Nothing played while it was held, so what the window can have played, and its time to play out, count from here again.
    reply.endAt = this.ports.clock.now();
    if (reply.played !== null) reply.played = { ms: reply.played.ms, at: reply.endAt };
    this.tell({ t: "resume", reply: reply.no });
    this.drain();
  }

  /**
   * Drops what is left of the reply, here and in the window. The session is told how far it got: at once when
   * that is known, which is when the window has nothing of it to drop, or holds it and has said how much it
   * played; otherwise once the window answered.
   */
  cut(responseId: string): void {
    if (this.closed) return;
    const reply = this.reply(responseId);
    if (reply.cut !== "no") return;
    reply.kept = [];
    reply.keptBytes = 0;
    reply.held = false;
    const nothingToDrop = reply.sentBytes === 0 || reply.ended;
    if (!nothingToDrop) this.tell({ t: "cut", reply: reply.no });
    if (nothingToDrop || reply.silent) this.say("cut", reply);
    else reply.cut = "asked";
    this.drain();
  }

  /** The session ended: the window's socket is closed, and nothing is sent, said or waited for any more. */
  close(): void {
    if (this.closed) return;
    this.stop();
    this.window?.close(1000, "The voice session ended");
  }

  private stop(): void {
    this.closed = true;
    if (this.timer !== null) this.ports.clock.clearTimeout(this.timer);
    this.timer = null;
  }

  private microphone(frame: Uint8Array): void {
    if (frame.byteLength !== UP_FRAME_BYTES) return;
    // M-1, in depth: the window silences its own microphone first, and a muted session sends none whatever arrives.
    const audio = this.ports.muted() ? SILENCE : Buffer.from(frame.buffer, frame.byteOffset, frame.byteLength).toString("base64");
    this.ports.toService({ type: "input_audio_buffer.append", audio });
  }

  /** The reply the service calls `responseId`. One first heard of here gets the connection's next number. */
  private reply(responseId: string): Reply {
    const known = this.replies.find((each) => each.responseId === responseId);
    if (known !== undefined) return known;
    const no = this.replies.length + 1;
    const reply: Reply = { no, responseId, itemId: null, kept: [], keptBytes: 0, sentBytes: 0, done: false, endTold: false, endAt: 0, held: false, silent: false, cut: "no", started: false, ended: false, played: null };
    this.replies.push(reply);
    return reply;
  }

  private keep(reply: Reply, event: ServiceEvent): void {
    if (typeof event.item_id === "string") reply.itemId ??= event.item_id;
    const sound = Buffer.from(typeof event.delta === "string" ? event.delta : "", "base64");
    // What still arrives of a reply that was cut is dropped.
    if (reply.cut !== "no" || sound.length === 0) return;
    reply.kept.push(sound);
    reply.keptBytes += sound.length;
  }

  private report(text: string): void {
    const said = playedFrom(text);
    const reply = said === null ? undefined : this.replies[said.reply - 1];
    if (said === null || reply === undefined || reply.sentBytes === 0 || reply.ended || reply.cut === "told") return;
    const sentMs = reply.sentBytes / BYTES_PER_MS;
    if (said.ms > sentMs) this.misstated();
    // Never more than was sent, and never less than it said before.
    reply.played = { ms: Math.max(reply.played?.ms ?? 0, Math.min(said.ms, sentMs)), at: this.ports.clock.now() };
    if (said.state === "playing") {
      if (!reply.started) this.say("started", reply);
    } else if (said.state === "held") {
      // Only the answer to a hold that still stands: a window is not silent because it says so unasked.
      reply.silent = reply.held;
    } else if (said.state === "cut") {
      if (reply.cut === "asked") this.say("cut", reply);
    } else if (said.state === "ended" && reply.cut === "no") {
      // Played out is only true of a reply the service finished, all of which went to the window, at the figure
      // that was sent, give or take a millisecond of rounding. (One being cut says how far it got in its answer
      // to the cut.)
      if (reply.endTold && said.ms >= sentMs - 1) this.say("ended", reply);
      else this.misstated();
    }
    this.drain();
  }

  private say(what: "started" | "ended" | "cut", reply: Reply): void {
    if (what === "started") reply.started = true;
    if (what === "ended") reply.ended = true;
    if (what === "cut") reply.cut = "told";
    this.ports.sound({ what, responseId: reply.responseId, playedMs: Math.floor(reply.played?.ms ?? 0), itemId: reply.itemId });
  }

  private misstated(): void {
    if (this.noted) return;
    this.noted = true;
    this.ports.note("The window reported more or less of a reply played than it was sent", null);
  }

  private tell(word: ToWindow): void {
    if (this.window?.readyState === SOCKET_OPEN) this.window.send(JSON.stringify(word));
  }

  /** Sends what may go now, one reply after the other, and comes back in a moment when more may go then. */
  private drain(): void {
    const window = this.window;
    if (this.closed || window === null || window.readyState !== SOCKET_OPEN) return;
    const now = this.ports.clock.now();
    for (let reply = this.replies[this.sending]; reply !== undefined; reply = this.replies[this.sending]) {
      if (reply.cut === "no") {
        if (reply.held) break;
        this.send(reply, window, now);
        // The window's player holds one reply at a time: the next one's first sound would drop the rest of this one.
        if (!reply.endTold || (reply.sentBytes > 0 && !reply.ended && now - reply.endAt < OVER_WAIT_MS)) break;
      }
      this.sending += 1;
    }
    const waiting = this.replies[this.sending];
    // Time only helps while the window is still taken to play on; after that, only its next report does. It also
    // helps a later reply that waits for this one to be over.
    const playsOn = waiting !== undefined && this.nextFrame(waiting) > 0 && waiting.played !== null && now - waiting.played.at < TRUST_MS;
    const timeHelps = waiting !== undefined && !waiting.held && (waiting.endTold ? this.replies.length > this.sending + 1 : playsOn);
    if (!timeHelps || this.timer !== null) return;
    this.timer = this.ports.clock.setTimeout(() => {
      this.timer = null;
      this.drain();
    }, PACE_MS);
  }

  /** The bytes of the reply's next frame: a whole one, or what is left once the service finished its sound. 0 when none can go yet. */
  private nextFrame(reply: Reply): number {
    if (reply.keptBytes >= DOWN_FRAME_BYTES) return DOWN_FRAME_BYTES;
    return reply.done ? reply.keptBytes : 0;
  }

  private send(reply: Reply, window: WindowSocket, now: number): void {
    for (let bytes = this.nextFrame(reply); bytes > 0; bytes = this.nextFrame(reply)) {
      const sentMs = reply.sentBytes / BYTES_PER_MS;
      // What the window can have played: its last report and the time since, within limits, and never more than it has.
      const playedMs = reply.played === null ? 0 : Math.min(sentMs, reply.played.ms + Math.min(now - reply.played.at, TRUST_MS));
      if (sentMs + bytes / BYTES_PER_MS > playedMs + LEAD_MS) return;
      const frame = Buffer.alloc(DOWN_HEADER_BYTES + bytes);
      frame.writeUInt32LE(reply.no, 0);
      this.take(reply, frame);
      window.send(frame);
      reply.sentBytes += bytes;
      reply.played ??= { ms: 0, at: now };
    }
    if (reply.done && reply.keptBytes === 0 && !reply.endTold) {
      reply.endTold = true;
      reply.endAt = now;
      this.tell({ t: "end", reply: reply.no });
    }
  }

  /** Moves the reply's next kept sound into `frame`, behind its header. The reply keeps at least that much. */
  private take(reply: Reply, frame: Buffer): void {
    let at = DOWN_HEADER_BYTES;
    while (at < frame.length) {
      const piece = reply.kept[0];
      const copied = piece.copy(frame, at);
      at += copied;
      if (copied === piece.length) reply.kept.shift();
      else reply.kept[0] = piece.subarray(copied);
    }
    reply.keptBytes -= frame.length - DOWN_HEADER_BYTES;
  }
}
