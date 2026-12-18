/**
 * Following the first mate to its new thread after a restart, in this window.
 *
 * A restart starts the first mate in a new thread and archives the previous one (`server/restart.ts`). A
 * window that was showing the previous thread goes to the new one, with the FirstMate tab open beside it;
 * a window showing something else stays where it is.
 *
 * "Showing" is what bb tells a plugin: the composers on screen (`useComposers`). The previous thread's
 * composer goes away when it is archived, which can be before this window hears of the hand-over, so a
 * thread counts as shown for a while after it left the screen — but only while nothing else came on screen
 * since: a thread that left because the captain went to another thread was not archived away, and that
 * window stays where the captain took it.
 *
 * Two things tell a window: the server's hand-over record (`mate.succession`, refreshed in every window
 * when it changes) and, in the window whose button started the restart, the restart's own answer. Either
 * may come first; the window follows once.
 */

/** How long a thread that left the screen still counts as shown. */
export const RECENTLY_SHOWN_MS = 30_000;

/** The server's record of the last hand-over (`mate.succession`). */
export interface HandOver {
  from: string;
  to: string;
  at: number;
}

export interface FollowState {
  /**
   * The threads on screen now. A thread that left counts as just shown only when no other thread came on
   * screen with it or since: archiving takes its composer away, going to another thread brings one.
   */
  noteShown(threadIds: readonly string[], now: number): void;
  /** Whether the thread is on screen, or left it less than `RECENTLY_SHOWN_MS` ago. */
  shown(threadId: string, now: number): boolean;
  /**
   * A read of the hand-over record. The window's first read is where it starts from: a hand-over from
   * before it loaded is not followed. Answers the thread to go to, or null.
   */
  observe(handOver: HandOver | null, now: number): string | null;
  /** A restart this window started, from its answer. Answers the thread to go to, or null. */
  restarted(from: string, to: string, now: number): string | null;
}

export function createFollowState(recentMs = RECENTLY_SHOWN_MS): FollowState {
  let current = new Set<string>();
  const leftAt = new Map<string, number>();
  /** The newest hand-over seen; undefined until the first read. */
  let seenAt: number | undefined;
  const followed = new Set<string>();

  function shown(threadId: string, now: number): boolean {
    if (current.has(threadId)) return true;
    const left = leftAt.get(threadId);
    return left !== undefined && now - left <= recentMs;
  }

  function follow(from: string, to: string, now: number): string | null {
    if (followed.has(to) || !shown(from, now)) return null;
    followed.add(to);
    return to;
  }

  return {
    noteShown(threadIds, now) {
      const next = new Set(threadIds);
      if ([...next].some((id) => !current.has(id))) leftAt.clear();
      else for (const id of current) if (!next.has(id)) leftAt.set(id, now);
      for (const id of next) leftAt.delete(id);
      current = next;
    },
    shown,
    observe(handOver, now) {
      if (seenAt === undefined) {
        seenAt = handOver?.at ?? Number.NEGATIVE_INFINITY;
        return null;
      }
      if (handOver === null || handOver.at <= seenAt) return null;
      seenAt = handOver.at;
      return follow(handOver.from, handOver.to, now);
    },
    restarted: follow,
  };
}

/** This window's state: the overlay that watches the screen and the restart buttons share it. */
export let windowFollow = createFollowState();

/** Starts this window's state afresh, as a new window has it; for tests. */
export function resetWindowFollow(): void {
  windowFollow = createFollowState();
}
