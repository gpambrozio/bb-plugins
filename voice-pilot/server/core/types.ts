// The session core's vocabulary: the state of one voice session, the events that reach it and the
// effects it asks for. Plain data only, so a session can be played in a test from a list of events.
import type { Client, LogKind, Phase, Signal } from "../../shared/protocol";
import type { Reply, Speech } from "./speech";
import type { Utterances } from "./utterances";

export type { LogKind };

export interface State {
  sessionId: string;
  /** The window that holds the session's microphone and sound. */
  holderId: string;
  client: Client;
  startedAt: number;
  /** The user's own text about how the voice speaks, as it was at the session's start. The greeting is told it too. */
  style: string;
  phase: Phase;
  /** The call to the voice service is up. */
  connected: boolean;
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
   * The request whose reply was last asked for, as it was closed. It is opened again when the service ends that
   * reply before it made a sound.
   */
  answering: { id: number; itemIds: string[] } | null;
  /** The tool calls that are running, by the service's call id. */
  toolCalls: Record<string, { name: string; requestId: number }>;
  /** Replies to ask the service for once no reply is active, oldest first. */
  waitingReplies: Array<Pick<Reply, "key" | "purpose" | "requestId" | "retries">>;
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
  /** The user said goodbye: the session ends once nothing is being said and nothing waits to be said. */
  endingByVoice: boolean;
}

/** An event from the voice service's control connection, as the service sent it. */
export type ServiceEvent = { type: string; [field: string]: unknown };

/** Everything that can happen to a session. `at` is when it happened: the core reads no clock. */
export type Event =
  | { type: "call.connected"; at: number }
  | { type: "call.failed"; at: number; message: string }
  | { type: "call.lost"; at: number }
  | { type: "service"; at: number; event: ServiceEvent }
  | { type: "intent"; at: number; seq: number; action: "end" | "mute" | "unmute" }
  | { type: "alive"; at: number }
  | { type: "takeover"; at: number }
  | { type: "dispose"; at: number }
  | { type: "greeting.facts"; at: number; facts: string | null }
  | { type: "tool.done"; at: number; callId: string; output: string; control: "end" | "mute" | null }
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
  | { type: "tool.run"; callId: string; name: string; args: string; requestId: number }
  | { type: "window.signal"; signal: Signal }
  | { type: "call.hangup" }
  | { type: "log"; kind: LogKind; title: string; text: string | null };
