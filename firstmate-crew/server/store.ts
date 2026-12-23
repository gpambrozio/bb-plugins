/**
 * What the plugin itself owns, as opposed to what the captain edits in settings: which thread is the
 * first mate, which watches are switched off, which threads autocompact last compacted, and where the
 * first-run guide stands. Kept in `bb.storage.kv`.
 *
 * The stored id is the only way the first mate is found. Nothing looks it up by metadata or title,
 * so a released first mate stays released.
 */
import type { PluginKvStorage } from "@get-bb/plugin-sdk";

/**
 * Autocompact's record of compacting one thread: `afterSeq` is the `turn/completed` event that began the
 * idle stretch it compacted, `ok` whether bb accepted the request (true from before the request is sent
 * until bb refuses it), `at` when (epoch milliseconds).
 */
export interface CompactionMark {
  afterSeq: number;
  ok: boolean;
  at: number;
}

/**
 * Where the first-run guide stands for this install (`intro.ts`): `offered` while it may still be shown,
 * `done` once a first mate has been launched or adopted, `dismissed` after "Don't ask again", and
 * `settled` for an install that already had a home or a first mate when the guide was first considered.
 */
export type IntroState = "offered" | "done" | "dismissed" | "settled";

const INTRO_STATES: readonly IntroState[] = ["offered", "done", "dismissed", "settled"];

/**
 * The last restart's hand-over: the first mate in thread `from` was replaced by a new one in thread `to`,
 * at `at` (epoch milliseconds). Every window reads it to follow the first mate to its new thread.
 */
export interface Succession {
  from: string;
  to: string;
  at: number;
}

/**
 * The first mate's offer to ask the captain its questions (`catchup.ts`): how many, in which thread, and
 * when it was made (epoch milliseconds), which also names it. `askedAt`: when the captain
 * asked for the questions to open by themselves, so no buttons; null when they did not.
 */
export interface QuestionOffer {
  threadId: string;
  count: number;
  at: number;
  askedAt: number | null;
}

export interface AskMark {
  threadId: string;
  at: number;
}

export interface Store {
  mateThreadId(): Promise<string | null>;
  /** `null` forgets the first mate. Another first mate, or none, ends the last one's offer of questions. */
  setMateThreadId(id: string | null): Promise<void>;
  disabledWatches(): Promise<string[]>;
  setDisabledWatches(names: string[]): Promise<void>;
  /** Autocompact's mark for one thread, or null when it has none. */
  compactionMark(threadId: string): Promise<CompactionMark | null>;
  setCompactionMark(threadId: string, mark: CompactionMark): Promise<void>;
  deleteCompactionMark(threadId: string): Promise<void>;
  /** The threads that have a mark. */
  compactionMarkIds(): Promise<string[]>;
  /** Whether anything but the guide's own state is stored: an install that has been used. */
  hasRecords(): Promise<boolean>;
  /** Null until the guide has been considered for this install. */
  introState(): Promise<IntroState | null>;
  setIntroState(state: IntroState): Promise<void>;
  /** The first mate's open offer to ask its questions, or null. */
  questionOffer(): Promise<QuestionOffer | null>;
  setQuestionOffer(offer: QuestionOffer | null): Promise<void>;
  /** The first mate's thread whose catch-up under way has its questions open by themselves, and when that was asked for; or null. */
  askAfterSummary(): Promise<AskMark | null>;
  setAskAfterSummary(mark: AskMark | null): Promise<void>;
  /** The last restart's hand-over, or null when there has been none. */
  succession(): Promise<Succession | null>;
  /**
   * The last few hand-overs, oldest first, the last restart's included, so a window that missed one between
   * two reads can still trace the first mate from the thread it shows (`app/succession.ts`).
   */
  recentSuccessions(): Promise<Succession[]>;
  /** Records a hand-over as the last one, and among the recent ones. */
  setSuccession(succession: Succession): Promise<void>;
}

const MATE_THREAD_ID = "mateThreadId";
const DISABLED_WATCHES = "disabledWatches";
/** One key per thread, so a large crew never meets kv's 256 KB limit on one value. */
const COMPACTION_PREFIX = "autoCompaction:";
const INTRO_STATE = "introState";
const QUESTION_OFFER = "questionOffer";
const ASK_AFTER_SUMMARY = "askAfterSummary";
const SUCCESSION = "succession";
const RECENT_SUCCESSIONS = "recentSuccessions";
/** How many hand-overs `recentSuccessions` keeps. */
export const RECENT_SUCCESSION_LIMIT = 8;

function isSuccession(value: unknown): value is Succession {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return typeof record.from === "string" && typeof record.to === "string" && typeof record.at === "number";
}

function isOffer(value: unknown): value is QuestionOffer {
  if (typeof value !== "object" || value === null) return false;
  const offer = value as Record<string, unknown>;
  return typeof offer.threadId === "string" && typeof offer.count === "number" && typeof offer.at === "number";
}

function isMark(value: unknown): value is CompactionMark {
  if (typeof value !== "object" || value === null) return false;
  const mark = value as Record<string, unknown>;
  return typeof mark.afterSeq === "number" && typeof mark.ok === "boolean" && typeof mark.at === "number";
}

export function createStore(kv: PluginKvStorage): Store {
  async function lastSuccession(): Promise<Succession | null> {
    const value = await kv.get<unknown>(SUCCESSION);
    return isSuccession(value) ? { from: value.from, to: value.to, at: value.at } : null;
  }
  async function recentSuccessions(): Promise<Succession[]> {
    const value = await kv.get<unknown>(RECENT_SUCCESSIONS);
    const recent = Array.isArray(value) ? value.filter(isSuccession).map(({ from, to, at }) => ({ from, to, at })) : [];
    if (recent.length > 0) return recent;
    // Recorded before the recent ones were kept: the last one alone.
    const last = await lastSuccession();
    return last === null ? [] : [last];
  }
  return {
    async mateThreadId() {
      const id = await kv.get<unknown>(MATE_THREAD_ID);
      return typeof id === "string" && id !== "" ? id : null;
    },
    async setMateThreadId(id) {
      // What was offered or asked for belongs to the first mate before.
      if (id !== (await kv.get<unknown>(MATE_THREAD_ID))) {
        await kv.delete(QUESTION_OFFER);
        await kv.delete(ASK_AFTER_SUMMARY);
      }
      if (id === null) await kv.delete(MATE_THREAD_ID);
      else await kv.set(MATE_THREAD_ID, id);
    },
    async disabledWatches() {
      const names = await kv.get<unknown>(DISABLED_WATCHES);
      return Array.isArray(names) ? names.filter((name): name is string => typeof name === "string") : [];
    },
    async setDisabledWatches(names) {
      await kv.set(DISABLED_WATCHES, [...new Set(names)]);
    },
    async compactionMark(threadId) {
      const mark = await kv.get<unknown>(COMPACTION_PREFIX + threadId);
      return isMark(mark) ? { afterSeq: mark.afterSeq, ok: mark.ok, at: mark.at } : null;
    },
    async setCompactionMark(threadId, mark) {
      await kv.set(COMPACTION_PREFIX + threadId, mark);
    },
    async deleteCompactionMark(threadId) {
      await kv.delete(COMPACTION_PREFIX + threadId);
    },
    async compactionMarkIds() {
      return (await kv.list(COMPACTION_PREFIX)).map((key) => key.slice(COMPACTION_PREFIX.length));
    },
    async hasRecords() {
      return (await kv.list()).some((key) => key !== INTRO_STATE);
    },
    async introState() {
      const state = await kv.get<unknown>(INTRO_STATE);
      return INTRO_STATES.find((known) => known === state) ?? null;
    },
    async setIntroState(state) {
      await kv.set(INTRO_STATE, state);
    },
    async questionOffer() {
      const offer = await kv.get<unknown>(QUESTION_OFFER);
      return isOffer(offer) ? { threadId: offer.threadId, count: offer.count, at: offer.at, askedAt: typeof offer.askedAt === "number" ? offer.askedAt : null } : null;
    },
    async setQuestionOffer(offer) {
      if (offer === null) await kv.delete(QUESTION_OFFER);
      else await kv.set(QUESTION_OFFER, { threadId: offer.threadId, count: offer.count, at: offer.at, askedAt: offer.askedAt });
    },
    async askAfterSummary() {
      const mark = (await kv.get<unknown>(ASK_AFTER_SUMMARY)) as Partial<AskMark> | null | undefined;
      return typeof mark?.threadId === "string" && typeof mark.at === "number" ? { threadId: mark.threadId, at: mark.at } : null;
    },
    async setAskAfterSummary(mark) {
      if (mark === null) await kv.delete(ASK_AFTER_SUMMARY);
      else await kv.set(ASK_AFTER_SUMMARY, mark);
    },
    succession: lastSuccession,
    recentSuccessions,
    async setSuccession(succession) {
      const recent = [...(await recentSuccessions()), succession].slice(-RECENT_SUCCESSION_LIMIT);
      await kv.set(RECENT_SUCCESSIONS, recent);
      await kv.set(SUCCESSION, succession);
    },
  };
}