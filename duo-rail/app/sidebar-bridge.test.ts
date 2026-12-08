import type { ExperimentalSidebarNavigationItem } from "@get-bb/plugin-sdk/app";
import { describe, expect, it, vi } from "vitest";

import { BRIDGE_TIMEOUT_MS, createSidebarBridge, reportSidebarOpen, SETTLE_MS, type OpenOutcome } from "./sidebar-bridge";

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

const NEW_THREAD = page("__bb__/new-thread", "New thread", null);
const SKILLS = page("__bb__/skills", "Skills", null);
const TERMINALS = page("terminals/terminals", "Terminals", "terminals");
const PAGES = [SKILLS, TERMINALS];

/** Timers that run only when the test moves the clock, in order, and stay cleared once cleared. */
function fakeClock() {
  let now = 0;
  let nextId = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return {
    setTimer: (fn: () => void, ms: number) => {
      timers.set(nextId, { at: now + ms, fn });
      return nextId++;
    },
    clearTimer: (id: unknown) => void timers.delete(id as number),
    advance(ms: number) {
      const until = now + ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, timer]) => timer.at <= until).sort(([a, x], [b, y]) => x.at - y.at || a - b)[0];
        if (due === undefined) break;
        timers.delete(due[0]);
        now = due[1].at;
        due[1].fn();
      }
      now = until;
    },
  };
}

function harness() {
  const clock = fakeClock();
  const bridge = createSidebarBridge({ setTimer: clock.setTimer, clearTimer: clock.clearTimer });
  const controller = { open: vi.fn(), close: vi.fn() };
  bridge.attach(controller);
  const activate = vi.fn();
  const navigation = (items: readonly ExperimentalSidebarNavigationItem[]) => ({ items, actions: { activate } as never });
  return {
    bridge,
    controller,
    activate,
    navigation,
    /** The pages held still long enough. */
    settle: () => clock.advance(SETTLE_MS),
    /** The requests' time is up. */
    expire: () => clock.advance(BRIDGE_TIMEOUT_MS),
    /** The next tick, when a close takes effect. */
    tick: () => clock.advance(0),
    advance: clock.advance,
  };
}

/** Until when `churn` keeps changing the pages, and how often: always inside a settle wait. */
const CHURN_UNTIL_MS = 1800;
const CHURN_EVERY_MS = 300;

/**
 * Draws the disclosure over each list in turn, one every `CHURN_EVERY_MS` from now through `CHURN_UNTIL_MS`,
 * so the pages never hold still for `SETTLE_MS`. The last list drawn is the last of `lists`.
 */
function churn(
  bridge: ReturnType<typeof createSidebarBridge>,
  navigation: (items: readonly ExperimentalSidebarNavigationItem[]) => { items: readonly ExperimentalSidebarNavigationItem[]; actions: never },
  advance: (ms: number) => void,
  lists: readonly (readonly ExperimentalSidebarNavigationItem[])[],
) {
  expect(CHURN_EVERY_MS).toBeLessThan(SETTLE_MS);
  const steps = CHURN_UNTIL_MS / CHURN_EVERY_MS;
  for (let step = 0; step <= steps; step++) {
    if (step > 0) advance(CHURN_EVERY_MS);
    // Counted back from the last step, so the last list drawn is the last of `lists`.
    bridge.serve(navigation(lists.at(-1 - ((steps - step) % lists.length)) ?? []), vi.fn());
  }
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

  it("says the page is missing when the sidebar does not list it once its pages have held still", async () => {
    const { bridge, activate, navigation, settle } = harness();
    const result = bridge.open("terminals/terminals");
    const dismiss = vi.fn();
    bridge.serve(navigation([SKILLS]), dismiss);
    expect(bridge.isWaiting()).toBe(true);
    settle();
    expect(activate).not.toHaveBeenCalled();
    expect(dismiss).toHaveBeenCalledOnce();
    await expect(result).resolves.toEqual({ outcome: "missing", pages: [{ id: "__bb__/skills", label: "Skills", pluginId: null }] });
  });

  it("opens a page whose plugin's app loads after bb's own pages are listed, rather than calling it missing (bb 0.51)", async () => {
    const { bridge, activate, navigation, settle } = harness();
    const result = bridge.open("terminals/terminals");
    bridge.serve(navigation([NEW_THREAD, SKILLS]), vi.fn());
    bridge.serve(navigation([NEW_THREAD, SKILLS, TERMINALS]), vi.fn());
    expect(activate).toHaveBeenCalledWith("terminals/terminals", { target: "current" });
    await expect(result).resolves.toMatchObject({ outcome: "opened" });
    settle();
    expect(activate).toHaveBeenCalledOnce();
  });

  it("says a page is missing at the timeout when the pages never held still", async () => {
    const { bridge, controller, navigation, advance } = harness();
    const result = bridge.open("terminals/terminals");
    const settled = vi.fn();
    void result.then(settled);
    // A change every 300 ms, inside each settle wait, through 1,800 ms: the list never holds still.
    churn(bridge, navigation, advance, [[SKILLS], [NEW_THREAD, SKILLS]]);
    advance(BRIDGE_TIMEOUT_MS - 1 - CHURN_UNTIL_MS);
    await Promise.resolve();
    expect(settled).not.toHaveBeenCalled();
    expect(bridge.isWaiting()).toBe(true);
    expect(controller.close).not.toHaveBeenCalled();
    advance(1);
    await expect(result).resolves.toEqual({
      outcome: "missing",
      pages: [
        { id: "__bb__/new-thread", label: "New thread", pluginId: null },
        { id: "__bb__/skills", label: "Skills", pluginId: null },
      ],
    });
    expect(controller.close).toHaveBeenCalledOnce();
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
    const { bridge, activate, navigation, settle } = harness();
    const listed = bridge.list();
    const opened = bridge.open("terminals/terminals");
    const dismiss = vi.fn();
    bridge.serve(navigation(PAGES), dismiss);
    // The page is there: it opens at once, and the list waits for the pages to hold still.
    expect(activate).toHaveBeenCalledOnce();
    expect(dismiss).not.toHaveBeenCalled();
    settle();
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
    const clock = fakeClock();
    const bridge = createSidebarBridge({ setTimer: clock.setTimer, clearTimer: clock.clearTimer });
    const controller = { open: vi.fn(), close: vi.fn() };
    bridge.attach(controller);
    void bridge.list();
    clock.advance(100);
    void bridge.open("terminals/terminals");
    clock.advance(BRIDGE_TIMEOUT_MS - 100);
    expect(controller.close).not.toHaveBeenCalled();
    clock.advance(100);
    expect(controller.close).toHaveBeenCalledOnce();
  });

  it("lists plugins' pages that join after bb's own, as a page loaded cold does on bb 0.51", async () => {
    const { bridge, navigation, settle } = harness();
    const listed = bridge.list();
    const dismiss = vi.fn();
    // bb's own pages first; Terminals once its plugin's app has loaded, before the list held still.
    bridge.serve(navigation([NEW_THREAD, SKILLS]), dismiss);
    bridge.serve(navigation([NEW_THREAD, SKILLS, TERMINALS]), dismiss);
    expect(bridge.isWaiting()).toBe(true);
    settle();
    expect(dismiss).toHaveBeenCalledOnce();
    await expect(listed).resolves.toEqual({
      outcome: "listed",
      pages: [
        { id: "__bb__/new-thread", label: "New thread", pluginId: null },
        { id: "__bb__/skills", label: "Skills", pluginId: null },
        { id: "terminals/terminals", label: "Terminals", pluginId: "terminals" },
      ],
    });
  });

  it("lists every page when the sidebar has them all at once, as on bb 0.50", async () => {
    const { bridge, navigation, settle } = harness();
    const listed = bridge.list();
    bridge.serve(navigation([NEW_THREAD, ...PAGES]), vi.fn());
    settle();
    await expect(listed).resolves.toMatchObject({ outcome: "listed", pages: [{ label: "New thread" }, { label: "Skills" }, { label: "Terminals" }] });
  });

  it("waits only for the pages to change, not for a badge", async () => {
    const { bridge, navigation, advance } = harness();
    const listed = bridge.list();
    bridge.serve(navigation(PAGES), vi.fn());
    advance(SETTLE_MS - 100);
    bridge.serve(navigation([SKILLS, { ...TERMINALS, badge: { count: 2, label: "2 open" } }]), vi.fn());
    advance(100);
    await expect(listed).resolves.toMatchObject({ outcome: "listed" });
  });

  it("answers a list at once from pages that have already held still", async () => {
    const { bridge, navigation, settle } = harness();
    const first = bridge.list();
    bridge.serve(navigation(PAGES), vi.fn());
    settle();
    await expect(first).resolves.toMatchObject({ outcome: "listed" });
    const second = bridge.list();
    bridge.serve(navigation(PAGES), vi.fn());
    await expect(second).resolves.toMatchObject({ outcome: "listed" });
  });

  it("lists the pages seen last when they never held still before the timeout", async () => {
    const { bridge, controller, navigation, advance } = harness();
    const listed = bridge.list();
    const settled = vi.fn();
    void listed.then(settled);
    // A change every 300 ms, inside each settle wait, through 1,800 ms: the list never holds still.
    churn(bridge, navigation, advance, [[SKILLS], PAGES]);
    advance(BRIDGE_TIMEOUT_MS - 1 - CHURN_UNTIL_MS);
    await Promise.resolve();
    expect(settled).not.toHaveBeenCalled();
    expect(bridge.isWaiting()).toBe(true);
    expect(controller.close).not.toHaveBeenCalled();
    advance(1);
    await expect(listed).resolves.toEqual({
      outcome: "listed",
      pages: [
        { id: "__bb__/skills", label: "Skills", pluginId: null },
        { id: "terminals/terminals", label: "Terminals", pluginId: "terminals" },
      ],
    });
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
    const { bridge, activate, navigation, tick } = harness();
    const result = bridge.open("terminals/terminals");
    // Drawn while Terminals is still loading: the open waits.
    bridge.serve(navigation([SKILLS, { ...TERMINALS, isLoading: true }]), vi.fn());
    // The owner closes the item (Escape, or its toggle); the close takes effect on the next tick.
    bridge.closed();
    tick();
    await expect(result).resolves.toEqual({ outcome: "cancelled" });
    // Reopened with the page ready, it shows its text and opens nothing.
    expect(bridge.serve(navigation(PAGES), vi.fn())).toBe(false);
    expect(activate).not.toHaveBeenCalled();
  });

  it("does not answer a missing page from a disclosure that has closed", async () => {
    const { bridge, navigation, settle, tick } = harness();
    const result = bridge.open("terminals/terminals");
    bridge.serve(navigation([SKILLS]), vi.fn());
    bridge.closed();
    settle();
    tick();
    await expect(result).resolves.toEqual({ outcome: "cancelled" });
  });

  it("keeps a waiting open when the disclosure is drawn again before the close takes effect (StrictMode's remount)", async () => {
    const { bridge, activate, navigation, tick } = harness();
    const result = bridge.open("terminals/terminals");
    bridge.serve(navigation([]), vi.fn());
    bridge.closed();
    bridge.serve(navigation(PAGES), vi.fn());
    tick();
    await expect(result).resolves.toMatchObject({ outcome: "opened" });
    expect(activate).toHaveBeenCalledOnce();
  });

  it("keeps waiting for the pages to hold still across StrictMode's remount", async () => {
    const { bridge, navigation, settle, tick } = harness();
    const listed = bridge.list();
    bridge.serve(navigation(PAGES), vi.fn());
    bridge.closed();
    bridge.serve(navigation(PAGES), vi.fn());
    tick();
    settle();
    await expect(listed).resolves.toMatchObject({ outcome: "listed" });
  });

  it("leaves an open alone when the disclosure closes before it was handed it, and keeps a list", async () => {
    const { bridge, navigation, settle, tick } = harness();
    const listed = bridge.list();
    bridge.serve(navigation([]), vi.fn());
    // An open asked for after the disclosure last served: its own opening of the disclosure answers it.
    const opened = bridge.open("terminals/terminals");
    bridge.closed();
    tick();
    expect(bridge.isWaiting()).toBe(true);
    bridge.serve(navigation(PAGES), vi.fn());
    await expect(opened).resolves.toMatchObject({ outcome: "opened" });
    settle();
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
