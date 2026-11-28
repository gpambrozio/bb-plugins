// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ToggleButton } from "./toggle";
import { selectedHostId, TOGGLE_NAME, toggleView, type ToggleFacts } from "./toggle-view";

const MINI = "host_mini";
const WORK_LAPTOP = "host_work_laptop";
const NEW_THREAD = { kind: "new-thread", projectId: null } as const;

function facts(overrides: Partial<ToggleFacts> = {}): ToggleFacts {
  return {
    config: { projectNames: { SurfTracker: true }, hosts: { [MINI]: true } },
    choices: { projectNames: {}, allProjects: false },
    statuses: { [MINI]: { ok: true, message: "Wrapper ready" } },
    hostNames: { [MINI]: "MacMini", [WORK_LAPTOP]: "Work Laptop" },
    projectNames: { proj_surf: "SurfTracker", proj_ios: "ios-app" },
    ...overrides,
  };
}

const composerOn = (hostId: string, extra: Record<string, unknown> = {}) =>
  ({ providerId: "claude-code", model: "claude-opus-5-5", projectId: "proj_surf", environment: { type: "host", hostId, workspace: { type: "managed-worktree" } }, ...extra }) as never;

describe("the machine the composer picked", () => {
  it("comes from a host or a machine-provider environment", () => {
    expect(selectedHostId(composerOn(MINI))).toBe(MINI);
    expect(selectedHostId({ environment: { type: "provider", environmentProviderId: "x", machine: { type: "existing", hostId: WORK_LAPTOP }, inputs: null } } as never)).toBe(WORK_LAPTOP);
    expect(selectedHostId({ environment: { type: "project-default" } } as never)).toBeNull();
    expect(selectedHostId(null)).toBeNull();
  });
});

describe("the toggle's look and tooltip", () => {
  it("shows the project's default until the owner chooses, and says so (regression: on by default, drawn off)", () => {
    expect(toggleView(facts(), composerOn(MINI), NEW_THREAD)).toEqual({
      projectName: "SurfTracker",
      pressed: true,
      applies: true,
      tooltip: "On: SurfTracker's default. Click to start your threads here without Code Mode.",
    });
    expect(toggleView(facts(), composerOn(MINI, { projectId: "proj_ios" }), NEW_THREAD)).toMatchObject({
      pressed: false,
      tooltip: "Off: ios-app's default. Click to start your threads here in Code Mode.",
    });
  });

  it("shows the owner's own choice for the project once made", () => {
    const chosen = facts({ choices: { projectNames: { SurfTracker: false, "ios-app": true }, allProjects: false } });
    expect(toggleView(chosen, composerOn(MINI), NEW_THREAD)).toMatchObject({ pressed: false, tooltip: "Off: your choice for SurfTracker. Click to start your threads here in Code Mode." });
    expect(toggleView(chosen, composerOn(MINI, { projectId: "proj_ios" }), NEW_THREAD)).toMatchObject({ pressed: true, tooltip: expect.stringContaining("On: your choice for ios-app") });
  });

  it("shows the pre-release switch for every project as on where the owner hasn't chosen", () => {
    const earlier = facts({ choices: { projectNames: {}, allProjects: true } });
    expect(toggleView(earlier, composerOn(MINI, { projectId: "proj_ios" }), NEW_THREAD)).toMatchObject({ pressed: true, tooltip: expect.stringContaining("On: your earlier choice for every project") });
  });

  it("reads the project from the composer's scope when the picker has none", () => {
    expect(toggleView(facts(), composerOn(MINI, { projectId: undefined }), { kind: "new-thread", projectId: "proj_surf" })).toMatchObject({ projectName: "SurfTracker", pressed: true });
  });

  it("shows off, faded and disabled where it can't apply, with the reason (regression: drawn on and clickable)", () => {
    for (const [selection, reason] of [
      [composerOn(WORK_LAPTOP), "Code Mode is off on Work Laptop"],
      [composerOn(MINI, { model: "claude-opus-5" }), "Code Mode only works with Opus 5.5"],
      [{ providerId: "codex", projectId: "proj_surf" } as never, "Code Mode is for Claude Code threads"],
    ] as const) {
      const view = toggleView(facts({ choices: { projectNames: { SurfTracker: true }, allProjects: false } }), selection, NEW_THREAD);
      expect(view).toMatchObject({ pressed: false, applies: false, projectName: null });
      expect(view.tooltip).toContain(`Off for this thread: ${reason}`);
    }
    const notReady = toggleView(facts({ statuses: { [MINI]: { ok: false, message: "No Node." } } }), composerOn(MINI), NEW_THREAD);
    expect(notReady).toMatchObject({ pressed: false, applies: false, tooltip: "Off for this thread: Code Mode's wrapper isn't ready on MacMini: No Node." });
  });

  it("waits for its data and for a project", () => {
    expect(toggleView(facts({ choices: null }), composerOn(MINI), NEW_THREAD)).toMatchObject({ pressed: false, applies: false });
    expect(toggleView(facts(), composerOn(MINI, { projectId: "proj_gone" }), NEW_THREAD)).toMatchObject({ applies: false, tooltip: "Code Mode: pick a project first." });
  });
});

const call = vi.fn(async (_method: string, _input: unknown): Promise<unknown> => ({}));
const setInputLock = vi.fn();
const refetch = vi.fn(async () => undefined);
const confirmChoices = vi.fn();
let selection: unknown = null;

vi.mock("@get-bb/plugin-sdk/app", () => ({
  experimental_Icon: (props: { name: string }) => <i data-icon={props.name} />,
  useComposer: () => ({ selection, scope: { kind: "new-thread", projectId: null }, setInputLock }),
  useRpc: () => ({ call }),
}));

afterEach(() => {
  cleanup();
  call.mockReset();
  call.mockImplementation(async () => ({}));
  refetch.mockClear();
  setInputLock.mockClear();
  confirmChoices.mockClear();
  selection = null;
});

describe("the toggle button", () => {
  it("flips the owner's choice for the selected project, not the project's switch", async () => {
    selection = composerOn(MINI);
    render(<ToggleButton facts={{ ...facts(), refetchChoices: refetch, confirmChoices }} />);
    const button = screen.getByRole("button", { name: TOGGLE_NAME });
    expect(button.getAttribute("aria-pressed")).toBe("true");
    await act(async () => {
      fireEvent.click(button);
    });
    expect(call).toHaveBeenCalledWith("toggle.set", { projectName: "SurfTracker", on: false });
    expect(refetch).toHaveBeenCalled();
  });

  it("is disabled where it can't apply, and a click does nothing", async () => {
    selection = composerOn(WORK_LAPTOP);
    render(<ToggleButton facts={{ ...facts(), refetchChoices: refetch, confirmChoices }} />);
    const button = screen.getByRole("button", { name: TOGGLE_NAME });
    expect(button.getAttribute("aria-pressed")).toBe("false");
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(button.className).toContain("opacity-50");
    await act(async () => {
      fireEvent.click(button);
    });
    expect(call).not.toHaveBeenCalled();
  });
});

describe("the button's tooltip", () => {
  const states: [string, Partial<ToggleFacts>, unknown, string][] = [
    ["on by default", {}, composerOn(MINI), "On: SurfTracker's default. Click to start your threads here without Code Mode."],
    ["off by default", {}, composerOn(MINI, { projectId: "proj_ios" }), "Off: ios-app's default. Click to start your threads here in Code Mode."],
    ["the owner's choice, on", { choices: { projectNames: { "ios-app": true }, allProjects: false } }, composerOn(MINI, { projectId: "proj_ios" }), "On: your choice for ios-app. Click to start your threads here without Code Mode."],
    ["the owner's choice, off", { choices: { projectNames: { SurfTracker: false }, allProjects: false } }, composerOn(MINI), "Off: your choice for SurfTracker. Click to start your threads here in Code Mode."],
    ["can't apply", {}, composerOn(WORK_LAPTOP), "Off for this thread: Code Mode is off on Work Laptop."],
  ];

  it.each(states)("shows on keyboard focus: %s (regression: no tooltip on hover in the app)", async (_name, overrides, picked, text) => {
    selection = picked;
    render(<ToggleButton facts={{ ...facts(overrides), refetchChoices: refetch, confirmChoices }} />);
    const button = screen.getByRole("button", { name: TOGGLE_NAME });
    expect(button.hasAttribute("title")).toBe(false);
    fireEvent.keyDown(document.body, { key: "Tab" });
    act(() => button.focus());
    expect((await screen.findByRole("tooltip")).textContent).toBe(text);
  });

  it.each(states)("shows on hover: %s", async (_name, overrides, picked, text) => {
    selection = picked;
    render(<ToggleButton facts={{ ...facts(overrides), refetchChoices: refetch, confirmChoices }} />);
    const button = screen.getByRole("button", { name: TOGGLE_NAME });
    fireEvent.pointerMove(button, { pointerType: "mouse" });
    await waitFor(() => expect(screen.getByRole("tooltip").textContent).toBe(text), { timeout: 2000 });
  });
});

/** A composer form around the button, with a send button and a text box, as bb's is. */
function Composer({ onSend, onKey, facts: given }: { onSend(): void; onKey(): void; facts: Parameters<typeof ToggleButton>[0]["facts"] }) {
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        onSend();
      }}
    >
      <textarea aria-label="Draft" onKeyDown={onKey} />
      <ToggleButton facts={given} />
      <button type="submit">Submit (Enter)</button>
    </form>
  );
}

function deferred() {
  let resolve!: (value: unknown) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<unknown>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  return { promise, resolve, reject };
}

describe("a send during a toggle save (review pass 1, finding 1)", () => {
  it.each([
    ["on to off", {}, true],
    ["off to on", { choices: { projectNames: { SurfTracker: false }, allProjects: false } }, false],
  ] as const)("is held until the save and the refresh end: %s", async (_name, overrides, before) => {
    selection = composerOn(MINI);
    const save = deferred();
    call.mockImplementation(() => save.promise);
    const onSend = vi.fn();
    const onKey = vi.fn();
    render(<Composer onSend={onSend} onKey={onKey} facts={{ ...facts(overrides), refetchChoices: refetch, confirmChoices }} />);
    const button = screen.getByRole("button", { name: TOGGLE_NAME });
    expect(button.getAttribute("aria-pressed")).toBe(String(before));
    // Click, and send at once, by the button and by a key.
    fireEvent.click(button);
    fireEvent.click(screen.getByRole("button", { name: "Submit (Enter)" }));
    fireEvent.keyDown(screen.getByLabelText("Draft"), { key: "Enter" });
    expect(onSend).not.toHaveBeenCalled();
    expect(onKey).not.toHaveBeenCalled();
    expect(setInputLock).toHaveBeenLastCalledWith(true);
    // The button already shows the choice being saved.
    expect(button.getAttribute("aria-pressed")).toBe(String(!before));
    expect(call).toHaveBeenCalledWith("toggle.set", { projectName: "SurfTracker", on: !before });
    await act(async () => {
      save.resolve(undefined);
    });
    expect(refetch).toHaveBeenCalled();
    expect(setInputLock).toHaveBeenLastCalledWith(false);
    fireEvent.click(screen.getByRole("button", { name: "Submit (Enter)" }));
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it("is released, and the button shows the stored choice again, when the save fails", async () => {
    selection = composerOn(MINI);
    const save = deferred();
    call.mockImplementation(() => save.promise);
    const onSend = vi.fn();
    render(<Composer onSend={onSend} onKey={() => undefined} facts={{ ...facts(), refetchChoices: refetch, confirmChoices }} />);
    const button = screen.getByRole("button", { name: TOGGLE_NAME });
    fireEvent.click(button);
    await act(async () => {
      save.reject(new Error("offline"));
    });
    expect(setInputLock).toHaveBeenLastCalledWith(false);
    expect(button.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Submit (Enter)" }));
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it("is released when the button unmounts mid-save", async () => {
    selection = composerOn(MINI);
    call.mockImplementation(() => new Promise(() => undefined));
    const outside = vi.fn();
    document.addEventListener("click", outside);
    const { unmount } = render(<Composer onSend={() => undefined} onKey={() => undefined} facts={{ ...facts(), refetchChoices: refetch, confirmChoices }} />);
    fireEvent.click(screen.getByRole("button", { name: TOGGLE_NAME }));
    const submit = screen.getByRole("button", { name: "Submit (Enter)" });
    unmount();
    expect(setInputLock).toHaveBeenLastCalledWith(false);
    // No capture listener is left behind to swallow clicks elsewhere.
    document.body.appendChild(submit);
    fireEvent.click(submit);
    expect(outside).toHaveBeenCalled();
    document.removeEventListener("click", outside);
    submit.remove();
  });
});
