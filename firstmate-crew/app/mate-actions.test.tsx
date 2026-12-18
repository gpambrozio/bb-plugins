// @vitest-environment jsdom
/**
 * The first mate's controls on the board: Restart is the split button's face, and its menu holds
 * "Restart with another agent" and Compact, which runs at once, as it did as a button of its own.
 */
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { toast } from "sonner";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { MateActions } from "./mate-actions";
import { ANOTHER_AGENT, COMPACT } from "./restart";

vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn(), dismiss: vi.fn() }) }));

const toastMock = toast as unknown as { success: ReturnType<typeof vi.fn>; error: ReturnType<typeof vi.fn> };

beforeAll(() => {
  // jsdom has neither; bb's menu and its compact-viewport hook ask them.
  window.matchMedia ??= ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

beforeEach(() => vi.clearAllMocks());
afterEach(() => cleanup());

const MORE = "More first mate actions";

async function openMenu() {
  fireEvent.pointerDown(screen.getByRole("button", { name: MORE }), { button: 0, ctrlKey: false, pointerType: "mouse" });
  return screen.findByRole("menu");
}

describe("the board's first mate controls", () => {
  it("show Restart as the button and keep Compact in its menu, after Restart with another agent", async () => {
    renderSlot({ component: () => <MateActions status="idle" sending={false} onChanged={() => {}} /> }, {}, {});

    expect(screen.getByRole("button", { name: "Restart" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: COMPACT.label })).toBeNull();
    await openMenu();
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
      ANOTHER_AGENT.label + ANOTHER_AGENT.hint,
      COMPACT.label + COMPACT.hint,
    ]);
  });

  it("compact the first mate at once from the menu, with no confirmation", async () => {
    const onChanged = vi.fn();
    const view = renderSlot({ component: () => <MateActions status="idle" sending={false} onChanged={onChanged} /> }, {}, {
      rpc: { "mate.compact": () => ({ ok: true }) },
    });

    await openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: new RegExp(COMPACT.label) }));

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
    fireEvent.click(screen.getByRole("menuitem", { name: new RegExp(COMPACT.label) }));

    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("Compact refused: the first mate is mid-turn."));
    expect(onChanged).not.toHaveBeenCalled();
  });

  it.each([
    ["mid-turn", { status: "active" as const, sending: false }],
    ["while a message is on its way", { status: "idle" as const, sending: true }],
  ])("are off %s, Compact's menu with them", (_when, props) => {
    renderSlot({ component: () => <MateActions {...props} onChanged={() => {}} /> }, {}, {});

    expect((screen.getByRole("button", { name: "Restart" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: MORE }) as HTMLButtonElement).disabled).toBe(true);
  });
});
