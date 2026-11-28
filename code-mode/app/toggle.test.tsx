// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { composerFacts, resetComposerFacts, setComposerFacts, type ComposerFactsState } from "./composer-facts";
import { CodeModeToggle, TOGGLE_NAME, toggleView } from "./toggle";

const call = vi.fn(async (_method: string, input: { on: boolean }) => ({ on: input.on }));
let selection: unknown = null;

vi.mock("@get-bb/plugin-sdk/app", () => ({
  experimental_Icon: (props: { name: string }) => <i data-icon={props.name} />,
  useComposer: () => ({ selection, scope: { kind: "new-thread", projectId: null } }),
  useRpc: () => ({ call }),
}));

const MINI = "host_mini";
const WORK_LAPTOP = "host_work_laptop";
const NEW_THREAD = { kind: "new-thread", projectId: null } as const;

function facts(overrides: Partial<ComposerFactsState> = {}): ComposerFactsState {
  return {
    config: { projectNames: { "Acme Web": true }, hosts: { [MINI]: true } },
    toggle: false,
    statuses: { [MINI]: { ok: true, message: "Wrapper ready" } },
    hostNames: { [MINI]: "MacMini", [WORK_LAPTOP]: "Work Laptop" },
    projectNames: { proj_acme: "Acme Web", proj_ios: "iOS-Doximity" },
    ...overrides,
  };
}

const onMachine = (hostId: string, extra: Record<string, unknown> = {}) =>
  ({ providerId: "claude-code", model: "claude-opus-5-5", projectId: "proj_ios", environment: { type: "host", hostId, workspace: { type: "managed-worktree" } }, ...extra }) as never;

afterEach(() => {
  cleanup();
  resetComposerFacts();
  call.mockClear();
  selection = null;
});

describe("the toggle's look and tooltip", () => {
  it("is filled when on, and says the thread starts in Code Mode", () => {
    const view = toggleView(facts({ toggle: true }), onMachine(MINI), NEW_THREAD);
    expect(view).toMatchObject({ pressed: true, applies: true });
    expect(view.tooltip).toContain("on. This thread starts in Code Mode");
  });

  it("is plain when off, and offers to turn it on", () => {
    expect(toggleView(facts(), onMachine(MINI), NEW_THREAD)).toMatchObject({ pressed: false, applies: true, tooltip: expect.stringContaining("Click to start") });
  });

  it("stays visible where it can't apply, faded, saying why", () => {
    const offMachine = toggleView(facts({ toggle: true }), onMachine(WORK_LAPTOP), NEW_THREAD);
    expect(offMachine).toMatchObject({ pressed: true, applies: false });
    expect(offMachine.tooltip).toBe(`${TOGGLE_NAME}: on. Not for this thread: Code Mode is off on Work Laptop.`);
    const oldModel = toggleView(facts({ toggle: true }), onMachine(MINI, { model: "claude-opus-5" }), NEW_THREAD);
    expect(oldModel.applies).toBe(false);
    expect(oldModel.tooltip).toContain("Not for this thread: Code Mode only works with Opus 5.5");
    const notReady = toggleView(facts({ statuses: { [MINI]: { ok: false, message: "No Node." } } }), onMachine(MINI), NEW_THREAD);
    expect(notReady.tooltip).toContain("Code Mode's wrapper isn't ready on MacMini: No Node");
    expect(toggleView(facts(), { providerId: "codex" } as never, NEW_THREAD).tooltip).toContain("Code Mode is for Claude Code threads");
  });

  it("says when the project already starts the thread in Code Mode", () => {
    expect(toggleView(facts(), onMachine(MINI, { projectId: "proj_acme" }), NEW_THREAD).tooltip).toContain("this project starts its new threads in Code Mode");
  });

  it("waits for the stored answer", () => {
    expect(toggleView(facts({ toggle: null }), onMachine(MINI), NEW_THREAD)).toMatchObject({ pressed: false, applies: false });
  });
});

describe("the toggle button", () => {
  it("is always drawn, follows the facts, and flips the stored answer", async () => {
    selection = onMachine(WORK_LAPTOP);
    setComposerFacts(facts());
    render(<CodeModeToggle />);
    const button = screen.getByRole("button", { name: TOGGLE_NAME });
    expect(button.getAttribute("aria-pressed")).toBe("false");
    expect(button.className).toContain("opacity-50");
    await act(async () => {
      fireEvent.click(button);
    });
    expect(call).toHaveBeenCalledWith("toggle.set", { on: true });
    expect(composerFacts().toggle).toBe(true);
    expect(button.getAttribute("aria-pressed")).toBe("true");
    expect(button.className).toContain("bg-primary");
  });

  it("does nothing until the stored answer is known", async () => {
    selection = onMachine(MINI);
    setComposerFacts(facts({ toggle: null }));
    render(<CodeModeToggle />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: TOGGLE_NAME }));
    });
    expect(call).not.toHaveBeenCalled();
  });

  it("keeps its state when the server refuses the change", async () => {
    call.mockRejectedValueOnce(new Error("offline"));
    selection = onMachine(MINI);
    setComposerFacts(facts());
    render(<CodeModeToggle />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: TOGGLE_NAME }));
    });
    expect(composerFacts().toggle).toBe(false);
  });
});
