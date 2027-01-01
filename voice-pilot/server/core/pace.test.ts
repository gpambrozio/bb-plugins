import { expect, it } from "vitest";

import { PACE_GAP_MS, PACE_MOST, PACE_SPAN_MS, gapEnd, recent, tooSoon } from "./pace";

const every = (count: number, apart: number, from = 0): number[] => Array.from({ length: count }, (_, n) => from + n * apart);

it("CF-7: twelve actions in five minutes are allowed, and the thirteenth is refused before any read-back", () => {
  expect(tooSoon(every(PACE_MOST - 1, 10_000), 200_000)).toBeNull();
  expect(tooSoon(every(PACE_MOST, 10_000), 200_000)).toContain("Too soon");
  expect(tooSoon([], 0)).toBeNull();
});

it("CF-7: an action older than five minutes no longer counts", () => {
  const actions = every(PACE_MOST, 10_000);
  expect(tooSoon(actions, PACE_SPAN_MS - 1)).not.toBeNull();
  // The oldest was at 0: at five minutes it has left the span, and eleven are left.
  expect(tooSoon(actions, PACE_SPAN_MS)).toBeNull();
});

it.each<[number, string]>([
  [PACE_SPAN_MS - 1_000, "a few seconds"],
  [PACE_SPAN_MS - 25_000, "30 seconds"],
  [PACE_SPAN_MS - 60_000, "a minute"],
  [PACE_SPAN_MS - 100_000, "2 minutes"],
  [120_000, "3 minutes"],
])("CF-7: the refusal says roughly when to try again: at %i, in about %s", (at, when) => {
  expect(tooSoon(every(PACE_MOST, 10), at)).toBe(`Too soon: that is more than twelve actions in five minutes. Try again in about ${when}.`);
});

it("CF-7: a read-back waits until three seconds after the last action, and not at all when they have passed", () => {
  expect(gapEnd([1_000, 5_000], 6_000)).toBe(5_000 + PACE_GAP_MS);
  expect(gapEnd([1_000, 5_000], 5_000 + PACE_GAP_MS)).toBeNull();
  expect(gapEnd([], 10)).toBeNull();
});

it("only the actions of the last five minutes are kept", () => {
  expect(recent([0, 1_000, 2_000], PACE_SPAN_MS + 1_000)).toEqual([2_000]);
});
