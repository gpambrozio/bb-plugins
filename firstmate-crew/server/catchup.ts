/**
 * Catchup: the captain asks the first mate what is new since their last message. The board's button, the
 * command palette and `bb firstmate-crew catchup` all come here, so they send the same words and see each
 * other's: a second request while one waits or is being answered sends nothing.
 *
 * The first mate answers with a summary that ends its turn. When something waits on the captain it has run
 * `bb firstmate-crew offer-questions <count>` before, and once the turn has ended the captain sees "Ready for
 * 3 questions?" with Yes and No above the first mate's composer (`app/question-offer.tsx`). Yes sends a
 * message that has the first mate ask; No only puts the offer away. The questions wait for a turn of their
 * own because Claude may hand over what it writes before a tool call as thinking, which bb folds away.
 *
 * Whether one is out is read from bb, by the messages' own text, never remembered: a queued message that is
 * removed, a turn that fails and a restart each open the way again by themselves.
 */
import type { CatchupOutcome, ShownOffer } from "../shared/types";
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
  const [request, yes] = await Promise.all([message(TEMPLATES.catchup), message(TEMPLATES.catchupYes)]);
  const out = [...(await deps.threads.queuedTexts(mate.id)), ...(await deps.threads.textsBeingAnswered(mate.id))];
  if (out.some((sent) => [request, yes].includes(sent.trim()))) return "already";
  await sendToMateLocked(deps, mate.id, request);
  // The new catch-up makes an offer of its own.
  await deps.store.setQuestionOffer(null);
  return "asked";
}

/** The first mate has `count` questions for the captain, offered once its turn ends. */
export function offerQuestions(deps: MateDeps, count: number): Promise<void> {
  return withMateLock(async () => {
    const mate = await requireMate(deps);
    await deps.store.setQuestionOffer({ threadId: mate.id, count, at: Date.now() });
  });
}

/**
 * The offer the captain sees on this thread, or null. An offer made during a turn shows only once that turn
 * is over, under the summary; one made for a first mate since replaced never does.
 */
export async function shownOffer(deps: MateDeps, threadId: string): Promise<ShownOffer | null> {
  const offer = await deps.store.questionOffer();
  if (offer === null || offer.threadId !== threadId || (await deps.store.mateThreadId()) !== threadId) return null;
  const restedAt = await deps.threads.lastRestAt(threadId);
  return restedAt !== null && restedAt >= offer.at ? { id: offer.at, count: offer.count } : null;
}

/**
 * The captain pressed Yes or No on the offer `id`. Yes tells the first mate to ask; No tells it nothing, so it
 * starts no turn. A Yes on an offer that has gone (answered in another window, replaced) is refused.
 */
export function answerOffer(deps: MateDeps, id: number, yes: boolean): Promise<void> {
  return withMateLock(async () => {
    const offer = await deps.store.questionOffer();
    if (offer?.at !== id) {
      if (!yes) return;
      throw new Error("That offer is no longer open. Press Catchup to be asked again.");
    }
    if (yes) await sendToMateLocked(deps, (await requireMate(deps)).id, await message(TEMPLATES.catchupYes));
    await deps.store.setQuestionOffer(null);
  });
}

/**
 * The captain wrote something else to the first mate: an offer on screen goes, so an old Yes cannot linger.
 * One still waiting for its summary stays. True when an offer went.
 */
export async function putOfferAway(deps: MateDeps, threadId: string): Promise<boolean> {
  if ((await shownOffer(deps, threadId)) === null) return false;
  await deps.store.setQuestionOffer(null);
  return true;
}
