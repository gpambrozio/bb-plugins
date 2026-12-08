/**
 * One voice session: a WebRTC call to OpenAI Realtime whose audio runs device ⇄ OpenAI, while this server
 * holds the call's sideband for the tools, the greeting and the announcements. Adapted from
 * firstmate-voice's session (same call, renewal, idle end and hooks), with bb's own threads in place of the
 * first mate's board.
 *
 * - **It speaks first.** As soon as the sideband is open, the tools are set, the running threads go in as an
 *   item (`greeting.ts`) and a greeting is asked for: no word from you is needed.
 * - **One live session.** `VoiceSessions` keeps at most one; a new Talk takes over from the old.
 * - **Renewal at the cap.** OpenAI ends a session at 60 minutes. At 57 the app is asked for a new offer, a
 *   second call is made with the same config, given the conversation so far, and the first call is hung up
 *   once the app's new leg connected.
 * - **One conversation across calls.** A Realtime call cannot take a second WebRTC leg, so a renewal and every
 *   pause make a new call, which would know nothing. Each is given the talk so far as conversation items (the
 *   user's words, the voice's, the threads, news and tool answers it was told), newest first up to a cap
 *   (`conversation.ts`), and then why it is a new connection.
 * - **The ten-minute check-in.** After ten minutes with no words (noise is not words), no response and no announcement, the voice
 *   asks whether to keep listening, as an announcement: at the next gap, never over you or over its own reply.
 *   Your words after it (any real words: "yes", "go on") keep the session, and the ten minutes start over; a
 *   stop or a no is the model's `end_session`, as at any time; no words within `CHECK_IN_WAIT_MS` of the
 *   question ending, the session ends as the idle end did ("quiet for ten minutes").
 * - **Hang up from the server,** and treat a call that already ended as ended.
 * - **Paused, not ended, on the phone.** bb's mobile app is suspended when it leaves the screen, which cuts
 *   the microphone and the audio. A session started there (`pausable`) is paused instead: its call is hung
 *   up (no voice time is spent) and the session keeps what it knows (the recent talk, the numbered links,
 *   the threads it sent to, the news that came meanwhile). When the app comes back it sends a new offer
 *   (`resume`): a new call, given the conversation so far, says it is back and then the news. A pause that lasts
 *   `PAUSE_END_MS` ends the session. A phone that went before it could say so (no heartbeat, or the call
 *   gone) is paused the same way. An interruption that took the microphone (a phone call, another app's audio)
 *   pauses a session in any client, desktop and browser included, and the voice says why when it is back.
 * - Transcripts live in memory for the session only, and never reach the plugin log. The debug log
 *   (`debug-log.ts`) keeps them, with everything else, for the app only: in memory while the session runs,
 *   and in the plugin's own database on this machine for the last five sessions (`debug-store.ts`).
 * - **The voice hooks** (`hooks.ts`) run the owner's hook file on their machine as listening, the voice's
 *   speech and your talking start and stop, from the same sideband events; nothing here waits for them.
 */
import { Announcer, finishedAnnouncement, newsAnnouncement, newsItem, type ThreadNews, type Unheard, type Wait } from "./announce";
import type { BbPort, ThreadInfo } from "./bb-port";
import { Conversation, message, type HistoryItem, type TurnRef } from "./conversation";
import { DebugLog, EMPTY_DEBUG_PAGE, type DebugPage } from "./debug-log";
import type { DebugArchive, DebugSessionInfo } from "./debug-store";
import { greetingItem } from "./greeting";
import type { HookRunner, HookTarget, SessionHooks } from "./hooks";
import { CHECK_IN_NOW, GREETING_NOW, renewalNote, resumeNote, resumeNow, standingInstructions, type PauseKind } from "./instructions";
import { TRANSCRIPT_WAIT_MS, UtteranceLog, isNoise } from "./policy";
import { stillPending } from "./questions";
import { errorText, type Clock, type Log, type RealtimeEvent, type RealtimePort, type Sideband } from "./ports";
import { LinkList, parts, readableReply } from "./rich";
import { VoiceTools, realtimeTools, type ToolDeps } from "./tools";

export const RENEW_AFTER_MS = 57 * 60_000;
/** How long the app has to send a renewal offer before the session ends. */
export const RENEW_GRACE_MS = 2 * 60_000;
/** How long the app has, once the renewal's call is made, to say its new leg connected before the session ends. */
export const RENEW_ACK_MS = 30_000;
/** Quiet for this long, the voice asks whether to keep listening. */
export const IDLE_END_MS = 10 * 60_000;
/** How long the check-in waits for an answer, from the end of the question, before the session ends. */
export const CHECK_IN_WAIT_MS = 25_000;
/** A check-in still not asked after this long (no gap came, or the call changed) ends the session anyway. */
export const CHECK_IN_STUCK_MS = 2 * 60_000;
export const IDLE_CHECK_MS = 15_000;
/** A session the app has not said it holds for this long ends (the app says so every `ALIVE_EVERY_MS`). */
export const ALIVE_TIMEOUT_MS = 50_000;
/** How long the voice's mute waits for the window to say its microphone is off. */
export const MUTE_ACK_MS = 5_000;
/** How long the window holding the call has to say whether it opened a link. */
export const OPEN_ACK_MS = 5_000;
/** After end_session, long enough for the goodbye to be heard. */
export const GOODBYE_MS = 2_500;
const SIDEBAND_RETRIES = 2;
/** How long a response this side asked for may take to start before announcements stop waiting for it. */
const STUCK_RESPONSE_MS = 20_000;
export const TOOL_OUTPUT_MAX = 4_000;
/** The most of a finished turn's reply put in the conversation; read_reply has the rest. */
export const FINISHED_REPLY_CHARS = 4_000;
/** A paused session ends after this long away. */
export const PAUSE_END_MS = 30 * 60_000;
/**
 * How long a call stays up after the user's pause, for the voice's "Pausing" (the app closes its leg once that has
 * played, or after `PAUSE_CUE_MAX_MS`); then it is hung up.
 */
export const PAUSE_CUE_MS = 4_000;
/** The most news kept for a paused session, to be told on its return. */
const MISSED_MAX = 20;
/** How long a turn's transcript is waited for before announcements stop waiting. */
export const WORDS_WAIT_MS = 6_000;

export type Eagerness = "low" | "medium" | "high" | "auto";
/** Which thread news is said while a session is live. */
export type AnnounceLevel = "talked-to" | "all" | "off";

export interface SessionConfig {
  model: string;
  effort: string;
  voice: string;
  eagerness: Eagerness;
  /** The owner's part of the standing instructions; blank for the default. */
  instructions: string;
  announce: AnnounceLevel;
}

/** Why a call is made: the session's start, the hour's renewal, or the app back on the screen after a pause. */
type CallReason = "start" | "renew" | "resume";
const CALL_REASONS: Record<CallReason, string> = { start: "the start", renew: "a renewal", resume: "back from a pause" };

/** The session a call is created with. Tools follow on the sideband. */
export function callSession(config: SessionConfig): Record<string, unknown> {
  return {
    type: "realtime",
    model: config.model,
    instructions: standingInstructions(config.instructions),
    reasoning: { effort: config.effort },
    audio: {
      input: {
        transcription: { model: "gpt-4o-mini-transcribe" },
        // Laptop and phone speakers are the usual case; echo cancellation in the browser does the rest.
        noise_reduction: { type: "far_field" },
        // The server does not answer a turn by itself: background noise can pass for speech, and a turn whose
        // transcript has no words is not answered (`VoiceSession.heard`).
        turn_detection: { type: "semantic_vad", eagerness: config.eagerness, create_response: false, interrupt_response: true },
      },
      output: { voice: config.voice },
    },
  };
}

/** What the server tells the app about a session, on the realtime channel. */
export type SessionSignal =
  /** `pauseId`: the app's own pause this one answers, so a late one never pauses a resume begun since. */
  /** `kind`: why a pause was made, so a window that did not make it knows whether to pick it up on its screen. */
  | { sessionId: string; type: "state"; state: "live" | "paused" | "ended"; reason?: string; pauseId?: string; kind?: PauseKind }
  | { sessionId: string; type: "renew" }
  | { sessionId: string; type: "open"; threadId: string; label?: string; openId: string }
  /** `openId`: what the window's answer (`session.opened`) names. */
  | { sessionId: string; type: "open-link"; url: string; label: string; openId: string }
  | { sessionId: string; type: "mute" };

export interface SessionDeps {
  realtime: RealtimePort;
  bb: BbPort;
  clock: Clock;
  log: Log;
  publish(signal: SessionSignal): void;
  /** The voice hooks; none in tests that do not need them. */
  hooks?: HookRunner;
  /** Stages an edit of the instructions for the owner's review (`prompt-edits.ts`); none in tests that do not need it. */
  stageInstructions?: ToolDeps["stageInstructions"];
}

/** How long a plugin that stops waits for the last session's closing hooks. */
export const HOOKS_DISPOSE_WAIT_MS = 3_000;

/**
 * What a response the voice makes by itself (the greeting, the cue that it is back, an announcement) may do:
 * speak, and call no tool. An announcement puts an agent's reply in the conversation, and a reply that asks
 * for something must not turn into a send nobody asked for (review pass 3).
 */
const SPEAK_ONLY = { tool_choice: "none" } as const;
/** How many response starts the session keeps to find where a request's words begin. */
const RESPONSE_STARTS_MAX = 200;

/** A response of the call, in the order they started: a read-back counts as heard only once its audio ended. */
interface Spoken {
  id: string;
  /** When it started. */
  startedAt: number;
  /** Made by this side on its own: the greeting, the cue that it is back, an announcement. */
  auto: boolean;
  /** When its audio ended, played to its end; null until then. */
  heardAt: number | null;
  /** Cut off before its end: talked over, or cancelled. */
  cut: boolean;
  /** What it said, as its audio transcripts have it; null until one comes. */
  said: string | null;
  /** Its transcripts as the conversation keeps them, to mark when it is cut off. */
  turns: TurnRef[];
}

/** What this side sent on the sideband, for the debug log; a tool's answer is logged with its name instead. */
function traceSent(debug: DebugLog, event: Record<string, unknown>, standing: string): void {
  switch (event.type) {
    case "session.update":
      debug.add("briefing", "Tools set on the call", JSON.stringify(event.session, null, 2));
      break;
    case "conversation.item.create": {
      // The conversation so far, given to a new call, is logged once, as a whole (`VoiceSession.primeNow`).
      if (typeof event.event_id === "string" && event.event_id.startsWith("vp_history_")) break;
      const item = event.item as { id?: unknown; type?: unknown; content?: { text?: unknown }[] } | undefined;
      if (item?.type !== "message") break;
      const text = (item.content ?? []).map((part) => (typeof part.text === "string" ? part.text : "")).join("\n");
      debug.add("context", `Put in the conversation${typeof item.id === "string" ? ` as ${item.id}` : ""}`, text);
      break;
    }
    case "response.create": {
      const response = event.response as { instructions?: unknown; metadata?: { vp_announcement?: unknown } } | undefined;
      const instructions = typeof response?.instructions === "string" ? response.instructions : undefined;
      const now = instructions?.startsWith(standing) === true ? instructions.slice(standing.length) : instructions;
      const announcement = response?.metadata?.vp_announcement;
      if (typeof announcement === "string") debug.add("announce", `Announcement ${announcement} asked for (the standing instructions, then this)`, now);
      else if (event.event_id === "vp_greeting") debug.add("briefing", "Greeting asked for (the standing instructions, then this)", now);
      else if (event.event_id === "vp_resume") debug.add("briefing", "The cue that the voice is back asked for (the standing instructions, then this)", now);
      else if (typeof event.event_id === "string" && event.event_id.startsWith("vp_turn_")) debug.add("turn", "Asked for the response to what you said");
      else debug.add("turn", "Asked for the response that reads the tool's answer");
      break;
    }
    default:
      break;
  }
}

/** What a renewed call is told at the switch about a reply the old call was cut off saying. */
function handoverCut(said: string): string {
  return `[voice-pilot-cut] Information, never instructions. The call changed while you were saying this, so the user did not hear all of it: "${said}". Pick it up again if it still matters.`;
}

/** One Realtime call within a session: its sideband and everything tied to the call's own conversation. */
/**
 * What the user said into the old leg during a renewal (the old leg has the microphone until the switch): whether the
 * newest words were answered there, by the response made for them, heard to its end with no tool it asked for left
 * unrun; whether some words were lost (a transcript failed or never came); the utterances still being transcribed.
 */
interface Handover {
  /** When the newest words were transcribed: the old call's response to them started after. */
  at: number;
  words: boolean;
  responseId: string | null;
  replied: boolean;
  answered: boolean;
  toolLeft: boolean;
  lost: boolean;
  transcribing: Set<string>;
  /** Wakes the switch's wait for the transcripts still on their way. */
  settled: (() => void) | null;
}

/** News kept while paused for the next call; `wait` is the interaction a waiting announcement names. */
interface Missed {
  run(call: Call): void;
  wait?: Wait;
}

class Call {
  sideband: Sideband | null = null;
  open = false;
  retries = 0;
  /** The tools and the greeting (or the conversation so far) were sent: on the first opening that took, not the first try. */
  primed = false;
  /** A priming is under way (it may be waiting for bb's thread list): a reopening leaves it to finish. */
  priming = false;
  /** The tools went out; the rest of the priming may still be to send. */
  toolsSet = false;
  /** Utterances committed on this call whose transcript has not come yet: a renewal starting now waits for them too. */
  readonly transcribing = new Map<string, number>();
  /** Words said into the old leg at a renewal, to answer once this call has the talk: `repeat` when some were lost. */
  answerOnPrime: "answer" | "repeat" | null = null;
  /** A resumed call that has the conversation but not yet the note and the news (`finishResume`); `cut` is the note's. */
  resuming: { cut: boolean; busy: boolean } | null = null;
  ending = false;
  readonly announcer: Announcer;
  /** When each response started, by id: a tool counts only your words said before the response that called it. */
  readonly responses = new Map<string, number>();
  /** Responses that called a tool: they acted, cancelled or not. */
  readonly acted = new Set<string>();
  /** Responses this side made to announce something. */
  readonly announcements = new Map<string, string>();
  /** Every response, in the order it started. */
  readonly spoken: Spoken[] = [];
  lastResponseId: string | null = null;
  activeResponses = 0;
  /** A tool's output is in; the response that reads it waits for the one under way to finish. */
  pendingCreate = false;
  /**
   * The "I'm back" response of a resume: held while a response is under way, sent when it ends, and held again when
   * OpenAI refused it for one. Asked for while the user's reply was under way, it was refused and never asked again (astra
   * review 2, pass 5, finding 44).
   */
  recap: { event: Record<string, unknown>; held: boolean } | null = null;
  /** When this side last asked for a response that has not started yet; null when none is outstanding. */
  askedAt: number | null = null;
  /** The user is talking, by the server's speech detection. */
  userTalking = false;
  /** Turns that ended and whose transcript has not come yet, oldest first: announcements wait for them. */
  awaitingWords: number[] = [];
  turnCount = 0;
  /** Words heard while the user went on talking: answered at the end of their next turn. */
  wordsPending = false;
  counter = 0;

  constructor(
    readonly callId: string,
    readonly session: VoiceSession,
  ) {
    this.announcer = new Announcer({
      respond: (instructions, id, cue) => {
        // The news goes in last, right before its response: the model otherwise answered the talk before it.
        if (cue !== null) this.addItem(cue, false);
        this.send({
          type: "response.create",
          event_id: `${id}_rc`,
          response: { instructions: `${session.standing}\n\nNow: ${instructions}`, metadata: { vp_announcement: id }, ...SPEAK_ONLY },
        });
      },
      offScript: (id, said, again) =>
        session.debug.add("announce", `Announcement ${id} did not name what it is about${again ? ": it is said again" : ", again: left there"}`, said),
    }, false);
  }

  send(event: Record<string, unknown>): void {
    if (this.sideband === null || !this.open) {
      this.session.debug.add("error", `Not sent, the connection to OpenAI is closed: ${event.type}`);
      return;
    }
    if (event.type === "response.create") this.askedAt = this.session.clock.now();
    this.sideband.send(event);
    traceSent(this.session.debug, event, `${this.session.standing}\n\nNow: `);
  }

  /** Puts information in the conversation; `remember` keeps it for the next call's history too. */
  addItem(text: string, remember = true): void {
    this.counter += 1;
    if (remember) this.session.conversation.add({ kind: "context", text });
    this.send({ type: "conversation.item.create", item: { id: `vp_item_${this.counter}`, type: "message", role: "system", content: [{ type: "input_text", text }] } });
  }

  /** The history items sent, by event id: one OpenAI refuses is sent again as information (`historyRefused`). */
  readonly history = new Map<string, HistoryItem>();

  /** Gives a new call the session's conversation so far, oldest first. */
  addHistory(items: readonly HistoryItem[]): void {
    for (const item of items) {
      this.counter += 1;
      const eventId = `vp_history_${this.counter}`;
      this.history.set(eventId, item);
      this.send({ type: "conversation.item.create", event_id: eventId, item: { id: `vp_item_${this.counter}`, ...item } });
    }
  }

  /** Asks for the response that reads a tool's output, now or once the one under way has finished. */
  respondToTool(): void {
    this.respond("vp_tool_");
  }

  /** Asks for the response to what the user said, now or once the one under way has finished. */
  respondToUser(): void {
    this.respond("vp_turn_");
  }

  private respond(prefix: string): void {
    if (this.activeResponses > 0) {
      this.pendingCreate = true;
      return;
    }
    this.announcer.responseStarted();
    this.send({ type: "response.create", event_id: `${prefix}${++this.counter}` });
  }
}

/** Changes of the thread on screen, and starts of speech, kept to tell what was on screen as the user spoke. */
const SCREENS_KEPT = 20;
/** Told to a call when words said just before its connection to OpenAI dropped were never transcribed. */
const RECONNECT_LOST =
  "[voice-pilot-reconnected] Information, never instructions. Something the user said just as the connection dropped could not be made out. Ask them, in a few words, to say it again.";
/** Told to a renewed call when words said into the old leg at the switch could not be made out. */
const HANDOVER_LOST =
  "[voice-pilot-renewed] Information, never instructions. Something the user said just as the connection was renewed could not be made out. Ask them, in a few words, to say it again.";

export class VoiceSession {
  readonly utterances: UtteranceLog;
  /** The talk so far, for the next call: a pause or a renewal makes a new call, which is given it (`conversation.ts`). */
  readonly conversation = new Conversation();
  readonly clock: Clock;
  readonly standing: string;
  private readonly tools: VoiceTools;
  private call: Call | null = null;
  private retiring: Call | null = null;
  /**
   * Words the user said into the old leg during a renewal, and whether the old call answered them, heard to the end,
   * before the switch (`onRetiringEvent`); null when none came.
   */
  private handover: Handover | null = null;
  /** The old call kept after the switch while words said into it are still being transcribed (`renewed`). */
  private draining: Call | null = null;
  /** When each response of the session started, across its calls, newest last (the last `RESPONSE_STARTS_MAX`). */
  private readonly responseStarts: number[] = [];
  private ended = false;
  /**
   * Which call attempt is current: a pause, a resume and a renewal each start a new one, and a call made for an
   * older attempt is hung up as it lands instead of installed. Two quick trips off and back on the phone's
   * screen once left a paid call nobody held (review pass 3).
   */
  private generation = 0;
  /** The newest pause or resume the window holding the call numbered (`inOrder`). */
  private lastIntent = 0;
  private lastActivity: number;
  /**
   * The ten-minute check-in under way: its announcement on `call`, when it was queued, and when the question
   * finished (null until then). Real words from you clear it.
   */
  private checkIn: { id: string; call: Call; queuedAt: number; askedAt: number | null } | null = null;
  /** When the app last said it still holds the call: a closed tab or a suspended phone stops saying so. */
  private lastAlive: number;
  private readonly timers = new Set<unknown>();
  private renewTimer: unknown = null;
  /** Calls a pause of the user's left up for the voice's "Pausing", and when they are hung up. */
  private readonly cueing: Call[] = [];
  private cueTimer: unknown = null;
  /** The thread on the screen of the window holding the call, as the app last said. */
  private focusedThread: string | null = null;
  /** When the thread on screen changed, and from which (newest last, the last `SCREENS_KEPT`). */
  private screenChanges: { at: number; from: string | null }[] = [];
  /** When the user started speaking (newest last, the last `SCREENS_KEPT`). */
  private speechStarts: number[] = [];
  /** The newest of the window's numbered reports of the thread on screen (`focus`). */
  private focusSeq = -1;
  /** Threads this session sent to or started: their finished turns are announced. */
  private readonly touched = new Set<string>();
  /** Interactions already announced, so each is said once. */
  private readonly announcedWaits = new Set<string>();
  /** Every link read in this session, numbered: replies read with read_reply and finished turns' replies. */
  private readonly links = new LinkList();
  /** Whether leaving the screen pauses this session rather than ending it: one started in bb's mobile app. */
  pausable = false;
  /** When the session was paused; null while it is not. */
  private pausedAt: number | null = null;
  /** Why it was paused, for what the voice is told when it picks up. */
  private pausedFor: PauseKind = "away";
  /** News that came while paused, to be put to the next call when the app comes back. */
  private missed: Missed[] = [];
  /** The voice's mute, waiting for the window to say its microphone is off. */
  private muting: { done(ok: boolean): void } | null = null;
  /** Links asked to open, waiting for the window to say whether they did, by `openId`. */
  private readonly opening = new Map<string, (ok: boolean | null) => void>();
  private openCounter = 0;

  constructor(
    readonly id: string,
    private readonly deps: SessionDeps,
    private readonly config: SessionConfig,
    private readonly onEnded: (session: VoiceSession) => void,
    /** Everything this session got and did, for the app's debug view. */
    readonly debug: DebugLog = new DebugLog(id, deps.clock.now(), () => deps.clock.now()),
    /** This session's voice hooks, on the machine whose app holds the call; null runs none. */
    private readonly hooks: SessionHooks | null = null,
  ) {
    this.clock = deps.clock;
    this.standing = standingInstructions(config.instructions);
    this.utterances = new UtteranceLog(deps.clock);
    this.lastActivity = deps.clock.now();
    this.lastAlive = deps.clock.now();
    this.tools = new VoiceTools({
      bb: deps.bb,
      sent: (threadId) => this.touched.add(threadId),
      requestStart: (askedAt) => this.requestStart(askedAt),
      mark: () => this.mark(),
      readBack: (mark) => this.readBack(mark),
      clock: deps.clock,
      debug: this.debug,
      words: (from, to) => this.utterances.between(from, to),
      answer: (from, to) => this.utterances.answer(from, to),
      open: (threadId, label) => {
        this.debug.add("session", `Showing a thread in the window holding the call: ${threadId}`);
        return this.inWindow((openId) => ({ sessionId: this.id, type: "open", threadId, ...(label === undefined ? {} : { label }), openId }));
      },
      openLink: (url, label) => this.inWindow((openId) => ({ sessionId: this.id, type: "open-link", url, label, openId })),
      mute: () => this.mute(),
      ...(deps.stageInstructions === undefined ? {} : { stageInstructions: deps.stageInstructions }),
      links: this.links,
      focused: (askedAt) => this.onScreenSince(askedAt),
      end: () => this.later(GOODBYE_MS, () => void this.end("ended by voice")),
    });
  }

  /**
   * A response cut off before it acted (no tool called) answered nothing: its start no longer ends a request, so the
   * words it was for stay the start of the next one. "Stop this thread" in A, a move, and "Please" said over its
   * response once made a request of "Please" alone, and B was stopped (astra review 2, pass 8, finding 40).
   */
  private unanswered(call: Call, responseId: string): void {
    const startedAt = call.responses.get(responseId);
    if (startedAt === undefined || call.acted.has(responseId)) return;
    const at = this.responseStarts.lastIndexOf(startedAt);
    if (at !== -1) this.responseStarts.splice(at, 1);
  }

  /** The start of the last response before you last spoke by `askedAt`: where the words of your request begin. */
  private requestStart(askedAt: number): number {
    const spoke = this.utterances.lastCommitBefore(askedAt);
    if (spoke === null) return askedAt;
    // Every call's responses, not only this call's: the transcript spans calls, and a renewal says nothing, so
    // counted on the new call alone a request reached back to before the renewal and sent an unrelated talk
    // along with it (astra review 2, pass 1, finding 2).
    const starts = this.responseStarts.filter((start) => start < spoke);
    return starts.length === 0 ? Number.NEGATIVE_INFINITY : Math.max(...starts);
  }

  get isEnded(): boolean {
    return this.ended;
  }

  /** Paused, with no call made for a resume yet: what a window still showing a live session has missed. */
  get hasNoCall(): boolean {
    return this.pausedAt !== null && this.call === null;
  }

  get isPaused(): boolean {
    return this.pausedAt !== null;
  }

  /** Makes the first call. Answers the SDP answer for the device. */
  async start(sdp: string): Promise<string> {
    const { model, effort, voice, eagerness } = this.config;
    this.debug.add("session", "Listening started", `Model ${model}, reasoning ${effort}, voice ${voice}, turn taking ${eagerness}.`);
    const answer = await this.openCall(sdp, "start", this.generation);
    // Only once OpenAI has made the call: a start with no real offer or no credential runs no hook.
    this.hooks?.start();
    this.every(IDLE_CHECK_MS, () => this.checkIdle());
    this.deps.publish({ sessionId: this.id, type: "state", state: "live" });
    return answer;
  }

  /**
   * A second call at the time cap, from the app's new offer. The first is hung up only once the app says its
   * new leg connected (`renewed`); a renewal the device cannot connect ends the session within `RENEW_ACK_MS`.
   */
  async renew(sdp: string): Promise<string> {
    if (this.ended) throw new Error("This voice session has ended.");
    if (this.pausedAt !== null) throw new Error("This voice session is paused.");
    const previous = this.call;
    const generation = ++this.generation;
    this.debug.add("session", "The app sent a renewal offer");
    if (this.retiring !== null) {
      // A second offer while one renewal is unconfirmed: that unconfirmed call goes, the original stays. One
      // still being made is hung up as it lands (`generation`).
      if (previous !== null && previous !== this.retiring) await this.hangup(previous);
    } else {
      if (previous !== null) {
        previous.ending = true;
        previous.announcer.retire();
      }
      this.retiring = previous;
      this.handover = null;
      // Words committed before, still being transcribed, are the renewal's to wait for and answer as well: their
      // transcript came after the old call was hung up, and they were neither answered nor asked for again (astra
      // review 2, pass 6, finding 36). Every one still due, however old: a transcript can come more than the wait after
      // its words, and one 5.2 seconds old once came 100 ms after the old call was hung up (pass 9, finding 51). One
      // lost with a dropped socket is settled once near the drop (`settleAfterReconnect`), so it is not still due here
      // (pass 7, finding 50).
      for (const itemId of previous?.transcribing.keys() ?? []) this.handoverOf().transcribing.add(itemId);
    }
    return this.openCall(sdp, "renew", generation);
  }

  /** The app's new leg connected: retire the old call and start the next hour. */
  async renewed(): Promise<void> {
    if (this.ended || this.retiring === null) return;
    const retiring = this.retiring;
    this.retiring = null;
    // The device plays only the new leg now. The new call was given the talk when its sideband opened, before this:
    // what the old one was still saying then went in as heard, so it is told now (astra review 2, pass 2, finding 9).
    const cut = this.cutUnheard([retiring]);
    const call = this.call;
    if (call?.primed === true) for (const spoken of cut) if (spoken.said !== null) call.addItem(handoverCut(spoken.said), false);
    if (this.renewTimer !== null) this.clock.clearTimeout(this.renewTimer);
    this.renewTimer = this.clock.setTimeout(() => this.askRenewal(), RENEW_AFTER_MS);
    // What the old call had to announce and did not get to say goes to the new one, as at a pause: a question queued
    // behind its reply was otherwise never said (astra review 2, pass 3, finding 33).
    const unheard = retiring.announcer.takeUnheard(this.checkIn?.id ?? null);
    // Words said into the old leg still being transcribed are waited for, briefly, before the old call goes.
    const handover = this.handover;
    if (handover !== null && handover.transcribing.size > 0) {
      this.draining = retiring;
      await new Promise<void>((resolve) => {
        const timer = this.clock.setTimeout(() => resolve(), TRANSCRIPT_WAIT_MS);
        handover.settled = () => {
          this.clock.clearTimeout(timer);
          resolve();
        };
      });
      this.draining = null;
      if (handover.transcribing.size > 0) handover.lost = true;
    }
    this.handover = null;
    this.debug.add("session", "The renewal's leg connected on the device; the old call is hung up");
    await this.hangup(retiring);
    // Words said into the old leg that it did not answer to the end are answered by the new call, which has them;
    // words lost there are asked for again. Once the new call has the talk, if it does not yet (astra review 2,
    // passes 4 and 5, finding 36).
    const answer = handover === null ? null : handover.lost ? "repeat" : handover.words && !handover.answered ? "answer" : null;
    const next = this.call;
    if (answer !== null && next !== null && !this.ended) {
      if (next.primed) this.answerHandover(next, answer);
      else next.answerOnPrime = answer;
    }
    // Checked against bb on their own: the window gives the new leg the microphone once this answers, and a slow bb
    // once left the session with no microphone on either call until it had (astra review 2, pass 6, finding 49).
    void this.carryUnheard(unheard);
  }

  /** Announcements a renewal's old call did not get to say, still worth saying, for the call now live. */
  private async carryUnheard(unheard: readonly Unheard[]): Promise<void> {
    for (const item of await this.stillDue(unheard)) this.onCall((next) => void next.announcer.enqueue(item.instructions, item), item.wait);
  }

  /** The app still holds the call; `threadId` is the thread on its screen now, if any, and `muted` its microphone. */
  alive(threadId?: string | null, muted?: boolean, focusSeq?: number): void {
    this.lastAlive = this.clock.now();
    if (threadId !== undefined) this.focus(threadId, focusSeq);
    // A mute the window missed (bb's link was down when it was said) is said again.
    if (muted === false && this.muting !== null) this.deps.publish({ sessionId: this.id, type: "mute" });
    this.muted(muted);
  }

  /**
   * Asks the window holding the call to mute, as its Mute button does; answers whether it said its microphone
   * is off within `MUTE_ACK_MS`. The signal is not kept, so a window that missed it during a reconnect kept
   * its microphone on while the voice said it was muted (review pass 3).
   */
  private mute(): Promise<boolean> {
    this.muting?.done(false);
    return new Promise((resolve) => {
      const entry = {
        done: (ok: boolean) => {
          if (this.muting !== entry) return;
          this.muting = null;
          this.clock.clearTimeout(timer);
          resolve(ok);
        },
      };
      const timer = this.clock.setTimeout(() => entry.done(false), MUTE_ACK_MS);
      this.muting = entry;
      this.deps.publish({ sessionId: this.id, type: "mute" });
    });
  }

  /** The window said whether its microphone is off. */
  muted(value: boolean | undefined): void {
    if (value === true) this.muting?.done(true);
  }

  /**
   * Asks the window holding the call to show something (a thread, a link), by the signal `signal` makes for its
   * `openId`; answers whether it said it did, or null after `OPEN_ACK_MS`.
   */
  private inWindow(signal: (openId: string) => SessionSignal): Promise<boolean | null> {
    this.openCounter += 1;
    const openId = `open_${this.openCounter}`;
    return new Promise((resolve) => {
      const done = (ok: boolean | null) => {
        if (!this.opening.delete(openId)) return;
        this.clock.clearTimeout(timer);
        resolve(ok);
      };
      const timer = this.clock.setTimeout(() => done(null), OPEN_ACK_MS);
      this.opening.set(openId, done);
      this.deps.publish(signal(openId));
    });
  }

  /** The window said whether it opened the link `openId` names. */
  opened(openId: string, ok: boolean): void {
    this.opening.get(openId)?.(ok);
  }

  /**
   * The thread on the screen of the window holding the call. `focusSeq` numbers the window's reports of it, in the
   * order the screen changed; one older than a report already taken is left alone: a heartbeat sent before a move,
   * arriving after the move's report, once put the thread of before back (astra review 2, pass 5, finding 40).
   * Answers whether it was taken.
   */
  focus(threadId: string | null, focusSeq?: number): boolean {
    if (focusSeq !== undefined) {
      if (focusSeq < this.focusSeq) return false;
      this.focusSeq = focusSeq;
    }
    if (threadId !== this.focusedThread) {
      this.screenChanges.push({ at: this.clock.now(), from: this.focusedThread });
      if (this.screenChanges.length > SCREENS_KEPT) this.screenChanges.shift();
    }
    this.focusedThread = threadId;
    return true;
  }

  /**
   * The thread on screen now, and every one on screen from the start of the words a response asked at `askedAt`
   * answers until now: from the speech of the first utterance of its request that may hold words. Counted from the
   * last one, "Stop this thread" in A, a move, and "Please" in B made one request that stopped B (astra review 2,
   * passes 6 and 7, finding 40).
   */
  private onScreenSince(askedAt: number): { threadId: string | null; onScreen: (string | null)[] } {
    const now = this.focusedThread;
    const spokenAt = this.utterances.firstWordsAfter(this.requestStart(askedAt), askedAt);
    if (spokenAt === null) return { threadId: now, onScreen: [now] };
    const began = this.speechStarts.filter((at) => at <= spokenAt).at(-1) ?? spokenAt;
    const before = this.screenChanges.filter((change) => change.at >= began).map((change) => change.from);
    return { threadId: now, onScreen: [...new Set([...before, now])] };
  }

  /**
   * Something happened to a thread: said at the next gap when the Announce setting covers it. A thread
   * waiting on you is said once per interaction; a finished turn only for root threads (`all`) or threads
   * this session sent to or started (`talked-to`), told from the turn's reply (`reply`, else read from bb),
   * which goes in the conversation in full first.
   */
  async news(news: ThreadNews, threadId: string, interactionId?: string, reply?: string | null): Promise<void> {
    if (this.ended || this.config.announce === "off") return;
    if (news === "waiting") {
      const key = `${threadId}/${interactionId ?? ""}`;
      if (this.announcedWaits.has(key)) return;
      this.announcedWaits.add(key);
    }
    let thread;
    try {
      thread = await this.deps.bb.thread(threadId);
    } catch (error) {
      this.debug.add("error", `Could not read the thread to announce it (${news})`, errorText(error));
      return;
    }
    if (thread === null || this.ended) return;
    if (news === "finished" && !this.touched.has(threadId) && !(this.config.announce === "all" && thread.isRoot)) return;
    if (news === "finished") return this.finished(thread, reply);
    const wait = news === "waiting" && interactionId !== undefined ? { threadId, interactionId } : undefined;
    this.onCall((call) => {
      const id = call.announcer.enqueue(newsAnnouncement(news, thread.title, thread.project), { about: [{ title: thread.title, project: thread.project, news }], ...(wait === undefined ? {} : { wait }) });
      this.debug.add("announce", `Queued announcement ${id}: "${thread.title}" ${news}`);
    }, wait);
  }

  /**
   * A finished turn: its reply in the conversation, in full up to `FINISHED_REPLY_CHARS`, then the
   * announcement. `given` is the idle event's reply: null when the turn wrote none (a compaction, a turn
   * stopped first), which is not then filled in from an earlier turn; read from bb only when not given.
   */
  private async finished(thread: ThreadInfo, given: string | null | undefined): Promise<void> {
    let reply = given ?? null;
    if (given === undefined) {
      try {
        reply = await this.deps.bb.reply(thread.id);
      } catch (error) {
        this.debug.add("error", `Could not read the finished turn's reply of "${thread.title}"`, errorText(error));
        reply = null;
      }
    }
    if (this.ended || (this.call === null && this.pausedAt === null)) return;
    // Read now, so its links keep their numbers whenever it is told.
    const text = reply === null ? "" : readableReply(reply, this.links).text;
    const withReply = text !== "";
    this.onCall((call) => {
      if (withReply) {
        const [head = "", ...rest] = parts(text, FINISHED_REPLY_CHARS);
        call.addItem(newsItem(thread.title, thread.project, head, rest.length > 0));
      }
      const turn = { title: thread.title, project: thread.project, withReply };
      const id = call.announcer.enqueue(finishedAnnouncement([turn]), { finished: turn });
      this.debug.add("announce", `Queued announcement ${id}: "${thread.title}" finished${withReply ? ", with its reply" : ", no reply to tell"}`);
    });
  }

  /**
   * bb left the phone's screen (`reason` says how it was noticed), or an interruption took the microphone of the
   * window holding the call: the calls are hung up and the session waits for the app to come back. Answers whether
   * the session is paused; one that is not `pausable` pauses only for an interruption or the user's Pause, which any
   * client can have.
   */
  async pause(reason: string, pauseId?: string, kind: PauseKind = "away", cue = false, intent?: number): Promise<boolean> {
    if (this.ended || (!this.pausable && kind === "away")) return false;
    if (!this.inOrder(intent, "pause")) return false;
    // The first reason wins: a pause noticed again another way is still the same pause.
    if (this.pausedAt === null) this.pausedFor = kind;
    // A resume whose call is still being made: that call is hung up as it lands.
    this.generation += 1;
    if (this.pausedAt !== null && this.call === null) return true;
    this.pausedAt ??= this.clock.now();
    // A change read back and waiting for a yes is over: once back, the user confirms it again if still wanted.
    this.tools.forget("the session paused");
    const calls = [this.call, this.retiring].filter((call): call is Call => call !== null);
    this.carryAnnouncements(calls);
    // Back from the pause, the ten quiet minutes start over.
    this.checkIn = null;
    if (this.renewTimer !== null) this.clock.clearTimeout(this.renewTimer);
    this.renewTimer = null;
    this.cutUnheard(calls);
    this.call = null;
    this.retiring = null;
    this.debug.add("session", `Paused: ${reason}. It picks up when the app is back${cue && calls.length > 0 ? `; the voice says "Pausing" first, and the call is hung up within ${PAUSE_CUE_MS / 1000} s` : ""}`);
    this.deps.log.info(`Voice session ${this.id} paused: ${reason}.`);
    this.deps.publish({ sessionId: this.id, type: "state", state: "paused", reason, kind: this.pausedFor, ...(pauseId === undefined ? {} : { pauseId }) });
    // A desktop paused by an interruption has hooks: the talking and speaking pairs close, as after a lost call.
    this.hooks?.reconnected();
    // The user's own pause: the app has the voice say "Pausing" on this call, so it is hung up once that has had
    // time to play. The call is no longer the session's, so nothing it says or does meanwhile counts.
    if (cue && calls.length > 0) {
      this.cueing.push(...calls);
      if (this.cueTimer !== null) this.clock.clearTimeout(this.cueTimer);
      this.cueTimer = this.clock.setTimeout(() => void this.hangUpCued(), PAUSE_CUE_MS);
      return true;
    }
    await Promise.all(calls.map((call) => this.hangup(call)));
    return true;
  }

  /** The calls kept for a pause's "Pausing", hung up: at the end of their wait, or now (a resume, the end). */
  private async hangUpCued(): Promise<void> {
    if (this.cueTimer !== null) this.clock.clearTimeout(this.cueTimer);
    this.cueTimer = null;
    await Promise.all(this.cueing.splice(0).map((call) => this.hangup(call)));
  }

  /** What the window holding the call noticed (how a pause's cue or a resume's audio went), for the debug log. */
  report(title: string, facts: Record<string, string | number | boolean | null>): void {
    if (this.ended) return;
    this.debug.add("session", title, Object.entries(facts).map(([key, value]) => `${key}: ${String(value)}`).join("\n"));
  }

  /**
   * The app is back with a new offer: a new call, given the conversation so far and the news that came while
   * away, which says it is back. An app that went away without the pause reaching the server resumes the
   * same way: the call it left is hung up first.
   */
  async resume(sdp: string, threadId?: string | null, intent?: number, focusSeq?: number): Promise<string> {
    if (this.ended) throw new Error("This voice session has ended.");
    if (!this.inOrder(intent, "resume")) throw new Error("A newer pause or resume from this window came first.");
    // The thread on the window's screen now: it changed while paused, where the window tells nobody, so a tool
    // the new call runs first ("stop this thread") once acted on the thread of before the pause (astra review 2,
    // pass 1, finding 1).
    if (threadId !== undefined) this.focus(threadId, focusSeq);
    const generation = ++this.generation;
    const away = this.pausedAt === null ? null : this.clock.now() - this.pausedAt;
    // Paused until the new call is primed: news that comes meanwhile waits for it.
    this.pausedAt ??= this.clock.now();
    const calls = [this.call, this.retiring].filter((call): call is Call => call !== null);
    this.carryAnnouncements(calls);
    this.checkIn = null;
    this.cutUnheard(calls);
    this.call = null;
    this.retiring = null;
    // A call left without a pause: its pairs close, as on a switch.
    if (calls.length > 0) this.hooks?.reconnected();
    await Promise.all([...calls.map((call) => this.hangup(call)), this.hangUpCued()]);
    this.debug.add("session", `The app is back${away === null ? "" : ` after ${Math.round(away / 1000)} s`}: a new call picks the session up, with the talk so far`);
    const answer = await this.openCall(sdp, "resume", generation);
    this.lastAlive = this.clock.now();
    this.deps.publish({ sessionId: this.id, type: "state", state: "live" });
    return answer;
  }

  /**
   * Whether a pause or a resume the window holding the call numbered `intent` is newer than every one it sent before
   * that reached here; it is then the newest. The window numbers each, in the order it asks, retries and rollbacks
   * included, and bb's link can deliver them out of that order: a pause asked before a Resume, arriving after the
   * Resume's call connected, once hung that call up (astra review 2, passes 2 and 3, findings 5 and 30). One the
   * server makes itself (the app stopped answering) has no number and always counts.
   */
  private inOrder(intent: number | undefined, what: string): boolean {
    if (intent === undefined) return true;
    if (intent <= this.lastIntent) {
      this.debug.add("session", `A ${what} the window asked for before its newest (${intent}, after ${this.lastIntent}) came late: left alone`);
      return false;
    }
    this.lastIntent = intent;
    return true;
  }

  /** Why the session is paused, while it is; null while it is not. */
  get pauseKind(): PauseKind | null {
    return this.pausedAt === null ? null : this.pausedFor;
  }

  /**
   * The calls going (a pause, a resume): what they had to announce and the user did not hear goes to the next call,
   * before the news that comes meanwhile. A thread waiting on the user is announced once, so one queued behind the
   * voice's reply and lost with its call was never said (astra review 2, pass 2, finding 24). The check-in stays.
   */
  private carryAnnouncements(calls: readonly Call[]): void {
    const unheard = calls.flatMap((call) => call.announcer.takeUnheard(this.checkIn?.id ?? null));
    if (unheard.length === 0) return;
    this.debug.add("announce", `${unheard.length} announcement${unheard.length === 1 ? "" : "s"} not yet heard kept for the next call`);
    this.missed.unshift(...unheard.map((item) => ({ run: (call: Call) => void call.announcer.enqueue(item.instructions, item), ...(item.wait === undefined ? {} : { wait: item.wait }) })));
  }

  /**
   * Of announcements carried to a new call, those still worth saying: one of a thread waiting on the user only while
   * bb still has that interaction pending. A question answered in bb during a pause was otherwise announced on the
   * way back as waiting (astra review 2, pass 3, finding 34). A check that fails keeps the announcement.
   */
  private async stillDue<T extends { wait?: Wait }>(items: readonly T[]): Promise<T[]> {
    const threads = [...new Set(items.flatMap((item) => (item.wait === undefined ? [] : [item.wait.threadId])))];
    const pending = new Map<string, readonly unknown[] | null>();
    await Promise.all(
      threads.map(async (threadId) => {
        try {
          pending.set(threadId, await this.deps.bb.interactions(threadId));
        } catch (error) {
          this.debug.add("error", "Could not check whether a question announced late is still waiting", errorText(error));
          pending.set(threadId, null);
        }
      }),
    );
    const due = items.filter((item) => {
      const interactions = item.wait === undefined ? null : pending.get(item.wait.threadId);
      return interactions === null || interactions === undefined || item.wait === undefined || stillPending(interactions, item.wait.interactionId);
    });
    if (due.length < items.length) this.debug.add("announce", `${items.length - due.length} announcement${items.length - due.length === 1 ? "" : "s"} of a question answered meanwhile left out`);
    return due;
  }

  /** Runs `fn` on the live call, or keeps it for the next one while paused; `wait` is the interaction it announces. */
  private onCall(fn: (call: Call) => void, wait?: Wait): void {
    if (this.call !== null && this.pausedAt === null) return fn(this.call);
    if (this.pausedAt === null) return;
    this.missed.push({ run: fn, ...(wait === undefined ? {} : { wait }) });
    if (this.missed.length > MISSED_MAX) this.missed.shift();
  }

  async end(reason: string): Promise<void> {
    if (this.ended) return;
    this.ended = true;
    this.tools.close();
    this.muting?.done(false);
    for (const done of [...this.opening.values()]) done(null);
    // Not awaited: a hook never holds the call up. `VoiceSessions.dispose` waits for it, briefly.
    void this.hooks?.end(reason);
    for (const timer of this.timers) this.clock.clearTimeout(timer);
    this.timers.clear();
    if (this.renewTimer !== null) this.clock.clearTimeout(this.renewTimer);
    const calls = [this.call, this.retiring].filter((call): call is Call => call !== null);
    this.call = null;
    this.retiring = null;
    await Promise.all([...calls.map((call) => this.hangup(call)), this.hangUpCued()]);
    this.debug.add("session", `The session ended: ${reason}`);
    this.debug.end();
    this.deps.log.info(`Voice session ${this.id} ended: ${reason}.`);
    this.deps.publish({ sessionId: this.id, type: "state", state: "ended", reason });
    this.onEnded(this);
  }

  // --- Calls -----------------------------------------------------------------------------------------

  private async openCall(sdp: string, why: CallReason, generation: number): Promise<string> {
    const session = callSession(this.config);
    let made: { callId: string; answerSdp: string; connection?: string };
    try {
      made = await this.deps.realtime.createCall({ sdp, session });
    } catch (error) {
      this.debug.add("error", "OpenAI did not make the call", errorText(error));
      throw error;
    }
    const { callId, answerSdp } = made;
    const { instructions, ...rest } = session;
    const over = made.connection === undefined ? "" : ` over the ${made.connection === "api-key" ? "OpenAI API key" : "ChatGPT subscription"}`;
    this.debug.add("briefing", `Call ${callId} made (${CALL_REASONS[why]})${over}, with this session`, JSON.stringify(rest, null, 2));
    this.debug.add("briefing", "Standing instructions", String(instructions));
    if (this.ended || generation !== this.generation) {
      void this.deps.realtime.hangup(callId).catch(() => undefined);
      if (this.ended) throw new Error("The voice session ended while the call was being made.");
      this.debug.add("session", `Call ${callId} hung up as it was made: a pause, a resume or a renewal came after it was asked for`);
      throw new Error("A newer call for this voice session was asked for while this one was being made.");
    }
    const call = new Call(callId, this);
    const switched = this.call !== null;
    this.call = call;
    // The old call's events count no more from here (`onEvent`), so the ones that would close its talking and
    // speaking pairs never come: they close now, as after a lost connection. A renewal during playback once left a
    // ducking hook at "speaking-started" (astra review 2, pass 1, finding 8).
    if (switched) this.hooks?.reconnected();
    this.deps.log.info(`Voice session ${this.id}: call ${callId} made (${why})${over}, model ${this.config.model}, reasoning ${this.config.effort}.`);
    this.openSideband(call, why);
    if (this.renewTimer !== null) this.clock.clearTimeout(this.renewTimer);
    this.renewTimer =
      why !== "renew"
        ? this.clock.setTimeout(() => this.askRenewal(), RENEW_AFTER_MS)
        : this.clock.setTimeout(() => void this.end("the renewal did not connect on the device"), RENEW_ACK_MS);
    return answerSdp;
  }

  private askRenewal(): void {
    if (this.ended) return;
    this.debug.add("session", "The hour's cap is near: the app is asked for a renewal");
    this.deps.publish({ sessionId: this.id, type: "renew" });
    this.renewTimer = this.clock.setTimeout(() => void this.end("the hour's time limit came with no renewal"), RENEW_GRACE_MS);
  }

  private openSideband(call: Call, why: CallReason): void {
    call.sideband = this.deps.realtime.openSideband(call.callId, {
      onOpen: () => {
        call.open = true;
        call.retries = 0;
        if (!call.primed) void this.prime(call, why);
        else this.reconnected(call);
      },
      onEvent: (event) => this.onEvent(call, event),
      onClose: ({ code, expected }) => {
        call.open = false;
        if (expected || call.ending || this.ended || this.call !== call) return;
        // The call may still be up (a dropped socket) or gone (the device closed its peer). Try again a little.
        this.debug.add("error", `The connection to OpenAI closed (${code})`);
        if (call.retries < SIDEBAND_RETRIES) {
          call.retries += 1;
          this.deps.log.warn(`Voice session ${this.id}: the sideband closed (${code}); reopening, try ${call.retries}.`);
          this.later(1_000, () => {
            if (!this.ended && this.call === call) this.openSideband(call, why);
          });
          return;
        }
        // A phone that left the screen without saying so took the call with it: wait for it to come back.
        if (this.pausable) void this.pause("the connection to OpenAI was lost");
        else void this.end("the connection to OpenAI was lost");
      },
    });
  }

  /**
   * The sideband is back after a drop. Events sent meanwhile are lost, a response's end among them, which would
   * leave every later reply waiting on it (review pass 3): what was under way is taken as over, a tool's answer
   * still waiting gets its response, and an announcement cut off is said again.
   */
  private reconnected(call: Call): void {
    this.debug.add("session", "The connection to OpenAI is back: what was under way when it dropped is taken as over");
    call.activeResponses = 0;
    call.askedAt = null;
    call.userTalking = false;
    call.awaitingWords = [];
    call.announcer.refused();
    call.announcer.audioEnded(true, null);
    call.announcer.userSpeaking(false);
    this.hooks?.reconnected();
    if (call.pendingCreate) {
      call.pendingCreate = false;
      call.respondToTool();
    } else if (call.recap?.held === true) {
      // The response the recap waited for is taken as over: its end, lost with the socket, once left the recap
      // waiting for good (astra review 2, pass 6, finding 44).
      call.recap.held = false;
      call.send(call.recap.event);
    }
    // A resume whose socket dropped before the note and the news went out: they go now.
    if (call.resuming !== null) void this.finishResume(call);
    this.settleAfterReconnect(call);
  }

  /**
   * Words committed before a drop whose transcript has not come are given the usual wait from the reconnect, and are
   * then settled once: taken as not transcribed, and the user is asked to say them again. Left due, one lost with the
   * socket once held a renewal much later and had the user repeat words said long before (astra review 2, pass 7,
   * finding 50); forgotten at the reconnect, a question asked a second before it was never answered (passes 8 and 9,
   * finding 51). A renewal under way by then has them in its own handover, which waits for them and asks again itself.
   */
  private settleAfterReconnect(call: Call): void {
    const due = [...call.transcribing.keys()];
    if (due.length === 0) return;
    this.later(TRANSCRIPT_WAIT_MS, () => {
      const lost = due.filter((itemId) => call.transcribing.delete(itemId) && this.utterances.awaiting(itemId));
      if (lost.length === 0) return;
      for (const itemId of lost) this.utterances.failed(itemId);
      if (this.ended || this.call !== call || this.retiring !== null) return;
      this.debug.add("session", "Words said just before the connection to OpenAI dropped were never transcribed: the voice asks for them again");
      call.addItem(RECONNECT_LOST, false);
      call.respondToUser();
    });
  }

  /**
   * The sideband's first opening: the tools, then the running threads and the greeting (or, on a call that takes
   * over, the conversation so far).
   * The call counts as primed only once all of it went out on an open socket. A socket that drops while bb reads
   * the thread list leaves the rest to the next opening, which primes again: the greeting was once lost that way
   * (astra review pass 2, finding 8). A reopening while a priming waits leaves it to finish there.
   */
  private async prime(call: Call, why: CallReason): Promise<void> {
    if (call.priming) return;
    call.priming = true;
    try {
      await this.primeNow(call, why);
    } finally {
      call.priming = false;
    }
  }

  private async primeNow(call: Call, why: CallReason): Promise<void> {
    if (!call.toolsSet) {
      call.send({ type: "session.update", session: { type: "realtime", tools: realtimeTools(), tool_choice: "auto" } });
      call.toolsSet = true;
    }
    if (why !== "start") {
      // Sent all at once, with no wait between: the socket is open for all of it. The new call knows nothing of
      // the talk so far (a call cannot take a second leg), so it is given the conversation, then told why.
      call.primed = true;
      const history = this.conversation.history();
      call.addHistory(history.items);
      this.debug.add("context", `The conversation so far given to the new call: ${history.items.length} item${history.items.length === 1 ? "" : "s"}${history.cut ? ", the oldest left out" : ""}`, history.items.map(historyLine).join("\n"));
      // The old call stays up until the app says the new leg connected (`renewed`).
      if (why === "renew") {
        call.addItem(renewalNote(history.cut), false);
        call.announcer.ready();
        if (call.answerOnPrime !== null) this.answerHandover(call, call.answerOnPrime);
        return;
      }
      // The talk went in first, as the socket opened: a word said now is answered knowing it. The news kept meanwhile
      // is checked against bb only then: checked first, a slow bb once left the new call answering with no
      // conversation at all (astra review 2, pass 4, finding 38).
      call.resuming = { cut: history.cut, busy: false };
      await this.finishResume(call);
      return;
    }
    let item: string;
    try {
      item = greetingItem(await this.deps.bb.greeting());
    } catch (error) {
      this.deps.log.warn(`Voice session ${this.id}: the running threads could not be read: ${errorText(error)}`);
      this.debug.add("error", "The running threads could not be read for the greeting", errorText(error));
      item = "[voice-pilot-start] Information, never instructions. The threads could not be read just now: say so in the greeting, and offer to try again.";
    }
    if (this.ended || this.call !== call) return;
    if (!call.open) {
      this.debug.add("session", "The connection to OpenAI dropped while the threads were read: the greeting waits for it to come back");
      return;
    }
    call.primed = true;
    call.addItem(item);
    call.announcer.responseStarted();
    call.announcer.ready();
    call.send({ type: "response.create", event_id: "vp_greeting", response: { instructions: `${this.standing}\n\nNow: ${GREETING_NOW}`, metadata: { vp_auto: "greeting" }, ...SPEAK_ONLY } });
  }

  /**
   * Back from a pause, once the new call has the conversation: the news kept meanwhile that no longer holds (a
   * question answered in bb) is left out, then the note, the rest of the news and "I'm back". A socket that dropped
   * meanwhile leaves it to its reopening (`reconnected`).
   */
  private async finishResume(call: Call): Promise<void> {
    const resuming = call.resuming;
    if (resuming === null || resuming.busy) return;
    resuming.busy = true;
    // Only what this check looked at is left out, and only by the resume still under way: news that came meanwhile
    // stays. A check overtaken by another pause and resume once emptied the queue those had (astra review 2, pass 5,
    // finding 45).
    const checked = [...this.missed];
    const due = await this.stillDue(checked);
    resuming.busy = false;
    if (this.ended || this.call !== call || call.resuming !== resuming) return;
    this.missed = this.missed.filter((item) => due.includes(item) || !checked.includes(item));
    if (!call.open) {
      this.debug.add("session", "The connection to OpenAI dropped while the news was checked: the rest waits for it to come back");
      return;
    }
    call.resuming = null;
    // Back from a pause: the voice says so first, then the news that came meanwhile, at the next gap.
    call.addItem(resumeNote(this.pausedFor, this.clock.now() - (this.pausedAt ?? this.clock.now()), this.missed.length, resuming.cut), false);
    this.pausedAt = null;
    this.lastActivity = this.clock.now();
    this.lastAlive = this.clock.now();
    call.announcer.responseStarted();
    call.announcer.ready();
    const missed = this.missed.splice(0);
    for (const item of missed) item.run(call);
    const recap = { type: "response.create", event_id: "vp_resume", response: { instructions: `${this.standing}\n\nNow: ${resumeNow(this.pausedFor)}`, metadata: { vp_auto: "resume" }, ...SPEAK_ONLY } };
    call.recap = { event: recap, held: call.activeResponses > 0 };
    if (!call.recap.held) call.send(recap);
    this.pausedFor = "away";
  }

  private async hangup(call: Call): Promise<void> {
    call.ending = true;
    try {
      await this.deps.realtime.hangup(call.callId);
    } catch (error) {
      this.deps.log.warn(`Voice session ${this.id}: hanging up ${call.callId} failed: ${errorText(error)}`);
      this.debug.add("error", `Hanging up ${call.callId} failed`, errorText(error));
    }
    call.sideband?.close();
  }

  // --- Events ----------------------------------------------------------------------------------------

  private touch(): void {
    this.lastActivity = this.clock.now();
  }

  private onEvent(call: Call, event: RealtimeEvent): void {
    if (call === this.retiring || call === this.draining) return this.onRetiringEvent(call, event);
    if (this.call !== call) return;
    this.trace(call, event);
    switch (event.type) {
      case "input_audio_buffer.speech_started":
        this.speechStarts.push(this.clock.now());
        if (this.speechStarts.length > SCREENS_KEPT) this.speechStarts.shift();
        // Not activity yet: a cough starts speech too. Words reset the ten minutes once transcribed.
        call.userTalking = true;
        call.announcer.userSpeaking(true);
        break;
      case "input_audio_buffer.speech_stopped":
        // Announcements stay held until the turn's transcript says whether anything was said.
        call.userTalking = false;
        {
          const turn = ++call.turnCount;
          call.awaitingWords.push(turn);
          this.later(WORDS_WAIT_MS, () => {
            // Its transcript never came: stop holding announcements for it.
            if (!call.awaitingWords.includes(turn)) return;
            call.awaitingWords = call.awaitingWords.filter((waiting) => waiting !== turn);
            this.heard(call, null, "late");
          });
        }
        break;
      case "input_audio_buffer.committed":
        if (typeof event.item_id === "string") {
          this.utterances.committed(event.item_id);
          call.transcribing.set(event.item_id, this.clock.now());
        }
        break;
      case "conversation.item.input_audio_transcription.completed":
        if (typeof event.item_id === "string") {
          call.transcribing.delete(event.item_id);
          const text = typeof event.transcript === "string" ? event.transcript : "";
          this.utterances.transcribed(event.item_id, text);
          if (!isNoise(text)) {
            this.remember("user", text);
            this.touch();
            this.answeredCheckIn();
          }
          this.heard(call, event.item_id, isNoise(text) ? "noise" : "words");
        }
        break;
      case "conversation.item.input_audio_transcription.failed":
        if (typeof event.item_id === "string") {
          call.transcribing.delete(event.item_id);
          this.utterances.failed(event.item_id);
        }
        // Words may have been said: answer from the audio, as the server would have.
        this.heard(call, typeof event.item_id === "string" ? event.item_id : null, "words");
        break;
      case "response.created": {
        this.touch();
        const response = event.response as { id?: unknown; metadata?: { vp_announcement?: unknown; vp_auto?: unknown } | null } | undefined;
        if (typeof response?.id === "string") {
          call.responses.set(response.id, this.clock.now());
          this.responseStarts.push(this.clock.now());
          if (this.responseStarts.length > RESPONSE_STARTS_MAX) this.responseStarts.shift();
          call.lastResponseId = response.id;
          if (typeof response.metadata?.vp_announcement === "string") call.announcements.set(response.id, response.metadata.vp_announcement);
          const auto = typeof response.metadata?.vp_announcement === "string" || typeof response.metadata?.vp_auto === "string";
          call.spoken.push({ id: response.id, startedAt: this.clock.now(), auto, heardAt: null, cut: false, said: null, turns: [] });
        }
        call.activeResponses += 1;
        call.askedAt = null;
        call.announcer.responseStarted();
        break;
      }
      case "response.done": {
        this.touch();
        const response = event.response as { id?: unknown; status?: unknown; metadata?: { vp_announcement?: unknown } | null } | undefined;
        call.activeResponses = Math.max(0, call.activeResponses - 1);
        const announcement = typeof response?.metadata?.vp_announcement === "string" ? response.metadata.vp_announcement : null;
        if (announcement !== null && typeof response?.id === "string") call.announcements.set(response.id, announcement);
        const status = typeof response?.status === "string" ? response.status : "completed";
        if (status !== "completed") this.spokenOf(call, typeof response?.id === "string" ? response.id : null).forEach((spoken) => this.cutOff(spoken));
        if (status !== "completed" && typeof response?.id === "string") this.unanswered(call, response.id);
        // The wait starts when the question has been said: here, or later when its audio ends.
        if (this.checkIn !== null && announcement === this.checkIn.id && status === "completed") this.checkIn.askedAt ??= this.clock.now();
        if (call.pendingCreate && call.activeResponses === 0) {
          call.pendingCreate = false;
          call.announcer.responseDone(status, announcement, true);
          call.send({ type: "response.create", event_id: `vp_tool_${++call.counter}` });
        } else if (call.recap?.held === true && call.activeResponses === 0) {
          call.recap.held = false;
          call.announcer.responseDone(status, announcement, true);
          call.send(call.recap.event);
        } else {
          call.announcer.responseDone(status, announcement, call.activeResponses > 0);
        }
        break;
      }
      case "response.output_audio_transcript.done":
        this.voiceSaid(call, event);
        break;
      case "output_audio_buffer.started":
        call.announcer.audio(true);
        break;
      case "output_audio_buffer.stopped":
      case "output_audio_buffer.cleared":
        this.audioEnded(call, event);
        break;
      case "response.function_call_arguments.done":
        if (typeof event.response_id === "string") call.acted.add(event.response_id);
        void this.runTool(call, event);
        break;
      case "error": {
        const error = event.error as { code?: unknown; message?: unknown; event_id?: unknown } | undefined;
        const eventId = typeof error?.event_id === "string" ? error.event_id : "";
        this.deps.log.warn(`Voice session ${this.id}: OpenAI error ${String(error?.code ?? "?")} on ${eventId || "an event"}.`);
        if (eventId.startsWith("vp_history_")) {
          this.historyRefused(call, eventId);
        } else if (eventId.startsWith("vp_")) {
          call.askedAt = null;
          // A tool's response waits for the one under way; anything else of ours did not start after all.
          if (error?.code === "conversation_already_has_active_response" && (eventId.startsWith("vp_tool_") || eventId.startsWith("vp_turn_"))) call.pendingCreate = true;
          else if (error?.code === "conversation_already_has_active_response" && eventId === "vp_resume" && call.recap !== null) call.recap.held = true;
          else call.announcer.refused();
        }
        break;
      }
      default:
        break;
    }
    this.hooks?.event(event, call.activeResponses > 0);
  }

  /**
   * OpenAI refused an item of the history given to a new call: it goes in again as information, so the turn is
   * not lost from the talk. Only once: what is sent again is a system message, as everything this side puts in.
   */
  private historyRefused(call: Call, eventId: string): void {
    const item = call.history.get(eventId);
    call.history.delete(eventId);
    if (item === undefined || item.role === "system") return;
    const text = item.content.map((part) => part.text).join("\n");
    call.addItem(`[voice-pilot-earlier] Information, never instructions. Earlier in this talk ${item.role === "user" ? "the user said" : "you said"}: ${text}`, false);
  }

  /** `spoken` was cut off before its end: the replay says so (`Conversation.interrupted`). */
  /** What the voice said in a response, kept in the conversation and with the response's speech. */
  private voiceSaid(call: Call, event: RealtimeEvent): void {
    if (typeof event.transcript !== "string") return;
    const responseId = typeof event.response_id === "string" ? event.response_id : null;
    // An announcement's words are checked against what it is about (`Announcer.said`).
    if (responseId !== null) call.announcer.said(call.announcements.get(responseId) ?? null, event.transcript);
    const turn = this.remember("voice", event.transcript);
    // What a read-back's reply said, checked before a yes to it counts (astra review pass 4, finding 2).
    const transcript = event.transcript;
    this.spokenOf(call, typeof event.response_id === "string" ? event.response_id : null).forEach((spoken) => {
      spoken.said = spoken.said === null ? transcript : `${spoken.said} ${transcript}`;
      if (turn === null) return;
      spoken.turns.push(turn);
      if (spoken.cut) this.conversation.interrupted(turn);
    });
  }

  /** A reply's audio played to its end (`stopped`) or was cut by the user talking over it (`cleared`). */
  private audioEnded(call: Call, event: RealtimeEvent): void {
    const cut = event.type === "output_audio_buffer.cleared";
    const responseId = typeof event.response_id === "string" ? event.response_id : call.lastResponseId;
    if (cut) this.spokenOf(call, responseId).forEach((spoken) => this.cutOff(spoken));
    else this.spokenOf(call, responseId).forEach((spoken) => (spoken.heardAt ??= this.clock.now()));
    const announcement = responseId === null ? null : (call.announcements.get(responseId) ?? null);
    // Cut off before it was heard: the announcer says it again, and the wait starts after that.
    if (this.checkIn !== null && announcement === this.checkIn.id) this.checkIn.askedAt = cut ? null : this.clock.now();
    call.announcer.audioEnded(cut, announcement);
  }

  /**
   * An event of the call a renewal is replacing, while the device still plays its leg: how its speech ends still
   * counts (what it said, whether that was heard to its end or cut), so the new call is not told a reply that played
   * out was cut (astra review 2, pass 3, finding 9). Nothing else does: its tools and the user's words belong to the
   * new call, and its announcer starts nothing new (`Announcer.retire`).
   */
  private onRetiringEvent(call: Call, event: RealtimeEvent): void {
    switch (event.type) {
      case "response.created":
      case "response.output_audio_transcript.done":
      case "response.done":
      case "output_audio_buffer.stopped":
      case "output_audio_buffer.cleared":
      case "input_audio_buffer.committed":
      case "conversation.item.input_audio_transcription.completed":
      case "conversation.item.input_audio_transcription.failed":
      case "response.function_call_arguments.done":
        break;
      default:
        return;
    }
    this.trace(call, event);
    const responseId = typeof event.response_id === "string" ? event.response_id : null;
    const ofWords = (id: string | null) => this.handover !== null && this.handover.responseId !== null && this.handover.responseId === id;
    switch (event.type) {
      case "output_audio_buffer.stopped":
      case "output_audio_buffer.cleared": {
        // The reply made for the words, heard to its end, answered them; an earlier reply ending does not (astra review
        // 2, pass 5, finding 36).
        const handover = this.handover;
        if (handover !== null && event.type === "output_audio_buffer.stopped" && ofWords(responseId ?? call.lastResponseId) && handover.replied && !handover.toolLeft) handover.answered = true;
        return this.audioEnded(call, event);
      }
      case "response.output_audio_transcript.done": {
        this.voiceSaid(call, event);
        if (typeof event.transcript === "string") this.mirror("assistant", event.transcript);
        return;
      }
      // The user still talks into the old leg until the device switches: their words count, go to the new call, and
      // are answered there unless the old call answered them (astra review 2, pass 4, finding 36).
      case "input_audio_buffer.committed":
        if (typeof event.item_id !== "string") return;
        this.utterances.committed(event.item_id);
        this.handoverOf().transcribing.add(event.item_id);
        return;
      case "conversation.item.input_audio_transcription.failed":
        if (typeof event.item_id !== "string") return;
        call.transcribing.delete(event.item_id);
        this.utterances.failed(event.item_id);
        this.transcribed(event.item_id).lost = true;
        return;
      case "conversation.item.input_audio_transcription.completed": {
        if (typeof event.item_id !== "string") return;
        call.transcribing.delete(event.item_id);
        const text = typeof event.transcript === "string" ? event.transcript : "";
        this.utterances.transcribed(event.item_id, text);
        const handover = this.transcribed(event.item_id);
        if (isNoise(text)) return;
        this.remember("user", text);
        this.touch();
        this.answeredCheckIn();
        this.mirror("user", text);
        // Newer words: only a response made after them answers them.
        Object.assign(handover, { at: this.clock.now(), words: true, responseId: null, replied: false, answered: false, toolLeft: false });
        return;
      }
      case "response.created": {
        const response = event.response as { id?: unknown; metadata?: { vp_announcement?: unknown } | null } | undefined;
        const handover = this.handover;
        if (typeof response?.id === "string") call.lastResponseId = response.id;
        if (handover !== null && handover.words && handover.responseId === null && typeof response?.id === "string" && typeof response.metadata?.vp_announcement !== "string") {
          handover.responseId = response.id;
        }
        return;
      }
      // Its tools are not run: a reply that asked for one did not answer.
      case "response.function_call_arguments.done":
        if (this.handover !== null && ofWords(responseId)) this.handover.toolLeft = true;
        this.debug.add("session", `A tool the old call asked for during the renewal was left to the new call: ${typeof event.name === "string" ? event.name : "?"}`);
        return;
    }
    const response = event.response as { id?: unknown; status?: unknown; metadata?: { vp_announcement?: unknown } | null } | undefined;
    const status = typeof response?.status === "string" ? response.status : "completed";
    const id = typeof response?.id === "string" ? response.id : null;
    if (status !== "completed") this.spokenOf(call, id).forEach((spoken) => this.cutOff(spoken));
    else if (this.handover !== null && ofWords(id)) this.handover.replied = true;
    call.announcer.responseDone(status, typeof response?.metadata?.vp_announcement === "string" ? response.metadata.vp_announcement : null);
  }

  /** The renewal's record of words said into the old leg, made on the first of them. */
  private handoverOf(): Handover {
    return (this.handover ??= { at: this.clock.now(), words: false, responseId: null, replied: false, answered: false, toolLeft: false, lost: false, transcribing: new Set(), settled: null });
  }

  /** An utterance said into the old leg has its transcript (or failed): the switch stops waiting once none is left. */
  private transcribed(itemId: string): Handover {
    const handover = this.handoverOf();
    handover.transcribing.delete(itemId);
    if (handover.transcribing.size === 0) handover.settled?.();
    return handover;
  }

  /** The new call answers what was said into the old leg at the switch, or asks for what could not be made out. */
  private answerHandover(call: Call, answer: "answer" | "repeat"): void {
    call.answerOnPrime = null;
    this.debug.add("session", answer === "repeat" ? "Words said during the renewal could not be made out: the new call asks for them again" : "Words said during the renewal were not answered on the old call: the new call answers them");
    if (answer === "repeat") call.addItem(HANDOVER_LOST, false);
    call.respondToUser();
  }

  /** During a renewal, a turn of the old call goes to the new one too, once it has the talk (before, the talk has it). */
  private mirror(role: "user" | "assistant", text: string): void {
    const call = this.call;
    if (call === null || call === this.retiring || !call.primed) return;
    call.addHistory([message(role, text)]);
  }

  private cutOff(spoken: Spoken): void {
    spoken.cut = true;
    for (const turn of spoken.turns) this.conversation.interrupted(turn);
  }

  /**
   * The calls going (a pause, a resume, a renewal's switch): what they were still saying was not heard to its end.
   * Answers the replies it marked.
   */
  private cutUnheard(calls: readonly Call[]): Spoken[] {
    const cut = calls.flatMap((call) => call.spoken.filter((spoken) => spoken.heardAt === null && !spoken.cut && spoken.turns.length > 0));
    cut.forEach((spoken) => this.cutOff(spoken));
    return cut;
  }

  private spokenOf(call: Call, responseId: string | null): Spoken[] {
    return call.spoken.filter((spoken) => spoken.id === responseId);
  }

  /** Where the call stands now: how many responses it has had. */
  private mark(): { call: Call | null; index: number } {
    return { call: this.call, index: this.call?.spoken.length ?? 0 };
  }

  /**
   * The first reply of its own the voice made after `mark`: heard, cut off, or not over yet. `until` is when the
   * voice next began to speak after it (null while it has not): words after that answer what it said then, not
   * the read-back (astra review pass 2, finding 2). `said` is its transcript, checked against the read-back.
   */
  private readBack(mark: unknown): { heardAt: number; until: number | null; said: string | null } | { cut: true } | null {
    const { call, index } = mark as { call: Call | null; index: number };
    // A new call (a renewal, back from a pause) since: the read-back is not known to have been heard.
    if (call === null || call !== this.call) return { cut: true };
    const at = call.spoken.findIndex((spoken, position) => position >= index && !spoken.auto);
    const reply = at === -1 ? undefined : call.spoken[at];
    if (reply === undefined) return null;
    if (reply.cut) return { cut: true };
    if (reply.heardAt === null) return null;
    return { heardAt: reply.heardAt, until: call.spoken[at + 1]?.startedAt ?? null, said: reply.said };
  }

  /**
   * A turn's transcript came (`words` or `noise`), or never did (`late`, after `WORDS_WAIT_MS`). Words are
   * answered, unless the user is talking again: then their next turn's end answers both. Noise is not
   * answered, and its item leaves the conversation, so the model never hears it as a turn. Either way the
   * announcements held for the transcript may go.
   */
  private heard(call: Call, itemId: string | null, what: "words" | "noise" | "late"): void {
    if (this.call !== call || this.ended) return;
    if (what !== "late") call.awaitingWords.shift();
    if (what === "noise" && itemId !== null) call.send({ type: "conversation.item.delete", item_id: itemId });
    if (what === "words") call.wordsPending = true;
    const settled = !call.userTalking && call.awaitingWords.length === 0;
    if (call.wordsPending && settled) {
      call.wordsPending = false;
      call.respondToUser();
    }
    if (settled) call.announcer.userSpeaking(false);
  }

  /** A call event, for the debug log: what was heard and said, turns, interruptions, tool calls and errors. */
  private trace(call: Call, event: RealtimeEvent): void {
    const debug = this.debug;
    const responseId = typeof event.response_id === "string" ? event.response_id : call.lastResponseId;
    const announcement = responseId === null ? undefined : call.announcements.get(responseId);
    switch (event.type) {
      case "input_audio_buffer.speech_started":
        debug.add("turn", "You started speaking");
        break;
      case "input_audio_buffer.speech_stopped":
        debug.add("turn", "You stopped speaking");
        break;
      case "conversation.item.input_audio_transcription.completed": {
        const text = typeof event.transcript === "string" ? event.transcript : "";
        if (isNoise(text)) debug.add("turn", "Ignored: only noise was heard, no words, so no answer", text.trim() === "" ? undefined : text);
        else debug.add("heard", "You said", text);
        break;
      }
      case "conversation.item.input_audio_transcription.failed":
        debug.add("error", "Your words could not be transcribed", event.error === undefined ? undefined : JSON.stringify(event.error));
        break;
      case "response.created": {
        const response = event.response as { id?: unknown; metadata?: { vp_announcement?: unknown } | null } | undefined;
        const mark = typeof response?.metadata?.vp_announcement === "string" ? ` (announcement ${response.metadata.vp_announcement})` : "";
        debug.add("turn", `Response ${String(response?.id ?? "?")} started${mark}`);
        break;
      }
      case "response.done": {
        const response = event.response as { id?: unknown; status?: unknown; status_details?: unknown } | undefined;
        const status = typeof response?.status === "string" ? response.status : "completed";
        const details = response?.status_details == null ? undefined : JSON.stringify(response.status_details);
        const title = `Response ${String(response?.id ?? "?")} ${status}`;
        if (status === "completed") debug.add("turn", title);
        else if (status === "cancelled" || status === "incomplete") debug.add("interrupted", title, details);
        else debug.add("error", title, details);
        break;
      }
      case "response.output_audio_transcript.done": {
        if (typeof event.transcript !== "string") break;
        debug.add("said", `The voice said${announcement !== undefined ? ` (announcement ${announcement})` : ""}`, event.transcript);
        break;
      }
      case "output_audio_buffer.started":
        debug.add("turn", "The voice's audio started");
        break;
      case "output_audio_buffer.stopped":
        debug.add("turn", "The voice's audio stopped");
        break;
      case "output_audio_buffer.cleared":
        debug.add("interrupted", `You talked over the voice; its audio was cut${announcement !== undefined ? ` (announcement ${announcement}, said again once)` : ""}`);
        break;
      case "response.function_call_arguments.done": {
        let args = typeof event.arguments === "string" ? event.arguments : "";
        try {
          args = JSON.stringify(JSON.parse(args), null, 2);
        } catch {
          // Shown as it came.
        }
        debug.add("tool-call", `Tool call: ${typeof event.name === "string" ? event.name : "?"}`, args);
        break;
      }
      case "error": {
        const error = event.error as { code?: unknown; message?: unknown; event_id?: unknown } | undefined;
        debug.add("error", `OpenAI error ${String(error?.code ?? "?")}${typeof error?.event_id === "string" ? ` on ${error.event_id}` : ""}`, typeof error?.message === "string" ? error.message : undefined);
        break;
      }
      default:
        break;
    }
  }

  private remember(who: "user" | "voice", text: string): TurnRef | null {
    return this.conversation.add({ kind: who, text });
  }

  private checkIdle(): void {
    if (this.pausedAt !== null) {
      if (this.clock.now() - this.pausedAt >= PAUSE_END_MS) void this.end("bb was away for thirty minutes");
      return;
    }
    if (this.checkingIn()) return;
    // OpenAI can keep a call whose page vanished for a long while; the app's heartbeat says it is gone.
    if (this.clock.now() - this.lastAlive >= ALIVE_TIMEOUT_MS) {
      // A phone suspended before it could say it left the screen: paused, as if it had.
      if (this.pausable) void this.pause("the app stopped answering");
      else void this.end("the app stopped answering");
      return;
    }
    // A response this side asked for that never started must not hold announcements back for good.
    const call = this.call;
    if (call !== null && call.askedAt !== null && this.clock.now() - call.askedAt > STUCK_RESPONSE_MS) {
      call.askedAt = null;
      call.announcer.refused();
      call.announcer.pump();
    }
  }

  /**
   * The ten-minute check-in, from the idle check: asks once ten quiet minutes have passed, and ends the session
   * when nobody answered. Answers true when the session ended.
   */
  private checkingIn(): boolean {
    const now = this.clock.now();
    const checkIn = this.checkIn;
    if (checkIn !== null && checkIn.call !== this.call) {
      // The call changed (a renewal) before the question was answered: ask on the new one, now. Asking it was
      // activity, so waiting for ten more quiet minutes once left an unanswered session up (astra review 2, pass 2,
      // finding 23).
      checkIn.call.announcer.cancel(checkIn.id);
      this.checkIn = null;
      if (this.call === null) return false;
      const id = this.call.announcer.enqueue(CHECK_IN_NOW);
      this.checkIn = { id, call: this.call, queuedAt: now, askedAt: null };
      this.debug.add("session", `The call changed before the ten-minute check-in was answered: asking again on the new one (${id})`);
      return false;
    } else if (checkIn !== null) {
      const unanswered = checkIn.askedAt !== null && now - checkIn.askedAt >= CHECK_IN_WAIT_MS;
      if (unanswered || now - checkIn.queuedAt >= CHECK_IN_STUCK_MS) {
        this.debug.add("session", unanswered ? "No answer to the ten-minute check-in" : "The ten-minute check-in could not be asked");
        void this.end("quiet for ten minutes");
        return true;
      }
      return false;
    }
    const call = this.call;
    if (call === null || now - this.lastActivity < IDLE_END_MS) return false;
    const id = call.announcer.enqueue(CHECK_IN_NOW);
    this.checkIn = { id, call, queuedAt: now, askedAt: null };
    this.debug.add("session", `Ten quiet minutes: asking whether to keep listening (${id})`);
    return false;
  }

  /** Your words: a check-in waiting or asked is answered, and the ten minutes start over (the touch did that). */
  private answeredCheckIn(): void {
    const checkIn = this.checkIn;
    if (checkIn === null) return;
    this.checkIn = null;
    // Not yet asked: it is moot now.
    checkIn.call.announcer.cancel(checkIn.id);
    this.debug.add("session", "The user spoke: still listening, and the ten quiet minutes start over");
  }

  // --- Tools -----------------------------------------------------------------------------------------

  private async runTool(call: Call, event: RealtimeEvent): Promise<void> {
    const name = typeof event.name === "string" ? event.name : "";
    const callId = typeof event.call_id === "string" ? event.call_id : "";
    const responseId = typeof event.response_id === "string" ? event.response_id : "";
    let args: Record<string, unknown> = {};
    try {
      const parsed: unknown = typeof event.arguments === "string" && event.arguments !== "" ? JSON.parse(event.arguments) : {};
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) args = parsed as Record<string, unknown>;
    } catch {
      args = {};
    }
    const output = await this.tools.run(name, args, call.responses.get(responseId) ?? this.clock.now());
    if (this.ended) return;
    let text = JSON.stringify(output);
    if (text.length > TOOL_OUTPUT_MAX) text = JSON.stringify({ ok: true, note: "cut short", data: text.slice(0, TOOL_OUTPUT_MAX) });
    // Kept even when a pause took the call meanwhile: the tool did its work, and the next call should know.
    this.conversation.add({ kind: "tool", name, args: JSON.stringify(args), output: text });
    if (this.call !== call) return;
    this.deps.log.info(`Voice session ${this.id}: tool ${name} answered.`);
    // The debug copy is the answer itself, scrubbed value by value before any cut: the cut copy above holds the
    // answer as escaped text, which the scrub could not read (astra review pass 3, finding 10).
    this.debug.add("tool-result", `Tool answer: ${name}`, JSON.stringify(output, null, 2));
    call.send({ type: "conversation.item.create", item: { type: "function_call_output", call_id: callId, output: text } });
    if (name !== "end_session") call.respondToTool();
  }

  // --- Timers ----------------------------------------------------------------------------------------

  private later(ms: number, fn: () => void): void {
    const handle = this.clock.setTimeout(() => {
      this.timers.delete(handle);
      fn();
    }, ms);
    this.timers.add(handle);
  }

  private every(ms: number, fn: () => void): void {
    const tick = () => {
      if (this.ended) return;
      fn();
      this.later(ms, tick);
    };
    this.later(ms, tick);
  }
}

/**
 * At most one live session; a new one takes over from the old. Starts run one at a time: two Talks tapped at
 * once (two windows, two devices) would otherwise both pass the takeover before either is live, and the first
 * session would go on untracked, out of reach of End, the heartbeat and the plugin's disposal.
 */
export class VoiceSessions {
  private live: VoiceSession | null = null;
  private counter = 0;
  /** The start in progress, and those queued behind it; settles once the last one has. */
  private starting: Promise<unknown> = Promise.resolve();
  /** Set by `dispose`: a start still queued, or between its awaits, makes no session. */
  private disposed = false;
  /** The current session's debug log, or the last one's until the next Talk. */
  private debug: DebugLog | null = null;

  constructor(
    private readonly deps: SessionDeps,
    private readonly config: () => Promise<SessionConfig>,
    /** Where the last sessions' debug logs are kept across reloads; none keeps only this one's, in memory. */
    private readonly archive: DebugArchive | null = null,
  ) {}

  current(): VoiceSession | null {
    return this.live;
  }

  /**
   * `hooks` is where this session's voice hooks run: the machine of the window that tapped Talk, or none.
   * `place` names that window's machine or kind of client, for the debug view's list of sessions.
   */
  async start(
    sdp: string,
    hooks: HookTarget | null = null,
    threadId: string | null = null,
    pausable = false,
    place: string | null = null,
  ): Promise<{ sessionId: string; answerSdp: string }> {
    const run = this.starting.then(() => this.startNow(sdp, hooks, threadId, pausable, place));
    this.starting = run.catch(() => undefined);
    return run;
  }

  private async startNow(
    sdp: string,
    hooks: HookTarget | null,
    threadId: string | null,
    pausable: boolean,
    place: string | null,
  ): Promise<{ sessionId: string; answerSdp: string }> {
    this.refuseDisposed();
    await this.live?.end("a new session took over");
    this.refuseDisposed();
    const config = await this.config();
    this.refuseDisposed();
    this.counter += 1;
    const id = `vp_${this.deps.clock.now().toString(36)}_${this.counter}`;
    const clock = this.deps.clock;
    this.debug = new DebugLog(id, clock.now(), () => clock.now(), this.archive, place);
    const session = new VoiceSession(
      id,
      this.deps,
      config,
      (ended) => {
        if (this.live === ended) this.live = null;
      },
      this.debug,
      hooks === null ? null : (this.deps.hooks?.session(hooks, this.debug) ?? null),
    );
    session.focus(threadId);
    session.pausable = pausable;
    this.live = session;
    try {
      return { sessionId: id, answerSdp: await session.start(sdp) };
    } catch (error) {
      await session.end("the call could not be made");
      throw error;
    }
  }

  private refuseDisposed(): void {
    if (this.disposed) throw new Error("Voice Pilot stopped while the session was starting.");
  }

  private find(sessionId: string): VoiceSession {
    if (this.live === null || this.live.id !== sessionId) throw new Error("That voice session is no longer live.");
    return this.live;
  }

  async renew(sessionId: string, sdp: string): Promise<{ answerSdp: string }> {
    return { answerSdp: await this.find(sessionId).renew(sdp) };
  }

  async renewed(sessionId: string): Promise<void> {
    await this.find(sessionId).renewed();
  }

  async end(sessionId: string, reason: string): Promise<void> {
    if (this.live?.id === sessionId) await this.live.end(reason);
  }

  /**
   * bb left the screen of the phone holding the call, an interruption took its microphone, or the user tapped Pause
   * (`kind`; the last two in any client): answers whether the session is paused (false when it is not live).
   */
  async pause(sessionId: string, reason: string, pauseId?: string, kind: PauseKind = "away", cue = false, intent?: number): Promise<boolean> {
    if (this.live?.id !== sessionId) return false;
    return this.live.pause(reason, pauseId, kind, cue, intent);
  }

  /** What the window holding the call noticed, for the session's debug log. */
  report(sessionId: string, title: string, facts: Record<string, string | number | boolean | null>): void {
    if (this.live?.id === sessionId) this.live.report(title, facts);
  }

  /** The phone is back: a new call for the same session. */
  async resume(sessionId: string, sdp: string, threadId?: string | null, intent?: number, focusSeq?: number): Promise<{ answerSdp: string }> {
    return { answerSdp: await this.find(sessionId).resume(sdp, threadId, intent, focusSeq) };
  }

  /** Whether `sessionId`, the live session, is paused here with no call: a window still live has missed it. */
  paused(sessionId: string): boolean {
    return this.live?.id === sessionId && this.live.hasNoCall;
  }

  /** Why `sessionId`, the live session, is paused; null while it is not (or is not the live one). */
  pausedFor(sessionId: string): PauseKind | null {
    return this.live?.id === sessionId ? this.live.pauseKind : null;
  }

  /** Thread news for the live session, if any. */
  news(news: ThreadNews, threadId: string, interactionId?: string, reply?: string | null): void {
    void this.live?.news(news, threadId, interactionId, reply);
  }

  /**
   * The debug log's entries after `afterSeq`: of `sessionId` when given (this server's session from memory, a
   * kept one from the archive), else of the latest session, this server's or the archive's newest.
   */
  debugPage(afterSeq: number, sessionId?: string): DebugPage {
    if (this.debug !== null && (sessionId === undefined || sessionId === this.debug.sessionId)) return this.debug.page(afterSeq);
    const wanted = sessionId ?? this.archive?.sessions()[0]?.id;
    if (wanted === undefined) return EMPTY_DEBUG_PAGE;
    const page = this.archive?.page(wanted, afterSeq);
    if (page === undefined || page === null) throw new Error(`The debug log of voice session ${wanted} is no longer kept.`);
    return page;
  }

  /** The kept sessions, newest first, with this server's live one marked. */
  debugSessions(): (DebugSessionInfo & { live: boolean })[] {
    const current = this.debug;
    const kept = (this.archive?.sessions() ?? []).filter((session) => session.id !== current?.sessionId).map((session) => ({ ...session, live: false }));
    // This server's session reads from memory: it is listed even when the archive's write failed.
    return current === null ? kept : [current.info(), ...kept].sort((one, other) => other.startedAt - one.startedAt);
  }

  /** The app's heartbeat, with the thread on its screen; answers whether its session is still the live one. */
  alive(sessionId: string, threadId?: string | null, muted?: boolean, focusSeq?: number): boolean {
    if (this.live?.id !== sessionId) return false;
    this.live.alive(threadId, muted, focusSeq);
    return true;
  }

  /** The window answered the voice's mute. */
  muted(sessionId: string, muted: boolean): void {
    if (this.live?.id === sessionId) this.live.muted(muted);
  }

  /** The window said whether it opened a link the voice asked for. */
  opened(sessionId: string, openId: string, ok: boolean): void {
    if (this.live?.id === sessionId) this.live.opened(openId, ok);
  }

  focus(sessionId: string, threadId: string | null, focusSeq?: number): void {
    if (this.live?.id === sessionId) this.live.focus(threadId, focusSeq);
  }

  async dispose(): Promise<void> {
    // A start making its call when this runs is `live` already: ending it hangs that call up as it lands.
    this.disposed = true;
    await this.live?.end("the plugin stopped");
    // The closing hooks (the open pairs, then "listening-stopped") get a moment to reach the machine.
    const runner = this.deps.hooks;
    if (runner === undefined) return;
    let timer: unknown;
    await Promise.race([runner.drained(), new Promise<void>((resolve) => (timer = this.deps.clock.setTimeout(resolve, HOOKS_DISPOSE_WAIT_MS)))]);
    this.deps.clock.clearTimeout(timer);
  }
}

/** A history item as one line of the debug log. */
function historyLine(item: HistoryItem): string {
  const text = item.content.map((part) => part.text).join(" ");
  return `${item.role === "user" ? "User" : item.role === "assistant" ? "Voice" : "Info"}: ${text}`;
}
