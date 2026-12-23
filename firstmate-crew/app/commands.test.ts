/**
 * The palette commands use what bb 0.51 hands a command: `sdk` to call this plugin's RPCs, `navigate`, and
 * `panel` for the FirstMate tab. No app overlay stands between them and bb.
 */
import type { PluginBrowserBbSdk, PluginCommandContext } from "@get-bb/plugin-sdk/app";
import { experimental_makeActionContext, experimental_makePanelController } from "@get-bb/plugin-sdk/testing";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }));

import { toast } from "sonner";

import type { Fleet } from "../shared/types";
import { PANEL_ACTION_ID, PLUGIN_ID, askCatchup, askFirstMate, getStarted, openFirstMate, openTab } from "./commands";
import { introStore } from "./intro-store";

const TAB = { tab: { id: PANEL_ACTION_ID, context: { kind: "thread" }, availability: "action" } };

function fleet(mateThreadId: string | null): Fleet {
  return {
    home: "/h",
    homeReady: true,
    mate: mateThreadId === null ? null : { threadId: mateThreadId, status: "idle", title: "First mate" },
    mateMissing: false,
    cards: [],
    suggestions: [],
    charter: { edited: false, outdated: false },
    watches: [],
    holdLabel: "Captain's call",
  };
}

/** A command's context on `threadId`, whose RPCs answer from `answers`. */
function context(threadId: string | null, answers: Record<string, unknown>, panelOpens = true) {
  const callRpc = vi.fn(async ({ method }: { method: string }) => {
    if (!(method in answers)) throw new Error(`no answer for ${method}`);
    return answers[method];
  });
  const openTabCall = vi.fn(() => panelOpens);
  const base = experimental_makeActionContext({
    sdk: { plugins: { callRpc } } as unknown as PluginBrowserBbSdk,
    panel: experimental_makePanelController({ openTab: openTabCall }),
  });
  const ctx: PluginCommandContext = { ...base, threadId, projectId: null };
  const toThread = () => base.calls.filter((call) => call.member === "navigate.toThread").map((call) => call.args[0]);
  return { ctx, callRpc, openTab: openTabCall, toThread };
}

/** Lets a command's unawaited work settle. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

afterEach(() => {
  vi.clearAllMocks();
  introStore.close();
});

describe("openTab", () => {
  it("asks the surface's panel for the FirstMate tab, and passes a refusal on", () => {
    const opens = context("thr_mate", {});
    expect(openTab(opens.ctx)).toBe(true);
    expect(opens.openTab).toHaveBeenCalledWith(TAB);
    expect(openTab(context("thr_mate", {}, false).ctx)).toBe(false);
  });
});

describe("FirstMate: open", () => {
  it("reads the fleet through this plugin's RPC, checked against the contract", async () => {
    const { ctx, callRpc } = context("thr_x", { "fleet.load": fleet("thr_mate") });
    openFirstMate(ctx);
    await settle();
    expect(callRpc).toHaveBeenCalledWith(expect.objectContaining({ pluginId: PLUGIN_ID, method: "fleet.load", input: {} }));
    const [{ outputSchema }] = callRpc.mock.calls[0] as unknown as [{ outputSchema: { parse(value: unknown): unknown } }];
    expect(() => outputSchema.parse({ cards: "nope" })).toThrow();
  });

  it("goes to the first mate from another thread", async () => {
    const { ctx, toThread, openTab: opened } = context("thr_x", { "fleet.load": fleet("thr_mate") });
    openFirstMate(ctx);
    await settle();
    expect(toThread()).toEqual(["thr_mate"]);
    expect(opened).not.toHaveBeenCalled();
  });

  it("opens the tab on the first mate's own thread", async () => {
    const { ctx, toThread, openTab: opened } = context("thr_mate", { "fleet.load": fleet("thr_mate") });
    openFirstMate(ctx);
    await settle();
    expect(opened).toHaveBeenCalledWith(TAB);
    expect(toThread()).toEqual([]);
  });

  it("with no first mate, opens the tab here, or says so where there is no thread", async () => {
    const here = context("thr_x", { "fleet.load": fleet(null) });
    openFirstMate(here.ctx);
    await settle();
    expect(here.openTab).toHaveBeenCalledWith(TAB);
    expect(toast.error).not.toHaveBeenCalled();

    const nowhere = context(null, { "fleet.load": fleet(null) });
    openFirstMate(nowhere.ctx);
    await settle();
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("No first mate aboard"));
  });
});

describe("FirstMate: get started", () => {
  it("opens the guide with no first mate, and goes to the first mate otherwise", async () => {
    const fresh = context(null, { "fleet.load": fleet(null) });
    getStarted(fresh.ctx);
    await settle();
    expect(introStore.get().open).toBe(true);
    introStore.close();

    const aboard = context(null, { "fleet.load": fleet("thr_mate") });
    getStarted(aboard.ctx);
    await settle();
    expect(introStore.get().open).toBe(false);
    expect(aboard.toThread()).toEqual(["thr_mate"]);
  });
});

describe("FirstMate: bearings", () => {
  it("asks the first mate through mate.command", async () => {
    const { ctx, callRpc } = context(null, { "mate.command": null });
    askFirstMate(ctx, "bearings");
    await settle();
    expect(callRpc).toHaveBeenCalledWith(expect.objectContaining({ pluginId: PLUGIN_ID, method: "mate.command", input: { command: "bearings", args: "" } }));
    expect(toast.success).toHaveBeenCalledWith("Sent to the first mate.");
  });
});

describe("FirstMate: catchup", () => {
  it("asks through mate.catchup and says whether it went or one is already under way", async () => {
    const { ctx, callRpc } = context(null, { "mate.catchup": { outcome: "asked" } });
    askCatchup(ctx);
    await settle();
    expect(callRpc).toHaveBeenCalledWith(expect.objectContaining({ pluginId: PLUGIN_ID, method: "mate.catchup", input: {} }));
    expect(toast.success).toHaveBeenCalledWith("Asked the first mate for a catch-up.");

    askCatchup(context(null, { "mate.catchup": { outcome: "already" } }).ctx);
    await settle();
    expect(toast.info).toHaveBeenCalledWith(expect.stringContaining("already under way"));
    expect(toast.success).toHaveBeenCalledTimes(1);
  });
});
