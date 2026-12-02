// @vitest-environment jsdom
/**
 * The debug view's header: its selector of the kept sessions, and its Settings button, which goes to Voice
 * Pilot's settings page and says where the settings are when that page does not show (bb moved the route, or
 * the browser refused it).
 */
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { renderSlot, type PluginRpcTestHandlers } from "@get-bb/plugin-sdk/testing/app";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { rpcContract } from "../server";
import type { DebugPage } from "../server/debug-log";
import { DebugLogView } from "./debug";
import { VoiceHooksSection } from "./hooks-section";
import { PLUGIN_SETTINGS_PATH, SETTINGS_SHOW_WAIT_MS, SETTINGS_WHERE, settingsPage } from "./open-settings";

vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { info: vi.fn(), dismiss: vi.fn() }) }));

type Rpc = PluginRpcTestHandlers<typeof rpcContract>;

function rpc(): Rpc {
  return {
    "debug.log": async () => ({ sessionId: null, startedAt: null, entries: [], more: false, dropped: 0, keptFrom: { briefing: 0, other: 0 }, live: false }),
    "debug.sessions": async () => ({ sessions: [] }),
    "hooks.status": async () => ({ machines: [] }),
  } as Partial<Rpc> as Rpc;
}

beforeEach(() => {
  window.history.replaceState(null, "", "/threads/thr_1");
  settingsPage.shownAt = null;
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("the debug view's session selector", () => {
  const at = new Date(2026, 10, 29, 14, 2).getTime();
  const sessions = [
    { id: "vp_live", startedAt: at + 3_600_000, lastAt: at + 3_640_000, endedAt: null, place: "Studio Mac", entries: 1, live: true },
    { id: "vp_old", startedAt: at, lastAt: at + 12 * 60_000, endedAt: at + 12 * 60_000, place: "bb's phone app", entries: 1, live: false },
  ];
  const pages: Record<string, DebugPage> = {
    vp_live: { sessionId: "vp_live", startedAt: at + 3_600_000, entries: [{ seq: 1, at: at + 3_610_000, kind: "heard", title: "You said", text: "What is running now?" }], more: false, dropped: 0, keptFrom: { briefing: 0, other: 0 }, live: true },
    vp_old: { sessionId: "vp_old", startedAt: at, entries: [{ seq: 1, at: at + 1_000, kind: "heard", title: "You said", text: "Yesterday's question" }], more: false, dropped: 0, keptFrom: { briefing: 0, other: 0 }, live: false },
  };

  function kept(asked: Array<{ afterSeq: number; sessionId?: string }>): Rpc {
    return {
      ...rpc(),
      "debug.sessions": async () => ({ sessions }),
      "debug.log": async (input: { afterSeq: number; sessionId?: string }) => {
        asked.push(input);
        const page = pages[input.sessionId ?? "vp_live"]!;
        return { ...page, entries: page.entries.filter((entry) => entry.seq > input.afterSeq) };
      },
    } as Partial<Rpc> as Rpc;
  }

  it("lists the kept sessions in the header, shows the latest, and shows an older one read-only when picked", async () => {
    const asked: Array<{ afterSeq: number; sessionId?: string }> = [];
    renderSlot({ component: DebugLogView }, { active: true }, { rpc: kept(asked) });
    const select = (await screen.findByRole("combobox", { name: "Voice session" })) as HTMLSelectElement;
    expect([...select.options].map((option) => option.text)).toEqual(["Live · Nov 29, 15:02 · 40 s · Studio Mac", "Nov 29, 14:02 · 12 min · bb's phone app"]);
    expect(select.value).toBe("vp_live");
    expect(await screen.findByText("What is running now?")).toBeTruthy();

    fireEvent.change(select, { target: { value: "vp_old" } });
    expect(await screen.findByText("Yesterday's question")).toBeTruthy();
    expect(screen.queryByText("What is running now?")).toBeNull();
    expect(screen.getByText(/ended, read-only/u)).toBeTruthy();
    expect(asked.some((input) => input.sessionId === "vp_old")).toBe(true);

    // Back to the newest row: the view follows the latest again.
    fireEvent.change(select, { target: { value: "vp_live" } });
    expect(await screen.findByText("What is running now?")).toBeTruthy();
  });
});

describe("the debug view's Settings button", () => {
  it("opens Voice Pilot's settings page and says nothing more once it shows", async () => {
    renderSlot({ component: DebugLogView }, { active: true }, { rpc: rpc() });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const popstate = vi.fn();
    window.addEventListener("popstate", popstate);

    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    expect(window.location.pathname).toBe(PLUGIN_SETTINGS_PATH);
    expect(popstate).toHaveBeenCalledOnce();
    window.removeEventListener("popstate", popstate);

    // bb draws the settings page, and with it the plugin's Voice hooks section.
    renderSlot({ component: VoiceHooksSection }, {}, { rpc: rpc() });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SETTINGS_SHOW_WAIT_MS);
    });
    expect(toast.info).not.toHaveBeenCalled();
  });

  it("says where the settings are when the page never shows", async () => {
    renderSlot({ component: DebugLogView }, { active: true }, { rpc: rpc() });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });

    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SETTINGS_SHOW_WAIT_MS - 1);
    });
    expect(toast.info).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(toast.info).toHaveBeenCalledExactlyOnceWith(SETTINGS_WHERE);
  });

  it("says where the settings are at once when the browser refuses the route", async () => {
    renderSlot({ component: DebugLogView }, { active: true }, { rpc: rpc() });
    const push = vi.spyOn(window.history, "pushState").mockImplementation(() => {
      throw new Error("SecurityError");
    });
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    await waitFor(() => expect(toast.info).toHaveBeenCalledExactlyOnceWith(SETTINGS_WHERE));
    push.mockRestore();
  });
});
