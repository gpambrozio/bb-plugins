// The session core's deadlines: what must have moved on by when, whatever else happens. The voice service is
// another program on another machine, and one event of its that never arrives would otherwise hold back every
// reply after it for good. step.ts asks for a tick at the earliest deadline (nextWake) and hands the tick here.
// Each deadline that passes releases what was held and leaves one entry in the log.
import { audioCleared, refused } from "./speech";
import { activeReply, log, same } from "./talk";
import type { Out, State } from "./types";

/** How long the service has to start a reply it was asked for. After that the reply is dropped, not asked for again. */
export const REPLY_START_TIMEOUT_MS = 20_000;
/** How long a reply's sound has to end, or be cleared, once the service reported the reply done. */
export const AUDIO_END_TIMEOUT_MS = 5 * 60_000;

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

