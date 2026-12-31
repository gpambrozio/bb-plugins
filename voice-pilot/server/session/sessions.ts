// The one live session, and how a Talk becomes it (SE-4): Talks are taken one at a time, and a Talk elsewhere takes
// over. A Talk goes: the settings read once (ST-1), the bearer, the session before it ended, a session opened at the
// voice service and sent its settings. Once the service accepted them the log is opened and the Talk is answered,
// with a ticket for its window's sound connection. A Talk that fails rejects with a sentence and leaves nothing
// behind (SE-3, D-2). The voice time is the server's own connection to the service: closing it ends it. The
// credential goes into that connection's header and nowhere else: not to a window, not into a log.
import type { CancelInput, IntentInput, StartInput } from "../../shared/contract";
import { type EndReason, type SessionView, type Signal, endingSentence } from "../../shared/protocol";
import type { ActionOutcome, Proposal } from "../catalog/types";
import { initial } from "../core/step";
import type { ServiceEvent } from "../core/types";
import { standingInstructions } from "../instructions";
import { type LogStore, kept } from "../log/store";
import type { BbReads } from "../reading/bb-reads";
import { greetingFacts } from "../reading/briefing";
import { newHandles } from "../reading/handles";
import { type ScreenHistory, noScreen, selected, shown } from "../screen/history";
import { ConnectionError } from "../service/credentials";
import type { Clock, RealtimePort, VoiceSocket } from "../service/ports";
import { sessionUpdate, writtenLanguage } from "../service/session-config";
import { refusedSession } from "../service/wire";
import type { SessionConfig } from "../settings";
import { type ToolAbout, type ToolContext, type ToolResult, runTool } from "../tools/run";
import { TOOLS, serviceTools } from "../tools/specs";
import { Relay, type WindowSocket } from "./relay";
import { type Happening, type LogEntry, Runner, type Shell, messageOf } from "./runner";

/**
 * How long the sign-in for a session is waited for. It is another plugin's to answer, asked through bb, and
 * neither puts a limit on it; the Talks behind this one wait as long as it does.
 */
export const BEARER_WAIT_MS = 15_000;

/** How long the voice service has to take the session's connection. */
export const SERVICE_WAIT_MS = 15_000;

/** How long the voice service has to accept the session's settings, from when they were sent. */
export const SETTINGS_WAIT_MS = 5_000;

/** How long the window has to open its sound connection, from when its Talk was answered. */
export const SOUND_WAIT_MS = 10_000;

/**
 * How long a window whose sound connection closed has to say why. It acts on its device first, so at End, at a
 * Talk given up and when a phone's page leaves the screen, its socket's close usually reaches the server before
 * its own word does. Less than a cut's answer is waited for (core/deadlines.ts): no reply is asked for meanwhile.
 */
export const WINDOW_WORD_MS = 1_000;

/**
 * How often, at most, the microphone's frames count as the window showing it is there. A page that is out of
 * sight may run its timers only once a minute, so its `session.alive` calls stop while its sound keeps flowing.
 */
export const MICROPHONE_ALIVE_MS = 10_000;

/** Close code for a sound connection that is not the session's: no such session, a wrong ticket, or a ticket used before. */
const NOT_THE_SESSIONS = 1008;

const SIGN_IN_SILENT = "The sign-in did not answer. Try again.";
const SERVICE_SILENT = "The voice service did not answer. Try again.";
/** A connection closed before it opened is how a key or a sign-in the service does not take shows here: this runtime gives no status. */
const SERVICE_REFUSED = "The voice service did not take the connection. Check the key or the sign-in in Voice Pilot's settings, then try again.";

/** What a Talk is told when it failed for a reason that is not the connection's own, and so has no sentence. */
const START_FAILED = "Voice Pilot could not start the voice session. bb's log of the plugin says why.";

export interface SessionsDeps {
  realtime: RealtimePort;
  clock: Clock;
  reads: BbReads;
  /** The settings as they now are. Read once for each Talk. */
  config(): Promise<SessionConfig>;
  /** The bearer for the next session, or a ConnectionError whose sentence says what to do. */
  bearer(config: SessionConfig): Promise<string>;
  /**
   * Carries out what the user said yes to, through the actions port, and says what became of it (P-7). It asks
   * `wanted` before it changes anything in bb: false once the action's time is up or the session is over.
   */
  act(proposal: Proposal, wanted: () => boolean): Promise<ActionOutcome>;
  publish(signal: Signal): void;
  /** bb's own log of the plugin: where a Talk that never became a session says what failed. */
  warn(message: string): void;
  log: LogStore;
  newId(): string;
  /** A ticket for one session's sound connection: random, and good once. */
  newTicket(): string;
}

/** What the sound socket's route does with one connection (the handlers of a plugin's socket route). */
export interface SoundHandlers {
  onOpen(socket: WindowSocket): void;
  onMessage(socket: WindowSocket, data: string | Uint8Array): void;
  onClose(socket: WindowSocket, event: { code: number }): void;
}

/**
 * The session a Talk was starting ended before the Talk was answered: End was tapped, or the plugin stopped.
 * Nothing failed, so nothing is logged as an error; the message is the ending, worded as the card words it.
 */
export class StartEnded extends Error {
  override name = "StartEnded";

  constructor(readonly reason: EndReason) {
    super(endingSentence(reason));
  }
}

/** A promise settled from outside. A rejection that nobody waits for yet is read when its turn comes. */
function deferred(): { promise: Promise<void>; resolve(): void; reject(error: unknown): void } {
  let resolve: () => void = () => undefined;
  let reject: (error: unknown) => void = () => undefined;
  const promise = new Promise<void>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  promise.catch(() => undefined);
  return { promise, resolve, reject };
}

/** The voice service did not get as far as a session. `how` is for bb's own log of the plugin. */
function silent(how: string, sentence = SERVICE_SILENT): ConnectionError {
  return new ConnectionError(sentence, { cause: new Error(how) });
}

/** One session: its core in a runner, its connection to the voice service, its sound, and everything the core asks to be done about them. */
class Session implements Shell {
  readonly id: string;
  /** The session's sound: it takes what the window's socket brings, and the core's holds, resumes and cuts. */
  readonly relay: Relay;
  private readonly runner: Runner;
  private readonly tools: ToolContext;
  /** Good for the first sound connection that brings it, once the Talk was answered. */
  private readonly ticket: string;
  /** Aborted when the session ends: gives up the waits for the sign-in and for the voice service. */
  private readonly starting = new AbortController();
  private service: VoiceSocket | null = null;
  /**
   * The voice service accepted the settings: the Talk became a session. Only then is it shown to the windows and
   * has a log, so a Talk that fails leaves no window showing a session, and no log among the five that are kept.
   */
  private accepted = false;
  /** The limit on what is waited for from the window: its sound connection, then its word on why that closed. */
  private windowLimit: unknown = null;
  /**
   * What the holding window showed, by its own reports, from the thread its Talk named: that one stands as the
   * report before the first numbered one, so a first report that is lost or late leaves no hole. It only ever
   * chooses what is proposed (T-4).
   */
  private screens: ScreenHistory;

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
    this.ticket = deps.newTicket();
    this.screens = shown(noScreen, { seq: 0, threadId: start.threadOnScreen, at: deps.clock.now() });
    // The session's own: a handle given by one tool is read by the next, and means nothing in another session.
    this.tools = {
      reads: deps.reads,
      handles: newHandles(),
      replies: new Map(),
      screen: { selected: (beganAt) => selected(this.screens, beganAt) },
      lastDone: { undo: null },
    };
    this.relay = new Relay({
      clock: deps.clock,
      toService: (frame) => this.microphone(frame),
      muted: () => this.muted,
      connected: () => this.push({ type: "sound.connected" }),
      sound: (sound) => this.push({ type: "sound", ...sound }),
      lost: (code) =>
        this.awaitWindow(WINDOW_WORD_MS, "The window's sound connection closed", `Code ${code}, and the window said nothing of it within ${WINDOW_WORD_MS} ms.`),
      note: (title, text) => this.log({ at: deps.clock.now(), kind: "error", title, text }),
    });
    const state = initial({ sessionId: this.id, holderId: start.holderId, at: deps.clock.now(), style: config.style });
    this.runner = new Runner(state, deps.clock, this);
  }

  /** Whether the session has ended, whichever way. */
  get over(): boolean {
    return this.runner.state.phase.kind === "ended";
  }

  /** The holding window says which thread it now shows, or that it shows none. The time is when the server heard it. */
  screen(seq: number, threadId: string | null): void {
    this.screens = shown(this.screens, { seq, threadId, at: this.deps.clock.now() });
  }

  /** The session as the windows see it; null while it is not one yet. */
  view(): SessionView | null {
    const { sessionId, holderId, phase, startedAt } = this.runner.state;
    return this.accepted ? { sessionId, holderId, phase, startedAt } : null;
  }

  push(happening: Happening): void {
    this.runner.push(happening);
  }

  /** Whether the microphone is muted, as the session has it: by the window's control, or by voice. */
  get muted(): boolean {
    const { phase } = this.runner.state;
    return phase.kind === "live" && phase.muted;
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

  /** A frame of the window's microphone, on its way up. It shows that the window is there (MICROPHONE_ALIVE_MS). */
  private microphone(frame: Record<string, unknown>): void {
    this.send(frame);
    if (this.deps.clock.now() - this.runner.state.lastAliveAt >= MICROPHONE_ALIVE_MS) this.push({ type: "alive" });
  }

  /** A connection was lost, the service's or the window's, and the session ends for it. The log says which it was. */
  lost(which: string, how: string | null): void {
    if (this.over) return;
    this.log({ at: this.deps.clock.now(), kind: "error", title: which, text: how });
    this.push({ type: "sound.lost" });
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
    this.runner.push({ type: "start.failed", message: behind === null ? sentence : `${sentence} Behind it: ${behind}` });
    return known ? error : new Error(sentence);
  }

  /**
   * The bearer for the session. A sign-in that never answers must hold up neither this Talk's ending nor, past
   * BEARER_WAIT_MS, the Talks behind it. Rejects with why the session ended, or with what failed, which is not
   * yet said anywhere.
   */
  bearer(): Promise<string> {
    return this.first(BEARER_WAIT_MS, () => new ConnectionError(SIGN_IN_SILENT), () => this.deps.bearer(this.config));
  }

  /**
   * Opens the session at the voice service, and answers once the service has accepted its settings. Whatever
   * fails on the way fails the Talk (`fail`), so that no session is left behind it; a session that ended
   * meanwhile failed at nothing.
   */
  async open(bearer: string): Promise<{ sessionId: string; ticket: string }> {
    try {
      await this.connect(bearer);
    } catch (error) {
      throw this.over ? this.gone() : this.fail(error);
    }
    return { sessionId: this.id, ticket: this.ticket };
  }

  private async connect(bearer: string): Promise<void> {
    const opened = deferred();
    const settled = deferred();
    const service = this.deps.realtime.open({
      model: this.config.model,
      bearer,
      onOpen: opened.resolve,
      onEvent: (event) => {
        // A reply's sound is the relay's, and megabytes of it: the core is told what was played of it instead.
        if (this.accepted) {
          if (!this.relay.fromService(event)) this.push({ type: "service", event });
          return;
        }
        // Until the service has accepted the settings, only its answer to them is read.
        if (event.type === "error") settled.reject(refusedSession(event, bearer));
        else if (event.type === "session.updated" && !this.over) {
          try {
            this.accept(event);
            settled.resolve();
          } catch (error) {
            settled.reject(error);
          }
        }
      },
      onClose: (code) => {
        if (this.accepted) return this.lost("The voice service closed the session's connection", `Code ${code}.`);
        const how = `Its connection closed with code ${code} before the session had begun.`;
        // Only one of the two is still waited for: the first when the connection never opened.
        opened.reject(silent(how, SERVICE_REFUSED));
        settled.reject(silent(how));
      },
    });
    this.service = service;
    await this.first(SERVICE_WAIT_MS, () => silent(`Its connection had not opened after ${SERVICE_WAIT_MS / 1000} seconds.`), () => opened.promise);
    service.send(sessionUpdate(this.config, standingInstructions(this.config.style), serviceTools(TOOLS)));
    await this.first(SETTINGS_WAIT_MS, () => silent(`It had not accepted the session's settings after ${SETTINGS_WAIT_MS / 1000} seconds.`), () => settled.promise);
  }

  /**
   * The service accepted the settings: the Talk became a session. From here on it has a log, the windows are
   * shown it, and its ticket is good. This is done at the accepting event itself and not when the Talk reads the
   * answer, a moment later: what the service sends behind that event in the same moment is the session's already.
   */
  private accept(answer: ServiceEvent): void {
    this.deps.log.open({ id: this.id, startedAt: this.runner.state.startedAt });
    this.accepted = true;
    // D-1: what the service says it took, in its own words: the written words' language shows that the hint was accepted.
    const language = writtenLanguage(answer) ?? "a language it did not name";
    this.log({ at: this.deps.clock.now(), kind: "session", title: "The voice service took the session", text: `Model ${this.config.model}. Words are written down in ${language}.` });
    this.awaitWindow(SOUND_WAIT_MS, "The window's sound connection did not open", `It had not opened ${SOUND_WAIT_MS / 1000} seconds after the Talk was answered.`);
  }

  /**
   * Waits for `work`, no longer than `ms` and no longer than the session lasts. The first of the outcomes is the
   * one told: what `work` answered, what it failed with, `late()`, or why the session ended.
   */
  private first<T>(ms: number, late: () => Error, work: () => Promise<T>): Promise<T> {
    const { clock } = this.deps;
    const ending = this.starting.signal;
    if (ending.aborted) return Promise.reject(this.gone());
    return new Promise<T>((resolve, reject) => {
      const outcome = (tell: () => void): void => {
        clock.clearTimeout(limit);
        ending.removeEventListener("abort", ended);
        tell();
      };
      const ended = (): void => outcome(() => reject(this.gone()));
      const limit = clock.setTimeout(() => outcome(() => reject(late())), ms);
      ending.addEventListener("abort", ended, { once: true });
      // Started inside a promise, so that work which throws before it returns one is a failure like any other.
      new Promise<T>((started) => started(work())).then(
        (value) => outcome(() => resolve(value)),
        (error: unknown) => outcome(() => reject(error)),
      );
    });
  }

  /** Unless the window is heard from within `ms`, the session ends as a lost connection, and the log says this. */
  private awaitWindow(ms: number, which: string, how: string): void {
    this.heardFromWindow();
    this.windowLimit = this.deps.clock.setTimeout(() => this.lost(which, how), ms);
  }

  private heardFromWindow(): void {
    if (this.windowLimit !== null) this.deps.clock.clearTimeout(this.windowLimit);
    this.windowLimit = null;
  }

  /** Takes the window's sound connection when it brings the session's ticket, for the first time. False for any other. */
  attach(socket: WindowSocket, ticket: string): boolean {
    if (!this.accepted || this.over || ticket !== this.ticket || !this.relay.attach(socket)) return false;
    this.heardFromWindow();
    return true;
  }

  // --- What the core asks for (Shell) ---

  send(event: Record<string, unknown>): void {
    this.service?.send(event);
  }

  close(): void {
    this.starting.abort();
    this.heardFromWindow();
    this.service?.close();
    this.service = null;
    this.relay.close();
  }

  signal(signal: Signal): void {
    if (this.accepted) this.deps.publish(signal);
  }

  /**
   * A session's log begins when the session does. Of a Talk that has not become one, or never does, only what
   * went wrong is said, in bb's own log of the plugin.
   */
  log(entry: LogEntry): void {
    if (this.accepted) this.write(this.id, entry);
    else if (entry.kind === "error") this.report(entry.text === null ? entry.title : `${entry.title}: ${entry.text}`);
  }

  tool(name: string, args: string, about: ToolAbout): Promise<ToolResult> {
    return runTool(name, args, this.tools, about);
  }

  /**
   * Carries the action out through the port. What would put it back is kept for "undo that" (ACT-6), from
   * whichever outcome bb gave last: none after an action that cannot be put back or was not done, and kept also
   * when the answer came too late for the voice to say it. There is none from the moment an action begins:
   * until bb has answered, "that" is the action under way, and never the one before it.
   */
  async act(proposal: Proposal, wanted: () => boolean): Promise<ActionOutcome> {
    this.tools.lastDone.undo = null;
    this.tools.lastDone.noUndo = null;
    const outcome = await this.deps.act(proposal, wanted);
    this.tools.lastDone.undo = outcome.undo;
    // Why an action that was done cannot be put back, when carryOut says so: "undo that" then says that, not "nothing to undo".
    this.tools.lastDone.noUndo = (outcome as { noUndo?: string | null }).noUndo ?? null;
    return outcome;
  }

  async greetingFacts(): Promise<string> {
    return greetingFacts((await this.deps.reads.threads()).rows);
  }

  ended(reason: EndReason, at: number): void {
    if (this.accepted) this.deps.log.close(this.id, at, reason);
    this.onEnded(this);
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
  /** The session the windows are shown, once the voice service has taken it. */
  private current: Session | null = null;
  /** The Talks before the next one: each is taken when the one before it is through. */
  private turn: Promise<unknown> = Promise.resolve();
  /** The plugin has stopped: no Talk is taken any more, and bb has closed its database, so nothing more is written. */
  private stopped = false;

  constructor(private readonly deps: SessionsDeps) {}

  /**
   * Talk. Resolves once the voice service has taken the session, with its id and the ticket for the window's
   * sound connection; rejects with a sentence to show (a ConnectionError), or with StartEnded when the session
   * ended before that.
   */
  start(a: StartInput): Promise<{ sessionId: string; ticket: string }> {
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
   * its turn comes; one waiting for the sign-in or for the voice service stops waiting, and its connection is
   * closed; one that already answered has its session ended. Each ends as "ended by you", unless the window
   * says its start failed (`reason`): then nobody ended it, and a session there already is ends as "the
   * connection was lost". A window or a number that names no Talk does nothing.
   */
  cancel(a: CancelInput): void {
    for (const talk of this.talks) {
      if (talk.holderId !== a.holderId || talk.intent !== a.intent) continue;
      talk.cancelled = true;
      if (a.reason === "failed") talk.session?.lost("The window could not open its sound connection, and gave the session up", null);
      else talk.session?.end();
    }
  }

  /**
   * End, Mute or Unmute from a window, or its word of what happened to it. One for a session that is not live
   * does nothing.
   */
  intent(a: IntentInput): void {
    const session = this.find(a.sessionId);
    if (session === null) return;
    // A lost connection and a page that left the screen are no controls of the user's but what happened to the
    // window: the session ends for that reason, whatever number the controls have reached.
    if (a.action === "lost") session.lost("The window lost its sound connection", null);
    else if (a.action === "away") session.push({ type: "away" });
    else session.push({ type: "intent", seq: a.seq, action: a.action });
  }

  /**
   * The holding window shows it is still there. `live` is false when that session is not live, which tells the
   * window. `muted` says again what a mute by voice told the window once, on a channel that may lose it (M-1).
   * `reason` is why a session that is not live ended, for a window that was not shown its ending: what the kept
   * sessions say of it. A session that ends at this very sign of life has closed its log's row by then.
   */
  alive(sessionId: string): { live: boolean; muted: boolean; reason: EndReason | null } {
    const session = this.find(sessionId);
    session?.push({ type: "alive" });
    if (session !== null && !session.over) return { live: true, muted: session.muted, reason: null };
    return { live: false, muted: false, reason: this.keptReason(sessionId) };
  }

  /**
   * The thread the holding window shows, as it reports it (T-1). A report for a session that is not live does
   * nothing. The server cannot tell the holding window's report from one by anyone who knows the session's id:
   * every window is shown the id, and bb's command line passes the gate like the app. One numbered far ahead
   * would stay the newest for the rest of the session. That is accepted with PS-3, because the screen only
   * proposes (T-4): the read-back names the thread, and nothing is done without the user's yes to it.
   */
  screen(a: { sessionId: string; seq: number; threadId: string | null }): void {
    this.find(a.sessionId)?.screen(a.seq, a.threadId);
  }

  view(): SessionView | null {
    return this.current?.view() ?? null;
  }

  /**
   * One connection to the sound socket's route. It is the session's when it names the session and brings the
   * ticket its Talk was answered with, for the first time; any other is closed at once, and nothing it sends is
   * taken.
   */
  sound(query: URLSearchParams): SoundHandlers {
    const session = this.find(query.get("session") ?? "");
    return {
      onOpen: (socket) => {
        if (session?.attach(socket, query.get("ticket") ?? "") !== true) socket.close(NOT_THE_SESSIONS, "Not this session's sound connection");
      },
      onMessage: (socket, data) => session?.relay.fromWindow(socket, data),
      onClose: (socket, event) => session?.relay.windowClosed(socket, event.code),
    };
  }

  /** The plugin stops: every Talk's session, the live one and the one being taken, ends as "the plugin stopped", and no Talk is taken any more. */
  dispose(): void {
    for (const talk of this.talks) talk.session?.push({ type: "dispose" });
    this.stopped = true;
  }

  private async begin(a: StartInput, talk: Talk): Promise<{ sessionId: string; ticket: string }> {
    this.unlessOff(talk);
    // ST-1: read here, once. Whatever the settings become, this session keeps these.
    const config = await this.deps.config().catch((error: unknown) => {
      // There is no session yet whose log could keep the error, so it goes on as the cause.
      throw new Error("Voice Pilot's settings could not be read.", { cause: error });
    });
    this.unlessOff(talk);
    const session = new Session(this.deps, config, a, this.write, this.report, this.forget);
    talk.session = session;
    let bearer: string;
    try {
      bearer = await session.bearer();
    } catch (error) {
      throw session.over ? session.gone() : session.fail(error);
    }
    if (session.over) throw session.gone();
    // SE-4: the session before this one ends now, and not earlier: a Talk that could not get a connection
    // leaves it alone. Its voice time is over before the new session's begins.
    this.current?.push({ type: "takeover" });
    this.current = session;
    return session.open(bearer);
  }

  /** Throws when the Talk is not to be taken any further: the plugin stopped, or its window gave it up. */
  private unlessOff(talk: Talk): void {
    if (this.stopped) throw new StartEnded("the plugin stopped");
    if (talk.cancelled) throw new StartEnded("ended by you");
  }

  /** The session the windows were shown under that id, while it lasts. No window knows a session's id before that. */
  private find(sessionId: string): Session | null {
    return this.current !== null && this.current.id === sessionId && !this.current.over ? this.current : null;
  }

  /** Why the session log says a session ended; null when it is not kept, gave no reason, or cannot be read. */
  private keptReason(sessionId: string): EndReason | null {
    // Once the plugin has stopped, bb has closed its database.
    if (this.stopped) return null;
    try {
      return this.deps.log.sessions().find((logged) => logged.id === sessionId)?.reason ?? null;
    } catch (error) {
      // The window is still told that the session is not live, which is what it must not miss.
      this.report(`Why a session ended could not be read from the session log: ${messageOf(error)}`);
      return null;
    }
  }

  private readonly forget = (session: Session): void => {
    if (this.current === session) this.current = null;
    for (const talk of this.talks) if (talk.session === session) this.talks.delete(talk);
  };

  private readonly write = (sessionId: string, entry: LogEntry): void => {
    if (!this.stopped) this.deps.log.append(sessionId, entry);
  };

  /** What goes to bb's own log is kept there, so it is scrubbed and cut like a text of the session log. */
  private readonly report = (message: string): void => {
    if (!this.stopped) this.deps.warn(kept(message));
  };
}
