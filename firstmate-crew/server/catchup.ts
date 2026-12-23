/**
 * Catchup: the captain asks the first mate what is new since their last message. The board's button, the
 * command palette and `bb firstmate-crew catchup` all come here, so they send the same words and see each
 * other's: a second request while one waits or is being answered sends nothing.
 *
 * A catch-up is two turns. The first ends with the summary; when something waits on the captain, the first
 * mate has `bb firstmate-crew catchup-questions` queue the call for its questions, which starts the second.
 * In one turn the captain might never see the summary: Claude may hand over what it writes before a tool
 * call as thinking, which bb folds away.
 *
 * Whether one is out is read from bb, by the messages' own text, never remembered: a queued message that is
 * removed, a turn that fails and a restart each open the way again by themselves.
 */
import type { CatchupOutcome } from "../shared/types";
import { requireMate, sendToMateLocked, withMateLock, type MateDeps } from "./mate";
import { TEMPLATES, message } from "./templates";

/**
 * How long a request waits for the `mate` lock, which a restart holds throughout. The caller may be a
 * widget button that is stopped after about twenty seconds, so it hears why instead.
 */
export const LOCK_WAIT_MS = 5_000;

export function requestCatchup(deps: MateDeps, lockWaitMs: number = LOCK_WAIT_MS): Promise<CatchupOutcome> {
  return new Promise((resolve, reject) => {
    let gaveUp = false;
    const timer = setTimeout(() => {
      gaveUp = true;
      reject(new Error("The first mate is restarting or taking another message. Try again in a moment."));
    }, lockWaitMs);
    withMateLock(async () => {
      // Its turn came after the captain was told to try again: sending now would be a surprise.
      if (gaveUp) return;
      clearTimeout(timer);
      resolve(await sendUnlessOut(deps));
    }).catch(reject);
  });
}

async function sendUnlessOut(deps: MateDeps): Promise<CatchupOutcome> {
  const mate = await requireMate(deps);
  const [request, questions] = await Promise.all([message(TEMPLATES.catchup), message(TEMPLATES.catchupQuestions)]);
  const out = [...(await deps.threads.queuedTexts(mate.id)), ...(await deps.threads.textsBeingAnswered(mate.id))];
  if (out.some((sent) => [request, questions].includes(sent.trim()))) return "already";
  await sendToMateLocked(deps, mate.id, request);
  return "asked";
}

/** Queues the call for a catch-up's questions behind the first mate's turn, once however often it asks. */
export function queueCatchupQuestions(deps: MateDeps): Promise<void> {
  return withMateLock(async () => {
    const mate = await requireMate(deps);
    const text = await message(TEMPLATES.catchupQuestions);
    if ((await deps.threads.queuedTexts(mate.id)).some((sent) => sent.trim() === text)) return;
    await deps.threads.send(mate.id, text, "queue-if-active");
  });
}
