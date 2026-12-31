// The session core's second part: hearing the user, answering, the greeting and the tools. Like the first
// part it is pure: the session as it is and one thing that happened go in, the session as it now is and what
// its shell must do come out. step.ts dispatches to it, and decides what follows each change (settled there).
//
// The service never answers by itself. Every reply is asked for here, under a key of this session's own, one
// at a time: a reply is active from the moment it is asked for until the service reported it done and its
// sound is over, and until then every other reply waits its turn.
import type { Activity } from "../../shared/protocol";
import { greetingInstructions } from "../instructions";
import { type Reply, type ReplyPurpose, type Speech, asked, audioCleared, audioEnded, audioStarted, created, finished, refused, saidWords } from "./speech";
import type { Effect, Event, LogKind, Out, ServiceEvent, State } from "./types";
import { committed, speechStarted, transcribed, transcriptFailed } from "./utterances";
import { isNoise } from "./words";

/** How long the service has to start a reply it was asked for. After that the reply is dropped, not asked for again. */
export const REPLY_START_TIMEOUT_MS = 20_000;
/** How long a reply's sound has to end, or be cleared, once the service reported the reply done. */
export const AUDIO_END_TIMEOUT_MS = 5 * 60_000;

/** The service's code for a response.create it refused because a reply is under way. */
const ACTIVE_RESPONSE = "conversation_already_has_active_response";

type WaitingReply = State["waitingReplies"][number];

function same(state: State): Out {
  return { state, effects: [] };
}

function send(event: Record<string, unknown>): Effect {
  return { type: "service.send", event };
}

function log(kind: LogKind, title: string, text: string | null): Effect {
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

function activeReply(state: State): Reply | null {
  return state.speech.activeKey === null ? null : state.speech.byKey[state.speech.activeKey];
}

/** The reply an event of the service belongs to: the one it names, or the active one when it names none. */
function replyOf(state: State, responseId: string | null): Reply | null {
  if (responseId === null) return activeReply(state);
  return Object.values(state.speech.byKey).find((reply) => reply.responseId === responseId) ?? null;
}

/** The user is talking: the service heard a stretch of speech begin, and neither heard it stop nor committed it. */
function talking(state: State): boolean {
  return state.talkingItemId !== null;
}

/** The stretch of speech `itemId` is over. Null stands for whichever stretch is being spoken. */
function quiet(state: State, itemId: string | null): State {
  if (state.talkingItemId === null) return state;
  return itemId === null || itemId === state.talkingItemId ? { ...state, talkingItemId: null } : state;
}

/** SE-6: what a live session is doing. The user's voice wins over a reply still playing under it. */
export function activityOf(state: State): Activity {
  if (talking(state)) return "hearing-you";
  const reply = activeReply(state);
  return reply !== null && reply.audioStartedAt !== null && reply.heardAt === null && !reply.cut ? "speaking" : "listening";
}

/** A reply joins those waiting, under the session's next key: at the end, or at the front. */
function queued(state: State, purpose: ReplyPurpose, requestId: number | null, place: "end" | "front" = "end"): State {
  const replySeq = state.replySeq + 1;
  const reply: WaitingReply = { key: `vp_${replySeq}`, purpose, requestId };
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
  if (ready.speech.activeKey !== null || ready.serviceBusy || talking(ready)) return same(ready);
  const next = ready.waitingReplies.find((reply) => mayStart(ready, reply));
  if (next === undefined) return same(ready);
  const started: State = {
    ...ready,
    speech: asked(ready.speech, { ...next, askedAt: at }),
    waitingReplies: ready.waitingReplies.filter((reply) => reply !== next),
    // The request is closed by its reply being asked for: what is committed from now on is the next request.
    openRequest: next.purpose === "request" && open?.id === next.requestId ? null : open,
  };
  const create = send({ type: "response.create", event_id: next.key, response: replyRequest(ready, next) });
  return { state: started, effects: [create] };
}

/** When the active reply must have moved on, whatever else happens; null when no deadline runs. */
export function replyDeadline(state: State): number | null {
  const reply = activeReply(state);
  if (reply === null) return null;
  if (reply.responseId === null) return reply.askedAt + REPLY_START_TIMEOUT_MS;
  if (reply.done && reply.audioStartedAt !== null && state.replyDone?.key === reply.key) return state.replyDone.at + AUDIO_END_TIMEOUT_MS;
  return null;
}

/** Releases the active reply once its deadline has passed, so that the replies behind it are not held for good. */
export function onDeadlines(state: State, at: number): Out {
  const reply = activeReply(state);
  const deadline = replyDeadline(state);
  if (reply === null || deadline === null || at < deadline) return same(state);
  if (reply.responseId === null) {
    const dropped = `The voice service did not start a reply within ${REPLY_START_TIMEOUT_MS / 1000} seconds. The reply was dropped.`;
    return { state: { ...state, speech: refused(state.speech, reply.key) }, effects: [log("error", "A reply did not start", dropped)] };
  }
  // Its sound never ended as far as the service told, so it does not count as heard.
  const unheard = `The voice service did not report the end of a reply's sound within ${AUDIO_END_TIMEOUT_MS / 60_000} minutes. The reply counts as not heard.`;
  return { state: { ...state, speech: audioCleared(state.speech, reply.responseId) }, effects: [log("error", "A reply's sound did not end", unheard)] };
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
  const requestId = replyOf(state, text(event.response_id))?.requestId ?? null;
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

function onReplyDone(state: State, event: ServiceEvent, at: number): Out {
  const response = fields(event.response);
  const id = text(response.id);
  if (id === null) return unreadable(state, event, "response.id");
  const status = text(response.status) ?? "";
  const reply = replyOf(state, id);
  const reason = text(fields(fields(response.status_details).error).message);
  return {
    // Whatever reply this was, the service has none under way now.
    state: { ...state, speech: finished(state.speech, id, status), serviceBusy: false, replyDone: reply === null ? state.replyDone : { key: reply.key, at } },
    effects: status === "failed" ? [log("error", "A reply failed", reason)] : [],
  };
}

function onError(state: State, event: ServiceEvent): Out {
  const error = fields(event.error);
  const code = text(error.code);
  const named = text(error.event_id);
  const reply = activeReply(state);
  // The reply the service refused is the one asked for and not yet created. It goes back to the front under a
  // fresh key, so that a late report of the refused one being created cannot join it, and waits for the service
  // to report done the reply that was in its way.
  if (code === ACTIVE_RESPONSE && reply !== null && reply.responseId === null && (named === null || named === reply.key)) {
    const released = { ...state, speech: refused(state.speech, reply.key), serviceBusy: true };
    return same(queued(released, reply.purpose, reply.requestId, "front"));
  }
  const message = text(error.message);
  const told = [code, message].filter((part) => part !== null).join(": ");
  return { state, effects: [log("error", "The voice service reported an error", told === "" ? null : told)] };
}

/** One event from the service's control connection. An event the core does not read changes nothing. */
export function onService(state: State, event: ServiceEvent, at: number): Out {
  switch (event.type) {
    case "input_audio_buffer.speech_started": {
      const itemId = text(event.item_id);
      if (itemId === null) return unreadable(state, event, "item_id");
      return same({ ...state, utterances: speechStarted(state.utterances, itemId, at), talkingItemId: itemId });
    }
    case "input_audio_buffer.speech_stopped":
      // A stop that names no stretch ends the one being spoken: a hold that is never released silences the voice.
      return same(quiet(state, text(event.item_id)));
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
      const key = text(fields(response.metadata).vp);
      if (id === null) return unreadable(state, event, "response.id");
      // A reply without a key of this session's is not one it asked for, and a key it no longer holds was refused.
      return key === null ? same(state) : same(spoke(state, created(state.speech, key, id)));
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
    case "output_audio_buffer.started": {
      const id = text(event.response_id);
      // G-2: the greeting is said once its sound started.
      const sounding = spoke(state, audioStarted(state.speech, id, at));
      return same(replyOf(state, id)?.purpose === "greeting" && state.greeting !== "said" ? { ...sounding, greeting: "said" } : sounding);
    }
    case "output_audio_buffer.stopped":
      return same(spoke(state, audioEnded(state.speech, text(event.response_id), at)));
    case "output_audio_buffer.cleared":
      // N-2: the user talked over the reply. It is cut, and nothing is said again.
      return same(spoke(state, audioCleared(state.speech, text(event.response_id))));
    case "error":
      return onError(state, event);
    default:
      return same(state);
  }
}
