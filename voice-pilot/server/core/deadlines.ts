// The session core's deadlines: what must have moved on by when, whatever else happens. The voice service and
// the window are other programs on other machines, and one report of theirs that never arrives would otherwise
// hold back every reply after it for good. step.ts asks for a tick at the earliest deadline (nextWake) and hands
// the tick here. Each deadline that passes releases what was held and leaves one entry in the log, but for
// speech that stopped and was not committed: that is a false start, and nothing went wrong.
import { type Reply, audioCut, finished, refused } from "./speech";
import { activeReply, log, same, silenced } from "./talk";
import type { Out, State } from "./types";
import { awaitingWords, transcriptFailed } from "./utterances";

/** How long the service has to commit a stretch of speech it heard stop. After that the stretch holds no reply back. */
export const COMMIT_GRACE_MS = 3_000;
/** How long a stretch of speech may go on with neither its stop nor its commit reported. After that it holds no reply back. */
export const SPEECH_END_TIMEOUT_MS = 2 * 60_000;
/** How long the service has to write down what was committed. After that the piece counts as not written down (N-3). */
export const WORDS_TIMEOUT_MS = 15_000;
/** How long the service has to start a reply it was asked for. After that the reply is dropped, not asked for again. */
export const REPLY_START_TIMEOUT_MS = 20_000;
/** How long the service has to report done a reply it created, or the reply of its own that made it refuse one. */
export const REPLY_DONE_TIMEOUT_MS = 5 * 60_000;
/** How long the window has to report a reply's sound ended, or cut, once the service reported the reply done. */
export const AUDIO_END_TIMEOUT_MS = 5 * 60_000;
/** How long the relay has to say how much of a reply was played, once the window was told to drop the rest. */
export const CUT_ANSWER_MS = 1_500;

/** When the active reply, or the service's own reply in its way, must have moved on; null when neither is held. */
function replyDeadline(state: State): number | null {
  const reply = activeReply(state);
  // Nothing is asked of a busy service, so no reply is active then: the wait is for the service's own reply.
  if (reply === null) return state.serviceBusySince === null ? null : state.serviceBusySince + REPLY_DONE_TIMEOUT_MS;
  if (reply.responseId === null) return reply.askedAt + REPLY_START_TIMEOUT_MS;
  if (!reply.done) return state.replyCreated?.key === reply.key ? state.replyCreated.at + REPLY_DONE_TIMEOUT_MS : null;
  // Done and still active: its sound is playing in the window, or is still to be reported (speech.ts).
  return state.replyDone?.key === reply.key ? state.replyDone.at + AUDIO_END_TIMEOUT_MS : null;
}

/** When the speech that holds the replies back must have been committed, or have stopped; null when none does. */
function speechDeadline(state: State): number | null {
  const spoken = state.talking;
  if (spoken === null) return null;
  return spoken.stoppedAt === null ? spoken.startedAt + SPEECH_END_TIMEOUT_MS : spoken.stoppedAt + COMMIT_GRACE_MS;
}

/** The earliest deadline that runs; null when none does. */
export function talkDeadline(state: State): number | null {
  const words = awaitingWords(state.utterances).map((piece) => piece.committedAt + WORDS_TIMEOUT_MS);
  const cut = state.cutAsked === null ? null : state.cutAsked.at + CUT_ANSWER_MS;
  const single = [speechDeadline(state), replyDeadline(state), cut].filter((deadline) => deadline !== null);
  const running = [...words, ...single];
  return running.length === 0 ? null : Math.min(...running);
}

/**
 * The user no longer counts as talking once the speech that held the replies back is overdue. Speech that
 * stopped and was not committed is a false start, which the service commits nothing of: it is let go without a
 * word. Speech whose stop never came is an event lost, and is logged. A reply held for either goes on (settleHold).
 */
function speechOverdue(state: State, at: number): Out {
  const deadline = speechDeadline(state);
  if (state.talking === null || deadline === null || at < deadline) return same(state);
  const released: State = { ...state, talking: null };
  if (state.talking.stoppedAt !== null) return same(released);
  const endless = [
    "The voice service heard speech begin and reported neither its end nor its commit",
    `within ${SPEECH_END_TIMEOUT_MS / 60_000} minutes. Replies are no longer held back for it.`,
  ].join(" ");
  return { state: released, effects: [log("error", "Speech did not end", endless)] };
}

/**
 * N-3: a piece whose words did not arrive in time counts as one that could not be written down, so its request
 * may be answered. Otherwise everything said after it would join the same request and never get a reply. A
 * reply held for it is cut: unknown words count as the user's.
 */
function wordsOverdue(state: State, at: number): Out {
  const late = awaitingWords(state.utterances).filter((piece) => at >= piece.committedAt + WORDS_TIMEOUT_MS);
  if (late.length === 0) return same(state);
  const utterances = late.reduce((held, piece) => transcriptFailed(held, piece.itemId), state.utterances);
  const told = [
    `The voice service did not write down what was said within ${WORDS_TIMEOUT_MS / 1000} seconds.`,
    "It is answered from its sound.",
  ].join(" ");
  const entries = late.map(() => log("error", "Words were not written down in time", told));
  return { state: { ...state, utterances }, effects: entries };
}

/**
 * A reply given up is silenced in the window too, unless the window dropped it already: the card must not say
 * Listening while the voice may still be heard. The service is told to stop one it never reported done.
 */
function givenUp(state: State, reply: Reply, responseId: string, at: number): Out {
  return reply.cut ? same(state) : silenced(state, reply, responseId, at);
}

/** Releases what holds the replies back once its deadline has passed: the active reply, or a busy service. */
function replyOverdue(state: State, at: number): Out {
  const deadline = replyDeadline(state);
  if (deadline === null || at < deadline) return same(state);
  const reply = activeReply(state);
  const minutes = REPLY_DONE_TIMEOUT_MS / 60_000;
  if (reply === null) {
    const busy = [
      "The voice service refused a reply because it had one under way,",
      `and did not report that one done within ${minutes} minutes. Replies are asked for again.`,
    ].join(" ");
    const entry = log("error", "The voice service stayed busy", busy);
    return { state: { ...state, serviceBusySince: null }, effects: [entry] };
  }
  if (reply.responseId === null) {
    const seconds = REPLY_START_TIMEOUT_MS / 1000;
    const dropped = `The voice service did not start a reply within ${seconds} seconds. The reply was dropped.`;
    const entry = log("error", "A reply did not start", dropped);
    return { state: { ...state, speech: refused(state.speech, reply.key) }, effects: [entry] };
  }
  if (!reply.done) {
    // Closed as the service closes a reply it did not complete, so it counts as cut and not as heard. As far as
    // this session can tell the service has no reply under way now, so it does not count as busy either.
    const speech = finished(state.speech, reply.responseId, "abandoned");
    const open = [
      `The voice service did not report a reply done within ${minutes} minutes of creating it.`,
      "The reply was released.",
    ].join(" ");
    const quiet = givenUp({ ...state, speech, serviceBusySince: null }, reply, reply.responseId, at);
    return { state: quiet.state, effects: [...quiet.effects, log("error", "A reply was not finished", open)] };
  }
  // Its sound never ended as far as the window told, so it does not count as heard.
  const unheard = [
    `The window did not report the end of a reply's sound within ${AUDIO_END_TIMEOUT_MS / 60_000} minutes.`,
    "The reply counts as not heard.",
  ].join(" ");
  const quiet = givenUp({ ...state, speech: audioCut(state.speech, reply.responseId) }, reply, reply.responseId, at);
  return { state: quiet.state, effects: [...quiet.effects, log("error", "A reply's sound did not end", unheard)] };
}

/**
 * The relay did not say in time how much of a cut reply was played. The next reply no longer waits for it, and
 * is made without the service knowing what the user did not hear.
 */
function cutOverdue(state: State, at: number): Out {
  if (state.cutAsked === null || at < state.cutAsked.at + CUT_ANSWER_MS) return same(state);
  const unanswered = [
    `It was told to drop the rest of a reply and did not answer within ${CUT_ANSWER_MS / 1000} seconds.`,
    "The next reply is made without the voice service knowing what was not heard.",
  ].join(" ");
  return { state: { ...state, cutAsked: null }, effects: [log("error", "The window did not say how much of a reply it played", unanswered)] };
}

/** What a tick finds overdue: words and speech first, so that a request they held can be answered at the same tick. */
export function onDeadlines(state: State, at: number): Out {
  const heard = wordsOverdue(state, at);
  const silent = speechOverdue(heard.state, at);
  const released = replyOverdue(silent.state, at);
  const told = cutOverdue(released.state, at);
  return { state: told.state, effects: [...heard.effects, ...silent.effects, ...released.effects, ...told.effects] };
}
