// How the time a piece of work takes grows with the length of what it is given, measured, for tests of text
// that anyone can write and the bb server reads in its own process. A bound on the time alone says little:
// it passes on a fast machine and fails on a busy one. Growth says whether twice the text is twice the work.
//
// The time measured is the processor's, not the clock's. On a busy machine a test waits for the processor, often
// for longer than its work takes, and more for long work than for short: by the clock, work that took 16 ms alone
// took 355 ms beside 120 busy processes while its short form took 3 ms, and by the processor 23 ms and 3 ms. vitest
// runs each test file in a process of its own, so the process's time is the test's. A test still waits by the
// clock, so give each one a timeout that a busy machine cannot reach.

/** The two lengths compared. */
export const SHORT = 50_000;
export const LONG = 200_000;
/** Four times the length is about four times the work when it grows in step with the length, and sixteen when every character is read again for each one before it. */
const MOST_GROWTH = 6;
/** Work that takes less than this at the long length is not compared: so little time is mostly noise, and harms nobody. */
const FLOOR_MS = 250;

/** The processor time `work` used, in milliseconds: this process's own, whatever else the machine was doing. */
function timed(work: () => void): number {
  const before = process.cpuUsage();
  work();
  const { user, system } = process.cpuUsage(before);
  return (user + system) / 1000;
}

/** The shortest of several runs, which is the one other work on the machine disturbed least. */
function best(runs: number, work: () => void): number {
  let least = Number.POSITIVE_INFINITY;
  for (let run = 0; run < runs; run += 1) least = Math.min(least, timed(work));
  return least;
}

/**
 * How much processor time `work` took at the long length, in milliseconds, and the most it may take: MOST_GROWTH
 * times what it took at the short length, or the floor. A test expects `took` to be at most `most`.
 */
export function growth(work: (length: number) => void): { took: number; most: number } {
  const first = timed(() => work(LONG));
  if (first <= FLOOR_MS) return { took: first, most: FLOOR_MS };
  const most = Math.max(FLOOR_MS, MOST_GROWTH * best(3, () => work(SHORT)));
  // One more try before it counts as too slow: the first may have been disturbed.
  return { took: first <= most ? first : Math.min(first, timed(() => work(LONG))), most };
}
