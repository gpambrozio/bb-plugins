// @vitest-environment jsdom
import { act, cleanup, waitFor } from "@testing-library/react";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import type { ExperimentalThreadEnvironment, ExperimentalThreadTabProps } from "@get-bb/plugin-sdk/app";
import { afterEach, describe, expect, it, vi } from "vitest";

import { REVIEWS_CHANNEL } from "../shared/types";
import { useReviewTabPresentation } from "./tab";

vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }));
vi.mock("@pierre/diffs/react", () => ({ PatchDiff: () => <div data-testid="patch" /> }));

afterEach(() => cleanup());

type Counts = { open: number; total: number };
const environment = (id: string) => ({ id }) as ExperimentalThreadEnvironment;
const props = (threadId: string, environmentId: string | null): ExperimentalThreadTabProps => ({
  threadId,
  environment: environmentId === null ? null : environment(environmentId),
});

/** Runs the hook as bb does, noting what every render returned. */
function probe() {
  const seen: { threadId: string; status: string | null | undefined }[] = [];
  function Probe(input: ExperimentalThreadTabProps) {
    const { status } = useReviewTabPresentation(input);
    seen.push({ threadId: input.threadId, status });
    return null;
  }
  return { Probe, seen, last: () => seen.at(-1)?.status };
}

const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 20)));

describe("the Review tab's status", () => {
  it("is registered on the tab, which keeps its own title and icon", async () => {
    const app = await loadPluginApp(() => import("../app"));
    expect(app.tabs.map((tab) => [tab.id, tab.title, tab.icon])).toEqual([["review", "Review", "FileDiff"]]);
    expect(app.tabs[0]!.usePresentation).toBe(useReviewTabPresentation);
  });

  it.each([
    [{ open: 0, total: 0 }, null],
    [{ open: 0, total: 4 }, null],
    [{ open: 1, total: 4 }, "1 open"],
    [{ open: 3, total: 4 }, "3 open"],
  ])("for %o is %o", async (counts, status) => {
    const { Probe, last } = probe();
    const slot = renderSlot({ component: Probe }, props("thr_1", "env_1"), { rpc: { reviewCounts: () => counts } });
    await waitFor(() => expect(slot.inspection.rpcCalls).toHaveLength(1));
    await settle();
    expect(last()).toBe(status);
    expect(slot.inspection.rpcCalls[0]!.input).toEqual({ environmentId: "env_1" });
  });

  it("follows comments as they change, and reads only then", async () => {
    let counts: Counts = { open: 1, total: 1 };
    const { Probe, seen, last } = probe();
    const slot = renderSlot({ component: Probe }, props("thr_1", "env_1"), { rpc: { reviewCounts: () => counts } });
    await waitFor(() => expect(last()).toBe("1 open"));
    for (const [next, status] of [[{ open: 2, total: 2 }, "2 open"], [{ open: 0, total: 2 }, null]] as const) {
      counts = next;
      await act(async () => slot.emitRealtime(REVIEWS_CHANNEL, { kind: "threads", sessionId: "s" }));
      await waitFor(() => expect(last()).toBe(status));
    }
    const renders = seen.length;
    await settle();
    expect(seen).toHaveLength(renders);
    expect(slot.inspection.rpcCalls).toHaveLength(3);
  });

  it("never shows one thread's count on another, nor on a thread without an environment", async () => {
    const { Probe, seen, last } = probe();
    const reviewCounts = (input: unknown) => ((input as { environmentId: string }).environmentId === "env_1" ? { open: 3, total: 3 } : { open: 1, total: 1 });
    const slot = renderSlot({ component: Probe }, props("thr_1", "env_1"), { rpc: { reviewCounts } });
    await waitFor(() => expect(last()).toBe("3 open"));
    slot.rerender(<Probe {...props("thr_2", "env_2")} />);
    await waitFor(() => expect(last()).toBe("1 open"));
    slot.rerender(<Probe {...props("thr_3", null)} />);
    await settle();
    expect(new Set(seen.filter((row) => row.threadId === "thr_2").map((row) => row.status))).toEqual(new Set([null, "1 open"]));
    expect(new Set(seen.filter((row) => row.threadId === "thr_3").map((row) => row.status))).toEqual(new Set([null]));
  });
});
