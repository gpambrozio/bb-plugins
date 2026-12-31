// Plain stand-ins for the outside world, for tests of everything above the ports: bb as it is read, time, the
// voice service, and the holding window's end of the sound socket.
import { DOWN_HEADER_BYTES, SOUND_RATE, type ToWindow } from "../../shared/sound";
import type { ActionsPort } from "../actions/port";
import type { ServiceEvent } from "../core/types";
import type { BbReads, ThreadRow } from "../reading/bb-reads";
import type { Clock, RealtimePort, VoiceSocket } from "../service/ports";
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
  /** Set to make `threads()` and `projects()` throw, as when bb cannot be read. */
  unreadable: Error | null = null;
  /** Set to make `threads()` say bb had more threads than it read. */
  incomplete = false;
  /** The ids of the threads whose `latestReply` throws, as when bb cannot read one thread's log. */
  readonly replyUnreadable = new Set<string>();
  /** Every query `search` was asked, oldest first. */
  readonly searches: string[] = [];
  /** The projects a thread can be started in: the one every thread of `threadRow` is in, until a test sets others. */
  projectList: { id: string; name: string }[] = [{ id: "proj_web", name: "web" }];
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

  async projects(): Promise<{ id: string; name: string }[]> {
    if (this.unreadable !== null) throw this.unreadable;
    return [...this.projectList];
  }
}

/** bb as it is acted on: every call the port was asked for, in order, and what a test makes it answer. */
export class FakeActions implements ActionsPort {
  /** Every call that went through, oldest first: its name, then what it was given. */
  readonly calls: unknown[][] = [];
  /** What `send` answers: whether bb sent or queued the message, and what a queued one waits for. */
  delivery: "sent" | "queued" = "sent";
  waitsFor: "turn" | "question" | "other" = "turn";
  /** By call, what that call rejects with, as when bb refuses it. */
  readonly fails = new Map<keyof ActionsPort, unknown>();
  /** The calls that are taken and never answered, as when bb hangs. */
  readonly hangs = new Set<keyof ActionsPort>();

  private async call(name: keyof ActionsPort, ...given: unknown[]): Promise<void> {
    if (this.fails.has(name)) throw this.fails.get(name);
    this.calls.push([name, ...given]);
    if (this.hangs.has(name)) await new Promise<never>(() => {});
  }

  async send(a: { threadId: string; text: string; note: string }): ReturnType<ActionsPort["send"]> {
    await this.call("send", a);
    return { delivery: this.delivery, waitsFor: this.delivery === "queued" ? this.waitsFor : null };
  }

  start = (a: { projectId: string; text: string; note: string }): Promise<void> => this.call("start", a);
  stop = (threadId: string): Promise<void> => this.call("stop", threadId);
  rename = (threadId: string, title: string): Promise<void> => this.call("rename", threadId, title);
  pin = (threadId: string): Promise<void> => this.call("pin", threadId);
  unpin = (threadId: string): Promise<void> => this.call("unpin", threadId);
  markRead = (threadId: string): Promise<void> => this.call("markRead", threadId);
  markUnread = (threadId: string): Promise<void> => this.call("markUnread", threadId);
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

type VoiceHandlers = Pick<Parameters<RealtimePort["open"]>[0], "onOpen" | "onEvent" | "onClose">;

/** One session at the voice service: it records what the server sends, and a test plays the service's side. */
export class FakeVoice implements VoiceSocket {
  readonly sent: Array<Record<string, unknown>> = [];
  closed = false;
  private opened = false;

  constructor(
    readonly model: string,
    readonly bearer: string,
    private readonly handlers: VoiceHandlers,
    private readonly accepts: boolean,
  ) {}

  /** As the real one: dropped when the connection is not open. A service that accepts answers the settings by itself. */
  send(event: Record<string, unknown>): void {
    if (!this.opened || this.closed) return;
    this.sent.push(event);
    if (this.accepts && event.type === "session.update") queueMicrotask(() => this.accept());
  }

  /** The server closes it. As the real one, nothing is reported after this. */
  close(): void {
    this.closed = true;
  }

  /** The service took the connection. A connection opens once: a second call does nothing. */
  open(): void {
    if (this.opened) return;
    this.opened = true;
    if (!this.closed) this.handlers.onOpen();
  }

  /** The service accepted the session's settings. */
  accept(): void {
    this.emit({ type: "session.updated", session: this.settings });
  }

  /** The service sends an event. */
  emit(event: ServiceEvent): void {
    if (!this.closed) this.handlers.onEvent(event);
  }

  /** The service's side closes it, opened or not. */
  drop(code = 1006): void {
    if (this.closed) return;
    this.closed = true;
    this.handlers.onClose(code);
  }

  /** The settings the session was opened with: the `session` of its `session.update`. */
  get settings(): Record<string, unknown> {
    return (this.ofType("session.update")[0]?.session ?? {}) as Record<string, unknown>;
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

/** The voice service as a test sets it up. */
export class FakeRealtime implements RealtimePort {
  /** Every session the server opened, oldest first. */
  readonly sessions: FakeVoice[] = [];
  /**
   * How far the service takes a new session by itself: it opens the connection and accepts the settings
   * ("all"), only opens it ("open"), or leaves both to the test ("nothing"), for what happens while a Talk waits.
   */
  takes: "all" | "open" | "nothing" = "all";
  private failure: Error | null = null;

  /** The next session cannot even be tried: `open` throws `error`. */
  failNextOpen(error: Error): void {
    this.failure = error;
  }

  /** The sessions nobody closed: each is voice time. */
  live(): FakeVoice[] {
    return this.sessions.filter((voice) => !voice.closed);
  }

  /** The newest session. */
  get last(): FakeVoice {
    const voice = this.sessions.at(-1);
    if (voice === undefined) throw new Error("No session was opened at the voice service.");
    return voice;
  }

  open(a: Parameters<RealtimePort["open"]>[0]): VoiceSocket {
    if (this.failure !== null) {
      const error = this.failure;
      this.failure = null;
      throw error;
    }
    const voice = new FakeVoice(a.model, a.bearer, a, this.takes === "all");
    this.sessions.push(voice);
    if (this.takes !== "nothing") queueMicrotask(() => voice.open());
    return voice;
  }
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
