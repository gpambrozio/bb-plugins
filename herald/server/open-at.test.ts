import { describe, expect, it } from "vitest";

import type { AttentionEntry, HistoryItem } from "../shared/herald";
import { BackgroundPlacement, placementRunOf, withMessageSeqs, type PlacementRun } from "./open-at";
import { recordingLog } from "./testing/fixtures";

function entry(threadId: string, eventId: string): AttentionEntry {
  return {
    threadId,
    projectId: "p1",
    projectName: null,
    threadTitle: null,
    lastRequest: null,
    folder: null,
    reason: "finished",
    eventId,
    requestId: null,
    createdAt: new Date(0).toISOString(),
    headline: "Finished",
    detail: null,
    summary: { status: "ready", text: "Done." },
  };
}

function item(eventId: string, overrides: Partial<HistoryItem> = {}): HistoryItem {
  return { eventId, reason: "finished", createdAt: new Date(0).toISOString(), headline: "Finished", text: "Done.", ...overrides };
}

describe("withMessageSeqs", () => {
  it("gives each entry its own sentence's link sequence, reading each thread's history once", async () => {
    const reads: string[] = [];
    const histories: Record<string, HistoryItem[]> = {
      t1: [item("t1:idle:2", { messageId: "m2", messageSeq: 20 }), item("t1:idle:1", { messageId: "m1", messageSeq: 10 })],
      t2: [item("t2:idle:1", { messageId: "m3" })],
    };
    const listed = await withMessageSeqs(
      [entry("t1", "t1:idle:2"), entry("t2", "t2:idle:1"), entry("t3", "t3:idle:1"), entry("t1", "t1:idle:9")],
      async (threadId) => {
        reads.push(threadId);
        return histories[threadId] ?? [];
      },
      recordingLog(),
    );
    // The entry's own event only: an older sentence's message is not where this one opens.
    expect(listed.map((listedEntry) => listedEntry.messageSeq)).toEqual([20, undefined, undefined, undefined]);
    expect(listed[1]).not.toHaveProperty("messageSeq");
    expect(reads.sort()).toEqual(["t1", "t2", "t3"]);
  });

  it("keeps a thread's entries as they are when its history cannot be read", async () => {
    const log = recordingLog();
    const entries = [entry("t1", "t1:idle:1")];
    expect(await withMessageSeqs(entries, async () => Promise.reject(new Error("kv is away")), log)).toEqual(entries);
    expect(log.lines.some((line) => line.includes("kv is away"))).toBe(true);
  });
});

describe("placementRunOf", () => {
  it("tells a kept sequence from nothing new and from a bb whose timeline has none", () => {
    expect(placementRunOf(new Map([["e1", "m1"]]), new Map([["e1", 4]]))).toBe("kept");
    expect(placementRunOf(new Map(), new Map())).toBe("nothing");
    // Given up on is not a place: it says nothing about the bb.
    expect(placementRunOf(new Map([["e1", null]]), new Map())).toBe("nothing");
    expect(placementRunOf(new Map([["e1", "m1"]]), new Map())).toBe("no-seqs");
  });
});

describe("BackgroundPlacement", () => {
  it("stops placing for good once a run shows bb's timeline has no link sequences", async () => {
    const log = recordingLog();
    const runs: string[] = [];
    const placement = new BackgroundPlacement(
      async (threadId) => {
        runs.push(threadId);
        return "no-seqs";
      },
      () => {},
      log,
    );
    placement.request("t1");
    placement.request("t1");
    await placement.settled();
    placement.request("t2");
    await placement.settled();
    expect(runs).toEqual(["t1"]);
    expect(log.lines.filter((line) => line.includes("no message link sequences"))).toHaveLength(1);
  });

  function gate() {
    let open: () => void = () => {};
    const opened = new Promise<void>((resolve) => (open = resolve));
    return { opened, open };
  }

  it("runs one placement per thread at a time, and once more after it for any requests meanwhile", async () => {
    const first = gate();
    const runs: string[] = [];
    let placed = 0;
    const placement = new BackgroundPlacement(
      async (threadId) => {
        runs.push(threadId);
        if (runs.length === 1) await first.opened;
        return threadId === "t1" ? "kept" : "nothing";
      },
      () => (placed += 1),
      recordingLog(),
    );
    placement.request("t1");
    placement.request("t1");
    placement.request("t1");
    placement.request("t2");
    first.open();
    await placement.settled();
    expect(runs).toEqual(["t1", "t2", "t1"]);
    // Told once per run that kept a new sequence: t1's two runs, not t2's.
    expect(placed).toBe(2);
  });

  it("logs a run that fails and carries on", async () => {
    const log = recordingLog();
    let calls = 0;
    const placement = new BackgroundPlacement(
      async () => {
        calls += 1;
        if (calls === 1) throw new Error("bb is down");
        return "nothing";
      },
      () => {},
      log,
    );
    placement.request("t1");
    await placement.settled();
    placement.request("t1");
    await placement.settled();
    expect(calls).toBe(2);
    expect(log.lines.some((line) => line.includes("bb is down"))).toBe(true);
  });

  it("aborts the runs on unload, waits for them, tells no one, and starts none after", async () => {
    const log = recordingLog();
    const signals: AbortSignal[] = [];
    let placed = 0;
    const placement = new BackgroundPlacement(
      (_threadId, signal) => {
        signals.push(signal);
        return new Promise<PlacementRun>((resolve) => signal.addEventListener("abort", () => resolve("kept")));
      },
      () => (placed += 1),
      log,
    );
    placement.request("t1");
    placement.request("t1");
    await placement.dispose();
    expect(signals).toHaveLength(1);
    expect(signals[0]?.aborted).toBe(true);
    expect(placed).toBe(0);
    placement.request("t2");
    await placement.settled();
    expect(signals).toHaveLength(1);
  });
});
