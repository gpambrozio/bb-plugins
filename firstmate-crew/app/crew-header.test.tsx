// @vitest-environment jsdom
/**
 * The row under a crewmate's thread header: its card in one line and a way back to the board, read through
 * `crew.header`; nothing at all for a thread that is not crew.
 */
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { afterEach, describe, expect, it, vi } from "vitest";

import { rpcContract } from "../shared/contract";
import type { CrewHeader } from "../shared/types";
import { CrewHeaderRow } from "./crew-header";
import { introStore } from "./intro-store";

vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn(), info: vi.fn(), dismiss: vi.fn() }) }));

afterEach(() => {
  cleanup();
  introStore.showBoardFor(null);
});

const HEADER: CrewHeader = {
  mateThreadId: "thr_mate",
  taskId: "fix-login",
  title: "Fix the login",
  column: "blocked",
  report: { state: "blocked", text: "need a deploy key" },
};

function renderRow(answer: CrewHeader | null) {
  const asked: string[] = [];
  const view = renderSlot(
    { component: CrewHeaderRow },
    { threadId: "thr_a", projectId: "proj_web", environment: null },
    {
      experimental_rpcContract: rpcContract,
      rpc: {
        "crew.header": (input) => {
          asked.push((input as { threadId: string }).threadId);
          return answer;
        },
      },
    },
  );
  return { view, asked };
}

describe("the crew header row", () => {
  it("shows the crewmate's task, title, column and status line", async () => {
    const { asked } = renderRow(HEADER);
    await waitFor(() => expect(screen.getByText("Fix the login")).toBeTruthy());
    expect(asked).toEqual(["thr_a"]);
    expect(screen.getByText("fix-login")).toBeTruthy();
    expect(screen.getByText("Blocked")).toBeTruthy();
    expect(screen.getByText("Blocked: need a deploy key")).toBeTruthy();
  });

  it("goes back to the board on the first mate's thread, which opens its FirstMate tab", async () => {
    const { view } = renderRow(HEADER);
    fireEvent.click(await screen.findByRole("button", { name: "Board" }));
    expect(view.inspection.navigateCalls).toEqual([expect.objectContaining({ method: "toThread", threadId: "thr_mate" })]);
    expect(introStore.get().boardFor).toBe("thr_mate");
  });

  it("draws nothing for a thread that is not crew", async () => {
    const { asked, view } = renderRow(null);
    await waitFor(() => expect(asked).toEqual(["thr_a"]));
    expect(view.container.textContent).toBe("");
  });

  it("is registered as a thread header row", async () => {
    const app = await loadPluginApp(() => import("../app"));
    expect(app.threadHeaderRows.map((row) => row.id)).toEqual(["crew"]);
  });
});
