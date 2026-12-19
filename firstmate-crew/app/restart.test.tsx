// @vitest-environment jsdom
/**
 * Restarting from the app: the split button and its confirmations, "Restart with another agent" through
 * the picker, and windows following the first mate to its new thread.
 */
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { toast } from "sonner";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { SUCCESSION_TAG } from "../shared/contract";
import { introStore } from "./intro-store";
import { ANOTHER_AGENT, anotherAgentConfirmation, COMPACT, MateFollower, RESTART_CONFIRMATION, RestartButton } from "./restart";
import { resetWindowFollow } from "./succession";

vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn(), dismiss: vi.fn() }) }));

const toastMock = toast as unknown as { success: ReturnType<typeof vi.fn>; warning: ReturnType<typeof vi.fn>; error: ReturnType<typeof vi.fn> };

const OLD = "thr_old";
const NEW = "thr_new";
const OPUS = { providerId: "claude-code", model: "claude-opus-5-5", reasoningLevel: "high" };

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

/** The modules under test, with the window's state as a new window has it. */
async function load() {
  resetWindowFollow();
  introStore.showBoardFor(null);
  return { RestartButton, MateFollower, RESTART_CONFIRMATION, ANOTHER_AGENT, anotherAgentConfirmation, introStore };
}

/** The button as the app has it: beside the overlay that notes which threads the window shows. */
function InApp(props: { disabled: boolean; onChanged: () => void }) {
  return (
    <>
      <MateFollower />
      <RestartButton {...props} />
    </>
  );
}

beforeEach(() => vi.clearAllMocks());
afterEach(() => cleanup());

/** Renders the overlay and lets its first read of the hand-over record land: where the window starts from. */
async function follower(threadId: string, read: () => { from: string; to: string; at: number } | null) {
  const view = renderSlot({ component: MateFollower }, {}, { context: { threadId }, rpc: { "mate.succession": read } });
  await waitFor(() => expect(view.rpcCalls.some((call) => call.method === "mate.succession")).toBe(true));
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  return view;
}

function outcome(overrides: Partial<{ moved: number; warnings: string[] }> = {}) {
  return { threadId: NEW, previousThreadId: OLD, moved: 2, warnings: [], ...overrides };
}

describe("the Restart button", () => {
  it("restarts only the first mate it showed when the captain started asking", async () => {
    const { RestartButton, RESTART_CONFIRMATION } = await load();
    const onBusyChange = vi.fn();
    const view = renderSlot({ component: () => <RestartButton disabled={false} mateId={OLD} onChanged={() => {}} onBusyChange={onBusyChange} /> }, {}, {
      rpc: { "mate.restart": () => outcome() },
    });

    fireEvent.click(screen.getByRole("button", { name: "Restart" }));
    fireEvent.click(await screen.findByRole("button", { name: RESTART_CONFIRMATION.confirmLabel }));

    await waitFor(() => expect(onBusyChange).toHaveBeenLastCalledWith(false));
    expect(view.rpcCalls.find((call) => call.method === "mate.restart")?.input).toEqual({ threadId: OLD });
    expect(onBusyChange.mock.calls).toEqual([[true], [false]]);
  });

  it("asks first, then restarts on the same agent and takes this window to the new first mate", async () => {
    const { RestartButton, RESTART_CONFIRMATION, introStore } = await load();
    const onChanged = vi.fn();
    const view = renderSlot({ component: () => <InApp disabled={false} onChanged={onChanged} /> }, {}, {
      context: { threadId: OLD },
      rpc: { "mate.succession": () => null, "mate.restart": () => outcome() },
    });

    fireEvent.click(screen.getByRole("button", { name: "Restart" }));
    expect(await screen.findByText(RESTART_CONFIRMATION.description)).toBeTruthy();
    expect(view.rpcCalls.map((call) => call.method)).not.toContain("mate.restart");
    fireEvent.click(screen.getByRole("button", { name: RESTART_CONFIRMATION.confirmLabel }));

    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(view.rpcCalls.find((call) => call.method === "mate.restart")?.input).toEqual({});
    expect(toastMock.success).toHaveBeenCalledWith("A new first mate is aboard.", { description: "2 crewmates moved over." });
    expect(view.navigateCalls).toEqual([{ method: "toThread", threadId: NEW }]);
    expect(introStore.get()).toMatchObject({ boardFor: NEW, reopenFiles: true });
  });

  it("stays where it is when this window was not showing the first mate", async () => {
    const { RestartButton, RESTART_CONFIRMATION } = await load();
    const onChanged = vi.fn();
    const view = renderSlot({ component: () => <InApp disabled={false} onChanged={onChanged} /> }, {}, {
      context: { threadId: "thr_crewmate" },
      rpc: { "mate.succession": () => null, "mate.restart": () => outcome() },
    });

    fireEvent.click(screen.getByRole("button", { name: "Restart" }));
    fireEvent.click(await screen.findByRole("button", { name: RESTART_CONFIRMATION.confirmLabel }));

    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(view.navigateCalls).toEqual([]);
  });

  it("shows each thing that did not go to plan", async () => {
    const { RestartButton, RESTART_CONFIRMATION } = await load();
    const onChanged = vi.fn();
    renderSlot({ component: () => <InApp disabled={false} onChanged={onChanged} /> }, {}, {
      context: { threadId: OLD },
      rpc: { "mate.succession": () => null, "mate.restart": () => outcome({ moved: 0, warnings: ["one", "two"] }) },
    });

    fireEvent.click(screen.getByRole("button", { name: "Restart" }));
    fireEvent.click(await screen.findByRole("button", { name: RESTART_CONFIRMATION.confirmLabel }));

    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(toastMock.success).toHaveBeenCalledWith("A new first mate is aboard.", { description: undefined });
    expect(toastMock.warning.mock.calls.map(([text]) => text)).toEqual(["one", "two"]);
  });

  it("reports a refusal", async () => {
    const { RestartButton, RESTART_CONFIRMATION } = await load();
    const view = renderSlot({ component: () => <InApp disabled={false} onChanged={() => {}} /> }, {}, {
      context: { threadId: OLD },
      rpc: {
        "mate.succession": () => null,
        "mate.restart": () => {
          throw new Error("Restart refused: the first mate is mid-turn.");
        },
      },
    });

    fireEvent.click(screen.getByRole("button", { name: "Restart" }));
    fireEvent.click(await screen.findByRole("button", { name: RESTART_CONFIRMATION.confirmLabel }));

    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("Restart refused: the first mate is mid-turn."));
    expect(view.navigateCalls).toEqual([]);
  });

  it("and its menu are off while the caller says so", async () => {
    const { RestartButton } = await load();
    renderSlot({ component: () => <RestartButton disabled onChanged={() => {}} /> }, {}, {});

    expect((screen.getByRole("button", { name: "Restart" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "More ways to restart" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("has no Compact in its menu unless the caller offers one, as the settings section does not", async () => {
    const { RestartButton } = await load();
    renderSlot({ component: () => <RestartButton disabled={false} onChanged={() => {}} /> }, {}, {});

    fireEvent.pointerDown(screen.getByRole("button", { name: "More ways to restart" }), { button: 0, ctrlKey: false, pointerType: "mouse" });
    const menu = await screen.findByRole("menu");
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([ANOTHER_AGENT.label + ANOTHER_AGENT.hint]);
    expect(menu.textContent).not.toContain(COMPACT.label);
  });
});

describe("Restart with another agent", () => {
  async function openMenu() {
    fireEvent.pointerDown(screen.getByRole("button", { name: "More ways to restart" }), { button: 0, ctrlKey: false, pointerType: "mouse" });
    return screen.findByRole("menu");
  }

  it("starts the picker from the first mate's agent, confirms naming the pick, and restarts on it", async () => {
    const { RestartButton, ANOTHER_AGENT, anotherAgentConfirmation, RESTART_CONFIRMATION } = await load();
    const onChanged = vi.fn();
    const view = renderSlot({ component: () => <InApp disabled={false} onChanged={onChanged} /> }, {}, {
      context: { threadId: OLD },
      rpc: { "mate.succession": () => null, "mate.agent": () => OPUS, "mate.restart": () => outcome() },
    });

    const menu = await openMenu();
    expect(menu.textContent).toContain(ANOTHER_AGENT.label);
    expect(menu.textContent).toContain(ANOTHER_AGENT.hint);
    fireEvent.click(screen.getByRole("menuitem", { name: new RegExp(ANOTHER_AGENT.label) }));

    expect(await screen.findByText(ANOTHER_AGENT.dialogDescription)).toBeTruthy();
    const next = await screen.findByRole("button", { name: "Continue" });
    await waitFor(() => expect((next as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(next);

    expect(await screen.findByText(anotherAgentConfirmation(OPUS))).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: RESTART_CONFIRMATION.confirmLabel }));

    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(view.rpcCalls.find((call) => call.method === "mate.restart")?.input).toEqual({ agent: OPUS });
    expect(view.navigateCalls).toEqual([{ method: "toThread", threadId: NEW }]);
  });

  it("starts the picker from bb's default agent when the first mate's cannot be read", async () => {
    const { ANOTHER_AGENT, anotherAgentConfirmation } = await load();
    renderSlot({ component: () => <InApp disabled={false} onChanged={() => {}} /> }, {}, {
      context: { threadId: OLD },
      rpc: { "mate.succession": () => null, "mate.agent": () => null },
      sdk: {
        providers: {
          list: async () => [{ id: "codex", available: true }],
          models: async () => ({ models: [{ model: "gpt-6", isDefault: true, defaultReasoningEffort: "medium" }] }),
        },
      } as never,
    });

    await openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: new RegExp(ANOTHER_AGENT.label) }));
    const next = await screen.findByRole("button", { name: "Continue" });
    await waitFor(() => expect((next as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(next);

    expect(await screen.findByText(anotherAgentConfirmation({ providerId: "codex", model: "gpt-6" }))).toBeTruthy();
  });

  it("says why the picker cannot start", async () => {
    const { RestartButton, ANOTHER_AGENT } = await load();
    renderSlot({ component: () => <InApp disabled={false} onChanged={() => {}} /> }, {}, {
      context: { threadId: OLD },
      rpc: {
        "mate.succession": () => null,
        "mate.agent": () => {
          throw new Error("The first mate's agent could not be read: HTTP 500");
        },
      },
      sdk: { providers: { list: async () => [] } } as never,
    });

    await openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: new RegExp(ANOTHER_AGENT.label) }));

    expect(await screen.findByText("bb has no agent providers to start a first mate with.")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Continue" }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("a window following the first mate", () => {
  it("goes to the new thread, with the FirstMate tab, when it was showing the previous one", async () => {
    const { MateFollower, introStore } = await load();
    let handOver: { from: string; to: string; at: number } | null = null;
    const view = await follower(OLD, () => handOver);

    handOver = { from: OLD, to: NEW, at: Date.now() };
    await view.experimental_invalidateRpc([SUCCESSION_TAG]);

    await waitFor(() => expect(view.navigateCalls).toEqual([{ method: "toThread", threadId: NEW }]));
    expect(introStore.get()).toMatchObject({ boardFor: NEW, reopenFiles: true });
  });

  it("stays where it is when it was showing another thread", async () => {
    const { MateFollower } = await load();
    let handOver: { from: string; to: string; at: number } | null = null;
    const view = await follower("thr_other", () => handOver);

    handOver = { from: OLD, to: NEW, at: Date.now() };
    await view.experimental_invalidateRpc([SUCCESSION_TAG]);
    await waitFor(() => expect(view.rpcCalls.filter((call) => call.method === "mate.succession")).toHaveLength(2));

    expect(view.navigateCalls).toEqual([]);
  });

  it("does not follow a hand-over from before it loaded", async () => {
    const { MateFollower } = await load();
    const view = await follower(OLD, () => ({ from: OLD, to: NEW, at: 1 }));
    await view.experimental_invalidateRpc([SUCCESSION_TAG]);
    await waitFor(() => expect(view.rpcCalls.filter((call) => call.method === "mate.succession")).toHaveLength(2));

    expect(view.navigateCalls).toEqual([]);
  });
});
