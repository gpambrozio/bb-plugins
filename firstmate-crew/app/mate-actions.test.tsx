// @vitest-environment jsdom
/**
 * The first mate's controls on the board, in one menu: Restart and Restart with another agent, which ask first,
 * Compact, which runs at once, and the settings.
 */
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { toast } from "sonner";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { BLOCKED_HINT, MateActions } from "./mate-actions";
import { ANOTHER_AGENT, RESTART_CONFIRMATION } from "./restart";
import { stubBrowser } from "./testing/browser";

vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn(), dismiss: vi.fn() }) }));

const toastMock = toast as unknown as { success: ReturnType<typeof vi.fn>; error: ReturnType<typeof vi.fn> };

beforeAll(stubBrowser);

beforeEach(() => vi.clearAllMocks());
afterEach(() => cleanup());

const MORE = "More first mate actions";

async function openMenu() {
  fireEvent.pointerDown(screen.getByRole("button", { name: MORE }), { button: 0, ctrlKey: false, pointerType: "mouse" });
  return screen.findByRole("menu");
}

describe("the board's first mate controls", () => {
  it("are one menu: the two restarts, Compact and the settings", async () => {
    renderSlot({ component: () => <MateActions status="idle" sending={false} onChanged={() => {}} /> }, {}, {});
    await openMenu();
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Restart", ANOTHER_AGENT.label, "Compact", "Settings"]);
    expect(screen.queryByText(BLOCKED_HINT)).toBeNull();
  });

  it("ask before a restart, and restart the first mate on the board", async () => {
    const view = renderSlot({ component: () => <MateActions mateId="thr_mate" status="idle" sending={false} onChanged={() => {}} /> }, {}, {
      rpc: { "mate.restart": () => ({ threadId: "thr_new", previousThreadId: "thr_mate", moved: 0, warnings: [] }) },
    });
    await openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Restart" }));
    expect(await screen.findByText(RESTART_CONFIRMATION.description)).toBeTruthy();
    expect(view.rpcCalls).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: RESTART_CONFIRMATION.confirmLabel }));
    await waitFor(() => expect(view.rpcCalls).toEqual([{ method: "mate.restart", input: { threadId: "thr_mate" } }]));
  });

  it("compact the first mate at once from the menu, with no confirmation", async () => {
    const onChanged = vi.fn();
    const view = renderSlot({ component: () => <MateActions status="idle" sending={false} onChanged={onChanged} /> }, {}, {
      rpc: { "mate.compact": () => ({ ok: true }) },
    });

    await openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Compact" }));

    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(view.rpcCalls.filter((call) => call.method === "mate.compact").map((call) => call.input)).toEqual([{}]);
    expect(toastMock.success).toHaveBeenCalledWith("The first mate is compacting its conversation.");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("report a refused compaction", async () => {
    const onChanged = vi.fn();
    renderSlot({ component: () => <MateActions status="idle" sending={false} onChanged={onChanged} /> }, {}, {
      rpc: {
        "mate.compact": () => {
          throw new Error("Compact refused: the first mate is mid-turn.");
        },
      },
    });

    await openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Compact" }));

    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("Compact refused: the first mate is mid-turn."));
    expect(onChanged).not.toHaveBeenCalled();
  });

  it.each([
    ["mid-turn", { status: "active" as const, sending: false }],
    ["while a message is on its way", { status: "idle" as const, sending: true }],
  ])("wait %s, and the menu says so, but the settings open", async (_when, props) => {
    renderSlot({ component: () => <MateActions {...props} onChanged={() => {}} /> }, {}, {});
    await openMenu();
    const off = (name: string) => screen.getByRole("menuitem", { name }).getAttribute("aria-disabled") === "true";
    expect(["Restart", ANOTHER_AGENT.label, "Compact", "Settings"].map(off)).toEqual([true, true, true, false]);
    expect(screen.getByText(BLOCKED_HINT)).toBeTruthy();
  });
});
