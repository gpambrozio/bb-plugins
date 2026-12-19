import { describe, expect, it } from "vitest";

import { createStore, RECENT_SUCCESSION_LIMIT } from "./store";
import { memoryKv } from "./testing/fakes";

describe("the store's hand-overs", () => {
  it("keeps the last one and the last few, oldest first", async () => {
    const store = createStore(memoryKv());
    expect(await store.succession()).toBeNull();
    expect(await store.recentSuccessions()).toEqual([]);

    await store.setSuccession({ from: "thr_a", to: "thr_b", at: 1 });
    await store.setSuccession({ from: "thr_b", to: "thr_c", at: 2 });

    expect(await store.succession()).toEqual({ from: "thr_b", to: "thr_c", at: 2 });
    expect(await store.recentSuccessions()).toEqual([
      { from: "thr_a", to: "thr_b", at: 1 },
      { from: "thr_b", to: "thr_c", at: 2 },
    ]);
  });

  it("keeps no more than its limit", async () => {
    const store = createStore(memoryKv());
    for (let at = 1; at <= RECENT_SUCCESSION_LIMIT + 3; at += 1) await store.setSuccession({ from: `thr_${at}`, to: `thr_${at + 1}`, at });

    const recent = await store.recentSuccessions();
    expect(recent).toHaveLength(RECENT_SUCCESSION_LIMIT);
    expect(recent.at(-1)).toEqual({ from: `thr_${RECENT_SUCCESSION_LIMIT + 3}`, to: `thr_${RECENT_SUCCESSION_LIMIT + 4}`, at: RECENT_SUCCESSION_LIMIT + 3 });
  });

  it("reads a hand-over recorded before the recent ones were kept as the only recent one", async () => {
    const kv = memoryKv();
    await kv.set("succession", { from: "thr_a", to: "thr_b", at: 1 });
    const store = createStore(kv);

    expect(await store.recentSuccessions()).toEqual([{ from: "thr_a", to: "thr_b", at: 1 }]);
    await store.setSuccession({ from: "thr_b", to: "thr_c", at: 2 });
    expect(await store.recentSuccessions()).toEqual([
      { from: "thr_a", to: "thr_b", at: 1 },
      { from: "thr_b", to: "thr_c", at: 2 },
    ]);
  });
});
