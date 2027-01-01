// CF-7, the pace of actions: at least three seconds apart, and twelve at most in five minutes. Plain
// arithmetic over the times actions were carried out; every time is an argument.

/** The least time between one action carried out and the next read-back. */
export const PACE_GAP_MS = 3_000;
/** The most actions in PACE_SPAN_MS. */
export const PACE_MOST = 12;
export const PACE_SPAN_MS = 5 * 60_000;

/** The actions that still count at `at`: those of the last five minutes, the newest last. */
export function recent(actions: number[], at: number): number[] {
  return actions.filter((done) => done > at - PACE_SPAN_MS);
}

/** A wait as the voice says it: roughly, and never as a figure that sounds exact. */
function roughly(ms: number): string {
  if (ms <= 10_000) return "a few seconds";
  if (ms <= 50_000) return `${Math.ceil(ms / 10_000) * 10} seconds`;
  const minutes = Math.ceil(ms / 60_000);
  return minutes === 1 ? "a minute" : `${minutes} minutes`;
}

/** Null when one more action may be read back at `at`; otherwise the sentence that refuses it, with roughly when to try again. */
export function tooSoon(actions: number[], at: number): string | null {
  const counted = recent(actions, at);
  if (counted.length < PACE_MOST) return null;
  // One more fits once the oldest of the last twelve is five minutes old.
  const wait = counted[counted.length - PACE_MOST] + PACE_SPAN_MS - at;
  return `Too soon: that is more than twelve actions in five minutes. Try again in about ${roughly(wait)}.`;
}

/** When the three seconds after the last action are over; null when they are, or nothing was done yet. */
export function gapEnd(actions: number[], at: number): number | null {
  const last = actions[actions.length - 1];
  return last === undefined || at >= last + PACE_GAP_MS ? null : last + PACE_GAP_MS;
}
