/**
 * Catchup: the captain asks the first mate what is new since their last message. The board's button, the
 * command palette and `bb firstmate-crew catchup` all come here, so they send the same words and see each
 * other's: a second request while one waits or is being answered sends nothing.
 *
 * The first mate answers with a summary that ends its turn. When something waits on the captain it has run
 * `bb firstmate-crew offer-questions <count>` before, and once the turn has ended the captain sees "Ready for
 * 3 questions?" with Yes and No above the first mate's composer (`app/question-offer.tsx`). Yes sends a
 * message that has the first mate ask; No only puts the offer away. `bb firstmate-crew catchup --ask` skips
 * the buttons: the plugin sends that Yes itself (`askIfDue`). The questions wait for a turn of their
 * own because Claude may hand over what it writes before a tool call as thinking, which bb folds away.
 *
 * Whether one is out is read from bb, by the messages' own text, never remembered: a queued message that is
 * removed, a turn that fails and a restart each open the way again by themselves.
 */
import type { CatchupOutcome, ShownOffer } from "../shared/types";
import { captainsWords } from "./last-words";
import { requireMate, sendToMateLocked, withMateLock, type MateDeps } from "./mate";
import type { QuestionOffer } from "./store";
import { TEMPLATES, message } from "./templates";

/**
 * How long a request waits for the `mate` lock, which a restart holds throughout. The caller may be a
 * widget button that is stopped after about twenty seconds, so it hears why instead.
 */
export const LOCK_WAIT_MS = 5_000;

export interface CatchupResult {
  outcome: CatchupOutcome;
  /** This catch-up's questions, if any, open by themselves after its summary. */
  asks: boolean;
}

/** `ask`: its questions open by themselves; also for one already under way that has not come to them. */
export function requestCatchup(deps: MateDeps, { ask = false, lockWaitMs = LOCK_WAIT_MS } = {}): Promise<CatchupResult> {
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
      resolve(await sendUnlessOut(deps, ask));
    }).catch(reject);
  });
}

async function sendUnlessOut(deps: MateDeps, ask: boolean): Promise<CatchupResult> {
  const mate = await requireMate(deps);
  const [request, yes] = await Promise.all([message(TEMPLATES.catchup), message(TEMPLATES.catchupYes)]);
  // The queue first: a message that leaves it meanwhile is then found being answered.
  const queued = await deps.threads.queuedTexts(mate.id);
  const answering = await deps.threads.textsBeingAnswered(mate.id);
  const out = [...queued, ...answering].map((sent) => sent.trim());
  if (out.includes(yes)) return { outcome: "already", asks: false };
  const offer = await openOffer(deps, mate.id);
  // Its summary may be done, and its Yes only waiting for the crew's messages, queued or being dealt with.
  if (offer !== null && offer.askedAt !== null && out.length > 0) return { outcome: "already", asks: true };
  const askedAt = Date.now();
  if (out.includes(request)) {
    if (ask && offer !== null) await deps.store.setQuestionOffer({ ...offer, askedAt });
    else if (ask) await deps.store.setAskAfterSummary({ threadId: mate.id, at: askedAt });
    return { outcome: "already", asks: ask || (await deps.store.askAfterSummary())?.threadId === mate.id };
  }
  await sendToMateLocked(deps, mate.id, request);
  // The new catch-up makes an offer of its own.
  await deps.store.setQuestionOffer(null);
  await deps.store.setAskAfterSummary(ask ? { threadId: mate.id, at: askedAt } : null);
  return { outcome: "asked", asks: ask };
}

/**
 * The open offer of the first mate in this thread, or null. An offer belongs to one first mate and to the run
 * that made it: `written` says that run is over, with its summary. One whose run failed or was stopped has no
 * summary and is as good as gone, whatever later runs do.
 */
async function openOffer(deps: MateDeps, mateId: string): Promise<(QuestionOffer & { written: boolean }) | null> {
  const offer = await deps.store.questionOffer();
  if (offer?.threadId !== mateId) return null;
  const rest = await deps.threads.restAfter(mateId, offer.at);
  return rest?.finished === false ? null : { ...offer, written: rest !== null };
}

/**
 * The first mate in thread `callerId` has `count` questions for the captain, offered once its turn ends. Checked
 * under the lock: a first mate replaced while its command waited must not offer for the new one.
 */
export function offerQuestions(deps: MateDeps, callerId: string, count: number): Promise<void> {
  return withMateLock(async () => {
    if ((await requireMate(deps)).id !== callerId) throw new Error("You are no longer the first mate, so nothing was offered.");
    const mark = await deps.store.askAfterSummary();
    await deps.store.setQuestionOffer({ threadId: callerId, count, at: Date.now(), askedAt: mark?.threadId === callerId ? mark.at : null });
    await deps.store.setAskAfterSummary(null);
  });
}

/**
 * The offer the captain sees on this thread, or null. An offer made during a turn shows only once that turn
 * is over, under the summary; one whose questions open by themselves never does.
 */
export async function shownOffer(deps: MateDeps, threadId: string): Promise<ShownOffer | null> {
  if ((await deps.store.mateThreadId()) !== threadId) return null;
  const offer = await openOffer(deps, threadId);
  return offer === null || offer.askedAt !== null || !offer.written ? null : { id: offer.at, count: offer.count };
}

/**
 * Has the first mate ask its questions once the summary of a catch-up asked for with `--ask` is written. Run
 * whenever it comes to rest: while messages wait for it or are being dealt with, it is left for the next time.
 *
 * The captain gets the buttons instead when they have said anything since they asked for this, which the log
 * tells even if the plugin was not running, or when that cannot be known, or when bb would not start the turn
 * at once: a Yes is never left in a queue, where it could reach the first mate after the captain moved on.
 */
export function askIfDue(deps: MateDeps): Promise<void> {
  return withMateLock(async () => {
    const mateId = await deps.store.mateThreadId();
    if (mateId === null) return;
    const offer = await openOffer(deps, mateId);
    if (offer === null || offer.askedAt === null || !offer.written) return;
    if ((await deps.threads.get(mateId))?.status !== "idle" || (await deps.threads.queuedTexts(mateId)).length > 0) return;
    const buttons = { ...offer, askedAt: null };
    let delivery: "sent" | "busy" | "held";
    try {
      const said = await deps.threads.listWords(mateId, await captainsWords(), { limit: 1, since: offer.askedAt });
      delivery = said === null || said.length > 0 ? "held" : await deps.threads.sendNow(mateId, await message(TEMPLATES.catchupYes));
    } catch (error) {
      await deps.store.setQuestionOffer(buttons);
      throw error;
    }
    // A turn began meanwhile: the captain's, which the next look finds, or the crew's.
    if (delivery === "busy") return;
    await deps.store.setQuestionOffer(delivery === "sent" ? null : buttons);
  });
}

/**
 * The captain pressed Yes or No on the offer `id`. Yes tells the first mate to ask; No tells it nothing, so it
 * starts no turn. A Yes on an offer that has gone (answered in another window, replaced, or another first
 * mate's) is refused.
 */
export function answerOffer(deps: MateDeps, id: number, yes: boolean): Promise<void> {
  return withMateLock(async () => {
    const mateId = await deps.store.mateThreadId();
    const offer = mateId === null ? null : await openOffer(deps, mateId);
    if (mateId === null || offer?.at !== id) {
      if (!yes) return;
      throw new Error("That offer is no longer open. Press Catchup to be asked again.");
    }
    if (yes) {
      await requireMate(deps);
      await sendToMateLocked(deps, mateId, await message(TEMPLATES.catchupYes));
    }
    await deps.store.setQuestionOffer(null);
  });
}

/**
 * The captain wrote something else to the first mate: buttons on screen go, so an old Yes cannot linger. An
 * offer whose summary is still being written stays, and one whose questions were to open by themselves shows
 * its buttons instead, as `askIfDue` does when it finds the message first.
 */
export function captainWrote(deps: MateDeps): Promise<void> {
  return withMateLock(async () => {
    await deps.store.setAskAfterSummary(null);
    const mateId = await deps.store.mateThreadId();
    const offer = mateId === null ? null : await openOffer(deps, mateId);
    if (offer === null) return;
    await deps.store.setQuestionOffer(offer.written && offer.askedAt === null ? null : { ...offer, askedAt: null });
  });
}