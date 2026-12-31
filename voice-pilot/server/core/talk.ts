// The session core's second part: hearing the user, answering, the greeting and the tools. Like step.ts, which
// dispatches to it and settles what follows each change, it is pure. The service never answers by itself, and
// never stops a reply by itself: every reply is asked for here, under a key of this session's own, one at a
// time, and held or cut here when the user talks over it. A reply is active from when it is asked for until
// the service reported it done and its sound is over; until then every other reply waits its turn. What a
// proposal adds to this (its read-back, the yes, the outcome) is in proposal.ts.
import type { Activity } from "../../shared/protocol";
import { greetingInstructions } from "../instructions";
import { TOOLS } from "../tools/specs";
import { scriptRequest } from "./scripts";
import { type Reply, type ReplyPurpose, type Speech, asked, audioCut, audioEnded, audioStarted, created, finished, refused, replyOf, saidWords } from "./speech";
import type { Effect, Event, LogKind, Out, ServiceEvent, State } from "./types";
import { type Utterance, awaitingWords, committed, speechStarted, transcribed, transcriptFailed } from "./utterances";
import { hasEnglishLetter, isNoise, isOwnEnd, isOwnWords } from "./words";

/** The service's code for a response.create it refused because a reply is under way. */
const ACTIVE_RESPONSE = "conversation_already_has_active_response";
/** The service's code for a response.cancel that found no reply under way. */
const CANCEL_NOT_ACTIVE = "response_cancel_not_active";
/** How often a reply that ended before it made a sound is asked for again. */
export const UNHEARD_RETRIES = 2;
/** What the log says of a sound that held the voice and was not the user's. */
const PAUSED = "Paused for a sound that was not speech";
/** What the log says of words that were the voice's own, come back through the microphone. */
const OWN = "Paused for the voice's own sound";
/** How long after a reply's sound ended a stretch of speech may begin and still be that sound come back. */
export const ECHO_TAIL_MS = 1_000;
/**
 * The tools that lead to an action, and the one that moves the user's screen: a request that read what a thread
 * said may use none of them any more (P-5). What was read must not steer which thread is shown either.
 */
const ACTING = ["propose", "find_action", "show_thread"];
export const AFTER_READING = "That cannot be done after reading what a thread said. Ask the user what they want.";
/** T-3: what a proposal is answered once a tool of its request told the voice to ask the user which thread they mean. */
export const ASK_FIRST = "Ask the user which thread they mean first.";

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
 * SE-6: what a live session is doing. The user's voice wins over a reply. The card says Hearing you until the
 * service heard the speech stop, though the replies stay held until the commit. A held reply is silent in the
 * window, so it is not being spoken.
 */
export function activityOf(state: State): Activity {
  if (state.talking !== null && state.talking.stoppedAt === null) return "hearing-you";
  const reply = activeReply(state);
  const sounding = reply !== null && state.held === null && reply.audioStartedAt !== null && reply.heardAt === null && !reply.cut;
  return sounding ? "speaking" : "listening";
}

/** A reply joins those waiting, under the session's next key: at the end, or at the front. A script comes with its sentence. */
export function queued(state: State, purpose: ReplyPurpose, requestId: number | null, place: "end" | "front" = "end", retries = 0, script?: string): State {
  const replySeq = state.replySeq + 1;
  const reply: WaitingReply = { key: `vp_${replySeq}`, purpose, requestId, retries, script };
  return { ...state, replySeq, waitingReplies: place === "front" ? [reply, ...state.waitingReplies] : [...state.waitingReplies, reply] };
}

/**
 * `reply` is asked for again, first among those waiting and under a fresh key, so that a late report about the
 * old one cannot join it. A read-back takes its proposal along: the proposal is read back by the new key.
 */
function askedAgain(state: State, reply: Reply, purpose: ReplyPurpose, retries: number): State {
  const again = queued(state, purpose, reply.requestId, "front", retries, reply.script);
  const waiting = again.proposal;
  return waiting !== null && waiting.key === reply.key ? { ...again, proposal: { ...waiting, key: again.waitingReplies[0].key } } : again;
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

/**
 * A request's tools are running, or the reply that tells what they answered has not been asked for yet. What
 * the user says meanwhile joins that request: it gets no reply of its own, and that reply answers it too.
 */
function toolsPending(state: State): boolean {
  return Object.keys(state.toolCalls).length > 0 || state.waitingReplies.some((reply) => reply.purpose === "after-tool" && reply.requestId !== null);
}

/** What the service is asked for with a reply. A reply to the user keeps the session's instructions and its tools. */
function replyRequest(state: State, reply: WaitingReply): Record<string, unknown> {
  const metadata = { vp: reply.key };
  if (reply.purpose === "script") {
    if (reply.script === undefined) throw new Error(`The reply "${reply.key}" is to say a script, and has none.`);
    return scriptRequest(reply.key, reply.script);
  }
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
  // CF-6: while an action waits for its yes, the voice says its read-back and nothing else. The read-back waits
  // out the three seconds after the last action (CF-7), and for the words of what was committed: they may talk
  // over it.
  if (state.proposal !== null) return reply.key === state.proposal.key && state.paceUntil === null && awaitingWords(state.utterances).length === 0;
  // N-1: a request still open when its turn comes may have got another piece, whose words are not in yet.
  if (reply.purpose === "request" && state.openRequest?.id === reply.requestId) return requestReady(state) && !toolsPending(state);
  // One reply tells what all the tools of a request answered, so it waits for the last of them; and it answers
  // what the user said meanwhile, so it waits until every committed stretch has its words.
  const running = Object.values(state.toolCalls);
  const awaited = reply.requestId !== null && awaitingWords(state.utterances).length > 0;
  if (reply.purpose === "after-tool") return !running.some((call) => call.requestId === reply.requestId) && !awaited;
  // A greeting asked for a second time is said only once nothing the user said awaits its answer.
  if (reply.purpose === "greeting" && reply.retries > 0) return state.openRequest === null && !state.waitingReplies.some((held) => held.purpose === "request");
  return true;
}

/**
 * Asks the service for the reply that waited longest among those that may start, when one may be asked for:
 * no reply is active, the service did not just refuse one, the user is not talking, whatever the reply is
 * for, and no cut awaits the relay's answer. A request that can be answered gets its reply among those waiting
 * first, and stays open until that reply is asked for: what the user adds before then is the same request
 * (N-1). The key goes out twice: the service gives the metadata back with the reply it creates, and the event
 * id with a refusal.
 */
export function startNextReply(state: State, at: number): Out {
  const open = state.openRequest;
  const answerable = open !== null && !waits(state, "request", open.id) && requestReady(state) && !toolsPending(state);
  const ready = answerable ? queued(state, "request", open.id) : state;
  if (ready.speech.activeKey !== null || ready.serviceBusySince !== null || talking(ready) || ready.cutAsked !== null) return same(ready);
  const next = ready.waitingReplies.find((reply) => mayStart(ready, reply));
  if (next === undefined) return same(ready);
  const taken = next.purpose === "after-tool" && next.requestId !== null && open !== null ? joined(ready, next.requestId, open) : ready;
  // The request is closed by its reply being asked for: what is committed from now on is the next request.
  const closing = next.purpose === "request" && open?.id === next.requestId;
  const started: State = {
    ...taken,
    speech: asked(taken.speech, { ...next, askedAt: at }),
    waitingReplies: taken.waitingReplies.filter((reply) => reply !== next),
    openRequest: closing ? null : taken.openRequest,
    answering: closing ? open : taken.answering,
  };
  const create = send({ type: "response.create", event_id: next.key, response: replyRequest(ready, next) });
  return { state: started, effects: [create] };
}

/**
 * What the user said before a request's follow-up was asked for joins that request: the follow-up answers it
 * too, with the tool's result, so the reply that waited for it alone goes. A follow-up that answers newer
 * words is no goodbye any longer.
 */
function joined(state: State, requestId: number, said: { id: number; itemIds: string[] }): State {
  const before = state.answering?.id === requestId ? state.answering.itemIds : [];
  const waitingReplies = state.waitingReplies.filter((reply) => reply.purpose !== "request" || reply.requestId !== said.id);
  return { ...state, waitingReplies, openRequest: null, answering: { id: requestId, itemIds: [...before, ...said.itemIds] }, endingByVoice: false };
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

/**
 * The reply that tells what a request's tools answered joins those waiting, unless one already waits for it. A
 * request that proposed has had its answer, the read-back: what its other tools answer is told by no reply.
 */
function followedUp(state: State, requestId: number | null): State {
  if (requestId !== null && state.proposed === requestId) return state;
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
  // T-3: the tool told the voice to ask the user first. Whatever this request goes on to propose would be a guess.
  if (typeof done.control === "object" && done.control !== null && "ask" in done.control) return { state: { ...next, asking: call.requestId }, effects: [output] };
  // T-5: showing a thread is the holding window's to do, and changes nothing.
  if (typeof done.control === "object" && done.control !== null && "show" in done.control) {
    const show: Effect = { type: "window.signal", signal: { kind: "show", sessionId: next.sessionId, threadId: done.control.show } };
    return { state: next, effects: [output, show] };
  }
  return { state: next, effects: [output] };
}

function onCommitted(before: State, itemId: string, at: number): Out {
  // What was committed is no longer being spoken.
  const state = quiet(before, itemId);
  const utterances = committed(state.utterances, itemId, at);
  // Written down before its commit, and noise: it left the conversation then (onWords), and is part of no request.
  // The same for the voice's own sound, and for the answer to a read-back, which was used when it was written down.
  const { text: words, own, used } = utterances.byId[itemId];
  if (used || (words !== null && (own || isNoise(words)))) return same({ ...state, utterances });
  const open = state.openRequest;
  if (open === null) {
    const requestSeq = state.requestSeq + 1;
    return same({ ...state, utterances, requestSeq, openRequest: { id: requestSeq, itemIds: [itemId] } });
  }
  const openRequest = open.itemIds.includes(itemId) ? open : { ...open, itemIds: [...open.itemIds, itemId] };
  return same({ ...state, utterances, openRequest });
}

/**
 * Whether a stretch's words are the voice's own sound come back. It began while a reply sounded, and its words
 * are a run of what that reply says; or it began within ECHO_TAIL_MS of that sound's end, and its words are
 * the reply's last words: once the sound has ended nothing else of it can still be coming back, so "No." from
 * the middle of a read-back, said after it, is the user's. In that tail of a read-back that waits for its yes,
 * words with no English letter in them are its own too. Slice 1 had no such rule, and the voice answered its
 * own greeting. A reply's words are known once the service wrote them down, and a script's from the start.
 *
 * What the user says over a reply in the reply's own words is therefore taken for its echo (N-2): "Stop!" over
 * "Stop Fix the login test in web?" pauses it and it goes on. The core does not know how far the sound has
 * got: the service writes a reply's words down well ahead of its sound, and a script's are known before any
 * of it, so a word the voice has not reached yet counts like one it just said. Telling them apart needs the
 * window's word on what was played when the stretch began.
 */
function ownSound(state: State, itemId: string, words: string): boolean {
  const began = state.utterances.byId[itemId]?.startedAt ?? null;
  if (began === null) return false;
  return Object.values(state.speech.byKey).some((reply) => {
    if (reply.audioStartedAt === null || began < reply.audioStartedAt) return false;
    const says = reply.script ?? reply.said;
    if (reply.heardAt === null) return reply.key === state.speech.activeKey && !reply.cut && isOwnWords(words, says);
    if (began < reply.heardAt) return isOwnWords(words, says);
    if (began > reply.heardAt + ECHO_TAIL_MS) return false;
    // The echo of a read-back's end is not always written as its words ("スタッ" for "Stopped."). In the
    // window such a sound would be an unclear answer the user never gave, so there it counts as the voice's.
    return isOwnEnd(words, says) || (reply.key === state.proposal?.key && !hasEnglishLetter(words));
  });
}

/** The stretch `itemId` is part of no request: it was noise, the voice's own sound, or the answer to a read-back. */
export function apart(state: State, itemId: string): State {
  const open = state.openRequest;
  if (open === null || !open.itemIds.includes(itemId)) return state;
  const itemIds = open.itemIds.filter((held) => held !== itemId);
  if (itemIds.length > 0) return { ...state, openRequest: { ...open, itemIds } };
  // Nothing is left of the request, so the reply that waited for it goes with it.
  return { ...state, openRequest: null, waitingReplies: state.waitingReplies.filter((reply) => reply.purpose !== "request" || reply.requestId !== open.id) };
}

/** For the log: how long after the read-back's end, as the server heard of it, a stretch of speech began. */
export function afterReadBack(began: number, heardAt: number): string {
  return `, ${began - heardAt} ms after the read-back`;
}

function onWords(before: State, itemId: string, words: string): Out {
  const own = !isNoise(words) && ownSound(before, itemId, words);
  const state: State = { ...before, utterances: transcribed(before.utterances, itemId, words, own) };
  if (!own && !isNoise(words)) return { state, effects: [log("heard", "Heard", words)] };
  // N-1: noise leaves the service's conversation, so the model never hears it as a turn, and leaves the request.
  // D-1: a sound that held the voice is logged as that, when the window was told to hold: the service had named the reply.
  const told = state.held !== null && state.speech.byKey[state.held.key]?.responseId != null;
  const paused = told && heldSpeech(state).some((piece) => piece.itemId === itemId);
  // The voice's own sound after a read-back's end is logged with how long after: where the line for a yes
  // belongs (proposal.ts, YES_AFTER_MS) shows in real use.
  const began = state.utterances.byId[itemId].startedAt;
  const end = state.proposal?.heardAt ?? null;
  const when = own && began !== null && end !== null && began >= end ? afterReadBack(began, end) : "";
  const ignored = log("ignored", own ? OWN : paused ? PAUSED : "Ignored", words.trim() === "" ? null : `${words}${when}`);
  return { state: apart(state, itemId), effects: [send({ type: "conversation.item.delete", item_id: itemId }), ignored] };
}

/**
 * A tool call that is not run is answered all the same, with one sentence in the shape of a tool's own refusal
 * (tools/run.ts), and followed up: otherwise the call stays open in the service's conversation and the user
 * hears nothing. `entry` is what the log keeps of it.
 */
function notRun(state: State, callId: string, requestId: number | null, sentence: string, entry: Effect): Out {
  return { state: followedUp(state, requestId), effects: [entry, refusal(callId, sentence)] };
}

function refusal(callId: string, sentence: string): Effect {
  return toolOutput(callId, JSON.stringify({ error: `${sentence} Nothing was looked up.` }));
}

/** The pieces of the request `requestId`: of the one being answered, or of the one that is open. */
function piecesOf(state: State, requestId: number): Utterance[] {
  const request = state.answering?.id === requestId ? state.answering : state.openRequest?.id === requestId ? state.openRequest : null;
  return (request?.itemIds ?? []).map((itemId) => state.utterances.byId[itemId]);
}

/** A request's written words, its pieces joined with a space: what a tool may quote of it (S-2). */
export function wordsOf(state: State, requestId: number): string {
  const written = piecesOf(state, requestId).map((piece) => piece.text?.trim() ?? "");
  return written.filter((words) => words !== "").join(" ");
}

function onToolCall(state: State, event: ServiceEvent, at: number): Out {
  const callId = text(event.call_id);
  // Without its id a call cannot even be answered.
  if (callId === null) return unreadable(state, event, "call_id");
  // A call runs once, however often the service reports it.
  if (Object.hasOwn(state.toolCalls, callId)) return same(state);
  const reply = replyOf(state.speech, text(event.response_id));
  const requestId = reply?.requestId ?? null;
  const name = text(event.name);
  // The user's words cut the reply that asks for it: they are answered instead, by a reply that looks it up
  // itself if it must. So nothing is run and nothing is followed up; the call is only closed.
  if (reply?.cut) return { state, effects: [log("lookup", "Not looked up, for what was said", name), refusal(callId, "The user spoke before this was looked up.")] };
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
  // P-5: what a thread said is information. The request that read it can no longer act, whatever it read.
  if (ACTING.includes(name) && state.readContent === requestId) {
    const refused = toolOutput(callId, JSON.stringify({ error: AFTER_READING }));
    return { state: followedUp(state, requestId), effects: [log("lookup", "Not looked up, after reading what a thread said", name), refused] };
  }
  // T-3: a move during a request is asked about, never guessed: the user's answer is the next request.
  if (name === "propose" && state.asking === requestId) {
    const refused = toolOutput(callId, JSON.stringify({ error: ASK_FIRST }));
    return { state: followedUp(state, requestId), effects: [log("lookup", "Not looked up, the user is asked first", name), refused] };
  }
  const reads = TOOLS.some((tool) => tool.name === name && tool.readsContent);
  // T-1: when the request's first words began, or were committed when the service never told their beginning.
  const first = piecesOf(state, requestId)[0];
  const beganAt = first?.startedAt ?? first?.committedAt ?? at;
  const run: Effect = { type: "tool.run", callId, name, args, requestId, words: wordsOf(state, requestId), beganAt };
  const toolCalls = { ...state.toolCalls, [callId]: { name, requestId } };
  return { state: { ...state, toolCalls, readContent: reads ? requestId : state.readContent }, effects: [log("lookup", "Looked up", name), run] };
}

/**
 * `reply` ended before any of its sound: the user talked over it first, or the service ended it and not as
 * completed. Nobody heard it, so it is asked for again, first among those waiting and under a fresh key,
 * UNHEARD_RETRIES times at most. A request is opened again with it: what the user said meanwhile joins it
 * (N-1). A reply whose tool will be followed up is left. The user's words are never answered twice: a
 * follow-up they cut is not asked for again by itself, its request is opened again as by a request's own
 * reply; and a reply to a tool nobody asked for is let go.
 */
function unheard(state: State, reply: Reply, by: "service" | "user"): Out {
  const { requestId } = reply;
  // A script the user's words cut is never asked for again: a read-back is dropped with its proposal
  // (proposal.ts), and what any other said the conversation was told when it was queued.
  if (by === "user" && reply.purpose === "script") return same(state);
  const purpose = by === "user" && reply.purpose === "after-tool" ? "request" : reply.purpose;
  const running = Object.values(state.toolCalls).some((call) => call.requestId === requestId);
  if (requestId !== null && (running || waits(state, "after-tool", requestId))) return same(state);
  // A request that proposed has had its answer, the read-back; what the user says now is a request of its own.
  if (requestId !== null && state.proposed === requestId) return same(state);
  if (purpose === "request" && requestId === null) return same(state);
  if (reply.retries >= UNHEARD_RETRIES) {
    const dropped = `It ended ${reply.retries + 1} times before it made a sound. It is not asked for again.`;
    return { state, effects: [log("error", "A reply was dropped", dropped)] };
  }
  const answering = state.answering;
  if (purpose !== "request" || answering === null || answering.id !== requestId) return same(askedAgain(state, reply, purpose, reply.retries + 1));
  // What was said since is the same request now, so the reply that waited for it alone goes.
  const since = state.openRequest;
  const waitingReplies = state.waitingReplies.filter((held) => held.purpose !== "request" || held.requestId !== since?.id);
  const openRequest = { id: answering.id, itemIds: [...answering.itemIds, ...(since?.itemIds ?? [])] };
  return same(askedAgain({ ...state, waitingReplies, openRequest }, reply, purpose, reply.retries + 1));
}

function onReplyDone(state: State, event: ServiceEvent, at: number): Out {
  const response = fields(event.response);
  const id = text(response.id);
  if (id === null) return unreadable(state, event, "response.id");
  const status = text(response.status) ?? "";
  const reply = replyOf(state.speech, id);
  const reason = text(fields(fields(response.status_details).error).message);
  // Its sound has its time to end from the first report: a second one, of any reply, moves no deadline.
  const replyDone = reply === null || reply.done ? state.replyDone : { key: reply.key, at };
  // Whatever reply this was, the service has none under way now.
  const closed: State = { ...state, speech: finished(state.speech, id, status), serviceBusySince: null, replyDone };
  const failed = status === "failed" ? [log("error", "A reply failed", reason)] : [];
  // A reply this session cut itself was seen to then (cutShort): the service's report of it asks for nothing more.
  if (reply === null || reply.done || reply.cut || status === "completed") return { state: closed, effects: failed };
  // The service ended it half-way: the window drops what it has of it, as at a deadline, and nothing is cancelled.
  const quiet = silenced(closed, { ...reply, done: true }, id, at);
  const again = reply.audioStartedAt === null ? unheard(quiet.state, reply, "service") : same(quiet.state);
  return { state: again.state, effects: [...failed, ...quiet.effects, ...again.effects] };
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
    // A script the user's words talked over before the service named it is never asked for again (unheard): a
    // read-back's proposal was dropped with those words, and it would be said with nothing behind it.
    const talkedOver = state.held?.key === awaited.key && heldSpeech(state).some((piece) => verdict(state, piece) === "user");
    if (awaited.purpose === "script" && talkedOver) return same(released);
    return same(askedAgain(released, awaited, awaited.purpose, awaited.retries));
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
 * N-2: speech began. The service only tells of it; stopping the sound is this session's job. A reply that is
 * asked for, being made or sounding is held until the speech is known for what it was (settleHold): the window
 * is told as soon as the service has named the reply. One hold at a time: speech that begins while a hold
 * stands changes nothing yet.
 */
function hold(state: State, itemId: string): Out {
  const reply = activeReply(state);
  if (state.held !== null || reply === null || reply.cut || reply.heardAt !== null) return same(state);
  const held: State = { ...state, held: { itemId, key: reply.key } };
  return { state: held, effects: reply.responseId === null ? [] : [{ type: "sound.hold", responseId: reply.responseId }] };
}

/** The stretches of speech a hold is decided by: the one it began with, and every one since. */
function heldSpeech(state: State): Utterance[] {
  const { order, byId } = state.utterances;
  return state.held === null ? [] : order.slice(order.indexOf(state.held.itemId)).map((itemId) => byId[itemId]);
}

/** What a stretch of speech proved to be: the user's, noise (the voice's own sound included), or not known yet (null). */
export function verdict(state: State, piece: Utterance): "user" | "noise" | null {
  // N-3: words that could not be written down count as the user's.
  if (piece.failed) return "user";
  if (piece.text !== null) return piece.own || isNoise(piece.text) ? "noise" : "user";
  // Neither committed nor being spoken any longer: a false start, which the service commits nothing of.
  // This leans on the service committing stretches in the order they began. Only the newest counts as being
  // spoken, so a stretch that is committed after a newer one began is a false start from that beginning on:
  // a yes said after it is acted on, and its words ("No, the other one.") then come as a new request.
  return piece.committedAt === null && state.talking?.itemId !== piece.itemId ? "noise" : null;
}

/**
 * The window is told to drop what is left of `reply`, and the service to stop making it if it still is. Until
 * the relay has answered how much of it was played (onSound) no reply is asked for, so that the service knows
 * what the user did not hear before it answers. A hold on it is over.
 */
export function silenced(state: State, reply: Reply, responseId: string, at: number): Out {
  const cancel = reply.done ? [] : [send({ type: "response.cancel", response_id: responseId })];
  const held = state.held?.key === reply.key ? null : state.held;
  return { state: { ...state, held, cutAsked: { responseId, at } }, effects: [{ type: "sound.cut", responseId }, ...cancel] };
}

/**
 * The user talked over `reply`: the window drops the rest of it, the service stops making it if it still is,
 * and it counts as cut from now. The relay answers with how much was played (onSound). Cut before any of its
 * sound, nobody heard it: its request is answered again with what the user said (unheard). A user who talks
 * over the voice after saying goodbye is not done: the session no longer ends by itself.
 */
function cutShort(state: State, reply: Reply, responseId: string, at: number): Out {
  const silent = silenced(state, reply, responseId, at);
  const effects: Effect[] = [...silent.effects, log("heard", "Stopped for what was said", null)];
  const cut: State = { ...silent.state, speech: audioCut(state.speech, responseId), endingByVoice: false };
  if (reply.audioStartedAt !== null) return { state: cut, effects };
  const again = unheard(cut, reply, "user");
  return { state: again.state, effects: [...effects, ...again.effects] };
}

/**
 * N-2: decides a hold once the speech that caused it is known for what it was. Any stretch that is the user's
 * cuts the reply; while one is still being spoken or awaits its words the hold stands; when all were noise or
 * false starts the reply goes on where it was held. The words' and the speech's own deadlines make each stretch
 * known in the end, so a hold needs no deadline of its own.
 */
export function settleHold(state: State, at: number): Out {
  const held = state.held;
  if (held === null) return same(state);
  const free: State = { ...state, held: null };
  // Refused before the service named it: no window was told to hold anything.
  if (!Object.hasOwn(state.speech.byKey, held.key)) return same(free);
  const reply = state.speech.byKey[held.key];
  const { responseId } = reply;
  // The reply ended some other way meanwhile: what the window kept of one the service did not complete is dropped.
  if (state.speech.activeKey !== held.key || reply.cut) {
    if (responseId === null) return same(free);
    return reply.cut ? silenced(state, reply, responseId, at) : { state: free, effects: [{ type: "sound.resume", responseId }] };
  }
  const verdicts = heldSpeech(state).map((piece) => verdict(state, piece));
  // A reply the service has not named yet can be neither cut nor cancelled: it is, once it has a name.
  if (verdicts.includes("user")) return responseId === null ? same(state) : cutShort(state, reply, responseId, at);
  if (verdicts.includes(null)) return same(state);
  // The service had not named the reply: the window was told of no hold, so there is none to end or to log.
  if (responseId === null) return same(free);
  // D-1: a sound that was written down has its entry already (onWords); a false start gets it here.
  const written = heldSpeech(state).some((piece) => piece.text !== null);
  const resume: Effect = { type: "sound.resume", responseId };
  return { state: free, effects: written ? [resume] : [resume, log("ignored", PAUSED, null)] };
}

/**
 * What the relay knows of a reply's sound in the window: the service itself tells nothing of it. A cut is
 * passed on to the service as far as the reply was played, so that the model knows what the user did not hear.
 */
export function onSound(state: State, sound: Extract<Event, { type: "sound" }>): Out {
  const reply = replyOf(state.speech, sound.responseId);
  // CF-3: another reply's sound that starts between a read-back's end and the yes is something else said, also
  // that of a reply the session never heard of: the relay plays whatever the service sends. The end is the
  // relay's word for it, whether or not the service has called the read-back done yet.
  const key = state.proposal?.key ?? null;
  const readBack = key !== null && Object.hasOwn(state.speech.byKey, key) ? state.speech.byKey[key] : null;
  const other = sound.what === "started" && readBack !== null && readBack.heardAt !== null && readBack.key !== reply?.key;
  if (reply === null) return same(other ? { ...state, saidElse: true } : state);
  switch (sound.what) {
    case "started": {
      const started = spoke(state, audioStarted(state.speech, sound.responseId, sound.at));
      const sounding = other ? { ...started, saidElse: true } : started;
      // G-2: the greeting is said once its sound started.
      return same(reply.purpose === "greeting" ? { ...sounding, greeting: "said" } : sounding);
    }
    case "ended":
      return same(spoke(state, audioEnded(state.speech, sound.responseId, sound.at)));
    case "cut": {
      const cutAsked = state.cutAsked?.responseId === sound.responseId ? null : state.cutAsked;
      const cut: State = { ...state, speech: audioCut(state.speech, sound.responseId), cutAsked };
      // No sound of it ever arrived: the service holds nothing of it to cut back. Nor of a script, which is
      // said outside the service's conversation.
      if (sound.itemId === null || reply.purpose === "script") return same(cut);
      // The service refuses a fraction of a millisecond.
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
      // A stretch the session has heard of keeps its first beginning (utterances.ts): told again, nothing begins,
      // so the user does not count as talking anew and nothing is held for it.
      if (Object.hasOwn(state.utterances.byId, itemId)) return same(state);
      const spoken = { itemId, startedAt: at, stoppedAt: null };
      return hold({ ...state, utterances: speechStarted(state.utterances, itemId, at), talking: spoken }, itemId);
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
      // A reply without a key of this session's is not one it asked for, and a key it no longer holds was refused
      // or let go. Its sound could be neither held nor cut later, so the service is told to stop it.
      const speech = key === null ? state.speech : created(state.speech, key, id);
      if (key === null || speech === state.speech) {
        if (replyOf(state.speech, id) !== null) return same(state);
        const cancel = send({ type: "response.cancel", response_id: id });
        if (state.proposal === null) return { state, effects: [cancel] };
        // CF-3: with an action waiting for its yes, whatever this reply says is something else said by the voice.
        // The window drops what arrives of it, and the proposal is dropped (proposal.ts, weigh).
        return { state: { ...state, saidElse: true }, effects: [cancel, { type: "sound.cut", responseId: id }] };
      }
      // Held before the service named it: the window can be told only now.
      const late = state.held?.key === key && state.speech.byKey[key].responseId === null;
      return { state: { ...state, speech, replyCreated: { key, at } }, effects: late ? [{ type: "sound.hold", responseId: id }] : [] };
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
      return onToolCall(state, event, at);
    case "response.done":
      return onReplyDone(state, event, at);
    case "error":
      return onError(state, event, at);
    default:
      return same(state);
  }
}
