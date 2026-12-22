// @vitest-environment jsdom
/**
 * The slots render, and the overlay keeps every one of them fed: it reads the
 * list on mount, again on each realtime nudge, and again when the connection
 * comes back. A throwing slot shows as a "plugin crashed" chip in bb, so a
 * render here is the cheapest check that none of them throw.
 */
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { RpcContract } from "../shared/contract";
import {
  DEFAULT_STORED_CONFIG,
  ENTRIES_CHANNEL,
  TOOL_COMMANDS,
  type AttentionEntry,
  type HistoryItem,
  type RecentHistoryItem,
  type StoredConfig,
} from "../shared/herald";
import { MUTE_CHANNEL } from "../shared/mute";
import { NO_CHOICE } from "../shared/thread-choice";
import { HeraldBanner } from "./banner";
import { HeraldBridge } from "./bridge";
import { setGlobalMuted } from "./global-mute";
import { HeraldHeaderAction, HeraldHeaderToggle, HISTORY_TAB, registerHistoryOpener } from "./header-action";
import { HeraldHistoryPanel } from "./history-panel";
import { HeraldPanel, useWaitingBadge } from "./panel";
import { HeraldSettingsSection } from "./settings-section";

beforeEach(() => {
  // jsdom has the elements but implements no playback; the announcer needs
  // play() to answer, and the tests watch what it asks the server to render.
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  // The cross-window claims live in localStorage.
  localStorage.clear();
  delete (window as { bbDesktop?: unknown }).bbDesktop;
  // What the window last heard about the mute on every device.
  setGlobalMuted(null);
});

function entry(overrides: Partial<AttentionEntry> = {}): AttentionEntry {
  return {
    threadId: "t1",
    projectId: "p1",
    projectName: "Shop",
    threadTitle: "Login fix",
    lastRequest: "Fix the login bug",
    folder: "shop",
    reason: "finished",
    eventId: "t1:idle:1",
    requestId: null,
    createdAt: new Date().toISOString(),
    headline: "Finished",
    detail: "I fixed auth.ts.",
    summary: { status: "ready", text: "Login fix is done." },
    ...overrides,
  };
}

const sidebarThread = {
  id: "t1",
  projectId: "p1",
  title: "Login fix",
  titleFallback: null,
  displayTitle: "Login fix",
  status: "idle",
  isHidden: false,
  isArchived: false,
  isUnread: true,
  hasPendingInteraction: false,
  indicator: "unread-success",
  latestAttentionAt: Date.now(),
} as never;

function rpc(entries: () => AttentionEntry[], calls: { list: number }) {
  return {
    list: () => {
      calls.list += 1;
      return { entries: entries() };
    },
    "config.get": () => DEFAULT_STORED_CONFIG,
    "config.set": () => DEFAULT_STORED_CONFIG,
    "history.list": () => ({ items: [] }),
    "history.recent": () => ({ items: [] as RecentHistoryItem[] }),
    "history.placed": () => ({ sentences: [] }),
    "speech.voices": () => ({ available: true, voices: [{ name: "Zoe (Premium)", lang: "en_US" }] }),
    "speech.render": () => ({ mimeType: "audio/wav", base64: "" }),
    "choices.list": () => ({ threads: {} }),
    "choices.set": () => NO_CHOICE,
    "choices.setMany": () => null,
    "push.status": () => ({ state: "off" as const, message: null }),
    "mute.get": () => ({ muted: false }),
    "mute.set": () => ({ muted: false, changed: false }),
    registered: () => null,
    log: () => null,
    "hooks.list": () => ({ hooks: {} }),
    "hooks.set": () => ({ hooks: {} }),
    "hooks.begin": () => ({ open: false, error: null }),
    "hooks.renew": () => ({ open: false }),
    "hooks.end": () => ({ error: null }),
  };
}

describe("Herald's app", () => {
  it("registers its page, overlay, timeline cards, settings section and thread panel, and no composer banner", async () => {
    const app = await loadPluginApp(() => import("../app"));
    expect(app.navPanels.map((panel) => panel.path)).toEqual(["waiting"]);
    expect(app.tabs.map((tab) => [tab.id, tab.context.kind, tab.availability, tab.icon])).toEqual([
      ["history", "thread", "action", "herald/megaphone"],
    ]);
    // The megaphone, its own button in the header on every bb; never a header thread action,
    // which bb 0.48 folds into one split button with every other plugin's.
    expect(app.threadHeaderActions.map((action) => [action.id, action.component])).toEqual([["history", HeraldHeaderToggle]]);
    expect(app.appOverlays).toHaveLength(1);
    // bb 0.48.1 draws each sentence as a card in the timeline, which replaces the banner.
    expect(app.messageMetadata.map((registration) => [registration.id, registration.placement])).toEqual([["sentences", "above"]]);
    expect(app.composerCustomizations).toEqual([]);
    expect(app.settingsSections.map((section) => section.id)).toEqual(["summaries"]);
    expect(app.threadActions.map((action) => [action.id, action.placement])).toEqual([
      ["announcements", undefined],
    ]);
  });

  it("draws bb's own status glyph on each waiting row", async () => {
    const calls = { list: 0 };
    renderSlot<object, RpcContract>({ component: HeraldBridge }, {}, { rpc: rpc(() => [entry({ eventId: "t1:idle:glyph" })], calls) });
    const { container } = renderSlot<object, RpcContract>(
      { component: HeraldPanel },
      {},
      { rpc: rpc(() => [], calls), sidebarThreads: { status: "ready", threads: [sidebarThread] } },
    );
    await screen.findByText("Login fix is done.");
    expect(container.querySelector('[data-thread-status-glyph="unread-success"]')?.getAttribute("data-size")).toBe("compact");
  });

  it("draws the waiting count on the sidebar entry, and no badge when nothing waits", async () => {
    const app = await loadPluginApp(() => import("../app"));
    expect(app.navPanels[0]?.experimental_useBadge).toBe(useWaitingBadge);
    function BadgeProbe() {
      return <output data-testid="badge">{JSON.stringify(useWaitingBadge())}</output>;
    }
    // Read and idle, so only Herald's entries put them on the list.
    const read = (id: string) => ({ ...(sidebarThread as object), id, isUnread: false, indicator: "none" }) as never;
    let current: AttentionEntry[] = [];
    const calls = { list: 0 };
    const sidebarThreads = { status: "ready" as const, threads: [read("t1"), read("t2")] };
    const bridge = renderSlot<object, RpcContract>({ component: HeraldBridge }, {}, { rpc: rpc(() => current, calls) });
    renderSlot({ component: BadgeProbe }, {}, { sidebarThreads });
    await waitFor(() => expect(calls.list).toBe(1));
    expect(screen.getByTestId("badge").textContent).toBe("null");
    current = [entry({ eventId: "t1:idle:40" }), entry({ threadId: "t2", eventId: "t2:idle:40" })];
    await bridge.emitRealtime(ENTRIES_CHANNEL, { at: 6 });
    await waitFor(() =>
      expect(JSON.parse(screen.getByTestId("badge").textContent ?? "")).toEqual({
        count: 2,
        tone: "critical",
        label: "2 threads waiting for you",
      }),
    );
  });

  it("shows the mute on every device on the page, and Unmute lifts it through the server", async () => {
    const calls = { list: 0 };
    const server = { muted: true, sets: [] as boolean[] };
    const handlers = {
      ...rpc(() => [], calls),
      "mute.get": () => ({ muted: server.muted }),
      "mute.set": ({ muted }: { muted: boolean }) => {
        server.sets.push(muted);
        server.muted = muted;
        return { muted, changed: true };
      },
    };
    const bridge = renderSlot<object, RpcContract>({ component: HeraldBridge }, {}, { rpc: handlers });
    renderSlot<object, RpcContract>({ component: HeraldPanel }, {}, { rpc: handlers, sidebarThreads: { status: "ready", threads: [] } });
    await screen.findByText(/Herald is muted on every device/);
    fireEvent.click(screen.getByRole("button", { name: "Let Herald speak again on every device" }));
    await waitFor(() => expect(server.sets).toEqual([false]));
    // The server tells every window once the switch is on again.
    await bridge.emitRealtime(MUTE_CHANNEL, { muted: false });
    await waitFor(() => expect(screen.queryByText(/Herald is muted on every device/)).toBeNull());
    // And when a voice hook runs `bb herald mute`, the notice comes back.
    await bridge.emitRealtime(MUTE_CHANNEL, { muted: true });
    await screen.findByText(/Herald is muted on every device/);
  });

  it("lets no late mute read undo a newer push, in either order", async () => {
    for (const [pushes, staleRead, notice] of [
      [[true], false, true],
      [[true, false], true, false],
    ] as const) {
      const calls = { list: 0, reads: 0 };
      const answers: Array<(muted: boolean) => void> = [];
      const handlers = {
        ...rpc(() => [], calls),
        "mute.get": () => {
          calls.reads += 1;
          return new Promise<{ muted: boolean }>((resolve) => answers.push((muted) => resolve({ muted })));
        },
      };
      const bridge = renderSlot<object, RpcContract>({ component: HeraldBridge }, {}, { rpc: handlers });
      renderSlot<object, RpcContract>({ component: HeraldPanel }, {}, { rpc: handlers, sidebarThreads: { status: "ready", threads: [] } });
      await waitFor(() => expect(calls.reads).toBe(1));
      // The read was taken before the change; its answer arrives after the push.
      for (const muted of pushes) await bridge.emitRealtime(MUTE_CHANNEL, { muted });
      answers.shift()?.(staleRead);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(screen.queryByText(/Herald is muted on every device/) !== null).toBe(notice);
      cleanup();
      setGlobalMuted(null);
    }
  });

  it("speaks nothing that comes up while Herald is muted everywhere, however stale the window's settings", async () => {
    let current: AttentionEntry[] = [];
    const calls = { list: 0, render: 0 };
    const handlers = {
      ...rpc(() => current, calls),
      "speech.render": () => {
        calls.render += 1;
        return { mimeType: "audio/wav", base64: "" };
      },
    };
    (window as { bbDesktop?: unknown }).bbDesktop = {};
    // The window's settings still say speak; only the push says muted.
    const bridge = renderSlot<object, RpcContract>({ component: HeraldBridge }, {}, { rpc: handlers, settings: { speak: true } });
    await waitFor(() => expect(calls.list).toBe(1));
    await bridge.emitRealtime(MUTE_CHANNEL, { muted: true });
    current = [entry({ eventId: "t1:idle:muted" })];
    await bridge.emitRealtime(ENTRIES_CHANNEL, { at: 1 });
    await waitFor(() => expect(calls.list).toBe(2));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(calls.render).toBe(0);
    // Unmuted, the next one is said; the one that came up meanwhile is not.
    await bridge.emitRealtime(MUTE_CHANNEL, { muted: false });
    current = [...current, entry({ threadId: "t2", eventId: "t2:idle:after", createdAt: "2026-09-15T10:05:00.000Z" })];
    await bridge.emitRealtime(ENTRIES_CHANNEL, { at: 2 });
    await waitFor(() => expect(calls.render).toBe(1));
  });

  it("lists what the overlay reads, and re-reads on a nudge and on reconnect", async () => {
    let current = [entry()];
    const calls = { list: 0 };
    const bridge = renderSlot<object, RpcContract>({ component: HeraldBridge }, {}, { rpc: rpc(() => current, calls) });
    renderSlot<object, RpcContract>(
      { component: HeraldPanel },
      {},
      { rpc: rpc(() => current, calls), sidebarThreads: { status: "ready", threads: [sidebarThread] } },
    );
    await screen.findByText("Login fix is done.");
    expect(screen.getByText("Fix the login bug")).toBeTruthy();

    current = [entry({ eventId: "t1:idle:2", summary: { status: "ready", text: "Login fix is done again." } })];
    await bridge.emitRealtime(ENTRIES_CHANNEL, { at: 1 });
    await screen.findByText("Login fix is done again.");

    const before = calls.list;
    await bridge.setRealtimeConnectionState("reconnecting");
    await bridge.setRealtimeConnectionState("connected");
    await waitFor(() => expect(calls.list).toBeGreaterThan(before));
  });

  it("shows the sentence above the waiting thread's composer, and nothing elsewhere", async () => {
    const calls = { list: 0 };
    renderSlot<object, RpcContract>({ component: HeraldBridge }, {}, { rpc: rpc(() => [entry({ eventId: "t1:idle:3" })], calls) });
    const options = { sidebarThreads: { status: "ready" as const, threads: [sidebarThread] } };
    renderSlot({ component: HeraldBanner }, {}, { ...options, composer: { scope: { kind: "thread", threadId: "t1", projectId: "p1", environmentId: null } } });
    await screen.findByText("Herald · Finished");
    cleanup();
    renderSlot({ component: HeraldBanner }, {}, { ...options, composer: { scope: { kind: "thread", threadId: "other", projectId: "p1", environmentId: null } } });
    expect(screen.queryByText(/Herald ·/)).toBeNull();
  });

  it("shows a sentence written down unspoken above the composer, like a spoken one", async () => {
    const calls = { list: 0 };
    const written = entry({ eventId: "t1:idle:4", summary: { status: "written", text: "A worker is on the login fix." } });
    renderSlot<object, RpcContract>({ component: HeraldBridge }, {}, { rpc: rpc(() => [written], calls) });
    const options = { sidebarThreads: { status: "ready" as const, threads: [sidebarThread] } };
    renderSlot({ component: HeraldBanner }, {}, { ...options, composer: { scope: { kind: "thread", threadId: "t1", projectId: "p1", environmentId: null } } });
    await screen.findByText("A worker is on the login fix.");
  });

  it("keeps the sentence above the composer once the thread is read and working again", async () => {
    const calls = { list: 0 };
    renderSlot<object, RpcContract>({ component: HeraldBridge }, {}, { rpc: rpc(() => [entry({ eventId: "t1:idle:5" })], calls) });
    const readAndWorking = { ...(sidebarThread as object), isUnread: false, status: "active", indicator: "none" } as never;
    renderSlot(
      { component: HeraldBanner },
      {},
      { sidebarThreads: { status: "ready" as const, threads: [readAndWorking] }, composer: { scope: { kind: "thread", threadId: "t1", projectId: "p1", environmentId: null } } },
    );
    await screen.findByText("Login fix is done.");
  });

  it("speaks a new sentence from the overlay alone, with no Herald page open", async () => {
    // The desktop app, showing some other page: only the overlay is mounted.
    (window as { bbDesktop?: unknown }).bbDesktop = {};
    let current: AttentionEntry[] = [];
    const calls = { list: 0 };
    const bridge = renderSlot<object, RpcContract>({ component: HeraldBridge }, {}, { rpc: rpc(() => current, calls), pluginId: "herald" });
    await waitFor(() => expect(calls.list).toBe(1));
    current = [entry({ eventId: "t1:idle:9", summary: { status: "ready", text: "Login fix finished." } })];
    await bridge.emitRealtime(ENTRIES_CHANNEL, { at: 2 });
    await waitFor(() =>
      expect(bridge.inspection.rpcCalls).toContainEqual({
        method: "speech.render",
        input: { text: "Login fix finished.", voice: "", rate: 1 },
      }),
    );
  });

  it("has Settings instead of Refresh, and opens Herald's settings page", async () => {
    const calls = { list: 0 };
    const push = vi.spyOn(window.history, "pushState");
    renderSlot<object, RpcContract>(
      { component: HeraldPanel },
      {},
      { rpc: rpc(() => [], calls), pluginId: "herald", sidebarThreads: { status: "ready", threads: [] } },
    );
    expect(screen.queryByLabelText("Refresh")).toBeNull();
    fireEvent.click(screen.getByLabelText("Herald settings"));
    expect(push).toHaveBeenCalledWith(expect.anything(), "", "/settings/plugins/herald");
  });

  it("reads a card's sentence again on request, even when muted here, and not when there is none", async () => {
    let current = [entry({ eventId: "t1:idle:10" })];
    const calls = { list: 0 };
    const options = { rpc: rpc(() => current, calls), sidebarThreads: { status: "ready" as const, threads: [sidebarThread] } };
    const bridge = renderSlot<object, RpcContract>({ component: HeraldBridge }, {}, options);
    renderSlot<object, RpcContract>({ component: HeraldPanel }, {}, options);
    await screen.findByText("Login fix is done.");
    fireEvent.click(screen.getByLabelText("Mute on this device"));
    fireEvent.click(screen.getByLabelText("Read again"));
    await waitFor(() =>
      expect(bridge.inspection.rpcCalls).toContainEqual({
        method: "speech.render",
        input: { text: "Login fix is done.", voice: "", rate: 1 },
      }),
    );
    fireEvent.click(screen.getByLabelText("Unmute on this device"));

    current = [entry({ eventId: "t1:idle:11", summary: { status: "off", fallback: "Login fix finished." } })];
    await bridge.emitRealtime(ENTRIES_CHANNEL, { at: 3 });
    await screen.findByText(/Not announced/);
    expect((screen.getByLabelText("Read again") as HTMLButtonElement).disabled).toBe(true);
  });

  it("says the sentence is being written, on the card and above the composer, until it lands", async () => {
    let current = [entry({ eventId: "t1:idle:20", summary: { status: "pending", fallback: "Login fix finished." } })];
    const calls = { list: 0 };
    const options = { rpc: rpc(() => current, calls), sidebarThreads: { status: "ready" as const, threads: [sidebarThread] } };
    const bridge = renderSlot<object, RpcContract>({ component: HeraldBridge }, {}, options);
    renderSlot<object, RpcContract>({ component: HeraldPanel }, {}, options);
    renderSlot({ component: HeraldBanner }, {}, { ...options, composer: { scope: { kind: "thread", threadId: "t1", projectId: "p1", environmentId: null } } });
    expect(await screen.findAllByText("Writing the sentence…")).toHaveLength(2);
    // The card's button waits, disabled; the banner shows none until there is a sentence.
    expect(screen.getAllByLabelText("Read again").map((button) => (button as HTMLButtonElement).disabled)).toEqual([true]);
    current = [entry({ eventId: "t1:idle:20", summary: { status: "ready", text: "Login fix is done." } })];
    await bridge.emitRealtime(ENTRIES_CHANNEL, { at: 4 });
    expect(await screen.findAllByText("Login fix is done.")).toHaveLength(2);
    expect(screen.queryByText("Writing the sentence…")).toBeNull();
  });

  it("opens and closes the thread's Herald tab from the megaphone in the thread header (bb 0.48)", () => {
    const slot = renderSlot<{ threadId: string }, RpcContract>(
      { component: HeraldHeaderToggle },
      { threadId: "t1" },
      { experimental_panel: { toggleTab: () => true } },
    );
    fireEvent.click(screen.getByLabelText("Herald: this thread's sentences"));
    expect(slot.inspection.experimental_panelCalls).toEqual([{ method: "toggleTab", options: HISTORY_TAB }]);
    expect(HISTORY_TAB).toEqual({ tab: { id: "history", context: { kind: "thread" }, availability: "action" } });
  });

  it("registers the megaphone in the older header slot on every bb, opening the tab by id on bb 0.47", () => {
    const registered: Array<[string, string, unknown]> = [];
    const slots = {
      experimental_threadAction: (registration: { id: string }) => registered.push(["threadAction", registration.id, null]),
      experimental_threadHeaderAction: (registration: { id: string; component: unknown }) =>
        registered.push(["threadHeaderAction", registration.id, registration.component]),
    } as never;
    registerHistoryOpener(slots, false);
    expect(registered).toEqual([["threadHeaderAction", "history", HeraldHeaderAction]]);
    registered.length = 0;
    registerHistoryOpener(slots, true);
    expect(registered).toEqual([["threadHeaderAction", "history", HeraldHeaderToggle]]);

    const slot = renderSlot<{ threadId: string }, RpcContract>({ component: HeraldHeaderAction }, { threadId: "t1" }, {});
    fireEvent.click(screen.getByLabelText("Herald: this thread's sentences"));
    expect(slot.inspection.navigateCalls).toEqual([{ method: "openThreadPanel", options: { actionId: "history" } }]);
  });

  it("lists a thread's past sentences in its panel, newest first, and re-reads on a nudge", async () => {
    const calls = { list: 0 };
    let items: HistoryItem[] = [
      { eventId: "t1:idle:1", reason: "finished", createdAt: new Date(Date.now() - 3_600_000).toISOString(), headline: "Finished", text: "Login fix is done." },
    ];
    const backend = { ...rpc(() => [], calls), "history.list": () => ({ items }) };
    const slot = renderSlot<{ threadId: string; params: null }, RpcContract>({ component: HeraldHistoryPanel }, { threadId: "t1", params: null }, { rpc: backend });
    await screen.findByText("Login fix is done.");
    expect(screen.getByText(/1 h ago/)).toBeTruthy();
    items = [
      { eventId: "t1:interaction:i1", reason: "question", createdAt: new Date().toISOString(), headline: "Which DB?", text: "Login fix has a question: Which DB?" },
      ...items,
    ];
    await slot.emitRealtime(ENTRIES_CHANNEL, { at: 2 });
    await screen.findByText("Login fix has a question: Which DB?");
    const sentences = screen.getAllByText(/Login fix/).map((node) => node.textContent);
    expect(sentences.indexOf("Login fix has a question: Which DB?")).toBeLessThan(sentences.indexOf("Login fix is done."));
  });

  it("renders the settings section with the model controls together, and the voices", async () => {
    const calls = { list: 0 };
    renderSlot<object, RpcContract>({ component: HeraldSettingsSection }, {}, { rpc: rpc(() => [], calls) });
    await screen.findByText("Zoe (Premium)");
    expect((screen.getByLabelText("Tool that writes the sentence") as HTMLSelectElement).value).toBe("claude");
    expect(screen.queryByLabelText("Custom command")).toBeNull();
    expect((screen.getByLabelText("Sentence prompt") as HTMLTextAreaElement).value).toBe(DEFAULT_STORED_CONFIG.sentencePrompt);
  });

  it("shows the custom command only while that is the tool, seeded by the server, and saves it and the prompt", async () => {
    const calls = { list: 0 };
    let stored: StoredConfig = { ...DEFAULT_STORED_CONFIG };
    const backend = {
      ...rpc(() => [], calls),
      "config.get": () => stored,
      "config.set": (input: Partial<StoredConfig>) => {
        // The server seeds a blank custom command from the tool before.
        const seeded = input.sentenceTool === "custom" && stored.sentenceTool !== "custom" && stored.sentenceCommand === "" ? TOOL_COMMANDS[stored.sentenceTool as "claude"] : undefined;
        stored = { ...stored, ...input, ...(seeded === undefined ? {} : { sentenceCommand: seeded }) };
        return stored;
      },
    };
    renderSlot<object, RpcContract>({ component: HeraldSettingsSection }, {}, { rpc: backend });
    const select = (await screen.findByLabelText("Tool that writes the sentence")) as HTMLSelectElement;
    fireEvent.change(select, { target: { value: "custom" } });
    const field = (await screen.findByLabelText("Custom command")) as HTMLTextAreaElement;
    await waitFor(() => expect(field.value).toBe(TOOL_COMMANDS.claude));
    fireEvent.change(field, { target: { value: "my-llm --fast" } });
    fireEvent.click(screen.getByText("Save command"));
    await waitFor(() => expect(stored.sentenceCommand).toBe("my-llm --fast"));
    const prompt = screen.getByLabelText("Sentence prompt") as HTMLTextAreaElement;
    fireEvent.change(prompt, { target: { value: "Say: {{headline}}" } });
    fireEvent.click(screen.getByText("Save prompt"));
    await waitFor(() => expect(stored.sentencePrompt).toBe("Say: {{headline}}"));
    fireEvent.click(screen.getByText("Reset to the default prompt"));
    await waitFor(() => expect(stored.sentencePrompt).toBe(DEFAULT_STORED_CONFIG.sentencePrompt));
    fireEvent.change(select, { target: { value: "claude" } });
    await waitFor(() => expect(screen.queryByLabelText("Custom command")).toBeNull());
  });

  it("opens a waiting thread and a past sentence at the message they were about, and the rest as they are", async () => {
    const calls = { list: 0 };
    const recent = (overrides: Partial<RecentHistoryItem>): RecentHistoryItem => ({
      threadId: "t2",
      threadTitle: "Docs",
      projectName: "Guide",
      threadExists: true,
      eventId: "t2:idle:1",
      reason: "finished",
      createdAt: new Date(Date.now() - 3_600_000).toISOString(),
      headline: "Finished",
      text: "Docs is written.",
      ...overrides,
    });
    const items = [
      recent({ messageId: "m7", messageSeq: 7 }),
      // Placed by an older Herald, or on a bb before 0.51: no sequence.
      recent({ threadId: "t3", threadTitle: "Notes", eventId: "t3:idle:1", text: "Notes are tidy.", messageId: "m1" }),
    ];
    const backend = { ...rpc(() => [entry({ eventId: "t1:idle:40", messageSeq: 12 })], calls), "history.recent": () => ({ items }) };
    const options = { rpc: backend, sidebarThreads: { status: "ready" as const, threads: [sidebarThread] } };
    renderSlot<object, RpcContract>({ component: HeraldBridge }, {}, options);
    const page = renderSlot<object, RpcContract>({ component: HeraldPanel }, {}, options);
    await screen.findByText("Notes are tidy.");
    await screen.findByLabelText("Open Login fix");

    fireEvent.click(screen.getByLabelText("Open Login fix"));
    fireEvent.click(screen.getByLabelText("Open Docs"));
    fireEvent.click(screen.getByLabelText("Open Notes"));
    expect(page.inspection.navigateCalls).toEqual([
      { method: "toThread", threadId: "t1", options: { messageSeq: 12 } },
      { method: "toThread", threadId: "t2", options: { messageSeq: 7 } },
      { method: "toThread", threadId: "t3" },
    ]);
  });

  it("lists past sentences from every project below the waiting threads, opens one, and re-reads on a nudge", async () => {
    const calls = { list: 0 };
    const recent = (overrides: Partial<RecentHistoryItem>): RecentHistoryItem => ({
      threadId: "t2",
      threadTitle: "Docs",
      projectName: "Guide",
      threadExists: true,
      eventId: "t2:idle:1",
      reason: "finished",
      createdAt: new Date(Date.now() - 3_600_000).toISOString(),
      headline: "Finished",
      text: "Docs is written.",
      ...overrides,
    });
    let items = [
      recent({}),
      recent({ threadId: "gone", threadTitle: null, projectName: null, threadExists: false, eventId: "gone:idle:1", text: "Old work is done." }),
    ];
    const backend = { ...rpc(() => [entry({ eventId: "t1:idle:30" })], calls), "history.recent": () => ({ items }) };
    const options = { rpc: backend, sidebarThreads: { status: "ready" as const, threads: [sidebarThread] } };
    renderSlot<object, RpcContract>({ component: HeraldBridge }, {}, options);
    const page = renderSlot<object, RpcContract>({ component: HeraldPanel }, {}, options);
    await screen.findByText("Docs is written.");
    expect(screen.getByText("Guide")).toBeTruthy();
    expect(screen.getAllByText("1 h ago")).toHaveLength(2);
    // The waiting thread comes first, the history after it.
    const order = screen.getAllByText(/Login fix is done\.|Docs is written\./).map((node) => node.textContent);
    expect(order).toEqual(["Login fix is done.", "Docs is written."]);

    fireEvent.click(screen.getByLabelText("Open Docs"));
    expect(page.inspection.navigateCalls).toContainEqual({ method: "toThread", threadId: "t2" });
    // A thread bb no longer knows is listed, with nothing to open.
    expect(screen.getByText("A thread that no longer exists")).toBeTruthy();
    expect(screen.queryByLabelText("Open A thread that no longer exists")).toBeNull();

    items = [recent({ eventId: "t2:idle:2", createdAt: new Date().toISOString(), text: "Docs has a new page." }), ...items];
    await page.emitRealtime(ENTRIES_CHANNEL, { at: 5 });
    await screen.findByText("Docs has a new page.");
  });

  it("reads the past sentences one at a time, and once more after a burst of nudges", async () => {
    const calls = { list: 0 };
    const pending: Array<() => void> = [];
    let reads = 0;
    const backend = {
      ...rpc(() => [], calls),
      "history.recent": () =>
        new Promise<{ items: RecentHistoryItem[] }>((resolve) => {
          reads += 1;
          pending.push(() => resolve({ items: [] }));
        }),
    };
    const page = renderSlot<object, RpcContract>({ component: HeraldPanel }, {}, { rpc: backend, sidebarThreads: { status: "ready", threads: [] } });
    await waitFor(() => expect(reads).toBe(1));
    for (let at = 0; at < 10; at += 1) await page.emitRealtime(ENTRIES_CHANNEL, { at });
    expect(reads).toBe(1);
    pending.shift()?.();
    await waitFor(() => expect(reads).toBe(2));
    pending.shift()?.();
    await screen.findByText(/Nothing yet: what Herald says about each thread/);
    expect(reads).toBe(2);
  });

  it("says so when there is no past sentence yet", async () => {
    const calls = { list: 0 };
    renderSlot<object, RpcContract>({ component: HeraldPanel }, {}, { rpc: rpc(() => [], calls), sidebarThreads: { status: "ready", threads: [] } });
    await screen.findByText(/Nothing yet: what Herald says about each thread/);
  });

  it("saves how many past sentences the page lists, only a whole number in bounds", async () => {
    const calls = { list: 0 };
    let stored: StoredConfig = { ...DEFAULT_STORED_CONFIG };
    const backend = {
      ...rpc(() => [], calls),
      "config.get": () => stored,
      "config.set": (input: Partial<StoredConfig>) => {
        stored = { ...stored, ...input };
        return stored;
      },
    };
    renderSlot<object, RpcContract>({ component: HeraldSettingsSection }, {}, { rpc: backend });
    const field = (await screen.findByLabelText("Sentences listed")) as HTMLInputElement;
    expect(field.value).toBe("20");
    const save = () => screen.getByText("Save").closest("button") as HTMLButtonElement;
    expect(save().disabled).toBe(true);
    for (const bad of ["0", "51", "2.5", ""]) {
      fireEvent.change(field, { target: { value: bad } });
      expect(save().disabled).toBe(true);
    }
    expect(screen.getByText("A whole number from 1 to 50.")).toBeTruthy();
    fireEvent.change(field, { target: { value: "35" } });
    fireEvent.click(save());
    await waitFor(() => expect(stored.recentHistoryLimit).toBe(35));
  });
});
