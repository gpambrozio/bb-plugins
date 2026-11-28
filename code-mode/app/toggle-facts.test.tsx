// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CodeModeToggle } from "./toggle";
import { TOGGLE_NAME } from "./toggle-view";

// One project, renamed while the composer stays open (review pass 1, finding 2).
let projectName = "Acme Web";
const listeners: (() => void)[] = [];
/** Answers toggle.set as the server does: the choices after the write. */
const saveAnswer = async (_method: string, input: unknown): Promise<unknown> => {
  const { projectName, on } = input as { projectName: string; on: boolean };
  return { projectNames: { [projectName]: on }, allProjects: false };
};
const call = vi.fn(saveAnswer);
const refetch = vi.fn(async (): Promise<unknown> => undefined);
const setInputLock = vi.fn();
const data: Record<string, unknown> = {};
function resetData() {
  data["config.get"] = { projectNames: { "Acme Web": true }, hosts: { host_mini: true } };
  data["toggle.get"] = { projectNames: {}, allProjects: false };
  data["hosts.status"] = { host_mini: { ok: true, message: "Wrapper ready" } };
}
resetData();

vi.mock("@get-bb/plugin-sdk/app", () => {
  const sdk = {
    hosts: { list: async () => [{ id: "host_mini", name: "MacMini" }] },
    projects: { list: async () => [{ id: "proj_a", name: projectName }] },
    subscribe: ({ event, callback }: { event: string; callback: () => void }) => {
      if (event === "project:changed") listeners.push(callback);
      return () => undefined;
    },
  };
  return {
    experimental_Icon: () => <i />,
    useSdk: () => sdk,
    useRpc: () => ({ call }),
    experimental_useRpcQuery: ({ method }: { method: string }) => ({ data: data[method], refetch }),
    useComposer: () => ({
      selection: { providerId: "claude-code", model: "claude-opus-5-5", projectId: "proj_a", environment: { type: "host", hostId: "host_mini" } },
      scope: { kind: "new-thread", projectId: "proj_a" },
      setInputLock,
    }),
  };
});

afterEach(() => {
  cleanup();
  projectName = "Acme Web";
  listeners.length = 0;
  call.mockReset();
  call.mockImplementation(saveAnswer);
  refetch.mockReset();
  refetch.mockImplementation(async () => undefined);
  setInputLock.mockClear();
  resetData();
});

describe("a project renamed while the composer is open", () => {
  it("shows, and a click writes, the project's new name", async () => {
    render(<CodeModeToggle />);
    const button = screen.getByRole("button", { name: TOGGLE_NAME });
    await act(async () => undefined);
    // Acme Web's default is on.
    expect(button.getAttribute("aria-pressed")).toBe("true");
    projectName = "Billing API";
    await act(async () => {
      for (const listener of listeners) listener();
    });
    // Billing API has no switch: off.
    expect(button.getAttribute("aria-pressed")).toBe("false");
    await act(async () => {
      fireEvent.click(button);
    });
    expect(call).toHaveBeenCalledWith("toggle.set", { projectName: "Billing API", on: true });
  });
});

describe("a save the server confirmed, then a refresh that failed (review pass 2)", () => {
  it.each([
    ["on to off", {}, true],
    ["off to on", { "Acme Web": false }, false],
  ] as const)("keeps showing the confirmed choice and releases the composer: %s", async (_name, stored, before) => {
    data["toggle.get"] = { projectNames: stored, allProjects: false };
    call.mockImplementation(async (_method, input) => ({ projectNames: { "Acme Web": (input as { on: boolean }).on }, allProjects: false }));
    refetch.mockImplementation(async () => {
      throw new Error("network down");
    });
    render(<CodeModeToggle />);
    await act(async () => undefined);
    const button = screen.getByRole("button", { name: TOGGLE_NAME });
    expect(button.getAttribute("aria-pressed")).toBe(String(before));
    await act(async () => {
      fireEvent.click(button);
    });
    expect(call).toHaveBeenCalledWith("toggle.set", { projectName: "Acme Web", on: !before });
    expect(refetch).toHaveBeenCalled();
    // The server committed the click: the button says so, and sending is open again.
    expect(button.getAttribute("aria-pressed")).toBe(String(!before));
    expect(button.getAttribute("aria-busy")).toBe("false");
    expect(setInputLock).toHaveBeenLastCalledWith(false);
  });

  it("gives way to newer data once a refresh brings it", async () => {
    call.mockImplementation(async () => ({ projectNames: { "Acme Web": false }, allProjects: false }));
    refetch.mockImplementation(async () => {
      throw new Error("network down");
    });
    const { rerender } = render(<CodeModeToggle />);
    await act(async () => undefined);
    const button = screen.getByRole("button", { name: TOGGLE_NAME });
    await act(async () => {
      fireEvent.click(button);
    });
    expect(button.getAttribute("aria-pressed")).toBe("false");
    // Another window turned it back on; the query now brings that.
    data["toggle.get"] = { projectNames: { "Acme Web": true }, allProjects: false };
    rerender(<CodeModeToggle />);
    expect(button.getAttribute("aria-pressed")).toBe("true");
  });

  it("still shows the stored choice when the save itself fails", async () => {
    call.mockImplementation(async () => {
      throw new Error("offline");
    });
    render(<CodeModeToggle />);
    await act(async () => undefined);
    const button = screen.getByRole("button", { name: TOGGLE_NAME });
    await act(async () => {
      fireEvent.click(button);
    });
    expect(button.getAttribute("aria-pressed")).toBe("true");
    expect(refetch).not.toHaveBeenCalled();
    expect(setInputLock).toHaveBeenLastCalledWith(false);
  });
});
