// The session core's second part: hearing the user, answering, the greeting and the tools. Like the first
// part it is pure: the session as it is and one thing that happened go in, the session as it now is and what
// its shell must do come out. step.ts dispatches to it, and decides what follows each change (settled there).
//
// The service never answers by itself. Every reply is asked for here, under a key of this session's own, one
// at a time: a reply is active from the moment it is asked for until the service reported it done and its
// sound is over, and until then every other reply waits its turn.
import type { Activity } from "../../shared/protocol";
import { greetingInstructions } from "../instructions";
import { type Reply, type ReplyPurpose, type Speech, asked, audioCut, audioEnded, audioStarted, created, finished, refused, replyOf, saidWords } from "./speech";
import type { Effect, Event, LogKind, Out, ServiceEvent, State } from "./types";
import { committed, speechStarted, transcribed, transcriptFailed } from "./utterances";
import { isNoise } from "./words";

/** The service's code for a response.create it refused because a reply is under way. */
const ACTIVE_RESPONSE = "conversation_already_has_active_response";
/** The service's code for a response.cancel that found no reply under way. */
const CANCEL_NOT_ACTIVE = "response_cancel_not_active";
/** How often a reply the service ended before it made a sound is asked for again. */
export const UNHEARD_RETRIES = 2;

type WaitingReply = State["waitingReplies"][number];

export function same(state: State): Out {
  return { state, effects: [] };
}

function send(event: Record<string, unknown>): Effect {
  return { type: "service.send", event };
}

export function log(kind: LogKind, title: string, text: string | null): Effect {
  return { type: "log", kind, title, text };
}

function text(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/** A field of the service's that holds fields of its own; empty when it is missing or something else. */
function fields(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

/** What the log keeps of an event of the service's that lacks what it must carry. */
function unread(event: ServiceEvent, missing: string): Effect {
  return log("error", "The voice service sent an event that could not be read", `${event.type} without ${missing}`);
}

/** The service is another program: an event that lacks what it must carry is logged and changes nothing. */
function unreadable(state: State, event: ServiceEvent, missing: string): Out {
  return { state, effects: [unread(event, missing)] };
}

/** The session with its speech ledger as it now is; the same session when the ledger did not change. */
function spoke(state: State, speech: Speech): State {
  return speech === state.speech ? state : { ...state, speech };
}

export function activeReply(state: State): Reply | null {
  return state.speech.activeKey === null ? null : state.speech.byKey[state.speech.activeKey];
}

/**
 * The user counts as talking: the service heard a stretch of speech begin and has not committed it. Heard to
 * stop is not enough, because the commit comes after the stop: a reply asked for in between would answer a
 * sentence without its last piece (N-1).
 */
function talking(state: State): boolean {
  return state.talking !== null;
}

/**
 * The service heard the stretch of speech `itemId` stop; null stands for whichever stretch is being spoken.
 * Its commit is still to come, so the replies stay held: the wait for the commit runs from the first stop.
 */
function stopped(state: State, itemId: string | null, at: number): State {
  const spoken = state.talking;
  if (spoken === null || spoken.stoppedAt !== null) return state;
  return itemId === null || itemId === spoken.itemId ? { ...state, talking: { ...spoken, stoppedAt: at } } : state;
}

/** The stretch of speech `itemId` was committed: it holds no reply back any longer. */
function quiet(state: State, itemId: string): State {
  return state.talking?.itemId === itemId ? { ...state, talking: null } : state;
}

/**
 * SE-6: what a live session is doing. The user's voice wins over a reply still playing under it. The card says
 * Hearing you until the service heard the speech stop, though the replies stay held until the commit.
 */
export function activityOf(state: State): Activity {
  if (state.talking !== null && state.talking.stoppedAt === null) return "hearing-you";
  const reply = activeReply(state);
  return reply !== null && reply.audioStartedAt !== null && reply.heardAt === null && !reply.cut ? "speaking" : "listening";
}

/** A reply joins those waiting, under the session's next key: at the end, or at the front. */
function queued(state: State, purpose: ReplyPurpose, requestId: number | null, place: "end" | "front" = "end", retries = 0): State {
  const replySeq = state.replySeq + 1;
  const reply: WaitingReply = { key: `vp_${replySeq}`, purpose, requestId, retries };
  return { ...state, replySeq, waitingReplies: place === "front" ? [reply, ...state.waitingReplies] : [...state.waitingReplies, reply] };
}

/**
 * N-1: whether the request being put together can be answered: none of its pieces awaits its words, at least
 * one has words that are not noise, or words the service could not write down (N-3), and the user is not talking.
 */
function requestReady(state: State): boolean {
  if (state.openRequest === null || talking(state)) return false;
  const pieces = state.openRequest.itemIds.map((itemId) => state.utterances.byId[itemId]);
  return pieces.every((piece) => piece.failed || piece.text !== null) && pieces.some((piece) => piece.failed || (piece.text !== null && !isNoise(piece.text)));
}

/** What the service is asked for with a reply. A reply to the user keeps the session's instructions and its tools. */
function replyRequest(state: State, reply: WaitingReply): Record<string, unknown> {
  const metadata = { vp: reply.key };
  if (reply.purpose === "script") throw new Error(`The reply "${reply.key}" is to say a script, and this session core has none to give it.`);
  // P-6: a reply nobody asked for is speech only: the greeting, and what follows a tool called outside a request.
  if (reply.purpose === "after-tool" && reply.requestId === null) return { metadata, tool_choice: "none" };
  if (reply.purpose !== "greeting") return { metadata };
  if (state.greetingInstructions === null) throw new Error(`The greeting "${reply.key}" has no instructions: its facts never arrived.`);
  return { metadata, tool_choice: "none", instructions: state.greetingInstructions };
}

/** Whether a reply of that purpose, for that request, is among those waiting. */
function waits(state: State, purpose: ReplyPurpose, requestId: number | null): boolean {
  return state.waitingReplies.some((reply) => reply.purpose === purpose && reply.requestId === requestId);
}

/** Whether a waiting reply may be asked for now, as far as it is itself concerned. */
function mayStart(state: State, reply: WaitingReply): boolean {
  // N-1: a request still open when its turn comes may have got another piece, whose words are not in yet.
  if (reply.purpose === "request" && state.openRequest?.id === reply.requestId) return requestReady(state);
  // One reply tells what all the tools of a request answered, so it waits for the last of them.
  const running = Object.values(state.toolCalls);
  if (reply.purpose === "after-tool") return !running.some((call) => call.requestId === reply.requestId);
  return true;
}

/**
 * Asks the service for the reply that waited longest among those that may start, when one may be asked for:
 * no reply is active, the service did not just refuse one, and the user is not talking, whatever the reply is
 * for. A request that can be answered gets its reply among those waiting first, and stays open until that
 * reply is asked for: what the user adds before then is the same request (N-1). The key goes out twice: the
 * service gives the metadata back with the reply it creates, and the event id with a refusal.
 */
export function startNextReply(state: State, at: number): Out {
  const open = state.openRequest;
  const answerable = open !== null && !waits(state, "request", open.id) && requestReady(state);
  const ready = answerable ? queued(state, "request", open.id) : state;
  if (ready.speech.activeKey !== null || ready.serviceBusySince !== null || talking(ready)) return same(ready);
  const next = ready.waitingReplies.find((reply) => mayStart(ready, reply));
  if (next === undefined) return same(ready);
  // The request is closed by its reply being asked for: what is committed from now on is the next request.
  const closing = next.purpose === "request" && open?.id === next.requestId;
  const started: State = {
    ...ready,
    speech: asked(ready.speech, { ...next, askedAt: at }),
    waitingReplies: ready.waitingReplies.filter((reply) => reply !== next),
    openRequest: closing ? null : open,
    answering: closing ? open : ready.answering,
  };
  const create = send({ type: "response.create", event_id: next.key, response: replyRequest(ready, next) });
  return { state: started, effects: [create] };
}

/** G-1, G-2: the greeting's facts arrived, null when the threads could not be read (G-3). It is asked for once. */
export function onGreetingFacts(state: State, facts: string | null): Out {
  if (state.greeting !== "asked" || state.greetingInstructions !== null) return same(state);
  return same(queued({ ...state, greetingInstructions: greetingInstructions(facts, state.style) }, "greeting", null));
}

/** A tool's answer, or what a call that was not run is told, as it goes into the service's conversation. */
function toolOutput(callId: string, output: string): Effect {
  return send({ type: "conversation.item.create", item: { type: "function_call_output", call_id: callId, output } });
}

/** The reply that tells what a request's tools answered joins those waiting, unless one already waits for it. */
function followedUp(state: State, requestId: number | null): State {
  return waits(state, "after-tool", requestId) ? state : queued(state, "after-tool", requestId);
}

/**
 * A tool answered. Its output goes into the service's conversation, and one more reply is asked for, to tell
 * the user: one for the request, however many tools it called, and only once the last of them has answered
 * (mayStart). Mute and end are the session's to do (run.ts only names them): a mute by voice also tells the
 * window, which holds the microphone (M-1).
 */
export function onToolDone(state: State, done: Extract<Event, { type: "tool.done" }>): Out {
  if (!Object.hasOwn(state.toolCalls, done.callId)) return same(state);
  const { [done.callId]: call, ...toolCalls } = state.toolCalls;
  const output = toolOutput(done.callId, done.output);
  const next = followedUp({ ...state, toolCalls }, call.requestId);
  // SE-5: the session ends once the voice has said its last words, in the reply now waiting (settled in step.ts).
  if (done.control === "end") return { state: { ...next, endingByVoice: true }, effects: [output] };
  if (done.control === "mute" && next.phase.kind === "live" && !next.phase.muted) {
    const mute: Effect = { type: "window.signal", signal: { kind: "mute", sessionId: next.sessionId, muted: true } };
    return { state: { ...next, phase: { ...next.phase, muted: true } }, effects: [output, mute] };
  }
  return { state: next, effects: [output] };
}

function onCommitted(before: State, itemId: string, at: number): Out {
  // What was committed is no longer being spoken.
  const state = quiet(before, itemId);
  const utterances = committed(state.utterances, itemId, at);
  const open = state.openRequest;
  if (open === null) {
    const requestSeq = state.requestSeq + 1;
    return same({ ...state, utterances, requestSeq, openRequest: { id: requestSeq, itemIds: [itemId] } });
  }
  const openRequest = open.itemIds.includes(itemId) ? open : { ...open, itemIds: [...open.itemIds, itemId] };
  return same({ ...state, utterances, openRequest });
}

function onWords(state: State, itemId: string, words: string): Out {
  const utterances = transcribed(state.utterances, itemId, words);
  if (!isNoise(words)) return { state: { ...state, utterances }, effects: [log("heard", "Heard", words)] };
  // N-1: noise leaves the service's conversation, so the model never hears it as a turn, and leaves the request.
  const open = state.openRequest;
  const itemIds = open === null ? [] : open.itemIds.filter((held) => held !== itemId);
  const openRequest = open === null || itemIds.length === 0 ? null : { ...open, itemIds };
  const ignored = log("ignored", "Ignored", words.trim() === "" ? null : words);
  return { state: { ...state, utterances, openRequest }, effects: [send({ type: "conversation.item.delete", item_id: itemId }), ignored] };
}

/**
 * A tool call that is not run is answered all the same, with one sentence in the shape of a tool's own refusal
 * (tools/run.ts), and followed up: otherwise the call stays open in the service's conversation and the user
 * hears nothing. `entry` is what the log keeps of it.
 */
function notRun(state: State, callId: string, requestId: number | null, sentence: string, entry: Effect): Out {
  const output = toolOutput(callId, JSON.stringify({ error: `${sentence} Nothing was looked up.` }));
  return { state: followedUp(state, requestId), effects: [entry, output] };
}

function onToolCall(state: State, event: ServiceEvent): Out {
  const callId = text(event.call_id);
  // Without its id a call cannot even be answered.
  if (callId === null) return unreadable(state, event, "call_id");
  // A call runs once, however often the service reports it.
  if (Object.hasOwn(state.toolCalls, callId)) return same(state);
  const requestId = replyOf(state.speech, text(event.response_id))?.requestId ?? null;
  const name = text(event.name);
  const args = text(event.arguments);
  const garbled = "That tool call could not be read.";
  if (name === null) return notRun(state, callId, requestId, garbled, unread(event, "name"));
  if (args === null) return notRun(state, callId, requestId, garbled, unread(event, "arguments as text"));
  // P-1, P-6: only a reply to something the user said may use a tool.
  if (requestId === null) {
    const outside = log("error", "A tool was called outside a request and was not run", name);
    const notAsked = "No tool can be used in this reply: the user has not asked for anything.";
    return notRun(state, callId, null, notAsked, outside);
  }
  const run: Effect = { type: "tool.run", callId, name, args, requestId };
  const toolCalls = { ...state.toolCalls, [callId]: { name, requestId } };
  return { state: { ...state, toolCalls }, effects: [log("lookup", "Looked up", name), run] };
}

/**
 * The service ended `reply` before any of its sound, and not as completed: mostly a sound in the moment before
 * the answer, for which the service cancels the answer. Nobody heard it, so it is asked for again, first among
 * those waiting and under a fresh key, UNHEARD_RETRIES times at most. A request is opened again with it: what
 * interrupted its reply joins it, or is dropped as noise (N-1). A reply whose tool will be followed up is left.
 */
function unheard(state: State, reply: Reply): Out {
  const { purpose, requestId } = reply;
  const running = Object.values(state.toolCalls).some((call) => call.requestId === requestId);
  if (requestId !== null && (running || waits(state, "after-tool", requestId))) return same(state);
  if (reply.retries >= UNHEARD_RETRIES) {
    const dropped = `The voice service ended it ${reply.retries + 1} times before it made a sound. It is not asked for again.`;
    return { state, effects: [log("error", "A reply was dropped", dropped)] };
  }
  const answering = state.answering;
  if (purpose !== "request" || answering === null || answering.id !== requestId) return same(queued(state, purpose, requestId, "front", reply.retries + 1));
  // What was said since is the same request now, so the reply that waited for it alone goes.
  const since = state.openRequest;
  const waitingReplies = state.waitingReplies.filter((held) => held.purpose !== "request" || held.requestId !== since?.id);
  const openRequest = { id: answering.id, itemIds: [...answering.itemIds, ...(since?.itemIds ?? [])] };
  return same(queued({ ...state, waitingReplies, openRequest }, purpose, requestId, "front", reply.retries + 1));
}

function onReplyDone(state: State, event: ServiceEvent, at: number): Out {
  const response = fields(event.response);
  const id = text(response.id);
  if (id === null) return unreadable(state, event, "response.id");
  const status = text(response.status) ?? "";
  const reply = replyOf(state.speech, id);
  const reason = text(fields(fields(response.status_details).error).message);
  const replyDone = reply === null ? state.replyDone : { key: reply.key, at };
  // Whatever reply this was, the service has none under way now.
  const closed: State = { ...state, speech: finished(state.speech, id, status), serviceBusySince: null, replyDone };
  const failed = status === "failed" ? [log("error", "A reply failed", reason)] : [];
  if (reply === null || reply.done || status === "completed" || reply.audioStartedAt !== null) return { state: closed, effects: failed };
  const again = unheard(closed, reply);
  return { state: again.state, effects: [...failed, ...again.effects] };
}

function onError(state: State, event: ServiceEvent, at: number): Out {
  const error = fields(event.error);
  const code = text(error.code);
  // The cancel lost the race with the reply's own end. The reply finished, which is all the cancel wanted.
  if (code === CANCEL_NOT_ACTIVE) return same(state);
  const named = text(error.event_id);
  const reply = activeReply(state);
  const awaited = reply !== null && reply.responseId === null ? reply : null;
  // The reply the service refused is the one asked for and not yet created. It goes back to the front under a
  // fresh key, so that a late report of the refused one being created cannot join it, and waits for the service
  // to report done the reply that was in its way.
  if (code === ACTIVE_RESPONSE && awaited !== null && (named === null || named === awaited.key)) {
    const released = { ...state, speech: refused(state.speech, awaited.key), serviceBusySince: at };
    return same(queued(released, awaited.purpose, awaited.requestId, "front", awaited.retries));
  }
  const message = text(error.message);
  const told = [code, message].filter((part) => part !== null).join(": ");
  // Refused for any other reason, by name: it will never be created, so it is let go now and not at its deadline.
  if (awaited !== null && named === awaited.key) {
    const entry = log("error", "The voice service refused a reply, and it was dropped", told === "" ? null : told);
    return { state: { ...state, speech: refused(state.speech, awaited.key) }, effects: [entry] };
  }
  return { state, effects: [log("error", "The voice service reported an error", told === "" ? null : told)] };
}

/**
 * What the relay knows of a reply's sound in the window: the service itself tells nothing of it. A cut is
 * passed on to the service as far as the reply was played, so that the model knows what the user did not hear.
 */
export function onSound(state: State, sound: Extract<Event, { type: "sound" }>): Out {
  const reply = replyOf(state.speech, sound.responseId);
  if (reply === null) return same(state);
  switch (sound.what) {
    case "started": {
      const sounding = spoke(state, audioStarted(state.speech, sound.responseId, sound.at));
      // G-2: the greeting is said once its sound started.
      return same(reply.purpose === "greeting" ? { ...sounding, greeting: "said" } : sounding);
    }
    case "ended":
      return same(spoke(state, audioEnded(state.speech, sound.responseId, sound.at)));
    case "cut": {
      const cut = spoke(state, audioCut(state.speech, sound.responseId));
      // No sound of it ever arrived: the service holds nothing of it to cut back.
      if (sound.itemId === null) return same(cut);
      const played = { type: "conversation.item.truncate", item_id: sound.itemId, content_index: 0, audio_end_ms: Math.floor(sound.playedMs) };
      return { state: cut, effects: [send(played)] };
    }
  }
}

/** One event from the session's connection to the service. An event the core does not read changes nothing. */
export function onService(state: State, event: ServiceEvent, at: number): Out {
  switch (event.type) {
    case "input_audio_buffer.speech_started": {
      const itemId = text(event.item_id);
      if (itemId === null) return unreadable(state, event, "item_id");
      const spoken = { itemId, startedAt: at, stoppedAt: null };
      return same({ ...state, utterances: speechStarted(state.utterances, itemId, at), talking: spoken });
    }
    case "input_audio_buffer.speech_stopped":
      // A stop that names no stretch is the stop of the one being spoken: a hold never released silences the voice.
      return same(stopped(state, text(event.item_id), at));
    case "input_audio_buffer.committed": {
      const itemId = text(event.item_id);
      return itemId === null ? unreadable(state, event, "item_id") : onCommitted(state, itemId, at);
    }
    case "conversation.item.input_audio_transcription.completed": {
      const itemId = text(event.item_id);
      const words = text(event.transcript);
      if (itemId === null) return unreadable(state, event, "item_id");
      return words === null ? unreadable(state, event, "transcript") : onWords(state, itemId, words);
    }
    case "conversation.item.input_audio_transcription.failed": {
      const itemId = text(event.item_id);
      if (itemId === null) return unreadable(state, event, "item_id");
      // N-3: the words are unknown, and the reply may still start: the model answers from the sound, as conversation.
      return { state: { ...state, utterances: transcriptFailed(state.utterances, itemId) }, effects: [log("heard", "Heard words that could not be written down", null)] };
    }
    case "response.created": {
      const response = fields(event.response);
      const id = text(response.id);
      // The service never answers by itself here: a reply it creates without the key, while one awaits its
      // creation, can only be that one.
      const awaited = activeReply(state);
      const key = text(fields(response.metadata).vp) ?? (awaited !== null && awaited.responseId === null ? awaited.key : null);
      if (id === null) return unreadable(state, event, "response.id");
      // A reply without a key of this session's is not one it asked for, and a key it no longer holds was refused.
      const speech = key === null ? state.speech : created(state.speech, key, id);
      return same(key === null || speech === state.speech ? state : { ...state, speech, replyCreated: { key, at } });
    }
    case "response.output_audio_transcript.done": {
      const words = text(event.transcript);
      const id = text(event.response_id);
      if (words === null) return unreadable(state, event, "transcript");
      if (words.trim() === "") return same(state);
      // D-1: what the voice said is logged whichever reply said it.
      return { state: id === null ? state : spoke(state, saidWords(state.speech, id, words)), effects: [log("said", "Said", words)] };
    }
    case "response.function_call_arguments.done":
      return onToolCall(state, event);
    case "response.done":
      return onReplyDone(state, event, at);
    case "error":
      return onError(state, event, at);
    default:
      return same(state);
  }
}
