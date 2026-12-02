import { describe, expect, it } from "vitest";

import { DEBUG_MAX_ENTRIES, DebugLog, type DebugEntry, type DebugPage } from "../server/debug-log";
import {
  DEBUG_OPEN_WAIT_MS,
  DEBUG_TAB,
  EMPTY_DEBUG,
  asText,
  isLong,
  makeDebugOpenRequest,
  mergePage,
  nextSeq,
  openDebugLog,
  sessionLabel,
  sessionLength,
  shownSession,
  sinceStart,
  visible,
  type DebugSessionItem,
} from "./debug-view";

const entry = (seq: number, overrides: Partial<DebugEntry> = {}): DebugEntry => ({ seq, at: 1_000 + seq * 100, kind: "heard", title: `Entry ${seq}`, ...overrides });
const page = (sessionId: string | null, entries: DebugEntry[], more = false, live = true): DebugPage => ({ sessionId, startedAt: 1_000, entries, more, dropped: 0, keptFrom: { briefing: 0, other: 0 }, live });

describe("the debug view's state", () => {
  it("takes a first session's page whole, then adds only what is new", () => {
    let { state, reread } = mergePage(EMPTY_DEBUG, page("vp_1", [entry(1), entry(2)]));
    expect(reread).toBe(false);
    expect(nextSeq(state)).toBe(2);
    ({ state } = mergePage(state, page("vp_1", [entry(2), entry(3)])));
    expect(state.entries.map((item) => item.seq)).toEqual([1, 2, 3]);
  });

  // Astra review, finding 15: an open view kept every entry the server's cap had dropped, past the caps.
  it("drops what the server's cap dropped, so an open view stays within the caps", () => {
    const log = new DebugLog("vp_1", 0, () => 0);
    log.add("briefing", "Standing instructions", "Be brief.");
    let state = EMPTY_DEBUG;
    const read = () => {
      for (;;) {
        const next = log.page(nextSeq(state));
        state = mergePage(state, next).state;
        if (!next.more) break;
      }
    };
    for (let i = 0; i < DEBUG_MAX_ENTRIES + 50; i += 1) {
      log.add("turn", `Turn ${i}`);
      if (i % 100 === 0) read();
    }
    read();
    expect(state.entries).toHaveLength(DEBUG_MAX_ENTRIES);
    expect(state.entries[0]?.kind).toBe("briefing");
    expect(state.entries[1]?.title).toBe("Turn 51");
    expect(state.dropped).toBe(51);
  });

  it("starts over when listening starts again, reading the new session from its start", () => {
    const { state } = mergePage(EMPTY_DEBUG, page("vp_1", [entry(1), entry(2), entry(3)]));
    const next = mergePage(state, page("vp_2", [entry(4)]));
    expect(next.reread).toBe(true);
    expect(next.state).toMatchObject({ sessionId: "vp_2", entries: [] });
    expect(nextSeq(next.state)).toBe(0);
    const read = mergePage(next.state, page("vp_2", [entry(1), entry(2)]));
    expect(read.state.entries.map((item) => item.seq)).toEqual([1, 2]);
  });

  it("hides the turn markers on request, folds long texts, and copies as plain text", () => {
    const entries = [entry(1, { kind: "turn", title: "You started speaking" }), entry(2, { text: "Hold it for now." })];
    expect(visible(entries, false).map((item) => item.seq)).toEqual([2]);
    expect(isLong("short")).toBe(false);
    expect(isLong("x".repeat(700))).toBe(true);
    expect(isLong("a\n".repeat(20))).toBe(true);
    expect(sinceStart(2_500, 1_000)).toBe("+1.5 s");
    const text = asText({ sessionId: "vp_1", startedAt: 1_000, entries, dropped: 0, live: false });
    expect(text.split("\n")[0]).toMatch(/^Voice Pilot debug log, session vp_1, started [A-Z][a-z]{2} \d{1,2}, \d\d:\d\d$/u);
    expect(text).toMatch(/\] Heard: Entry 2\n {4}Hold it for now\.$/u);
  });
});

describe("the session selector", () => {
  const at = new Date(2026, 10, 29, 14, 2).getTime();
  const item = (id: string, patch: Partial<DebugSessionItem> = {}): DebugSessionItem => ({ id, startedAt: at, lastAt: at + 40_000, endedAt: null, place: null, entries: 3, live: false, ...patch });

  it("names each session by when it started, how long it ran and where", () => {
    expect(sessionLabel(item("vp_1", { place: "Studio Mac", endedAt: at + 12 * 60_000 }))).toBe("Nov 29, 14:02 · 12 min · Studio Mac");
    expect(sessionLabel(item("vp_2", { live: true }))).toBe("Live · Nov 29, 14:02 · 40 s");
    expect(sessionLength({ startedAt: 0, lastAt: 65 * 60_000, endedAt: null })).toBe("1 h 5 min");
    expect(sessionLength({ startedAt: 0, lastAt: 2 * 3_600_000, endedAt: null })).toBe("2 h");
  });

  it("shows the latest until the reader picks another, and falls back to the latest once that one is gone", () => {
    const sessions = [item("vp_3"), item("vp_2"), item("vp_1")];
    expect(shownSession([], null)).toBeNull();
    expect(shownSession(sessions, null)).toBe("vp_3");
    expect(shownSession(sessions, "vp_2")).toBe("vp_2");
    expect(shownSession(sessions, "vp_0")).toBe("vp_3");
  });

  it("marks a session that ended, so its page reads as final", () => {
    const { state } = mergePage(EMPTY_DEBUG, page("vp_1", [entry(1)], false, true));
    expect(state.live).toBe(true);
    const ended = mergePage(state, page("vp_1", [], false, false));
    expect(ended.state.live).toBe(false);
    expect(ended.state.entries).toHaveLength(1);
  });
});

describe("opening the debug tab", () => {
  const TAB = { id: "debug", context: { kind: "thread" }, availability: "action" };

  it("opens the side-panel tab through the focused surface's panel when it takes it", () => {
    const request = makeDebugOpenRequest(() => 0);
    const calls: unknown[] = [];
    openDebugLog({ openTab: (options) => (calls.push(options), true) }, "thr_mate", request);
    expect(calls).toEqual([{ tab: TAB }]);
    expect(DEBUG_TAB).toEqual(TAB);
    expect(request.wanted).toBeNull();
  });

  it("leaves a request for the thread's own view when the surface declines, or for the Voice page with none", () => {
    const request = makeDebugOpenRequest(() => 0);
    openDebugLog({ openTab: () => false }, "thr_mate", request);
    expect(request.wanted).toEqual({ threadId: "thr_mate", at: 0 });
    expect(request.isFor("thr_mate")).toBe(true);
    expect(request.isFor("thr_other")).toBe(false);
    expect(request.isFor(null)).toBe(false);
    openDebugLog({ openTab: () => false }, null, request);
    expect(request.wanted).toEqual({ threadId: null, at: 0 });
    expect(request.isFor(null)).toBe(false);
  });

  it("forgets a request its thread did not take in time, and tells its listeners", () => {
    let now = 0;
    const request = makeDebugOpenRequest(() => now);
    const heard: (string | null | undefined)[] = [];
    request.subscribe(() => heard.push(request.wanted?.threadId));
    request.ask("thr_mate");
    now = DEBUG_OPEN_WAIT_MS + 1;
    expect(request.isFor("thr_mate")).toBe(false);
    request.done();
    request.done();
    expect(heard).toEqual(["thr_mate", undefined]);
  });
});
