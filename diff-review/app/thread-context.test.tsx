// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { experimental_THREAD_INFO_ROW_GROUPS, type ExperimentalThreadContextSegmentInput } from "@get-bb/plugin-sdk/app";
import { afterEach, describe, expect, it, vi } from "vitest";

import { registerReviewContext, ReviewContextCardRow, ReviewContextSegment, useReviewSegmentVisible } from "./thread-context";

vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }));
vi.mock("@pierre/diffs/react", () => ({ PatchDiff: () => <div data-testid="patch" /> }));

afterEach(() => cleanup());

const PROPS = { threadId: "thr_1", projectId: "proj_1", environment: { id: "env_1" } };
const OPENED = [{ method: "openTab", options: { tab: { id: "review", context: { kind: "thread" }, availability: "action" } } }];
const GIT = experimental_THREAD_INFO_ROW_GROUPS.git;
const SEGMENT = { ...PROPS, isExpanded: false, onToggle: () => undefined, toggleRef: () => undefined, collapseRef: () => undefined };

describe("the Review item in the thread's context", () => {
  it("registers one context item on bb 0.51, with a card row and a banner segment", async () => {
    const app = await loadPluginApp(() => import("../app"));
    expect(app.threadContextItems.map((item) => [item.id, item.group, item.card?.kind, item.banner?.title])).toEqual([["review", GIT, "row", "Review"]]);
    expect(app.threadContextCardRows).toEqual([]);
    expect(app.threadContextSegments).toEqual([]);
  });

  it("falls back to a card row on bb 0.50, which has no context item slot", () => {
    const rows: { id: string; group: string }[] = [];
    const slots = { experimental_threadContextCardRow: (row: (typeof rows)[number]) => rows.push(row) };
    expect(registerReviewContext(slots as never)).toBe("card-row");
    expect(rows.map((row) => [row.id, row.group])).toEqual([["review", GIT]]);
  });

  it("registers nothing on a bb with neither slot, and does not throw", () => {
    expect(registerReviewContext({} as never)).toBe("none");
  });

  it("does not import bb's card row by name, which fails the build on bb 0.48.0", () => {
    const source = readFileSync(join(import.meta.dirname, "thread-context.tsx"), "utf8");
    const named = [...source.matchAll(/import \{([^}]*)\} from "@get-bb\/plugin-sdk\/app"/g)].map((match) => match[1]).join();
    expect(named).toContain("experimental_useAppPanel");
    expect(named).not.toContain("experimental_ThreadContextCardRow");
  });

  it("prefers the context item when bb has both slots", () => {
    const calls: string[] = [];
    const slots = { experimental_threadContextItem: () => calls.push("item"), experimental_threadContextCardRow: () => calls.push("row") };
    expect(registerReviewContext(slots as never)).toBe("context-item");
    expect(calls).toEqual(["item"]);
  });

  it("draws a card row with the open count, which opens the Review tab", async () => {
    const slot = renderSlot({ component: ReviewContextCardRow }, PROPS, { rpc: { reviewCounts: () => ({ open: 2, total: 3 }) }, experimental_panel: { openTab: () => true } });
    const row = await screen.findByTestId("bb-thread-context-card-row");
    await waitFor(() => expect(row.textContent).toBe("Review2 open"));
    expect(row.getAttribute("title")).toBe("2 open of 3 comment threads. Open the Review tab.");
    fireEvent.click(row);
    expect(slot.inspection.experimental_panelCalls).toEqual(OPENED);
    expect(slot.inspection.rpcCalls[0]!.input).toEqual({ environmentId: "env_1" });
  });

  it("says a review's comments are all closed in the card, and shows no row without any", async () => {
    renderSlot({ component: ReviewContextCardRow }, PROPS, { rpc: { reviewCounts: () => ({ open: 0, total: 4 }) } });
    expect((await screen.findByTestId("bb-thread-context-card-row")).textContent).toBe("Reviewall closed");
    cleanup();
    const empty = renderSlot({ component: ReviewContextCardRow }, PROPS, { rpc: { reviewCounts: () => ({ open: 0, total: 0 }) } });
    await waitFor(() => expect(empty.inspection.rpcCalls).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(empty.container.textContent).toBe("");
  });

  it("shows the banner segment only while comments are open", async () => {
    const answers = [{ open: 1, total: 2 }, { open: 0, total: 2 }];
    for (const counts of answers) {
      function Probe(props: ExperimentalThreadContextSegmentInput) {
        return <output>{String(useReviewSegmentVisible(props))}</output>;
      }
      renderSlot({ component: Probe }, PROPS, { rpc: { reviewCounts: () => counts } });
      await waitFor(() => expect(screen.getByRole("status").textContent).toBe(String(counts.open > 0)));
      cleanup();
    }
  });

  it("names the open comments in the banner and opens the Review tab", async () => {
    const slot = renderSlot(
      { component: ReviewContextSegment },
      { ...SEGMENT, segments: [{ key: "diff-review/review", pluginId: "diff-review" }] },
      { rpc: { reviewCounts: () => ({ open: 3, total: 5 }) }, experimental_panel: { openTab: () => true } },
    );
    const button = await screen.findByRole("button", { name: "3 open of 5 comment threads. Open the Review tab" });
    expect(button.textContent).toBe("3 open review comments");
    fireEvent.click(button);
    expect(slot.inspection.experimental_panelCalls).toEqual(OPENED);
  });

  it("shortens the banner segment when the row has other segments", async () => {
    renderSlot(
      { component: ReviewContextSegment },
      { ...SEGMENT, segments: [{ key: "bb--core/parent", pluginId: "bb--core" }, { key: "diff-review/review", pluginId: "diff-review" }] },
      { rpc: { reviewCounts: () => ({ open: 1, total: 1 }) } },
    );
    expect((await screen.findByRole("button")).textContent).toBe("Review: 1 open");
  });
});
