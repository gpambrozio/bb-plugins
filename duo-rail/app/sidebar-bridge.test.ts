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

const SKILLS = page("__bb__/skills", "Skills", null);
const TERMINALS = page("terminals/terminals", "Terminals", "terminals");
const PAGES = [SKILLS, TERMINALS];

function harness() {
  const timers: (() => void)[] = [];
  const bridge = createSidebarBridge({ setTimer: (fn) => timers.push(fn), clearTimer: () => undefined });
  const controller = { open: vi.fn(), close: vi.fn() };
  bridge.attach(controller);
  const activate = vi.fn();
  const navigation = (items: readonly ExperimentalSidebarNavigationItem[]) => ({ items, actions: { activate } as never });
  return { bridge, controller, activate, navigation, expire: () => timers.splice(0).forEach((fn) => fn()) };
}

describe("the sidebar bridge", () => {
  it("opens the footer disclosure, activates the page asked for and closes the disclosure", async () => {
    const { bridge, controller, activate, navigation } = harness();
    const result = bridge.open("terminals/terminals");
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
    const result = bridge.open("terminals/terminals");
    bridge.serve(navigation([SKILLS]), vi.fn());
    expect(activate).not.toHaveBeenCalled();
    await expect(result).resolves.toEqual({ outcome: "missing", pages: [{ id: "__bb__/skills", label: "Skills", pluginId: null }] });
  });

  it("does not activate a page the sidebar shows as disabled", async () => {
    const { bridge, activate, navigation } = harness();
    const result = bridge.open("terminals/terminals");
    bridge.serve(navigation([SKILLS, { ...TERMINALS, isDisabled: true }]), vi.fn());
    expect(activate).not.toHaveBeenCalled();
    await expect(result).resolves.toMatchObject({ outcome: "unavailable", page: { label: "Terminals" } });
  });

  it("waits while the sidebar has no items yet, or the page is still loading", async () => {
    const { bridge, activate, navigation } = harness();
    const result = bridge.open("terminals/terminals");
    expect(bridge.serve(navigation([]), vi.fn())).toBe(true);
    expect(bridge.serve(navigation([SKILLS, { ...TERMINALS, isLoading: true }]), vi.fn())).toBe(true);
    expect(activate).not.toHaveBeenCalled();
    bridge.serve(navigation(PAGES), vi.fn());
    await expect(result).resolves.toMatchObject({ outcome: "opened" });
  });

  it("says a page is still loading when it was still loading at the timeout", async () => {
    const { bridge, navigation, expire } = harness();
    const result = bridge.open("terminals/terminals");
    bridge.serve(navigation([{ ...TERMINALS, isLoading: true }]), vi.fn());
    expire();
    await expect(result).resolves.toMatchObject({ outcome: "loading", page: { label: "Terminals" } });
  });

  it("gives up when the sidebar does not answer in time, and closes the disclosure it asked for", async () => {
    const { bridge, controller, activate, navigation, expire } = harness();
    const result = bridge.open("terminals/terminals");
    expire();
    await expect(result).resolves.toEqual({ outcome: "unreachable" });
    expect(controller.close).toHaveBeenCalledOnce();
    // A footer drawn later shows its text instead of acting on the old request.
    expect(bridge.serve(navigation(PAGES), vi.fn())).toBe(false);
    expect(activate).not.toHaveBeenCalled();
  });

  it("is unreachable before bb gave it a controller", async () => {
    const bridge = createSidebarBridge();
    await expect(bridge.open("terminals/terminals")).resolves.toEqual({ outcome: "unreachable" });
    await expect(bridge.list()).resolves.toEqual({ outcome: "unreachable" });
  });

  it("opens only the latest page asked for", async () => {
    const { bridge, activate, navigation } = harness();
    const first = bridge.open("terminals/terminals");
    const second = bridge.open("__bb__/skills");
    await expect(first).resolves.toEqual({ outcome: "superseded" });
    bridge.serve(navigation(PAGES), vi.fn());
    expect(activate).toHaveBeenCalledOnce();
    expect(activate).toHaveBeenCalledWith("__bb__/skills", { target: "current" });
    await expect(second).resolves.toMatchObject({ outcome: "opened" });
  });

  it("lists the pages, and answers a list and an open asked together", async () => {
    const { bridge, activate, navigation } = harness();
    const listed = bridge.list();
    const opened = bridge.open("terminals/terminals");
    const dismiss = vi.fn();
    bridge.serve(navigation(PAGES), dismiss);
    await expect(listed).resolves.toEqual({
      outcome: "listed",
      pages: [
        { id: "__bb__/skills", label: "Skills", pluginId: null },
        { id: "terminals/terminals", label: "Terminals", pluginId: "terminals" },
      ],
    });
    await expect(opened).resolves.toMatchObject({ outcome: "opened" });
    expect(activate).toHaveBeenCalledOnce();
    expect(dismiss).toHaveBeenCalledOnce();
    expect(bridge.pages().map((entry) => entry.id)).toEqual(["__bb__/skills", "terminals/terminals"]);
  });

  it("keeps the disclosure open for a request still waiting when another one times out", () => {
    const timers: (() => void)[] = [];
    const bridge = createSidebarBridge({ setTimer: (fn) => timers.push(fn), clearTimer: () => undefined });
    const controller = { open: vi.fn(), close: vi.fn() };
    bridge.attach(controller);
    void bridge.list();
    void bridge.open("terminals/terminals");
    timers[0]?.();
    expect(controller.close).not.toHaveBeenCalled();
    timers[1]?.();
    expect(controller.close).toHaveBeenCalledOnce();
  });

  it("tells the disclosure about each new request", () => {
    const { bridge } = harness();
    const listener = vi.fn();
    const unsubscribe = bridge.subscribe(listener);
    const before = bridge.version();
    void bridge.open("terminals/terminals");
    expect(listener).toHaveBeenCalledOnce();
    expect(bridge.version()).toBe(before + 1);
    unsubscribe();
    void bridge.list();
    expect(listener).toHaveBeenCalledOnce();
  });

  it("cancels, silently, an open still waiting when the disclosure is closed, so reopening it does not navigate", async () => {
    const timers: (() => void)[] = [];
    const bridge = createSidebarBridge({ setTimer: (fn) => timers.push(fn), clearTimer: () => undefined });
    bridge.attach({ open: vi.fn(), close: vi.fn() });
    const activate = vi.fn();
    const result = bridge.open("terminals/terminals");
    // Drawn while Terminals is still loading: the open waits.
    bridge.serve({ items: [SKILLS, { ...TERMINALS, isLoading: true }], actions: { activate } as never }, vi.fn());
    // The owner closes the item (Escape, or its toggle); the close takes effect on the next tick.
    bridge.closed();
    timers.at(-1)?.();
    await expect(result).resolves.toEqual({ outcome: "cancelled" });
    // Reopened with the page ready, it shows its text and opens nothing.
    expect(bridge.serve({ items: PAGES, actions: { activate } as never }, vi.fn())).toBe(false);
    expect(activate).not.toHaveBeenCalled();
  });

  it("keeps a waiting open when the disclosure is drawn again before the close takes effect (StrictMode's remount)", async () => {
    const timers: (() => void)[] = [];
    const cleared = new Set<unknown>();
    const bridge = createSidebarBridge({ setTimer: (fn) => (timers.push(fn), timers.length - 1), clearTimer: (timer) => cleared.add(timer) });
    bridge.attach({ open: vi.fn(), close: vi.fn() });
    const activate = vi.fn();
    const result = bridge.open("terminals/terminals");
    bridge.serve({ items: [], actions: { activate } as never }, vi.fn());
    bridge.closed();
    const closeTimer = timers.length - 1;
    bridge.serve({ items: PAGES, actions: { activate } as never }, vi.fn());
    expect(cleared.has(closeTimer)).toBe(true);
    await expect(result).resolves.toMatchObject({ outcome: "opened" });
    expect(activate).toHaveBeenCalledOnce();
  });

  it("leaves an open alone when the disclosure closes before it was handed it, and keeps a list", async () => {
    const timers: (() => void)[] = [];
    const bridge = createSidebarBridge({ setTimer: (fn) => timers.push(fn), clearTimer: () => undefined });
    bridge.attach({ open: vi.fn(), close: vi.fn() });
    const activate = vi.fn();
    const listed = bridge.list();
    bridge.serve({ items: [], actions: { activate } as never }, vi.fn());
    // An open asked for after the disclosure last served: its own opening of the disclosure answers it.
    const opened = bridge.open("terminals/terminals");
    bridge.closed();
    timers.at(-1)?.();
    expect(bridge.isWaiting()).toBe(true);
    bridge.serve({ items: PAGES, actions: { activate } as never }, vi.fn());
    await expect(opened).resolves.toMatchObject({ outcome: "opened" });
    await expect(listed).resolves.toMatchObject({ outcome: "listed" });
  });

  it("cancels everything when Duo Rail unloads", async () => {
    const { bridge, activate, navigation } = harness();
    const opened = bridge.open("terminals/terminals");
    const listed = bridge.list();
    bridge.cancelAll();
    await expect(opened).resolves.toEqual({ outcome: "cancelled" });
    await expect(listed).resolves.toEqual({ outcome: "cancelled" });
    expect(bridge.serve(navigation(PAGES), vi.fn())).toBe(false);
    expect(activate).not.toHaveBeenCalled();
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

  it("says nothing when the page opened, a later press took over, or the request was cancelled", () => {
    expect(report({ outcome: "opened", page: { id: "terminals/terminals", label: "Terminals", pluginId: "terminals" } })).toEqual([]);
    expect(report({ outcome: "superseded" })).toEqual([]);
    expect(report({ outcome: "cancelled" })).toEqual([]);
  });

  it("says plainly when the page is gone, and what to do", () => {
    expect(report({ outcome: "missing", pages: [] })).toEqual([
      ["Terminals: that page is no longer in bb's sidebar", { description: "Its plugin may have been removed or turned off. Pick another page for this button in Duo Rail's settings." }],
    ]);
  });

  it("says plainly when the sidebar did not answer", () => {
    expect(report({ outcome: "unreachable" })).toEqual([["Could not open Terminals", { description: "bb's sidebar did not answer, so Duo Rail could not reach its pages." }]]);
  });

  it("says when the page is unavailable or still loading", () => {
    const terminals = { id: "terminals/terminals", label: "Terminals", pluginId: "terminals" };
    expect(report({ outcome: "unavailable", page: terminals })[0]?.[0]).toBe("Terminals: bb's sidebar shows that page as unavailable");
    expect(report({ outcome: "loading", page: terminals })[0]?.[0]).toBe("Terminals: that page is still loading");
  });
});
