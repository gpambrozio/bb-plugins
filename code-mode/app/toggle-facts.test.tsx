// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CodeModeToggle } from "./toggle";
import { TOGGLE_NAME } from "./toggle-view";

// One project, renamed while the composer stays open (review pass 1, finding 2).
let projectName = "Acme Web";
const listeners: (() => void)[] = [];
const call = vi.fn(async (_method: string, _input: unknown) => ({}));

vi.mock("@get-bb/plugin-sdk/app", () => {
  const sdk = {
    hosts: { list: async () => [{ id: "host_mini", name: "MacMini" }] },
    projects: { list: async () => [{ id: "proj_a", name: projectName }] },
    subscribe: ({ event, callback }: { event: string; callback: () => void }) => {
      if (event === "project:changed") listeners.push(callback);
      return () => undefined;
    },
  };
  const data: Record<string, unknown> = {
    "config.get": { projectNames: { "Acme Web": true }, hosts: { host_mini: true } },
    "toggle.get": { projectNames: {}, allProjects: false },
    "hosts.status": { host_mini: { ok: true, message: "Wrapper ready" } },
  };
  return {
    experimental_Icon: () => <i />,
    useSdk: () => sdk,
    useRpc: () => ({ call }),
    experimental_useRpcQuery: ({ method }: { method: string }) => ({ data: data[method], refetch: async () => undefined }),
    useComposer: () => ({
      selection: { providerId: "claude-code", model: "claude-opus-5-5", projectId: "proj_a", environment: { type: "host", hostId: "host_mini" } },
      scope: { kind: "new-thread", projectId: "proj_a" },
      setInputLock: () => undefined,
    }),
  };
});

afterEach(() => {
  cleanup();
  projectName = "Acme Web";
  listeners.length = 0;
  call.mockClear();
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
