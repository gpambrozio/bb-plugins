// The one action that waits for a yes (5.7). A proposal is checked and stored, read back by a script, and
// carried out only when the first thing the user says after that read-back was heard to its end is a complete
// plain yes; anything else drops it. Pure, like the rest of the core: step.ts hands it a tool's proposal and
// bb's answer, and has it weigh what was heard and said after every event. The model decides none of this.
import type { Proposal } from "../catalog/types";
import { gapEnd, recent, tooSoon } from "./pace";
import { NOT_CAUGHT, NOT_CONFIRMED, NOT_RIGHT, NOTHING_DONE, told, toldOutcome } from "./scripts";
import { type Reply, audioCut, heardToItsEnd } from "./speech";
import { AFTER_READING, ASK_FIRST, ECHO_TAIL_MS, activeReply, afterReadBack, apart, log, onToolDone, queued, same, silenced, verdict, wordsOf } from "./talk";
import type { Effect, Event, Out, State } from "./types";
import { type Utterance, usedAsAnswer } from "./utterances";
import { endsInYes, hasEnglishLetter, isNoise, isPlainYes, isShortWord, plain } from "./words";

/** CF-3: how long after the read-back's end the yes may begin. */
export const YES_WINDOW_MS = 30_000;
/**
 * How long after the read-back's end, as the server heard of it, a plain yes must begin to be taken. The end of
 * the voice's own sound can be written down as a short word for yes, and begins about then: the service tells
 * of speech some hundred milliseconds after the sound, the relay of the end about a hundred after the last
 * sample. The figure is a first guess: the log says for every yes how long after the end it began.
 */
export const YES_AFTER_MS = 500;

const ALREADY = "This request has proposed an action already. Ask the user for the next one.";
const ENDS_IN_YES = "That cannot be read back, because its last words would themselves sound like a yes. Ask the user to word it differently.";
const SAID_MORE = "The user said more before this could be read back. Answer what they said.";
const NO_WORDS = "What the user said could not be written down. Ask them to say it again.";
/** Why a proposal was dropped, as the log says it. */
const TALKED_OVER = "The user spoke before it was read back to its end.";
const SPOKE_ON = "The user spoke on before it could be read back again.";
const WORDED_DIFFERENTLY = "The voice did not read it back word for word.";
const NOT_HEARD = "The read-back was not heard to its end.";
const SILENT = "No answer came within thirty seconds.";
const SAID_ELSE = "The voice said something else.";
/** Why an answer could not be taken, as the log says it: when the action is read again for it, and when it is dropped at the second. */
const UNCLEAR = { once: "The answer could not be understood.", twice: "The answer could not be understood, twice." };
const TOO_SOON = {
  once: "A yes began too soon after the read-back's end to be told from the voice's own sound.",
  twice: "The answer was a yes too soon after the read-back, and the second that could not be taken.",
};

type Waiting = NonNullable<State["proposal"]>;

/** The stretches of speech that can answer the proposal, or talk over its read-back, oldest first. */
function answers(state: State): Utterance[] {
  return state.utterances.order.slice(state.answersFrom).map((itemId) => state.utterances.byId[itemId]);
}

/** The reply that reads the proposal back; null while it waits its turn, and once the service refused it. */
function readBackOf(state: State, waiting: Waiting): Reply | null {
  return waiting.key !== null && Object.hasOwn(state.speech.byKey, waiting.key) ? state.speech.byKey[waiting.key] : null;
}

/** P-4: the stretch was the answer to a read-back. It is used, and no request: it leaves the open one, and joins none later. */
function answeredBy(state: State, itemId: string): State {
  return apart({ ...state, utterances: usedAsAnswer(state.utterances, itemId) }, itemId);
}

/** CF-1: why a proposal is not read back, as a sentence for the voice; null when it may be. */
function refusal(state: State, proposal: Proposal, requestId: number, at: number): string | null {
  // P-5: also when the proposal was called for before the reading and is answered after it.
  if (state.readContent === requestId) return AFTER_READING;
  // T-3: the same for a proposal called for before a tool told the voice to ask the user first.
  if (state.asking === requestId) return ASK_FIRST;
  // P-4, CF-6: a request's words are used once, and one action waits at a time.
  // A request older than the last one that proposed is one the session has long answered.
  if (state.proposal !== null || (state.proposed !== null && requestId <= state.proposed)) return ALREADY;
  // P-1: the request must be the user's own written words. This refuses only a request with no written words
  // at all: one of which a piece was written and another could not be (N-3) may propose, on the words there
  // are. The rule leans on the read-back, which says what was understood, and on the yes.
  if (wordsOf(state, requestId) === "") return NO_WORDS;
  // What the user said since is not lost: it joins the request, and the follow-up answers both (talk.ts).
  const since = state.openRequest?.itemIds.map((itemId) => state.utterances.byId[itemId]) ?? [];
  if (since.some((piece) => verdict(state, piece) === "user")) return SAID_MORE;
  if (endsInYes(proposal.readBack, proposal.verb)) return ENDS_IN_YES;
  return tooSoon(state.actions, at);
}

/**
 * A tool answered with a proposal. Refused, the tool is answered with the reason in place of its output and
 * followed up like any tool. Otherwise the output goes into the conversation as given, the proposal is stored,
 * and its read-back is asked for as a script in place of the follow-up: from here to its yes, or to its being
 * dropped, the voice says nothing else (talk.ts, mayStart). What the user is saying at this moment and is not
 * known yet for what it is can still talk over the read-back, so the answers begin there.
 */
export function onProposed(state: State, done: Extract<Event, { type: "tool.done" }>, proposal: Proposal): Out {
  if (!Object.hasOwn(state.toolCalls, done.callId)) return same(state);
  const { requestId } = state.toolCalls[done.callId];
  const sentence = refusal(state, proposal, requestId, done.at);
  if (sentence !== null) {
    const refused = onToolDone(state, { ...done, output: JSON.stringify({ error: sentence }), control: null });
    return { state: refused.state, effects: [log("lookup", "Not proposed", sentence), ...refused.effects] };
  }
  const answered = onToolDone({ ...state, proposed: requestId }, { ...done, control: null });
  const waitingReplies = answered.state.waitingReplies.filter((reply) => reply.purpose !== "after-tool" || reply.requestId !== requestId);
  const scripted = queued({ ...answered.state, waitingReplies }, "script", null, "end", 0, proposal.readBack);
  const key = scripted.waitingReplies[scripted.waitingReplies.length - 1].key;
  const { order, byId } = state.utterances;
  const unknown = order.findIndex((itemId) => verdict(state, byId[itemId]) === null);
  const id = state.proposalSeq + 1;
  const stored: State = {
    ...scripted,
    proposalSeq: id,
    // CF-8: a copy, so that nothing done later to what the tool handed over changes what is read back and run.
    proposal: { id, proposal: { ...proposal }, key, heardAt: null, again: false },
    answersFrom: unknown === -1 ? order.length : unknown,
    paceUntil: gapEnd(state.actions, done.at),
  };
  return { state: stored, effects: [...answered.effects, log("lookup", "Proposed", proposal.readBack)] };
}

/**
 * The read-back `key` of a proposal that was dropped is silenced, if it is still being made or said. One the
 * service has not named yet can be neither cut nor cancelled: the stretch `over` that talked over it holds it
 * until it has a name, and it is cut then (talk.ts, settleHold).
 */
function silent(state: State, key: string | null, at: number, over?: string): Out {
  const reply = activeReply(state);
  if (reply === null || reply.key !== key || reply.cut) return same(state);
  if (reply.responseId !== null) return silenced({ ...state, speech: audioCut(state.speech, reply.responseId) }, reply, reply.responseId, at);
  return same(over === undefined || state.held !== null ? state : { ...state, held: { itemId: over, key: reply.key } });
}

/**
 * CF-5: the proposal is dropped: the log says why, the conversation is told in one line, and its read-back is
 * neither said on nor asked for any more. `say` is what the voice then says of it, if anything.
 */
function dropped(state: State, at: number, why: string, a: { over?: string; say?: string } = {}): Out {
  const waiting = state.proposal;
  if (waiting === null) return same(state);
  const waitingReplies = state.waitingReplies.filter((reply) => reply.key !== waiting.key);
  const quiet = silent({ ...state, proposal: null, paceUntil: null, saidElse: false, waitingReplies }, waiting.key, at, a.over);
  const next = a.say === undefined ? quiet.state : queued(quiet.state, "script", null, "front", 0, a.say);
  return { state: next, effects: [log("session", "Not confirmed", why), told(NOT_CONFIRMED), ...quiet.effects] };
}

/** Whether the read-back can no longer be heard to its end: refused, given up at a deadline, cut, or ended by the service. */
function lost(state: State, waiting: Waiting): boolean {
  if (state.waitingReplies.some((reply) => reply.key === waiting.key)) return false;
  const reply = readBackOf(state, waiting);
  if (reply === null) return true;
  if (heardToItsEnd(reply)) return false;
  return waiting.heardAt !== null || reply.cut || state.speech.activeKey !== reply.key;
}

/**
 * P-3: an answer that cannot be taken for a yes or a no; `answer` is every stretch of it. It is no request: it
 * leaves the open one, and the conversation unless it left that as noise already. The first time the voice asks
 * once more, in a way that invites a longer answer than a word the service may write in another script, and
 * reads the action back again as one script; the window opens anew at its end. The second time the proposal is
 * dropped. `why` is what the log says of either (D-1).
 */
function unclear(state: State, waiting: Waiting, answer: Utterance[], at: number, why: typeof UNCLEAR): Out {
  const noise = (piece: Utterance): boolean => !piece.failed && piece.text !== null && isNoise(piece.text);
  const gone: Effect[] = answer.filter((piece) => !noise(piece)).map((piece) => ({ type: "service.send", event: { type: "conversation.item.delete", item_id: piece.itemId } }));
  const rest = answer.reduce((held, piece) => answeredBy(held, piece.itemId), state);
  if (waiting.again) {
    const out = dropped(rest, at, why.twice, { say: NOTHING_DONE });
    return { state: out.state, effects: [...gone, ...out.effects] };
  }
  const again = queued(rest, "script", null, "front", 0, `${NOT_CAUGHT} ${waiting.proposal.readBack}`);
  const proposal: Waiting = { ...waiting, key: again.waitingReplies[0].key, heardAt: null, again: true };
  // What answers the second asking begins after the last stretch of this answer.
  const answersFrom = state.utterances.order.indexOf(answer[answer.length - 1].itemId) + 1;
  return { state: { ...again, proposal, answersFrom }, effects: [...gone, log("session", "Asked again", why.once)] };
}

/**
 * CF-3, CF-4: the window is open, and the first stretch of speech that began in it and was committed decides,
 * once every stretch before it is known for what it was. The voice's own sound, a false start and a sound in the
 * first second after the end are no answer.
 * The answer is complete: while the user goes on talking it waits, and what they then said is part of it, so
 * that "Yes." said twice is a yes and a yes with more attached is none. On a plain yes exactly what was stored
 * is run, once, and the proposal is spent.
 */
function decided(state: State, waiting: Waiting, heardAt: number, at: number): Out {
  const pieces = answers(state);
  const known = pieces.map((piece) => verdict(state, piece));
  const closes = heardAt + YES_WINDOW_MS;
  // A sound that began within the echo's tail of the end is no answer, like one over the read-back: the voice's
  // own sound is written down as nothing or as a filler too, and the user would be asked again for it, or lose
  // the proposal, before they said a word. (Written in other letters it is the voice's own: talk.ts, ownSound.)
  const tail = (piece: Utterance): boolean => piece.startedAt !== null && piece.startedAt <= heardAt + ECHO_TAIL_MS && !piece.failed && piece.text !== null && isNoise(piece.text);
  // "Began after the end" compares when the server heard of each. The service tells of speech some hundred
  // milliseconds after it began (its own `audio_start_ms` is not used), so a yes begun that much before the
  // real end can count as after it. The rule leans on YES_AFTER_MS, which is longer than that lag.
  const answered = (piece: Utterance): boolean => piece.startedAt !== null && piece.startedAt >= heardAt && !piece.own && !tail(piece) && (piece.failed || piece.text !== null);
  const first = pieces.findIndex((piece, n) => known[n] === null || answered(piece));
  if (first === -1) return at >= closes ? dropped(state, at, SILENT) : same(state);
  if (known[first] === null) return same(state);
  const answer = pieces[first];
  if (answer.startedAt === null || answer.startedAt > closes) return dropped(state, at, SILENT);
  const words = answer.failed ? null : answer.text;
  if (words === null || isNoise(words) || !hasEnglishLetter(words)) return unclear(state, waiting, [answer], at, UNCLEAR);
  // What the user goes on to say belongs to the answer: nothing is decided while that is not known.
  const after = known.slice(first + 1);
  if (after.includes(null)) return same(state);
  const whole = [answer, ...pieces.slice(first + 1).filter((_, n) => after[n] === "user")];
  // Words that could not be written down are no part of a yes (P-3): as a question mark they make it none.
  const said = whole.map((piece) => (piece.failed || piece.text === null ? "?" : piece.text.trim())).join(" ");
  // One very short word that is no plain yes may be a yes or a no in another spelling: it is asked about (P-3).
  if (!isPlainYes(said, waiting.proposal.verb)) return isShortWord(said) ? unclear(state, waiting, whole, at, UNCLEAR) : dropped(state, at, "The answer was not a plain yes.");
  const heard = `${said}${afterReadBack(answer.startedAt, heardAt)}`;
  // A plain yes that soon may be the end of the voice's own sound, written down as a yes: it is not acted on.
  if (answer.startedAt < heardAt + YES_AFTER_MS) {
    const asked = unclear(state, waiting, whole, at, TOO_SOON);
    return { state: asked.state, effects: [log("heard", "A yes too soon to count", heard), ...asked.effects] };
  }
  // The yes is no request: nothing answers it, and bb's answer is what the voice says next (P-7).
  const used = whole.reduce((held, piece) => answeredBy(held, piece.itemId), state);
  const spent: State = { ...used, proposal: null, actions: [...recent(state.actions, at), at], running: [...state.running, waiting.id] };
  return { state: spent, effects: [log("heard", "Yes", heard), { type: "action.run", proposalId: waiting.id, proposal: waiting.proposal }] };
}

/**
 * What was heard and said is weighed against the proposal that waits, after every event (step.ts). In this
 * order: something else said by the voice drops it; the user's words that began before the read-back's end talk
 * over it; a read-back whose written words are not the sentence, or that can no longer be heard to its end,
 * drops it with a sentence saying so; the relay's report that its sound ended opens the window, which the
 * service's "done" never does; and then the answer decides.
 */
export function weigh(before: State, at: number): Out {
  const state = before.paceUntil !== null && at >= before.paceUntil ? { ...before, paceUntil: null } : before;
  const waiting = state.proposal;
  if (waiting === null) return same(state);
  // CF-3: nothing is said by the voice between the read-back and the yes. A read-back the service has not named
  // yet can be neither cut nor cancelled, so the drop waits until it has a name, or is no longer asked for.
  const unnamed = state.speech.activeKey === waiting.key && readBackOf(state, waiting)?.responseId === null;
  if (state.saidElse && !unnamed) return dropped(state, at, SAID_ELSE);
  const { heardAt } = waiting;
  const early = (piece: Utterance): boolean => heardAt === null || piece.startedAt === null || piece.startedAt < heardAt;
  const over = answers(state).find((piece) => early(piece) && verdict(state, piece) === "user");
  const reply = readBackOf(state, waiting);
  // D-1: after an unclear answer the read-back was heard to its end once. What the user says before the second
  // one makes a sound did not talk over it: they spoke on ("um", and then "yes"), and CF-5 drops it all the same.
  const spokeOn = waiting.again && (reply === null || reply.audioStartedAt === null);
  if (over !== undefined) return dropped(state, at, spokeOn ? SPOKE_ON : TALKED_OVER, { over: over.itemId });
  const sentence = plain(reply?.script ?? "");
  if (reply !== null && !sentence.startsWith(plain(reply.said))) return dropped(state, at, WORDED_DIFFERENTLY, { say: NOT_RIGHT });
  if (lost(state, waiting)) return dropped(state, at, NOT_HEARD, { say: NOT_RIGHT });
  if (heardAt !== null) return decided(state, waiting, heardAt, at);
  if (reply === null || reply.heardAt === null || !heardToItsEnd(reply)) return same(state);
  if (plain(reply.said) !== sentence) return dropped(state, at, WORDED_DIFFERENTLY, { say: NOT_RIGHT });
  const open: Waiting = { ...waiting, heardAt: reply.heardAt };
  return decided({ ...state, proposal: open }, open, reply.heardAt, at);
}

/**
 * bb answered for an action the user said yes to. Its sentence is logged, told to the conversation as a quote
 * (scripts.ts, toldOutcome), and said as a script (P-7); an answer for an action that is not being carried out
 * says nothing.
 *
 * The sentence is said when its turn comes, whatever was confirmed meanwhile. While the next action waits for
 * its yes nothing but its read-back is said (CF-6), so an answer that arrives then is said right after that
 * yes: "Stopped Fix the login test in web." after the yes to a pin. It is true and names its thread, and it
 * can be taken for the outcome of the action just confirmed. The rule leans on bb answering before the next
 * action is proposed: bb takes well under a second, and asking for the next one takes the user longer.
 */
export function onActionDone(state: State, done: Extract<Event, { type: "action.done" }>): Out {
  if (!state.running.includes(done.proposalId)) return same(state);
  const running = state.running.filter((id) => id !== done.proposalId);
  const said = queued({ ...state, running }, "script", null, "front", 0, done.sentence);
  // `ok` is null when bb did not answer in time: nobody knows whether it was done, and the log does not guess.
  const title = done.ok === null ? "Not known" : done.ok ? "Done" : "Not done";
  return { state: said, effects: [log("session", title, done.sentence), toldOutcome(done.sentence)] };
}

/**
 * When the proposal next needs a tick: the end of the pace's wait, or of the thirty seconds. While something
 * said in the window is still to be known there is no such tick: that speech has its own deadlines, and decides.
 */
export function proposalDeadline(state: State): number | null {
  if (state.paceUntil !== null) return state.paceUntil;
  const waiting = state.proposal;
  if (waiting === null || waiting.heardAt === null) return null;
  return answers(state).some((piece) => verdict(state, piece) === null) ? null : waiting.heardAt + YES_WINDOW_MS;
}
