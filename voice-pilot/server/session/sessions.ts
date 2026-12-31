// The one live session, and how a Talk becomes it. There is at most one voice session in a bb (SE-4): a Talk
// elsewhere takes over, and the session it replaces is told why it ended. Talks are taken one at a time, in the
// order they arrived, so two at once can never leave a call that nobody tracks, open and paid for.
//
// A Talk goes: the settings are read, once, and are the session's for its whole life (ST-1); the bearer is
// asked for; the session before it is ended and its call hung up; the window's offer is posted with the session
// the call is made with; the control connection is opened; the session's log is opened and the windows are told.
// A Talk that fails at any step rejects with a sentence to show and leaves nothing behind (SE-3): no session, no
// call, no window was told of anything, and no session log, so that Talks which fail cannot push the logs of real
// sessions out of the five that are kept (D-2). Why it failed is said in bb's own log of the plugin.
//
// A window that taps End before its Talk was answered has no session id to end, so it gives the Talk up by the
// number it gave it (`cancel`), wherever the Talk has got to.
//
// The credential is held here for one call's life (the offer, the control connection, the hang-up) and goes
// nowhere else: not to a window, not into the log.
import type { CancelInput, IntentInput, StartInput } from "../../shared/contract";
import { type EndReason, type SessionView, type Signal, endingSentence } from "../../shared/protocol";
import { initial } from "../core/step";
import type { State } from "../core/types";
import { standingInstructions } from "../instructions";
import { type LogStore, kept } from "../log/store";
import type { BbReads } from "../reading/bb-reads";
import { greetingFacts } from "../reading/briefing";
import { newHandles } from "../reading/handles";
import { ConnectionError } from "../service/credentials";
import type { Clock, RealtimePort, Sideband } from "../service/ports";
import { callSession } from "../service/session-config";
import type { SessionConfig } from "../settings";
import { type ToolContext, type ToolResult, runTool } from "../tools/run";
import { TOOLS, serviceTools } from "../tools/specs";
import { type Happening, type LogEntry, Runner, type Shell } from "./runner";

/** How long the plugin's stopping waits for its calls to be hung up. The voice service may not answer at all. */
export const HANGUP_WAIT_MS = 5_000;

/**
 * How long the sign-in for a call is waited for. It is another plugin's to answer, asked through bb, and neither
 * puts a limit on it; the Talks behind this one wait as long as it does.
 */
export const BEARER_WAIT_MS = 15_000;

const SIGN_IN_SILENT = "The sign-in did not answer. Try again.";

/** What a Talk is told when it failed for a reason that is not the connection's own, and so has no sentence. */
const START_FAILED = "Voice Pilot could not start the voice session. bb's log of the plugin says why.";

export interface SessionsDeps {
  realtime: RealtimePort;
  clock: Clock;
  reads: BbReads;
  /** The settings as they now are. Read once for each Talk. */
  config(): Promise<SessionConfig>;
  /** The bearer for the next call, or a ConnectionError whose sentence says what to do. */
  bearer(config: SessionConfig): Promise<string>;
  publish(signal: Signal): void;
  /** bb's own log of the plugin: where a Talk that never became a session says what failed. */
  warn(message: string): void;
  log: LogStore;
  newId(): string;
}

/**
 * The session a Talk was starting ended before its call was up: End was tapped, or the plugin stopped. Nothing
 * failed, so nothing is logged as an error; the message is the ending, worded as the card words it.
 */
export class StartEnded extends Error {
  override name = "StartEnded";

  constructor(readonly reason: EndReason) {
    super(endingSentence(reason));
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function viewOf(state: State): SessionView {
  return { sessionId: state.sessionId, holderId: state.holderId, phase: state.phase, startedAt: state.startedAt };
}

/** One session: its core in a runner, its call, and everything the core asks to be done about them. */
class Session implements Shell {
  readonly id: string;
  /** Settles once the session ended and its call's hang-up was answered, or failed. */
  readonly closed: Promise<void>;
  private readonly runner: Runner;
  private readonly tools: ToolContext;
  /** Aborted when the session ends: gives up the wait for the sign-in, and the request for the call being placed. */
  private readonly placing = new AbortController();
  /** The call that is up, with the bearer its hang-up needs. Forgotten as soon as that hang-up was sent. */
  private call: { callId: string; bearer: string } | null = null;
  private sideband: Sideband | null = null;
  private hangingUp: Promise<void> = Promise.resolve();
  /**
   * Whether the windows were told of the session, which they are once its call is up. Until then nothing of it
   * is published, so a Talk that fails leaves no window showing Connecting with nothing to take it away, and
   * it has no session log either: only a Talk that became a session is one of the five whose logs are kept.
   */
  private shown = false;
  private close: () => void = () => undefined;

  constructor(
    private readonly deps: SessionsDeps,
    private readonly config: SessionConfig,
    start: StartInput,
    /** Writes to the session log, until the plugin has stopped. */
    private readonly write: (sessionId: string, entry: LogEntry) => void,
    /** Says something in bb's own log of the plugin, until the plugin has stopped. */
    private readonly report: (message: string) => void,
    private readonly onEnded: (session: Session) => void,
  ) {
    this.id = deps.newId();
    this.closed = new Promise((resolve) => {
      this.close = resolve;
    });
    // The session's own: a handle given by one tool is read by the next, and means nothing in another session.
    this.tools = { reads: deps.reads, handles: newHandles(), replies: new Map() };
    const state = initial({ sessionId: this.id, holderId: start.holderId, client: start.client, at: deps.clock.now(), style: config.style });
    this.runner = new Runner(state, deps.clock, this);
  }

  /** Whether the session has ended, whichever way. */
  get over(): boolean {
    return this.runner.state.phase.kind === "ended";
  }

  /** The session as the windows see it; null while they have not been told of it. */
  view(): SessionView | null {
    return this.shown ? viewOf(this.runner.state) : null;
  }

  push(happening: Happening): void {
    this.runner.push(happening);
  }

  /**
   * End from the session's window by a route that carries no number of its own (`session.cancel`, which names
   * the Talk and not a control). It names this session and no other, so it applies whatever the controls'
   * numbers have reached.
   */
  end(): void {
    this.push({ type: "intent", seq: this.runner.state.lastIntent + 1, action: "end" });
  }

  /** Why a Talk whose session ended meanwhile is not answered. */
  gone(): StartEnded {
    const { phase } = this.runner.state;
    if (phase.kind !== "ended") throw new Error(`The session ${this.id} was taken as ended while it is ${phase.kind}.`);
    return new StartEnded(phase.reason);
  }

  /**
   * A connection to the call was lost, and the session ends for it. Either of two can be: the server's own
   * control connection, or the window's, which the window tells of. The ending's reason is the same for both, so
   * the log says which it was.
   */
  lost(which: string, how: string | null): void {
    if (this.over) return;
    this.log({ at: this.deps.clock.now(), kind: "error", title: which, text: how });
    this.push({ type: "call.lost" });
  }

  /**
   * The Talk failed. The session ends without ever having been one, and what is thrown to the window is a
   * sentence: the connection's own, which says what to do, or a plain one. What lay behind it (what another
   * plugin answered, which may name a file) goes to bb's own log of the plugin only, with the sentence.
   */
  fail(error: unknown): Error {
    const known = error instanceof ConnectionError;
    const sentence = known ? error.message : START_FAILED;
    const behind = known ? (error.cause === undefined ? null : messageOf(error.cause)) : messageOf(error);
    this.runner.push({ type: "call.failed", message: behind === null ? sentence : `${sentence} Behind it: ${behind}` });
    return known ? error : new Error(sentence);
  }

  /**
   * The bearer for the session's call. It is waited for no longer than the session lasts, and no longer than
   * BEARER_WAIT_MS: a sign-in that never answers must hold up neither this Talk's ending nor, past that, the
   * Talks behind it. Rejects with why the session ended, or with what failed, which is not yet said anywhere.
   */
  bearer(): Promise<string> {
    const { clock } = this.deps;
    const ending = this.placing.signal;
    if (ending.aborted) return Promise.reject(this.gone());
    return new Promise<string>((resolve, reject) => {
      /** The first of the three outcomes is the one told; the wait for the other two is given up. */
      const outcome = (tell: () => void): void => {
        clock.clearTimeout(limit);
        ending.removeEventListener("abort", ended);
        tell();
      };
      const ended = (): void => outcome(() => reject(this.gone()));
      const limit = clock.setTimeout(() => outcome(() => reject(new ConnectionError(SIGN_IN_SILENT))), BEARER_WAIT_MS);
      ending.addEventListener("abort", ended, { once: true });
      // Asked inside a promise, so that a sign-in which throws before it returns one is a failure like any other.
      new Promise<string>((asked) => asked(this.deps.bearer(this.config))).then(
        (bearer) => outcome(() => resolve(bearer)),
        (error: unknown) => outcome(() => reject(error)),
      );
    });
  }

  /** Places the call for the window's offer and opens its control connection. */
  async place(offerSdp: string, bearer: string): Promise<{ sessionId: string; answerSdp: string }> {
    const session = callSession(this.config, standingInstructions(this.config.style), serviceTools(TOOLS));
    let made: { callId: string; answerSdp: string };
    try {
      made = await this.deps.realtime.createCall({ offerSdp, session, bearer, signal: this.placing.signal });
    } catch (error) {
      // The session ended while the call was being placed, and the request was given up: nothing failed.
      if (this.over) throw this.gone();
      throw this.fail(error);
    }
    if (this.over) {
      // The hang-up the session asked for lasts: the call was made all the same, and nobody will join it.
      this.hangingUp = this.hangUp({ callId: made.callId, bearer });
      await this.hangingUp;
      throw this.gone();
    }
    this.call = { callId: made.callId, bearer };
    try {
      let opened = false;
      this.sideband = this.deps.realtime.openSideband({
        callId: made.callId,
        bearer,
        onOpen: () => {
          opened = true;
          this.push({ type: "call.connected" });
        },
        onEvent: (event) => this.push({ type: "service", event }),
        onClose: (code) => this.lost("The control connection to the voice service closed", `Code ${code}, ${opened ? "after" : "before"} it had opened.`),
      });
    } catch (error) {
      const failure = this.fail(error);
      await this.hangingUp;
      throw failure;
    }
    // The Talk became a session: from here on it has a log, and the windows are told of it.
    this.deps.log.open({ id: this.id, startedAt: this.runner.state.startedAt });
    this.shown = true;
    this.deps.publish({ kind: "view", view: viewOf(this.runner.state) });
    return { sessionId: this.id, answerSdp: made.answerSdp };
  }

  // --- What the core asks for (Shell) ---

  send(event: Record<string, unknown>): void {
    this.sideband?.send(event);
  }

  hangup(): void {
    this.placing.abort();
    this.sideband?.close();
    this.sideband = null;
    if (this.call === null) return;
    this.hangingUp = this.hangUp(this.call);
    // The bearer was kept for this and nothing else.
    this.call = null;
  }

  signal(signal: Signal): void {
    if (this.shown) this.deps.publish(signal);
  }

  /**
   * A session's log begins when the session does. Of a Talk that has not become one, or never does, only what
   * went wrong is said, in bb's own log of the plugin.
   */
  log(entry: LogEntry): void {
    if (this.shown) this.write(this.id, entry);
    else if (entry.kind === "error") this.report(entry.text === null ? entry.title : `${entry.title}: ${entry.text}`);
  }

  tool(name: string, args: string): Promise<ToolResult> {
    return runTool(name, args, this.tools);
  }

  async greetingFacts(): Promise<string> {
    return greetingFacts(await this.deps.reads.threads());
  }

  ended(reason: EndReason, at: number): void {
    if (this.shown) this.deps.log.close(this.id, at, reason);
    this.onEnded(this);
    void this.hangingUp.then(() => this.close());
  }

  /** Never rejects: a call that could not be hung up is left to the service, and the log says so. */
  private async hangUp(call: { callId: string; bearer: string }): Promise<void> {
    try {
      await this.deps.realtime.hangup(call);
    } catch (error) {
      const text = `${messageOf(error)} It may stay open until the voice service ends it.`;
      this.log({ at: this.deps.clock.now(), kind: "error", title: "The call could not be hung up", text });
    }
  }
}

/** A Talk the server was asked for, from the moment it was asked until it failed or its session ended. */
interface Talk {
  holderId: string;
  /** The number its window gave it, which is how the window names it while it has no session id. */
  intent: number;
  /** Its session, from when its turn came and the settings were read. */
  session: Session | null;
  /** Its window gave it up. Said here for a Talk that has no session yet to end. */
  cancelled: boolean;
}

export class Sessions {
  /** The Talks a window can still give up by the number it gave them. */
  private readonly talks = new Set<Talk>();
  /** The session the windows are shown, once its call is up. */
  private current: Session | null = null;
  /** The session of the Talk being taken, until its call is up or it failed. */
  private starting: Session | null = null;
  /** The Talks before the next one: each is taken when the one before it is through. */
  private turn: Promise<unknown> = Promise.resolve();
  /** The plugin is stopping: no Talk is taken any more. */
  private stopped = false;
  /** The plugin has stopped. bb has closed its database by now, so nothing more is written to the log. */
  private unloaded = false;

  constructor(private readonly deps: SessionsDeps) {}

  /**
   * Talk. Resolves with the voice service's answer for the window's offer once the call is up; rejects with a
   * sentence to show (a ConnectionError), or with StartEnded when the session ended before that.
   */
  start(a: StartInput): Promise<{ sessionId: string; answerSdp: string }> {
    const talk: Talk = { holderId: a.holderId, intent: a.intent, session: null, cancelled: false };
    this.talks.add(talk);
    const started = this.turn.then(() => this.begin(a, talk));
    // A Talk that did not start is not there to be given up any more; one that did is, until its session ends.
    this.turn = started.catch(() => void this.talks.delete(talk));
    return started;
  }

  /**
   * End from a window whose Talk has not answered it yet, so that it has no session id to end (P-9). The Talk
   * that window made with that number is given up, wherever it has got to: one waiting its turn is refused when
   * its turn comes; one waiting for the sign-in or for its call stops waiting, and a call that is made all the
   * same is hung up; one that already answered has its session ended. Each ends as "ended by you". A window
   * or a number that names no Talk does nothing.
   */
  cancel(a: CancelInput): void {
    for (const talk of this.talks) {
      if (talk.holderId !== a.holderId || talk.intent !== a.intent) continue;
      talk.cancelled = true;
      talk.session?.end();
    }
  }

  /**
   * End, Mute or Unmute from a window, or its word that it lost its connection to the call. One for a session
   * that is not live does nothing.
   */
  intent(a: IntentInput): void {
    const session = this.find(a.sessionId);
    if (session === null) return;
    // A lost connection is no control of the user's but what happened to the call, as when the server's own
    // connection to it drops: the session ends for that reason, whatever number the controls have reached.
    if (a.action === "lost") session.lost("The window lost its connection to the call", null);
    else session.push({ type: "intent", seq: a.seq, action: a.action });
  }

  /** The holding window shows it is still there. False when that session is not live, which tells the window. */
  alive(sessionId: string): boolean {
    const session = this.find(sessionId);
    if (session === null) return false;
    session.push({ type: "alive" });
    return true;
  }

  view(): SessionView | null {
    return this.current?.view() ?? null;
  }

  /** The plugin stops: the session ends as "the plugin stopped", its call is hung up, and no Talk is taken any more. */
  async dispose(): Promise<void> {
    this.stopped = true;
    const open = new Set([this.starting, this.current].filter((session) => session !== null));
    for (const session of open) session.push({ type: "dispose" });
    // A Talk under way gives its call up, or hangs up the one that was made all the same.
    await this.atMost(HANGUP_WAIT_MS, Promise.all([this.turn, ...[...open].map((session) => session.closed)]));
    this.unloaded = true;
  }

  private async begin(a: StartInput, talk: Talk): Promise<{ sessionId: string; answerSdp: string }> {
    this.unlessOff(talk);
    // ST-1: read here, once. Whatever the settings become, this session keeps these.
    const config = await this.deps.config().catch((error: unknown) => {
      // There is no session yet whose log could keep the error, so it goes on as the cause.
      throw new Error("Voice Pilot's settings could not be read.", { cause: error });
    });
    this.unlessOff(talk);
    const session = new Session(this.deps, config, a, this.write, this.report, this.forget);
    talk.session = session;
    this.starting = session;
    try {
      let bearer: string;
      try {
        bearer = await session.bearer();
      } catch (error) {
        throw session.over ? session.gone() : session.fail(error);
      }
      if (session.over) throw session.gone();
      // SE-4: the session before this one ends now, and not earlier: a Talk that could not get a connection
      // leaves it alone. Its call is hung up before the new one is made.
      const earlier = this.current;
      if (earlier !== null) {
        earlier.push({ type: "takeover" });
        await this.atMost(HANGUP_WAIT_MS, earlier.closed);
      }
      if (session.over) throw session.gone();
      this.current = session;
      return await session.place(a.offerSdp, bearer);
    } finally {
      this.starting = null;
    }
  }

  /** Throws when the Talk is not to be taken any further: the plugin is stopping, or its window gave it up. */
  private unlessOff(talk: Talk): void {
    if (this.stopped) throw new StartEnded("the plugin stopped");
    if (talk.cancelled) throw new StartEnded("ended by you");
  }

  private find(sessionId: string): Session | null {
    return [this.current, this.starting].find((session) => session !== null && session.id === sessionId && !session.over) ?? null;
  }

  private readonly forget = (session: Session): void => {
    if (this.current === session) this.current = null;
    for (const talk of this.talks) if (talk.session === session) this.talks.delete(talk);
  };

  private readonly write = (sessionId: string, entry: LogEntry): void => {
    if (!this.unloaded) this.deps.log.append(sessionId, entry);
  };

  /** What goes to bb's own log is kept there, so it is scrubbed and cut like a text of the session log. */
  private readonly report = (message: string): void => {
    if (!this.unloaded) this.deps.warn(kept(message));
  };

  /** Waits for `work`, and no longer than `ms`. */
  private atMost(ms: number, work: Promise<unknown>): Promise<void> {
    return new Promise((resolve) => {
      const limit = this.deps.clock.setTimeout(resolve, ms);
      void work.then(() => {
        this.deps.clock.clearTimeout(limit);
        resolve();
      });
    });
  }
}
