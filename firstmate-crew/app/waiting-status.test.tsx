// @vitest-environment jsdom
/** What bb is told to show on the FirstMate tab: the count from `fleet.waiting`, and nothing at zero. */
import { cleanup, screen, waitFor } from "@testing-library/react";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import type { ExperimentalTabPresentation } from "@get-bb/plugin-sdk/app";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { rpcContract } from "../shared/contract";

vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn(), info: vi.fn(), dismiss: vi.fn() }) }));

/** jsdom has no `matchMedia`; `narrow` is whether the window is phone-sized. */
let narrow = false;
beforeEach(() => {
  narrow = false;
  window.matchMedia = ((query: string) => ({
    matches: narrow && query === "(max-width: 767px)",
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
});
afterEach(cleanup);

/** The first answer can take a while on a machine running the whole suite at once. */
const PATIENT = { timeout: 4_000 };

type UsePresentation = (props: { threadId: string; environment: null; params: null }) => ExperimentalTabPresentation;

/** Runs the hook the tab registers, as bb does for an open tab, and prints what it returns. */
async function present(answer: () => number) {
  const app = await loadPluginApp(() => import("../app"));
  const tab = app.tabs.find(({ id }) => id === "firstmate") as unknown as { usePresentation: UsePresentation };
  const asked: unknown[] = [];
  let renders = 0;
  function Strip() {
    renders += 1;
    return <output>{JSON.stringify(tab.usePresentation({ threadId: "thr_mate", environment: null, params: null }))}</output>;
  }
  renderSlot({ component: Strip }, {}, {
    experimental_rpcContract: rpcContract,
    rpc: {
      "fleet.waiting": (input) => {
        asked.push(input);
        return answer();
      },
    },
  });
  const shown = () => JSON.parse(screen.getByRole("status").textContent ?? "") as ExperimentalTabPresentation;
  return { asked, shown, renders: () => renders };
}

describe("the FirstMate tab's status", () => {
  it.each([
    [1, "1 waiting"],
    [3, "3 waiting"],
  ])("says how many wait: %i", async (count, status) => {
    const { shown } = await present(() => count);
    await waitFor(() => expect(shown()).toEqual({ status }), PATIENT);
  });

  it("puts the number in the title on a phone-sized window, whose pager draws no status", async () => {
    narrow = true;
    const { shown } = await present(() => 2);
    await waitFor(() => expect(shown()).toEqual({ title: "FirstMate (2)" }), PATIENT);
  });

  it("is none at zero, and leaves the title and the icon to bb", async () => {
    const { asked, shown } = await present(() => 0);
    await waitFor(() => expect(asked).toHaveLength(1), PATIENT);
    expect(shown()).toEqual({ status: null });
  });

  it("reads the count once for its thread and then rests", async () => {
    const { asked, shown, renders } = await present(() => 2);
    await waitFor(() => expect(shown().status).toBe("2 waiting"), PATIENT);
    const settled = renders();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(asked).toEqual([{ threadId: "thr_mate" }]);
    expect(renders()).toBe(settled);
  });
});
