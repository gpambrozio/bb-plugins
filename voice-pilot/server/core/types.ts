// The session core's vocabulary: the state of one voice session, the events that reach it and the
// effects it asks for. Plain data only, so a session can be played in a test from a list of events.
import type { LogKind, Phase, Signal } from "../../shared/protocol";
import type { Proposal } from "../catalog/types";
import type { ToolControl } from "../tools/run";
import type { Reply, Speech } from "./speech";
import type { Utterances } from "./utterances";

export type { LogKind };

export interface State {
  sessionId: string;
  /** The window that holds the session's microphone and sound. */
  holderId: string;
  startedAt: number;
  /** The user's own text about how the voice speaks, as it was at the session's start. The greeting is told it too. */
  style: string;
  phase: Phase;
  /** The number of the newest intent seen from the window; an intent numbered at or below it is stale (P-9). */
  lastIntent: number;
  /** When the holding window last showed it is there: at the session's start, then at each `alive`. */
  lastAliveAt: number;
  /** "owed" until the call connects, "asked" once the greeting's facts were asked for, "said" once its sound started. */
  greeting: "owed" | "asked" | "said";
  /** What the reply that greets is told, kept from when the facts arrived: the greeting may wait its turn, or be asked for twice. */
  greetingInstructions: string | null;
  /**
   * The stretch of speech that holds every reply back: from when the service heard it begin until its audio item
   * is committed. The service reports the stop before the commit, so a stop alone releases nothing: it starts a
   * short wait for the commit (deadlines.ts). Null when the user is not talking.
   */
  talking: { itemId: string; startedAt: number; stoppedAt: number | null } | null;
  utterances: Utterances;
  speech: Speech;
  requestSeq: number;
  /**
   * The user's request, put together from the audio items committed so far. It stays open until its reply is
   * asked for, so that what the user adds before then is the same request (N-1).
   */
  openRequest: { id: number; itemIds: string[] } | null;
  /**
   * The request whose reply was last asked for, as it was closed, with what the user said that a follow-up of
   * it took along (talk.ts, `joined`). It is opened again when the service ends its reply before it made a
   * sound, and when the user's words cut its reply, or a follow-up of it, before any sound.
   */
  answering: { id: number; itemIds: string[] } | null;
  /** The tool calls that are running, by the service's call id. */
  toolCalls: Record<string, { name: string; requestId: number }>;
  /** Replies to ask the service for once no reply is active, oldest first. */
  waitingReplies: Array<Pick<Reply, "key" | "purpose" | "requestId" | "retries" | "script">>;
  replySeq: number;
  /** The reply the service last created, and when: it has a limited time to be reported done from then. */
  replyCreated: { key: string; at: number } | null;
  /** The reply the service last reported done, and when: its sound has a limited time to end from then. */
  replyDone: { key: string; at: number } | null;
  /**
   * When the service refused a reply because it has one under way; null when it did not. Nothing is asked for
   * until it reports a reply done, or that takes too long (deadlines.ts).
   */
  serviceBusySince: number | null;
  /**
   * The stretch of speech `itemId` holds the reply `key`: the window was told to stop playing it and to keep
   * it, until that speech turns out to be noise (the reply goes on) or the user's (the reply is cut). Null when
   * nothing is held.
   */
  held: { itemId: string; key: string } | null;
  /**
   * The reply the window was last told to drop the rest of, and when. No reply is asked for until the relay has
   * said how much of it was played, so that the service knows what the user did not hear before it answers; or
   * until that took too long (deadlines.ts). Null when no such answer is awaited.
   */
  cutAsked: { responseId: string; at: number } | null;
  /** The user said goodbye: the session ends once nothing is being said and nothing waits to be said. */
  endingByVoice: boolean;
  /**
   * The one action that waits for a yes (CF-6): stored when it was proposed, read back by the reply `key`,
   * and carried out only by a plain yes that follows the read-back heard to its end (CF-3). `heardAt` is when
   * the read-back's sound ended, null until then; `again` once the voice has asked a second time after words
   * it could not take for a yes or a no. Null when nothing waits.
   */
  proposal: { id: number; proposal: Proposal; key: string | null; heardAt: number | null; again: boolean } | null;
  proposalSeq: number;
  /** The request whose reply read what a thread said: it may no longer propose or look for an action (P-5). */
  readContent: number | null;
  /** The request that has proposed already: its words are used (P-4). */
  proposed: number | null;
  /** The request a tool told the voice to ask the user about first (which thread they mean, T-3): it proposes nothing any more. */
  asking: number | null;
  /** When actions were carried out, the newest last, for the pace (CF-7). */
  actions: number[];
  /**
   * Where in `utterances.order` the stretches of speech begin that can answer the proposal, or talk over its
   * read-back: those not known for what they were when it was stored, or when it was read back a second time.
   */
  answersFrom: number;
  /** The proposals being carried out: the user said yes, and bb has not answered yet. */
  running: number[];
  /** CF-7: until when the read-back waits, so that it is three seconds from the last action; null when it does not. */
  paceUntil: number | null;
  /**
   * While a proposal waited, the voice said something that is not its read-back: the service made a reply this
   * session did not ask for, or another reply's sound started after the read-back's had ended. The proposal is
   * dropped for it (proposal.ts, weigh), at once or as soon as its read-back can be silenced. False when no
   * proposal waits.
   */
  saidElse: boolean;
}

/** An event from the session's connection to the voice service, as the service sent it. Sound itself does not come this way: the relay takes it. */
export type ServiceEvent = { type: string; [field: string]: unknown };

/** Everything that can happen to a session. `at` is when it happened: the core reads no clock. */
export type Event =
  /** The holding window's sound connection is there: the session is live from here. */
  | { type: "sound.connected"; at: number }
  /** The Talk failed before it became a session. */
  | { type: "start.failed"; at: number; message: string }
  /** The service's connection or the window's sound connection closed. */
  | { type: "sound.lost"; at: number }
  /** A phone's page left the screen: its microphone and sound are gone (until pausing is built, slice 4). */
  | { type: "away"; at: number }
  | { type: "service"; at: number; event: ServiceEvent }
  /**
   * What the relay knows of a reply's sound in the window. "started": its first sound played. "ended": the
   * service finished it, all of it was sent and the window reported all of it played. "cut": the window dropped
   * the rest after a `sound.cut`. `playedMs` is what was played, never more than was sent; `itemId` is the
   * reply's audio item at the service, null when no sound of it ever arrived.
   */
  | { type: "sound"; at: number; what: "started" | "ended" | "cut"; responseId: string; playedMs: number; itemId: string | null }
  | { type: "intent"; at: number; seq: number; action: "end" | "mute" | "unmute" }
  | { type: "alive"; at: number }
  | { type: "takeover"; at: number }
  | { type: "dispose"; at: number }
  | { type: "greeting.facts"; at: number; facts: string | null }
  | { type: "tool.done"; at: number; callId: string; output: string; control: ToolControl }
  /**
   * What became of the action the user said yes to: `sentence` is what the voice says of it (P-7). `ok` is
   * null when bb did not answer in time, so that nobody knows whether it was done.
   */
  | { type: "action.done"; at: number; proposalId: number; ok: boolean | null; sentence: string }
  | { type: "tick"; at: number };

/** What one step gives back: the session as it now is, and what its shell must do about it. */
export interface Out {
  state: State;
  effects: Effect[];
}

/** What the core asks its shell to do. It does none of it itself. */
export type Effect =
  | { type: "service.send"; event: Record<string, unknown> }
  | { type: "greeting.gather" }
  /** `words` are the request's written words and `beganAt` when its first words began: what a tool may need of the request. */
  | { type: "tool.run"; callId: string; name: string; args: string; requestId: number; words: string; beganAt: number }
  /** Carries out the stored proposal, exactly, once: asked for only after a plain yes (CF-8). Answered by `action.done`. */
  | { type: "action.run"; proposalId: number; proposal: Proposal }
  | { type: "window.signal"; signal: Signal }
  /** Closes the session's connection to the voice service, which ends its voice time. */
  | { type: "service.close" }
  /** The window stops playing the reply at once and keeps it; the relay sends no more of it meanwhile. May name a reply no sound of which has arrived yet. */
  | { type: "sound.hold"; responseId: string }
  /** The window goes on where it was held. */
  | { type: "sound.resume"; responseId: string }
  /** The window drops what is left of the reply; the relay answers with the event `sound` "cut". */
  | { type: "sound.cut"; responseId: string }
  | { type: "log"; kind: LogKind; title: string; text: string | null };
