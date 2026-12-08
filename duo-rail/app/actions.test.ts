import { describe, expect, it, vi } from "vitest";

import { reportBbCommand, runAction, type ActionDeps } from "./actions";

function deps(overrides: Partial<ActionDeps> = {}) {
  const notify = { success: vi.fn(), error: vi.fn(), message: vi.fn() };
  const value: ActionDeps = {
    navigate: { toThread: vi.fn(), toProject: vi.fn(), toCompose: vi.fn(), openUrl: vi.fn(() => true) },
    history: { back: vi.fn(), forward: vi.fn() },
    reload: vi.fn(),
    runBbCommand: vi.fn(async () => ({ outcome: "finished" as const, exitCode: 0, output: "done" })),
    openSidebarPage: vi.fn(async (pageId: string) => ({ outcome: "opened" as const, page: { id: pageId, label: "Terminals", pluginId: "terminals" } })),
    notify: notify as unknown as ActionDeps["notify"],
    ...overrides,
  };
  return { deps: value, notify };
}

describe("runAction", () => {
  it("opens bb's Settings at a section, or Duo Rail's own settings", () => {
    const toSettings = vi.fn();
    const { deps: d } = deps();
    d.navigate.experimental_toSettings = toSettings;
    runAction({ kind: "settings", section: "appearance" }, d);
    runAction({ kind: "settings", section: null }, d);
    expect(toSettings).toHaveBeenNthCalledWith(1, { section: "appearance" });
    expect(toSettings).toHaveBeenNthCalledWith(2, undefined);
  });

  it("says a settings button needs bb 0.51 on a bb that cannot open Settings, rather than throw", () => {
    const { deps: d, notify } = deps();
    expect(() => runAction({ kind: "settings", section: "general" }, d, "Settings")).not.toThrow();
    expect(notify.error).toHaveBeenCalledWith("Settings needs bb 0.51 or newer", expect.anything());
  });

  it("goes back, forward and reloads", () => {
    const { deps: d } = deps();
    runAction({ kind: "back" }, d);
    runAction({ kind: "forward" }, d);
    runAction({ kind: "reload" }, d);
    expect(d.history.back).toHaveBeenCalledOnce();
    expect(d.history.forward).toHaveBeenCalledOnce();
    expect(d.reload).toHaveBeenCalledOnce();
  });

  it("opens a new thread with bb's own project choice, or the one picked", () => {
    const { deps: d } = deps();
    runAction({ kind: "newThread", projectId: null }, d);
    runAction({ kind: "newThread", projectId: "p1" }, d);
    expect(d.navigate.toCompose).toHaveBeenNthCalledWith(1, undefined);
    expect(d.navigate.toCompose).toHaveBeenNthCalledWith(2, { projectId: "p1" });
  });

  it("says so when bb will not open an address", () => {
    const { deps: d, notify } = deps({ navigate: { toThread: vi.fn(), toProject: vi.fn(), toCompose: vi.fn(), openUrl: vi.fn(() => false) } });
    runAction({ kind: "openUrl", url: "javascript:alert(1)" }, d);
    expect(notify.error).toHaveBeenCalledWith("bb would not open that address", { description: "javascript:alert(1)" });
  });

  it("runs a bb command and reports how it went", async () => {
    const { deps: d, notify } = deps();
    runAction({ kind: "bbCommand", args: ["herald", "say", "hi"] }, d);
    expect(notify.message).toHaveBeenCalledWith("Running bb herald say hi…", { id: expect.any(String) });
    const { id } = notify.message.mock.calls[0]?.[1] as { id: string };
    // The result takes the running notice's place.
    await vi.waitFor(() => expect(notify.success).toHaveBeenCalledWith("bb herald say hi", { id, description: "done" }));
  });

  it("opens a sidebar page, and says nothing when it opened", async () => {
    const { deps: d, notify } = deps();
    runAction({ kind: "openSidebarPage", pageId: "terminals/terminals" }, d, "Terminals");
    expect(d.openSidebarPage).toHaveBeenCalledWith("terminals/terminals");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(notify.error).not.toHaveBeenCalled();
  });

  it("says plainly, by the button's name, when its sidebar page is gone", async () => {
    const { deps: d, notify } = deps({ openSidebarPage: vi.fn(async () => ({ outcome: "missing" as const, pages: [] })) });
    runAction({ kind: "openSidebarPage", pageId: "terminals/terminals" }, d, "Shell");
    await vi.waitFor(() =>
      expect(notify.error).toHaveBeenCalledWith("Shell: that page is no longer in bb's sidebar", {
        description: "Its plugin may have been removed or turned off. Pick another page for this button in Duo Rail's settings.",
      }),
    );
  });

  it("reports a sidebar page that could not be asked for", async () => {
    const { deps: d, notify } = deps({ openSidebarPage: vi.fn(async () => Promise.reject(new Error("boom"))) });
    runAction({ kind: "openSidebarPage", pageId: "terminals/terminals" }, d, "Terminals");
    await vi.waitFor(() => expect(notify.error).toHaveBeenCalledWith("Could not open Terminals", { description: "boom" }));
  });

  it("reports a bb command that could not start", async () => {
    const { deps: d, notify } = deps({ runBbCommand: vi.fn(async () => Promise.reject(new Error("no host"))) });
    runAction({ kind: "bbCommand", args: ["x"] }, d);
    await vi.waitFor(() => expect(notify.error).toHaveBeenCalledWith("Could not run bb x", { id: expect.any(String), description: "no host" }));
  });
});

describe("reportBbCommand", () => {
  it("names a failure's exit status and a timeout", () => {
    const { notify } = deps();
    reportBbCommand(notify as never, ["x"], { outcome: "finished", exitCode: 3, output: "bad" });
    reportBbCommand(notify as never, ["x"], { outcome: "timed-out", output: "" });
    reportBbCommand(notify as never, ["x"], { outcome: "unavailable", reason: "no cli" });
    expect(notify.error.mock.calls).toEqual([
      ["bb x failed (exit status 3)", { id: undefined, description: "bad" }],
      ["bb x was still running after a minute, so it was stopped", { id: undefined, description: undefined }],
      ["Could not run bb x", { id: undefined, description: "no cli" }],
    ]);
  });
});
