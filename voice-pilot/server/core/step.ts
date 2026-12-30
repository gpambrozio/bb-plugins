// The session core: one voice session as a state machine with no I/O in it. `step` takes the session
// as it is and one thing that happened, and returns the session as it now is and what its shell must
// do about it. It reads no clock: every time comes in with an event. It never changes what it is given.
//
// This part covers a session's phases: the call connecting, the window's intents (End, Mute, Unmute),
// the window's sign of life, and every way a session ends. Hearing, answering, the greeting's words
// and tools are the next part: their events are accepted here and change nothing yet.
import type { Client, EndReason } from "../../shared/protocol";
import { noSpeech } from "./speech";
import type { Effect, Event, State } from "./types";
import { noUtterances } from "./utterances";

/** How long a session lives without a sign of life from the window that holds it. */
export const ALIVE_TIMEOUT_MS = 50_000;

type Out = { state: State; effects: Effect[] };
type EventOf<T extends Event["type"]> = Extract<Event, { type: T }>;

/** A session whose Talk was just tapped: its call is being placed, and its greeting is owed. */
export function initial(a: { sessionId: string; holderId: string; client: Client; at: number }): State {
  return {
    sessionId: a.sessionId,
    holderId: a.holderId,
    client: a.client,
    startedAt: a.at,
    phase: { kind: "connecting" },
    connected: false,
    // A window numbers its intents from 1, so the first one is newer than this.
    lastIntent: 0,
    // The window that tapped Talk was there then, so its deadline runs from the start.
    lastAliveAt: a.at,
    greeting: "owed",
    utterances: noUtterances,
    speech: noSpeech,
    requestSeq: 0,
    openRequest: null,
    toolCalls: {},
    waitingReplies: [],
    replySeq: 0,
  };
}

export function step(state: State, event: Event): Out {
  // An ended session is over for good: a call that connects late or an intent still on its way changes
  // nothing and starts nothing (AC-SE-1).
  if (state.phase.kind === "ended") return unchanged(state);
  switch (event.type) {
    case "call.connected":
      return onConnected(state);
    case "call.failed": {
      // A start that failed never became a session, so none of the product's reasons (F-1) is its own.
      // Its message is what the log keeps.
      const failed: Effect = { type: "log", kind: "error", title: "Voice could not start", text: event.message };
      const ended = end(state, "the connection was lost");
      return { state: ended.state, effects: [failed, ...ended.effects] };
    }
    case "call.lost":
      return end(state, "the connection was lost");
    case "intent":
      return onIntent(state, event);
    case "alive":
      return { state: { ...state, lastAliveAt: event.at }, effects: [] };
    case "takeover":
      return end(state, "a new session took over");
    case "dispose":
      return end(state, "the plugin stopped");
    case "tick":
      return event.at >= aliveDeadline(state) ? end(state, "the app stopped answering") : unchanged(state);
    case "service":
    case "greeting.facts":
    case "tool.done":
      return unchanged(state);
    default: {
      const unhandled: never = event;
      throw new Error(`The session core was given an event it does not know: ${JSON.stringify(unhandled)}`);
    }
  }
}

/** When the session next needs a `tick` whatever else happens: its alive deadline. Null once it ended. */
export function nextWake(state: State): number | null {
  return state.phase.kind === "ended" ? null : aliveDeadline(state);
}

function aliveDeadline(state: State): number {
  return state.lastAliveAt + ALIVE_TIMEOUT_MS;
}

function unchanged(state: State): Out {
  return { state, effects: [] };
}

/** Tells every window what the session now is. */
function published(state: State): Effect {
  const { sessionId, holderId, phase, startedAt } = state;
  return { type: "window.signal", signal: { kind: "view", view: { sessionId, holderId, phase, startedAt } } };
}

/** Every ending goes through here: the call is hung up, the reason is logged, and the ended view is published last. */
function end(state: State, reason: EndReason): Out {
  const ended: State = { ...state, phase: { kind: "ended", reason }, connected: false };
  const logged: Effect = { type: "log", kind: "session", title: "Voice ended", text: reason };
  return { state: ended, effects: [{ type: "call.hangup" }, logged, published(ended)] };
}

function onConnected(state: State): Out {
  // Only a call being placed can connect. A second report of the same connection greets nothing.
  if (state.phase.kind !== "connecting") return unchanged(state);
  const owed = state.greeting === "owed";
  const live: State = {
    ...state,
    phase: { kind: "live", muted: false, activity: "listening" },
    connected: true,
    greeting: owed ? "asked" : state.greeting,
  };
  return { state: live, effects: owed ? [published(live), { type: "greeting.gather" }] : [published(live)] };
}

function onIntent(state: State, intent: EventOf<"intent">): Out {
  // The latest intent wins (P-9): one that arrives after a newer one, or a second time, is dropped.
  if (intent.seq <= state.lastIntent) return unchanged(state);
  const newest: State = { ...state, lastIntent: intent.seq };
  if (intent.action === "end") return end(newest, "ended by you");
  // Only a live session has a microphone to mute. The window muted itself before it told the server, so
  // nothing is sent back to it but the view, and nothing at all goes to the service (M-1).
  const muted = intent.action === "mute";
  if (newest.phase.kind !== "live" || newest.phase.muted === muted) return { state: newest, effects: [] };
  const next: State = { ...newest, phase: { ...newest.phase, muted } };
  return { state: next, effects: [published(next)] };
}
