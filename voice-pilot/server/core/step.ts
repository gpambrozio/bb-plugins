// The session core: one voice session as a state machine with no I/O in it. `step` takes the session as it
// is and one thing that happened, and returns the session as it now is and what its shell must do about it.
// It reads no clock: every time comes in with an event. It never changes what it is given. This file is the
// dispatcher, and holds a session's phases: the sound connecting, the window's intents and sign of life, and
// every way a session ends. Hearing and answering are in talk.ts and their deadlines in deadlines.ts; what
// follows each of their changes is settled here.
import type { EndReason } from "../../shared/protocol";
import { onDeadlines, talkDeadline } from "./deadlines";
import { onActionDone, onProposed, weigh } from "./proposal";
import { noSpeech } from "./speech";
import { activityOf, log, onGreetingFacts, onService, onSound, onToolDone, same, settleHold, startNextReply } from "./talk";
import type { Effect, Event, Out, State } from "./types";
import { noUtterances } from "./utterances";

/** How long a session lives without a sign of life from the window that holds it. */
export const ALIVE_TIMEOUT_MS = 50_000;
const AWAY = "A session held by a phone ends when its page leaves the screen. Pausing comes later.";

type EventOf<T extends Event["type"]> = Extract<Event, { type: T }>;

/** A session whose Talk was just tapped: its window's sound is still to connect, and its greeting is owed. */
export function initial(a: { sessionId: string; holderId: string; at: number; style: string }): State {
  return {
    sessionId: a.sessionId,
    holderId: a.holderId,
    startedAt: a.at,
    style: a.style,
    phase: { kind: "connecting" },
    // A window numbers its intents from 1, so the first one is newer than this.
    lastIntent: 0,
    // The window that tapped Talk was there then, so its deadline runs from the start.
    lastAliveAt: a.at,
    greeting: "owed",
    greetingInstructions: null,
    talking: null,
    utterances: noUtterances,
    speech: noSpeech,
    requestSeq: 0,
    openRequest: null,
    answering: null,
    toolCalls: {},
    waitingReplies: [],
    replySeq: 0,
    replyCreated: null,
    replyDone: null,
    serviceBusySince: null,
    held: null,
    cutAsked: null,
    endingByVoice: false,
    proposal: null,
    proposalSeq: 0,
    readContent: null,
    proposed: null,
    asking: null,
    actions: [],
    answersFrom: 0,
    running: [],
    paceUntil: null,
    saidElse: false,
  };
}

export function step(state: State, event: Event): Out {
  // An ended session is over for good: sound that connects late or an intent still on its way changes
  // nothing and starts nothing (AC-SE-1).
  if (state.phase.kind === "ended") return same(state);
  switch (event.type) {
    case "sound.connected":
      return onConnected(state);
    case "start.failed":
      // A start that failed never became a session, so none of the product's reasons (F-1) is its own.
      // Its message is what the log keeps.
      return end(state, "the connection was lost", log("error", "Voice could not start", event.message));
    case "sound.lost":
      return end(state, "the connection was lost");
    case "away":
      // Until pausing is built (slice 4): no window may show Listening for a microphone that is not heard.
      return end(state, "the app stopped answering", log("session", "The phone's page left the screen", AWAY));
    case "intent":
      return onIntent(state, event);
    case "alive":
      return { state: { ...state, lastAliveAt: event.at }, effects: [] };
    case "takeover":
      return end(state, "a new session took over");
    case "dispose":
      return end(state, "the plugin stopped");
    case "tick":
      return event.at >= aliveDeadline(state) ? end(state, "the app stopped answering") : onTalk(state, event);
    case "service":
    case "sound":
    case "greeting.facts":
    case "tool.done":
    case "action.done":
      return onTalk(state, event);
    default: {
      const unhandled: never = event;
      throw new Error(`The session core was given an event it does not know: ${JSON.stringify(unhandled)}`);
    }
  }
}

/**
 * When the session next needs a `tick` whatever else happens: its alive deadline, or a deadline of what is
 * being heard and said (deadlines.ts) when that comes first. Null once it ended.
 */
export function nextWake(state: State): number | null {
  if (state.phase.kind === "ended") return null;
  const talk = talkDeadline(state);
  return talk === null ? aliveDeadline(state) : Math.min(aliveDeadline(state), talk);
}

function aliveDeadline(state: State): number {
  return state.lastAliveAt + ALIVE_TIMEOUT_MS;
}

/** Tells every window what the session now is. */
function published(state: State): Effect {
  const { sessionId, holderId, phase, startedAt } = state;
  return { type: "window.signal", signal: { kind: "view", view: { sessionId, holderId, phase, startedAt } } };
}

/**
 * Every ending goes through here: the service's connection is closed, the reason is logged, and the ended view is
 * published last. `why` is an entry the log keeps before it. The runner ends a session through it too, when
 * `step` threw and cannot be asked.
 */
export function end(state: State, reason: EndReason, why?: Effect): Out {
  const ended: State = { ...state, phase: { kind: "ended", reason }, proposal: null };
  // CF-5: an action that waited for its yes is dropped with the session, and the log says so.
  const waiting = state.proposal === null ? [] : [log("session", "Not confirmed", "The session ended.")];
  const effects: Effect[] = [...waiting, { type: "service.close" }, log("session", "Voice ended", reason), published(ended)];
  return { state: ended, effects: why === undefined ? effects : [why, ...effects] };
}

/** Hearing, answering, the greeting and the tools (talk.ts), and a reply's deadline at a tick. */
function onTalk(state: State, event: EventOf<"service" | "sound" | "greeting.facts" | "tool.done" | "action.done" | "tick">): Out {
  // Before the sound connection is there nothing is heard and nothing is said.
  if (state.phase.kind !== "live") return same(state);
  switch (event.type) {
    case "service":
      return settled(state, onService(state, event.event, event.at), event.at);
    case "sound":
      return settled(state, onSound(state, event), event.at);
    case "greeting.facts":
      return settled(state, onGreetingFacts(state, event.facts), event.at);
    case "tool.done": {
      // A proposal is the one answer of a tool that the session does not simply pass on (proposal.ts).
      const { control } = event;
      const proposed = typeof control === "object" && control !== null && "propose" in control ? control.propose : null;
      return settled(state, proposed === null ? onToolDone(state, event) : onProposed(state, event, proposed), event.at);
    }
    case "action.done":
      return settled(state, onActionDone(state, event), event.at);
    case "tick":
      return settled(state, onDeadlines(state, event.at), event.at);
  }
}

/**
 * What follows whatever was heard, said or answered: a held reply is let go on or cut once that is known (N-2),
 * a proposal that waits is weighed against it (proposal.ts), the next reply is asked for when it may be, a
 * goodbye ends the session once nothing more is to be said (SE-5), and the view is published when what the
 * session is doing changed (SE-6). While the user is talking, or a request of theirs is open, there is more to
 * be said: they are answered first.
 */
function settled(before: State, changed: Out, at: number): Out {
  const decided = settleHold(changed.state, at);
  const weighed = weigh(decided.state, at);
  const started = startNextReply(weighed.state, at);
  const effects = [...changed.effects, ...decided.effects, ...weighed.effects, ...started.effects];
  const { state } = started;
  const said = state.speech.activeKey !== null || state.waitingReplies.length > 0 || state.talking !== null || state.openRequest !== null;
  // An action that waits for its yes, or for bb's answer, is owed its outcome like a request its reply.
  const owed = said || state.proposal !== null || state.running.length > 0;
  if (state.endingByVoice && !owed) {
    const ended = end(state, "ended by voice");
    return { state: ended.state, effects: [...effects, ...ended.effects] };
  }
  // Only a live session shows what it is doing.
  if (state.phase.kind !== "live") return { state, effects };
  const activity = activityOf(state);
  const shown: State = activity === state.phase.activity ? state : { ...state, phase: { ...state.phase, activity } };
  return { state: shown, effects: shown.phase === before.phase ? effects : [...effects, published(shown)] };
}

function onConnected(state: State): Out {
  // Only a session still connecting can connect. A second report of the same connection greets nothing.
  if (state.phase.kind !== "connecting") return same(state);
  const owed = state.greeting === "owed";
  const live: State = {
    ...state,
    phase: { kind: "live", muted: false, activity: "listening" },
    greeting: owed ? "asked" : state.greeting,
  };
  return { state: live, effects: owed ? [published(live), { type: "greeting.gather" }] : [published(live)] };
}

function onIntent(state: State, intent: EventOf<"intent">): Out {
  // The latest intent wins (P-9): one that arrives after a newer one, or a second time, is dropped.
  if (intent.seq <= state.lastIntent) return same(state);
  const newest: State = { ...state, lastIntent: intent.seq };
  if (intent.action === "end") return end(newest, "ended by you");
  // Only a live session has a microphone to mute. The window muted itself before it told the server, so
  // nothing is sent back to it but the view, and nothing at all goes to the service (M-1).
  const muted = intent.action === "mute";
  if (newest.phase.kind !== "live" || newest.phase.muted === muted) return { state: newest, effects: [] };
  const next: State = { ...newest, phase: { ...newest.phase, muted } };
  return { state: next, effects: [published(next)] };
}
