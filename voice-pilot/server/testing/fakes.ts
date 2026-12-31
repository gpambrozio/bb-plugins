// Plain stand-ins for the outside world, for tests of everything above the ports: bb as it is read, time, the
// voice service, and the holding window's end of the sound socket.
import { DOWN_HEADER_BYTES, SOUND_RATE, type ToWindow } from "../../shared/sound";
import type { ServiceEvent } from "../core/types";
import type { BbReads, ThreadRow } from "../reading/bb-reads";
import { CallAborted, type Clock, type RealtimePort, type Sideband } from "../service/ports";
import type { WindowSocket } from "../session/relay";

// --- bb --------------------------------------------------------------------------------------------

/** A whole thread row from the fields a test cares about: an idle, read root thread in the project "web". */
export function threadRow(fields: Partial<ThreadRow> & Pick<ThreadRow, "id">): ThreadRow {
  return {
    title: `Thread ${fields.id}`,
    projectId: "proj_web",
    projectName: "web",
    root: fields.parentId === undefined || fields.parentId === null,
    parentId: null,
    state: "idle",
    pinned: false,
    unread: false,
    updatedAt: 0,
    ...fields,
  };
}

/** bb as a test sets it up: the visible threads, their latest replies and what a search finds. */
export class FakeBbReads implements BbReads {
  rows: ThreadRow[] = [];
  /** Set to make `threads()` throw, as when bb cannot be read. */
  unreadable: Error | null = null;
  /** Set to make `threads()` say bb had more threads than it read. */
  incomplete = false;
  /** The ids of the threads whose `latestReply` throws, as when bb cannot read one thread's log. */
  readonly replyUnreadable = new Set<string>();
  /** Every query `search` was asked, oldest first. */
  readonly searches: string[] = [];
  private readonly replies = new Map<string, { text: string; at: number }>();
  private found: string[] = [];

  /** Adds a thread and returns its row. */
  thread(fields: Partial<ThreadRow> & Pick<ThreadRow, "id">): ThreadRow {
    const row = threadRow(fields);
    this.rows.push(row);
    return row;
  }

  /** Sets a thread's latest reply. */
  reply(threadId: string, text: string, at = 0): void {
    this.replies.set(threadId, { text, at });
  }

  /** Sets the thread ids every search answers, best first. */
  finds(threadIds: string[]): void {
    this.found = threadIds;
  }

  async threads(): Promise<{ rows: ThreadRow[]; complete: boolean }> {
    if (this.unreadable !== null) throw this.unreadable;
    return { rows: [...this.rows], complete: !this.incomplete };
  }

  async latestReply(threadId: string): Promise<{ text: string; at: number } | null> {
    if (this.replyUnreadable.has(threadId)) throw new Error(`The reply of ${threadId} cannot be read.`);
    return this.replies.get(threadId) ?? null;
  }

  async search(query: string): Promise<string[]> {
    this.searches.push(query);
    return [...this.found];
  }
}

// --- Time ------------------------------------------------------------------------------------------

/** A clock a test moves by hand. */
export class FakeClock implements Clock {
  private time = Date.UTC(2026, 11, 30, 14, 0);
  private timers: Array<{ at: number; fn: () => void; id: number }> = [];
  private nextId = 1;

  now(): number {
    return this.time;
  }

  setTimeout(fn: () => void, ms: number): unknown {
    const id = this.nextId;
    this.nextId += 1;
    this.timers.push({ at: this.time + ms, fn, id });
    return id;
  }

  clearTimeout(handle: unknown): void {
    this.timers = this.timers.filter((timer) => timer.id !== handle);
  }

  /** How many timers are set and have not run. */
  get waiting(): number {
    return this.timers.length;
  }

  /** Moves time on, running each timer that falls due in order, and lets promises settle between them. */
  async advance(ms: number): Promise<void> {
    const end = this.time + ms;
    for (;;) {
      const due = this.timers.filter((timer) => timer.at <= end).sort((a, b) => a.at - b.at || a.id - b.id)[0];
      if (due === undefined) break;
      this.timers = this.timers.filter((timer) => timer !== due);
      this.time = due.at;
      due.fn();
      await settle();
    }
    this.time = end;
    await settle();
  }
}

/** Lets pending promise callbacks run. */
export async function settle(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
  await new Promise((resolve) => setImmediate(resolve));
}

// --- The voice service -----------------------------------------------------------------------------

type SidebandHandlers = Pick<Parameters<RealtimePort["openSideband"]>[0], "onOpen" | "onEvent" | "onClose">;

/** A call's control connection: it records what the server sends, and a test plays the service's side. */
export class FakeSideband implements Sideband {
  readonly sent: Array<Record<string, unknown>> = [];
  closed = false;
  private opened = false;

  constructor(
    readonly callId: string,
    private readonly handlers: SidebandHandlers,
  ) {}

  /** As the real one: dropped when the connection is not open. */
  send(event: Record<string, unknown>): void {
    if (this.opened && !this.closed) this.sent.push(event);
  }

  /** The server closes it. As the real one, nothing is reported after this. */
  close(): void {
    this.closed = true;
  }

  /** The service opened it. A connection opens once: a second call does nothing. */
  open(): void {
    if (this.opened) return;
    this.opened = true;
    if (!this.closed) this.handlers.onOpen();
  }

  /** The service sends an event. */
  emit(event: ServiceEvent): void {
    if (!this.closed) this.handlers.onEvent(event);
  }

  /** The service's side closes it: the window closed its end, or the network dropped. */
  drop(code = 1006): void {
    if (this.closed) return;
    this.closed = true;
    this.handlers.onClose(code);
  }

  ofType(type: string): Array<Record<string, unknown>> {
    return this.sent.filter((event) => event.type === type);
  }

  /** The answer of every tool call the server answered, parsed, by the call's id. */
  outputs(): Record<string, unknown> {
    const answered: Record<string, unknown> = {};
    for (const event of this.ofType("conversation.item.create")) {
      const item = event.item as { type?: string; call_id?: string; output?: string };
      if (item.type === "function_call_output" && item.call_id !== undefined) answered[item.call_id] = JSON.parse(item.output ?? "null");
    }
    return answered;
  }
}

/** The voice service as a test sets it up: it makes calls, hangs them up and opens their control connections. */
export class FakeRealtime implements RealtimePort {
  /** Every call the service made, oldest first. */
  readonly calls: Array<{ callId: string; offerSdp: string; session: unknown; bearer: string }> = [];
  readonly hungUp: string[] = [];
  readonly sidebands: FakeSideband[] = [];
  /** Set to make the service finish a call whose request was given up, as when the abort reaches it too late. */
  deafToAborts = false;
  /**
   * When a call's control connection opens: by itself, right after it was asked for, or only when a test opens
   * it ("by-hand"), for what happens while a Talk waits for it.
   */
  sidebandsOpen: "at-once" | "by-hand" = "at-once";
  /** What a hang-up is answered. "not-found" is the service's 404: the call is not hung up by it. */
  hangupAnswers: "hung-up" | "not-found" = "hung-up";
  private failure: Error | null = null;
  private hangupFailure: Error | null = null;
  private held: Promise<void> | null = null;

  /** The next call is refused with `error`. */
  failNextCall(error: Error): void {
    this.failure = error;
  }

  /** The next hang-up fails with `error`, and the call stays open. */
  failNextHangup(error: Error): void {
    this.hangupFailure = error;
  }

  /** Every call from now on waits until the returned function is called: the service is still making it. */
  holdCalls(): () => void {
    let release: () => void = () => undefined;
    this.held = new Promise<void>((resolve) => {
      release = resolve;
    });
    return () => {
      this.held = null;
      release();
    };
  }

  /** The calls the service made and nobody hung up: each is open, and paid for. */
  openCalls(): string[] {
    return this.calls.map((call) => call.callId).filter((callId) => !this.hungUp.includes(callId));
  }

  /** The newest control connection. */
  get last(): FakeSideband {
    const sideband = this.sidebands.at(-1);
    if (sideband === undefined) throw new Error("No control connection was opened.");
    return sideband;
  }

  async createCall(a: { offerSdp: string; session: unknown; bearer: string; signal?: AbortSignal }): Promise<{ callId: string; answerSdp: string }> {
    if (this.held !== null) await (this.deafToAborts ? this.held : Promise.race([this.held, aborted(a.signal)]));
    if (a.signal?.aborted && !this.deafToAborts) throw new CallAborted();
    if (this.failure !== null) {
      const error = this.failure;
      this.failure = null;
      throw error;
    }
    const callId = `rtc_${this.calls.length + 1}`;
    this.calls.push({ callId, offerSdp: a.offerSdp, session: a.session, bearer: a.bearer });
    return { callId, answerSdp: `answer for ${callId}` };
  }

  async hangup(a: { callId: string; bearer: string }): Promise<"hung-up" | "not-found"> {
    if (this.hangupFailure !== null) {
      const error = this.hangupFailure;
      this.hangupFailure = null;
      throw error;
    }
    if (this.hangupAnswers === "hung-up") this.hungUp.push(a.callId);
    return this.hangupAnswers;
  }

  openSideband(a: Parameters<RealtimePort["openSideband"]>[0]): Sideband {
    const sideband = new FakeSideband(a.callId, a);
    this.sidebands.push(sideband);
    if (this.sidebandsOpen === "at-once") queueMicrotask(() => sideband.open());
    return sideband;
  }
}

/** Settles when `signal` is aborted; never without one. */
function aborted(signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve) => {
    if (signal === undefined) return;
    if (signal.aborted) resolve();
    else signal.addEventListener("abort", () => resolve(), { once: true });
  });
}

// --- The window ------------------------------------------------------------------------------------

/** The holding window's end of the sound socket: it records what the server sends it. */
export class FakeWindow implements WindowSocket {
  readyState = 1;
  readonly sent: Array<string | Uint8Array> = [];
  /** The code the server closed it with; null while it has not. */
  closedWith: number | null = null;

  /** As a real socket: nothing goes out once it is closed. */
  send(data: string | Uint8Array): void {
    if (this.readyState === 1) this.sent.push(data);
  }

  close(code?: number): void {
    if (this.readyState !== 1) return;
    this.closedWith = code ?? null;
    this.readyState = 3;
  }

  /** The server's words, oldest first. */
  told(): ToWindow[] {
    return this.sent.flatMap((data) => (typeof data === "string" ? [JSON.parse(data) as ToWindow] : []));
  }

  /** The sound frames, oldest first: each one's reply, its length, and its samples as bytes. */
  frames(): Array<{ reply: number; ms: number; sound: Buffer }> {
    return this.sent.flatMap((data) => {
      if (typeof data === "string") return [];
      const frame = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
      const sound = frame.subarray(DOWN_HEADER_BYTES);
      return [{ reply: frame.readUInt32LE(0), ms: sound.length / ((SOUND_RATE * 2) / 1000), sound }];
    });
  }

  /** How many milliseconds of a reply's sound the window was sent. */
  soundMs(reply: number): number {
    return this.frames().reduce((ms, frame) => (frame.reply === reply ? ms + frame.ms : ms), 0);
  }
}
