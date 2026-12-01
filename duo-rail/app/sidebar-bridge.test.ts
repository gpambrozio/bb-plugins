import type { ExperimentalSidebarNavigationItem } from "@get-bb/plugin-sdk/app";
import { describe, expect, it, vi } from "vitest";

import { createSidebarBridge, reportSidebarOpen, type OpenOutcome } from "./sidebar-bridge";

function page(id: string, label: string, pluginId: string | null, extra: Partial<ExperimentalSidebarNavigationItem> = {}): ExperimentalSidebarNavigationItem {
  return {
    id,
    label,
    pluginId,
    icon: pluginId === null ? { kind: "host", name: "skills" } : { kind: "plugin", pluginId, icon: null },
    action: pluginId === null ? { kind: "open-skills" } : { kind: "open-plugin-panel", pluginId, panelId: id.split("/")[1] ?? "" },
    isDisabled: false,
    isVisible: true,
    isLoading: false,
    shortcut: null,
    badge: null,
    ...extra,
  };
}

const PAGES = [page("__bb__/skills", "Skills", null), page("terminals/terminals", "Terminals", "terminals")];

function harness() {
  const timers: (() => void)[] = [];
  const bridge = createSidebarBridge({ setTimer: (fn) => timers.push(fn), clearTimer: () => undefined });
  const controller = { open: vi.fn(), close: vi.fn() };
  bridge.attach(controller);
  const activate = vi.fn();
  const navigation = (items: readonly ExperimentalSidebarNavigationItem[]) => ({ items, actions: { activate } as never });
  return { bridge, controller, activate, navigation, expire: () => timers.forEach((fn) => fn()) };
}

const isTerminals = (item: ExperimentalSidebarNavigationItem) => item.pluginId === "terminals";

describe("the sidebar bridge", () => {
  it("opens the footer disclosure, activates the page it is asked for and closes it", async () => {
    const { bridge, controller, activate, navigation } = harness();
    const result = bridge.open(isTerminals);
    expect(controller.open).toHaveBeenCalledOnce();
    expect(bridge.isWaiting()).toBe(true);
    const dismiss = vi.fn();
    expect(bridge.serve(navigation(PAGES), dismiss)).toBe(true);
    expect(activate).toHaveBeenCalledWith("terminals/terminals", { target: "current" });
    expect(dismiss).toHaveBeenCalledOnce();
    await expect(result).resolves.toEqual({ outcome: "opened", page: { id: "terminals/terminals", label: "Terminals", pluginId: "terminals" } });
    expect(bridge.isWaiting()).toBe(false);
  });

  it("says the page is missing when the sidebar does not list it", async () => {
    const { bridge, activate, navigation } = harness();
    const result = bridge.open(isTerminals);
    bridge.serve(navigation([PAGES[0]!]), vi.fn());
    expect(activate).not.toHaveBeenCalled();
    await expect(result).resolves.toEqual({ outcome: "missing", pages: [{ id: "__bb__/skills", label: "Skills", pluginId: null }] });
  });

  it("waits while the sidebar has no items yet, or the page is still loading", async () => {
    const { bridge, activate, navigation } = harness();
    const result = bridge.open(isTerminals);
    expect(bridge.serve(navigation([]), vi.fn())).toBe(true);
    expect(bridge.serve(navigation([PAGES[0]!, page("terminals/terminals", "Terminals", "terminals", { isLoading: true })]), vi.fn())).toBe(true);
    expect(activate).not.toHaveBeenCalled();
    bridge.serve(navigation(PAGES), vi.fn());
    await expect(result).resolves.toMatchObject({ outcome: "opened" });
  });

  it("gives up when the sidebar does not answer in time, and closes the disclosure it asked for", async () => {
    const { bridge, controller, activate, navigation, expire } = harness();
    const result = bridge.open(isTerminals);
    expire();
    await expect(result).resolves.toEqual({ outcome: "unreachable" });
    expect(controller.close).toHaveBeenCalledOnce();
    // A footer drawn later shows the list instead of acting on the old request.
    expect(bridge.serve(navigation(PAGES), vi.fn())).toBe(false);
    expect(activate).not.toHaveBeenCalled();
  });

  it("is unreachable before bb gave it a controller", async () => {
    const bridge = createSidebarBridge();
    await expect(bridge.open(isTerminals)).resolves.toEqual({ outcome: "unreachable" });
  });

  it("answers only the latest request", async () => {
    const { bridge, activate, navigation } = harness();
    const first = bridge.open(isTerminals);
    const second = bridge.open((item) => item.id === "__bb__/skills");
    await expect(first).resolves.toEqual({ outcome: "superseded" });
    bridge.serve(navigation(PAGES), vi.fn());
    expect(activate).toHaveBeenCalledWith("__bb__/skills", { target: "current" });
    await expect(second).resolves.toMatchObject({ outcome: "opened" });
  });

  it("serves nothing when the owner opens the disclosure from the footer, and remembers the pages", () => {
    const { bridge, activate, navigation } = harness();
    const dismiss = vi.fn();
    expect(bridge.serve(navigation(PAGES), dismiss)).toBe(false);
    expect(activate).not.toHaveBeenCalled();
    expect(dismiss).not.toHaveBeenCalled();
    expect(bridge.pages().map((entry) => entry.id)).toEqual(["__bb__/skills", "terminals/terminals"]);
  });
});

describe("reportSidebarOpen", () => {
  const report = (result: OpenOutcome) => {
    const notify = { error: vi.fn() };
    reportSidebarOpen(notify, "Terminals", result);
    return notify.error.mock.calls;
  };

  it("says nothing when the page opened", () => {
    expect(report({ outcome: "opened", page: { id: "terminals/terminals", label: "Terminals", pluginId: "terminals" } })).toEqual([]);
  });

  it("names the pages the sidebar does list when the asked one is gone", () => {
    expect(report({ outcome: "missing", pages: [{ id: "__bb__/skills", label: "Skills", pluginId: null }] })).toEqual([
      ["Terminals is not in bb's sidebar", { description: "It lists: Skills." }],
    ]);
  });

  it("says plainly when the sidebar did not answer", () => {
    expect(report({ outcome: "unreachable" })[0]?.[0]).toBe("Could not open Terminals");
  });
});
