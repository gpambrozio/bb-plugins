// What the holding window showed, and when: the last few reports of the thread on its screen. "The selected
// thread" is the one on screen when a request's words began, not when the voice gets round to acting (T-1), and
// a move in between is seen and asked about (T-3). It only ever chooses what is proposed (T-4). Plain data: no
// clock is read here, and no history is changed in place.

/** One report: the window's number for it, the thread it showed (null for none) and when it arrived. */
export interface Screen {
  seq: number;
  threadId: string | null;
  at: number;
}

/** The reports that are kept, oldest first. */
export type ScreenHistory = readonly Screen[];

export const noScreen: ScreenHistory = [];

/** How many reports are kept: more moves than a request lasts for, and what lies further back is not asked for. */
const KEPT = 8;

/** The history with one more report. One numbered at or below the newest arrived late, or twice, and is dropped (P-9). */
export function shown(history: ScreenHistory, report: Screen): ScreenHistory {
  const newest = history.at(-1);
  if (newest !== undefined && report.seq <= newest.seq) return history;
  return [...history, report].slice(-KEPT);
}

/**
 * The thread on screen when a request's words began (the newest report at or before `beganAt`; null when none is
 * kept from then, or it showed no thread), and the one on screen now. Where the two differ the screen moved
 * during the request, and which is meant is the user's to say.
 */
export function selected(history: ScreenHistory, beganAt: number): { then: string | null; now: string | null } {
  const then = history.filter((screen) => screen.at <= beganAt).at(-1);
  return { then: then?.threadId ?? null, now: history.at(-1)?.threadId ?? null };
}
