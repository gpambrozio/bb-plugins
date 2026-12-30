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
  phase: Phase;
  /** The call to the voice service is up. */
  connected: boolean;
  /** The number of the newest intent seen from the window; an intent numbered at or below it is stale (P-9). */
  lastIntent: number;
  /** When the holding window last showed it is there: at the session's start, then at each `alive`. */
  lastAliveAt: number;
  /** "owed" until the call connects, "asked" once the greeting's facts were asked for, "said" once it was heard. */
  greeting: "owed" | "asked" | "said";
  utterances: Utterances;
  speech: Speech;
  requestSeq: number;
  /** The user's request being put together from the audio items committed so far. */
  openRequest: { id: number; itemIds: string[] } | null;
  /** The tool calls that are running, by the service's call id. */
  toolCalls: Record<string, { name: string; requestId: number }>;
  /** Replies to ask the service for once no reply is active, oldest first. */
  waitingReplies: Array<Pick<Reply, "key" | "purpose" | "requestId">>;
  replySeq: number;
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

/** What the core asks its shell to do. It does none of it itself. */
export type Effect =
  | { type: "service.send"; event: Record<string, unknown> }
  | { type: "greeting.gather" }
  | { type: "tool.run"; callId: string; name: string; args: string; requestId: number }
  | { type: "window.signal"; signal: Signal }
  | { type: "call.hangup" }
  | { type: "log"; kind: LogKind; title: string; text: string | null };
