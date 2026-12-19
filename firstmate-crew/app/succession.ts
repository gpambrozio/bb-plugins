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
 *
 * Restarts can come in quick succession (A → B → C), and the record holds only the last, so each read brings
 * the last few too (`recent`) and every hand-over seen is kept. The window goes to the end of the chain from
 * the thread it showed: a read of just B → C followed by a late answer for A → B takes it to C, not to the
 * archived B. And while it is on its way to a thread whose composer has not mounted yet (`heading`), a
 * hand-over from that thread is followed too. Bringing any other thread on screen ends the trip.
 *
 * The window's first read moves nothing by itself, but its hand-overs are kept for the chain. So a restart
 * answer that comes after it goes to the end of the chain (A → B answered after a first read of A → B and
 * B → C goes to C), and a first read that comes after the window followed its own restart takes it on from
 * there, whether the thread it went to is still mounting or already on screen.
 */

/** How long a thread that left the screen still counts as shown. */
export const RECENTLY_SHOWN_MS = 30_000;

/** The server's record of the last hand-over (`mate.succession`). */
export interface HandOver {
  from: string;
  to: string;
  at: number;
}

/** A read of the record: the last hand-over, with the last few (oldest first), absent from an older server. */
export type HandOverRead = HandOver & { recent?: readonly HandOver[] };

/** How many hand-overs a window keeps for tracing the chain. */
const KEPT_HAND_OVERS = 16;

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
   * before it loaded is not followed, only kept for tracing, unless it goes on from a thread this window
   * already followed to. Answers the thread to go to, or null.
   */
  observe(handOver: HandOverRead | null, now: number): string | null;
  /** A restart this window started, from its answer. Answers the thread to go to, or null. */
  restarted(from: string, to: string, now: number): string | null;
}

export function createFollowState(recentMs = RECENTLY_SHOWN_MS): FollowState {
  let current = new Set<string>();
  const leftAt = new Map<string, number>();
  /** The newest hand-over seen; undefined until the first read. */
  let seenAt: number | undefined;
  const followed = new Set<string>();
  /** Every hand-over seen since the first read, and from restarts this window started: from → to. */
  const successors = new Map<string, string>();
  /** The thread this window is on its way to, until a thread comes on screen. */
  let heading: string | null = null;

  function shown(threadId: string, now: number): boolean {
    if (current.has(threadId)) return true;
    const left = leftAt.get(threadId);
    return left !== undefined && now - left <= recentMs;
  }

  function remember(from: string, to: string): void {
    successors.delete(from);
    successors.set(from, to);
    while (successors.size > KEPT_HAND_OVERS) successors.delete(successors.keys().next().value!);
  }

  /** The end of the chain of hand-overs from `threadId`. */
  function newest(threadId: string): string {
    const seen = new Set<string>();
    let at = threadId;
    while (successors.has(at) && !seen.has(at)) {
      seen.add(at);
      at = successors.get(at)!;
    }
    return at;
  }

  /** Remembers the hand-overs, then the thread to go to if one starts from where this window is, or null. */
  function consider(handOvers: readonly { from: string; to: string }[], now: number): string | null {
    for (const handOver of handOvers) remember(handOver.from, handOver.to);
    const start = handOvers.find((handOver) => shown(handOver.from, now) || handOver.from === heading);
    if (start === undefined) return null;
    const to = newest(start.to);
    if (followed.has(to) || current.has(to)) return null;
    followed.add(to);
    heading = to;
    return to;
  }

  /** The thread to go on to from one this window followed to and still shows or is on its way to, or null. */
  function goOn(now: number): string | null {
    for (const at of [...followed].reverse()) {
      if (!shown(at, now) && at !== heading) continue;
      const to = newest(at);
      if (to === at || followed.has(to) || current.has(to)) continue;
      followed.add(to);
      heading = to;
      return to;
    }
    return null;
  }

  return {
    noteShown(threadIds, now) {
      const next = new Set(threadIds);
      if ([...next].some((id) => !current.has(id))) {
        leftAt.clear();
        heading = null;
      } else for (const id of current) if (!next.has(id)) leftAt.set(id, now);
      for (const id of next) leftAt.delete(id);
      current = next;
    },
    shown,
    observe(handOver, now) {
      if (seenAt === undefined) {
        if (handOver === null) {
          seenAt = Number.NEGATIVE_INFINITY;
          return null;
        }
        const known = [...(handOver.recent ?? []), handOver].sort((a, b) => a.at - b.at);
        for (const entry of known) remember(entry.from, entry.to);
        seenAt = known.at(-1)!.at;
        return goOn(now);
      }
      if (handOver === null) return null;
      const fresh = [...(handOver.recent ?? []), handOver]
        .filter((entry) => entry.at > seenAt!)
        .filter((entry, index, all) => all.findIndex((other) => other.at === entry.at && other.from === entry.from) === index)
        .sort((a, b) => a.at - b.at);
      if (fresh.length === 0) return null;
      seenAt = fresh.at(-1)!.at;
      return consider(fresh, now);
    },
    restarted(from, to, now) {
      return consider([{ from, to }], now);
    },
  };
}

/** This window's state: the overlay that watches the screen and the restart buttons share it. */
export let windowFollow = createFollowState();

/** Starts this window's state afresh, as a new window has it; for tests. */
export function resetWindowFollow(): void {
  windowFollow = createFollowState();
}
