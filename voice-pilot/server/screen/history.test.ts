import { describe, expect, it } from "vitest";

import { type ScreenHistory, noScreen, selected, shown } from "./history";

/** The reports of a window, each as [number, thread, when it arrived], taken in that order. */
function reported(...reports: Array<[seq: number, threadId: string | null, at: number]>): ScreenHistory {
  return reports.reduce<ScreenHistory>((history, [seq, threadId, at]) => shown(history, { seq, threadId, at }), noScreen);
}

describe("the thread on screen (T-1, T-3)", () => {
  it("with no report there is no thread, then or now", () => {
    expect(selected(noScreen, 1_000)).toEqual({ then: null, now: null });
  });

  it("the selected thread is the one on screen when the request's words began, and the one on screen now", () => {
    const history = reported([1, "thr_a", 100]);
    expect(selected(history, 500)).toEqual({ then: "thr_a", now: "thr_a" });
    // A report that arrived at the very moment the words began was on screen then.
    expect(selected(history, 100)).toEqual({ then: "thr_a", now: "thr_a" });
    // Before the first report nothing is known to have been on screen.
    expect(selected(history, 99)).toEqual({ then: null, now: "thr_a" });
  });

  it("AC-T-1: a move to B after the request began is seen: A then, B now, so the voice asks which and stops neither", () => {
    // A on screen; "stop the selected thread" begins at 1,000; the user moves to B before the voice has acted.
    const history = reported([1, "thr_a", 100], [2, "thr_b", 1_400]);
    const { then, now } = selected(history, 1_000);
    expect({ then, now }).toEqual({ then: "thr_a", now: "thr_b" });
    expect(then).not.toBe(now);
  });

  it("AC-T-2: a move to B before the request began proposes B, whatever was coughed while A was on screen", () => {
    // A on screen; a cough at 400, which starts no request; B at 700; "stop the selected thread" begins at 1,000.
    const history = reported([1, "thr_a", 100], [2, "thr_b", 700]);
    expect(selected(history, 1_000)).toEqual({ then: "thr_b", now: "thr_b" });
    // Had the cough begun the request, it would have been A's: the beginning is what decides.
    expect(selected(history, 400)).toEqual({ then: "thr_a", now: "thr_b" });
  });

  it("a window that shows no thread says so, and that is what was on screen", () => {
    const history = reported([1, "thr_a", 100], [2, null, 700]);
    expect(selected(history, 1_000)).toEqual({ then: null, now: null });
    expect(selected(history, 500)).toEqual({ then: "thr_a", now: null });
  });

  it("there and back during a request is no move: the same thread then and now", () => {
    const history = reported([1, "thr_a", 100], [2, "thr_b", 1_200], [3, "thr_a", 1_300]);
    expect(selected(history, 1_000)).toEqual({ then: "thr_a", now: "thr_a" });
  });

  it("P-9: a report numbered at or below the newest is dropped, whenever it arrives", () => {
    const history = reported([2, "thr_b", 200], [1, "thr_a", 300], [2, "thr_c", 400]);
    expect(history).toEqual([{ seq: 2, threadId: "thr_b", at: 200 }]);
    expect(selected(history, 1_000)).toEqual({ then: "thr_b", now: "thr_b" });
    // Dropped means unchanged: the very same history.
    expect(shown(history, { seq: 1, threadId: "thr_a", at: 500 })).toBe(history);
  });

  it("keeps the last eight reports, and changes no history it was given", () => {
    const nine = Array.from({ length: 9 }, (_, index): [number, string, number] => [index + 1, `thr_${index + 1}`, (index + 1) * 100]);
    const eight = reported(...nine.slice(0, 8));
    const history = shown(eight, { seq: 9, threadId: "thr_9", at: 900 });
    expect(history.map((screen) => screen.seq)).toEqual([2, 3, 4, 5, 6, 7, 8, 9]);
    expect(eight.map((screen) => screen.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(noScreen).toEqual([]);
    // What was on screen before the oldest report kept is no longer known: none then, which is never a wrong thread.
    expect(selected(history, 150)).toEqual({ then: null, now: "thr_9" });
    expect(selected(history, 250)).toEqual({ then: "thr_2", now: "thr_9" });
  });
});
