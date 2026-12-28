import { mkdir, mkdtemp, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PluginThreadEventPayloads } from "@get-bb/plugin-sdk";
import { createFakePluginHost, makeMessageDispatchHookContext, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import { afterEach, describe, expect, it, vi } from "vitest";

import plugin, { rpcContract } from "./server";
import { prepareHome } from "./server/home";
import { withMateLock } from "./server/mate";
import type { Fleet, WatchSummary } from "./shared/types";

type PendingInteraction = PluginThreadEventPayloads["interaction.pending"]["interaction"];

const tempDirs: string[] = [];
const hosts: { harness: { dispose(): Promise<void> } }[] = [];
afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.harness.dispose()));
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

/** A scratch folder by its real path: macOS's temporary folder sits behind the /var link. */
async function tempDir(): Promise<string> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "firstmate-server-")));
  tempDirs.push(dir);
  return dir;
}

/** `refuse` makes `bb.events.on` throw for those events, as a bb without them might. */
async function load(options: { mateId?: string; refuse?: (event: string) => boolean } = {}) {
  const home = await tempDir();
  const host = createFakePluginHost({ pluginId: "firstmate-crew", settings: { homeDirectory: home } });
  hosts.push(host);
  if (options.mateId !== undefined) await host.bb.storage.kv.set("mateThreadId", options.mateId);
  const refuse = options.refuse;
  if (refuse !== undefined) {
    const on = host.bb.events.on.bind(host.bb.events);
    host.bb.events.on = ((event: string, handler: never) => {
      if (refuse(event)) throw new Error(`Unknown plugin event: ${event}`);
      return on(event as never, handler);
    }) as typeof host.bb.events.on;
  }
  await plugin(host.bb);
  return { home, ...host };
}

/** How many times the server told open boards to read the fleet again. */
function fleetSignals(harness: { experimental_rpcInvalidations: (readonly string[] | null)[] }): number {
  return harness.experimental_rpcInvalidations.filter((tags) => tags?.includes("fleet") === true).length;
}

/** The plugin as a fresh install loads it: every setting at its default, its home folder under `userHome`. */
async function loadFresh(userHome: string) {
  vi.stubEnv("HOME", userHome);
  const host = createFakePluginHost({ pluginId: "firstmate-crew" });
  hosts.push(host);
  await plugin(host.bb);
  return host;
}

/** bb's answers to a first mate's launch: one machine, no project yet, and the spawned thread. */
function stubLaunch(harness: ReturnType<typeof createFakePluginHost>["harness"]): void {
  harness.sdk.stub("system.config", () => ({ primaryHostId: "host_1" }));
  harness.sdk.stub("projects.list", () => []);
  harness.sdk.stub("projects.create", () => ({ id: "proj_home" }));
  harness.sdk.stub("threads.spawn", () => makeThreadResponse({ id: "thr_mate", projectId: "proj_home" }));
}

/** How many times the server told every window to read the guide's state again. */
function introSignals(harness: { experimental_rpcInvalidations: (readonly string[] | null)[] }): number {
  return harness.experimental_rpcInvalidations.filter((tags) => tags?.includes("intro") === true).length;
}

describe("the first-run guide", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("is offered to a fresh install, until dismissed", async () => {
    const { harness } = await loadFresh(await tempDir());
    expect(await harness.callRpc("intro.status", {})).toEqual({ offer: true, homeDirectory: "~/FirstMate" });
    await harness.callRpc("intro.dismiss", {});
    expect(introSignals(harness)).toBe(1);
    expect(await harness.callRpc("intro.status", {})).toMatchObject({ offer: false });
  });

  it("is never offered to an update: bb still keeps the build it replaced", async () => {
    const userHome = await tempDir();
    vi.stubEnv("HOME", userHome);
    const host = createFakePluginHost({ pluginId: "firstmate-crew" });
    hosts.push(host);
    host.harness.sdk.stub("plugins.getSource", () => ({ history: [{ version: "9ab3e77", activatedAt: 2 }, { version: "4f1c2d0", activatedAt: 1 }] }));
    await plugin(host.bb);
    expect(await host.harness.callRpc("intro.status", {})).toMatchObject({ offer: false });
  });

  it("is never offered to an install with a home set or a first mate stored", async () => {
    const configured = await load();
    expect(await configured.harness.callRpc("intro.status", {})).toMatchObject({ offer: false });
    const crewed = await load({ mateId: "thr_mate" });
    expect(await crewed.harness.callRpc("intro.status", {})).toMatchObject({ offer: false });
  });

  it("starts the first mate in the chosen home with the first-session prompt, and is done", async () => {
    const userHome = await tempDir();
    const { harness } = await loadFresh(userHome);
    stubLaunch(harness);
    const home = join(userHome, "Ship");
    expect(await harness.callRpc("intro.start", { homeDirectory: home, providerId: "claude-code", model: "opus" })).toEqual({ threadId: "thr_mate" });
    // The launch went to the home the guide checked.
    const created = harness.sdk.calls.find((call) => call.path === "projects.create");
    expect(JSON.stringify(created)).toContain(JSON.stringify(home));
    const spawn = harness.sdk.calls.find((call) => call.path === "threads.spawn");
    expect(JSON.stringify(spawn)).toContain("This is my first time with FirstMate");
    expect(await harness.callRpc("intro.status", {})).toMatchObject({ offer: false });
    expect(introSignals(harness)).toBe(1);
  });

  it("is done once a first mate is launched from settings", async () => {
    const { harness } = await loadFresh(await tempDir());
    stubLaunch(harness);
    await harness.callRpc("mate.launch", { providerId: "claude-code", model: "opus" });
    expect(await harness.callRpc("intro.status", {})).toMatchObject({ offer: false });
    expect(introSignals(harness)).toBe(1);
  });
});

describe("server wiring", () => {
  it("registers every method of the contract, the CLI, the watch service and autocompact", async () => {
    const { harness } = await load();
    expect([...harness.registrations.rpcMethods].sort()).toEqual(Object.keys(rpcContract).sort());
    expect(harness.registrations.rpcMethods).toHaveLength(30);
    expect(harness.registrations.cli?.name).toBe("firstmate-crew");
    expect(harness.registrations.services.map((service) => service.name)).toEqual(["watches", "autocompact"]);
  });

  it("loads a fleet with no first mate without asking bb anything", async () => {
    const { home, harness } = await load();
    const fleet = (await harness.callRpc("fleet.load", {})) as Fleet;
    expect(fleet).toMatchObject({ home, homeReady: false, mate: null, mateMissing: false, cards: [], watches: [] });
    expect(harness.sdk.calls).toEqual([]);
  });

  it("passes a handler's refusal through as its own sentence", async () => {
    const { harness } = await load();
    await expect(harness.callRpc("mate.ask", { text: "hello" })).rejects.toThrow("No first mate aboard. Launch one in FirstMate settings.");
  });

  it("puts the offer of questions away for what the captain types to the first mate, and nothing else", async () => {
    const { bb, harness } = await load({ mateId: "thr_mate" });
    const offer = { threadId: "thr_mate", count: 3, at: 100 };
    harness.sdk.stub("threads.events.list", () => [{ type: "turn/completed", createdAt: 200, data: {} }]);
    const dispatch = async (threadId: string, overrides: Parameters<typeof makeMessageDispatchHookContext>[0]) => {
      await bb.storage.kv.set("questionOffer", offer);
      await harness.registrations.hooks["message.dispatch"]!(makeMessageDispatchHookContext({ initiator: "user", originPluginId: null, ...overrides, thread: makeThreadResponse({ id: threadId }) }));
      await new Promise((resolve) => setTimeout(resolve, 20));
      return harness.callRpc("questions.offer", { threadId: "thr_mate" });
    };
    const shown = { id: 100, count: 3 };
    expect(await dispatch("thr_mate", {})).toBeNull();
    expect(await dispatch("thr_other", {})).toEqual(shown);
    // A crewmate's report, and FirstMate's own: a watch's output or a relayed message.
    expect(await dispatch("thr_mate", { initiator: "system" })).toEqual(shown);
    expect(await dispatch("thr_mate", { originPluginId: "firstmate-crew" })).toEqual(shown);
  });

  it("has every banner read the offer again when the first mate goes, and a Yes from an old one sends nothing", async () => {
    const { bb, harness } = await load({ mateId: "thr_mate" });
    harness.sdk.stub("threads.events.list", () => [{ type: "turn/completed", createdAt: 200, data: { status: "completed" } }]);
    await bb.storage.kv.set("questionOffer", { threadId: "thr_mate", count: 3, at: 100, askedAt: null });
    expect(await harness.callRpc("questions.offer", { threadId: "thr_mate" })).toEqual({ id: 100, count: 3 });
    const before = harness.experimental_rpcInvalidations.filter((tags) => tags?.includes("offer")).length;
    await harness.callRpc("mate.release", { threadId: "thr_mate" });
    expect(harness.experimental_rpcInvalidations.filter((tags) => tags?.includes("offer")).length).toBeGreaterThan(before);
    await expect(harness.callRpc("questions.answer", { id: 100, yes: true })).rejects.toThrow("no longer open");
    expect(harness.sdk.calls.filter((call) => call.path === "threads.send")).toEqual([]);
  });

  it("brings the buttons back for what the captain writes while the crew's message delays a catchup --ask, once per message", async () => {
    const { bb, harness } = await load({ mateId: "thr_mate" });
    harness.sdk.stub("threads.events.list", () => [{ type: "turn/completed", createdAt: 200, data: { status: "completed" } }]);
    await bb.storage.kv.set("questionOffer", { threadId: "thr_mate", count: 3, at: 100, askedAt: 50 });
    const dispatch = async (queuedMessages: unknown[]) => {
      const context = makeMessageDispatchHookContext({ initiator: "user", originPluginId: null, thread: makeThreadResponse({ id: "thr_mate" }) });
      await harness.registrations.hooks["message.dispatch"]!({ ...context, queuedMessages: queuedMessages as typeof context.queuedMessages });
      await new Promise((resolve) => setTimeout(resolve, 20));
      return harness.callRpc("questions.offer", { threadId: "thr_mate" });
    };
    expect(await dispatch([])).toEqual({ id: 100, count: 3 });
    // The same message again, when its turn in the queue comes.
    expect(await dispatch([{ id: "qmsg_1", initiator: "user", originPluginId: null }])).toEqual({ id: 100, count: 3 });
    expect(await dispatch([])).toBeNull();
  });

  it("sends the Yes of a catchup --ask when the first mate comes to rest, and not when a crewmate does", async () => {
    const { bb, harness } = await load({ mateId: "thr_mate" });
    const mate = makeThreadResponse({ id: "thr_mate", status: "idle" });
    harness.sdk.stub("threads.events.list", () => [{ type: "turn/completed", createdAt: 200, data: { status: "completed" } }]);
    harness.sdk.stub("threads.get", () => mate);
    harness.sdk.stub("threads.queuedMessages.list", () => []);
    harness.sdk.stub("threads.send", () => ({ ok: true, delivery: "sent" }));
    const sends = () => harness.sdk.calls.filter((call) => call.path === "threads.send");
    await bb.storage.kv.set("questionOffer", { threadId: "thr_mate", count: 3, at: 100, askedAt: 50 });
    await harness.emitThreadEvent("thread.idle", { thread: makeThreadResponse({ id: "thr_child", parentThreadId: "thr_mate" }), lastAssistantText: null });
    expect(sends()).toHaveLength(0);
    const { errors } = await harness.emitThreadEvent("thread.idle", { thread: mate, lastAssistantText: "Here is what's new." });
    expect(errors).toEqual([]);
    expect(sends()).toHaveLength(1);
    expect(JSON.stringify(sends()[0])).toContain("Yes, ask me.");
  });

  it("publishes the fleet only for the first mate and its children", async () => {
    const { harness } = await load({ mateId: "thr_mate" });
    await harness.emitThreadEvent("thread.created", { thread: makeThreadResponse({ id: "thr_other" }) });
    await harness.emitThreadEvent("thread.active", { thread: makeThreadResponse({ id: "thr_other", parentThreadId: "thr_else" }) });
    expect(fleetSignals(harness)).toBe(0);

    await harness.emitThreadEvent("thread.created", { thread: makeThreadResponse({ id: "thr_child", parentThreadId: "thr_mate" }) });
    await harness.emitThreadEvent("thread.failed", { thread: makeThreadResponse({ id: "thr_child", parentThreadId: "thr_mate" }), error: null });
    const { errors } = await harness.emitThreadEvent("thread.idle", { thread: makeThreadResponse({ id: "thr_mate" }), lastAssistantText: null });
    expect(errors).toEqual([]);
    expect(fleetSignals(harness)).toBe(3);
  });

  it("publishes the fleet when a crewmate starts waiting on an interaction or is archived", async () => {
    const { harness } = await load({ mateId: "thr_mate" });
    const child = makeThreadResponse({ id: "thr_child", parentThreadId: "thr_mate" });
    const other = makeThreadResponse({ id: "thr_other", parentThreadId: "thr_else" });
    const interaction = { id: "int_1", threadId: "thr_child", status: "pending" } as unknown as PendingInteraction;
    await harness.emitThreadEvent("interaction.pending", { thread: other, interaction });
    await harness.emitThreadEvent("thread.archived", { thread: other });
    expect(fleetSignals(harness)).toBe(0);

    const pending = await harness.emitThreadEvent("interaction.pending", { thread: child, interaction });
    const archived = await harness.emitThreadEvent("thread.archived", { thread: child });
    expect([...pending.errors, ...archived.errors]).toEqual([]);
    expect(fleetSignals(harness)).toBe(2);
  });

  it("publishes the fleet once when a crewmate is deleted, and never for a completed turn's settled outcome", async () => {
    const { harness } = await load({ mateId: "thr_mate" });
    const other = makeThreadResponse({ id: "thr_other", parentThreadId: "thr_else" });
    await harness.emitThreadEvent("thread.deleted", { thread: other });
    expect(fleetSignals(harness)).toBe(0);

    const child = makeThreadResponse({ id: "thr_child", parentThreadId: "thr_mate" });
    const deleted = await harness.emitThreadEvent("thread.deleted", { thread: child });
    expect(deleted.errors).toEqual([]);
    expect(fleetSignals(harness)).toBe(1);

    // `thread.idle` publishes; the `completed` outcome bb sends beside it must not publish again.
    await harness.emitThreadEvent("experimental_thread.settled", { outcome: "completed", thread: child, lastAssistantText: null });
    expect(fleetSignals(harness)).toBe(1);
  });

  it("falls back to the thread events when bb refuses experimental_thread.settled", async () => {
    const { harness } = await load({
      mateId: "thr_mate",
      refuse: (name) => name === "experimental_thread.settled",
    });
    const child = makeThreadResponse({ id: "thr_child", parentThreadId: "thr_mate" });
    await harness.emitThreadEvent("thread.deleted", { thread: child });
    expect(fleetSignals(harness)).toBe(1);
  });

  it("publishes the fleet when a thread moves under the first mate or off it", async () => {
    const { harness } = await load({ mateId: "thr_mate" });
    const moved = (parentThreadId: string | null, previousParentThreadId: string | null) =>
      harness.emitThreadEvent("experimental_thread.parentChanged", {
        thread: makeThreadResponse({ id: "thr_moved", parentThreadId }),
        previousParentThreadId,
      });
    await moved("thr_else", null);
    await moved(null, "thr_else");
    expect(fleetSignals(harness)).toBe(0);

    const onto = await moved("thr_mate", "thr_else");
    const off = await moved(null, "thr_mate");
    expect([...onto.errors, ...off.errors]).toEqual([]);
    expect(fleetSignals(harness)).toBe(2);
  });

  it("refreshes a watched board every refreshSeconds, and stops when the last one leaves", async () => {
    vi.useFakeTimers();
    try {
      const { harness } = await load();
      await harness.setSettings({ refreshSeconds: 5 });
      const before = fleetSignals(harness);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(fleetSignals(harness)).toBe(before);

      const unwatch = harness.experimental_watchRpc("fleet.load", { input: {} });
      await vi.advanceTimersByTimeAsync(4_999);
      expect(fleetSignals(harness)).toBe(before);
      await vi.advanceTimersByTimeAsync(1);
      expect(fleetSignals(harness)).toBe(before + 1);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(fleetSignals(harness)).toBe(before + 3);

      unwatch();
      await vi.advanceTimersByTimeAsync(20_000);
      expect(fleetSignals(harness)).toBe(before + 3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("refreshes a crewmate's header row while only it is watched, once a period beside a board", async () => {
    vi.useFakeTimers();
    try {
      const { harness } = await load();
      await harness.setSettings({ refreshSeconds: 5 });
      const before = fleetSignals(harness);

      const unwatchHeader = harness.experimental_watchRpc("crew.header", { input: { threadId: "thr_crew" } });
      await vi.advanceTimersByTimeAsync(5_000);
      expect(fleetSignals(harness)).toBe(before + 1);

      const unwatchBoard = harness.experimental_watchRpc("fleet.load", { input: {} });
      const otherHeader = harness.experimental_watchRpc("crew.header", { input: { threadId: "thr_other" } });
      await vi.advanceTimersByTimeAsync(10_000);
      expect(fleetSignals(harness)).toBe(before + 3);

      unwatchHeader();
      unwatchBoard();
      await vi.advanceTimersByTimeAsync(5_000);
      expect(fleetSignals(harness)).toBe(before + 4);

      otherHeader();
      await vi.advanceTimersByTimeAsync(20_000);
      expect(fleetSignals(harness)).toBe(before + 4);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not read the FirstMate tab's count again on the open boards' timer", async () => {
    vi.useFakeTimers();
    try {
      const { harness } = await load({ mateId: "thr_mate" });
      await harness.setSettings({ refreshSeconds: 5 });
      const before = harness.experimental_rpcInvalidations.length;
      const unwatch = harness.experimental_watchRpc("fleet.load", { input: {} });
      await vi.advanceTimersByTimeAsync(10_000);
      unwatch();
      expect(harness.experimental_rpcInvalidations.slice(before)).toEqual([["fleet"], ["fleet"]]);
      await harness.emitThreadEvent("thread.active", { thread: makeThreadResponse({ id: "thr_mate" }) });
      expect(harness.experimental_rpcInvalidations.at(-1)).toEqual(["fleet", "waiting"]);
    } finally {
      vi.useRealTimers();
    }
  });

  describe("following the FirstMate tab's count", () => {
    type ThreadChange = { id?: string; changes: string[] };

    /** The plugin with a first mate, a crewmate and a stranger, and bb's realtime feed in the test's hands. */
    async function followed() {
      const loaded = await load({ mateId: "thr_mate" });
      await mkdir(join(loaded.home, "data"));
      const listeners = new Set<(event: ThreadChange) => void>();
      loaded.harness.sdk.stub("subscribe", ({ callback }: { callback: (event: ThreadChange) => void }) => {
        listeners.add(callback);
        return () => listeners.delete(callback);
      });
      const threads = [
        makeThreadResponse({ id: "thr_mate", environmentId: null }),
        makeThreadResponse({ id: "thr_crew", parentThreadId: "thr_mate" }),
        makeThreadResponse({ id: "thr_stranger" }),
      ];
      loaded.harness.sdk.stub("threads.get", ({ threadId }: { threadId: string }) => threads.find(({ id }) => id === threadId));
      loaded.harness.sdk.stub("threads.list", () => []);
      const change = (event: ThreadChange) => {
        for (const listener of listeners) listener(event);
      };
      return { ...loaded, listeners, change };
    }
    const settle = () => new Promise((resolve) => setTimeout(resolve, 400));

    it("publishes a hold written to the backlog, whatever saves it, with no thread event", async () => {
      const { home, harness } = await followed();
      const backlog = join(home, "data", "backlog.md");
      const unwatch = harness.experimental_watchRpc("fleet.waiting", { input: { threadId: "thr_mate" } });
      expect(await harness.callRpc("fleet.waiting", { threadId: "thr_mate" })).toBe(0);
      await settle();
      const before = fleetSignals(harness);

      await writeFile(join(home, "data", "learnings.md"), "Something else.\n");
      await settle();
      expect(fleetSignals(harness)).toBe(before);

      await writeFile(backlog, "## Queued\n- [ ] pick-db - Choose (kind: captain) (hold: Postgres or SQLite?)\n");
      await vi.waitFor(() => expect(fleetSignals(harness)).toBe(before + 1));
      expect(await harness.callRpc("fleet.waiting", { threadId: "thr_mate" })).toBe(1);

      await writeFile(`${backlog}.tmp`, "## Queued\n");
      await rename(`${backlog}.tmp`, backlog);
      await vi.waitFor(() => expect(fleetSignals(harness)).toBe(before + 2));
      expect(await harness.callRpc("fleet.waiting", { threadId: "thr_mate" })).toBe(0);

      // The last tab closed: nothing is followed any more.
      unwatch();
      await writeFile(backlog, "## Queued\n- [ ] later - Later (hold: now?)\n");
      await settle();
      expect(fleetSignals(harness)).toBe(before + 2);
    });

    it("publishes when a crewmate's prompt is answered, and for no other thread or change", async () => {
      const { harness, listeners, change } = await followed();
      expect(listeners.size).toBe(0);
      const unwatch = harness.experimental_watchRpc("fleet.waiting", { input: { threadId: "thr_mate" } });
      const unwatchOther = harness.experimental_watchRpc("fleet.waiting", { input: { threadId: "thr_crew" } });
      await vi.waitFor(() => expect(listeners.size).toBe(1));
      const before = fleetSignals(harness);

      change({ id: "thr_stranger", changes: ["interactions-changed"] });
      change({ id: "thr_crew", changes: ["events-appended"] });
      change({ id: "thr_crew", changes: ["interactions-changed"] });
      await vi.waitFor(() => expect(fleetSignals(harness)).toBe(before + 1));
      await settle();
      expect(fleetSignals(harness)).toBe(before + 1);

      unwatch();
      await settle();
      expect(listeners.size).toBe(1);
      unwatchOther();
      await vi.waitFor(() => expect(listeners.size).toBe(0));
    });
  });

  it("publishes nothing while no first mate is stored", async () => {
    const { harness } = await load();
    await harness.emitThreadEvent("thread.idle", { thread: makeThreadResponse({ id: "thr_any" }), lastAssistantText: "done: x" });
    expect(fleetSignals(harness)).toBe(0);
  });

  it("keeps a crewmate's closing text from thread.idle, so the board does not fetch it again", async () => {
    const { harness } = await load({ mateId: "thr_mate" });
    const mate = makeThreadResponse({ id: "thr_mate", status: "idle" });
    const child = makeThreadResponse({ id: "thr_child", parentThreadId: "thr_mate", status: "idle", updatedAt: 5_000 });
    harness.sdk.stub("threads.get", () => mate);
    harness.sdk.stub("threads.list", () => [child]);
    harness.sdk.stub("threads.getPluginMetadata", () => ({}));
    harness.sdk.stub("threads.interactions.list", () => []);
    harness.sdk.stub("threads.output", () => ({ output: "working: should not be read" }));

    await harness.emitThreadEvent("thread.idle", { thread: child, lastAssistantText: "done: shipped the fix" });
    const fleet = (await harness.callRpc("fleet.load", {})) as Fleet;

    expect(fleet.cards.map((card) => card.report)).toEqual([{ state: "done", text: "shipped the fix" }]);
    expect(harness.sdk.callsTo("threads.output")).toEqual([]);
  });

  it("keeps a blocked crewmate's status line and column through a turn that said nothing, such as autocompact's", async () => {
    // bb 0.49: thread.idle's lastAssistantText and threads.output are the latest turn's reply only, so a
    // compaction-only turn ends with none.
    const { harness } = await load({ mateId: "thr_mate" });
    const mate = makeThreadResponse({ id: "thr_mate", status: "idle" });
    let child = makeThreadResponse({ id: "thr_child", parentThreadId: "thr_mate", status: "idle", updatedAt: 5_000 });
    harness.sdk.stub("threads.get", () => mate);
    harness.sdk.stub("threads.list", () => [child]);
    harness.sdk.stub("threads.getPluginMetadata", () => ({}));
    harness.sdk.stub("threads.interactions.list", () => []);
    harness.sdk.stub("threads.output", () => ({ output: null }));
    harness.sdk.stub("threads.events.list", () => []);

    await harness.emitThreadEvent("thread.idle", { thread: child, lastAssistantText: "Stuck on credentials.\nblocked: need a deploy key" });
    child = makeThreadResponse({ id: "thr_child", parentThreadId: "thr_mate", status: "idle", updatedAt: 6_000 });
    const { errors } = await harness.emitThreadEvent("thread.idle", { thread: child, lastAssistantText: null });
    expect(errors).toEqual([]);
    const fleet = (await harness.callRpc("fleet.load", {})) as Fleet;

    expect(fleet.cards.map((card) => [card.report, card.column])).toEqual([[{ state: "blocked", text: "need a deploy key" }, "blocked"]]);
  });

  it("after a restart, reads a crewmate's status line from its log when its latest turn said nothing", async () => {
    const { harness } = await load({ mateId: "thr_mate" });
    const mate = makeThreadResponse({ id: "thr_mate", status: "idle" });
    const child = makeThreadResponse({ id: "thr_child", parentThreadId: "thr_mate", status: "idle", updatedAt: 6_000 });
    harness.sdk.stub("threads.get", () => mate);
    harness.sdk.stub("threads.list", () => [child]);
    harness.sdk.stub("threads.getPluginMetadata", () => ({}));
    harness.sdk.stub("threads.interactions.list", () => []);
    harness.sdk.stub("threads.output", () => ({ output: null }));
    harness.sdk.stub("threads.events.list", () => [
      { seq: 9, createdAt: 6_000, type: "item/completed", data: { item: { type: "agentMessage", id: "m2", text: "paused: until the release" } } },
    ]);

    const fleet = (await harness.callRpc("fleet.load", {})) as Fleet;
    expect(fleet.cards.map((card) => [card.report, card.column])).toEqual([[{ state: "paused", text: "until the release" }, "parked"]]);
  });

  describe("no notification for the first mate's shipshape", () => {
    async function idleMate(settings: { mateQuietShipshape: boolean }) {
      const loaded = await load({ mateId: "thr_mate" });
      await loaded.harness.setSettings(settings);
      const { sdk } = loaded.harness;
      // The previous turn ended at 1,000 and was read at 1,500; the no-op turn ended at 5,000.
      sdk.stub("threads.get", () => makeThreadResponse({ id: "thr_mate", status: "idle", lastReadAt: 1_500, latestAttentionAt: 5_000 }));
      sdk.stub("threads.interactions.list", () => []);
      sdk.stub("threads.output", () => ({ output: "Captain, shipshape." }));
      sdk.stub("threads.events.list", () => [
        { seq: 4, createdAt: 5_000, type: "turn/completed" },
        { seq: 3, createdAt: 4_000, type: "turn/started" },
        { seq: 2, createdAt: 1_000, type: "turn/completed" },
      ]);
      sdk.stub("threads.markRead", () => makeThreadResponse({ id: "thr_mate" }));
      return loaded;
    }

    it("marks the first mate's shipshape turn read when the setting is on", async () => {
      const { harness } = await idleMate({ mateQuietShipshape: true });
      const { errors } = await harness.emitThreadEvent("thread.idle", {
        thread: makeThreadResponse({ id: "thr_mate" }),
        lastAssistantText: "Captain, shipshape.",
      });
      expect(errors).toEqual([]);
      expect(harness.sdk.callsTo("threads.markRead")).toEqual([[{ threadId: "thr_mate" }]]);
    });

    it("marks nothing while the setting is off, nor for a crewmate's turn", async () => {
      const { harness } = await idleMate({ mateQuietShipshape: false });
      await harness.emitThreadEvent("thread.idle", { thread: makeThreadResponse({ id: "thr_mate" }), lastAssistantText: "Captain, shipshape." });
      await harness.setSettings({ mateQuietShipshape: true });
      await harness.emitThreadEvent("thread.idle", {
        thread: makeThreadResponse({ id: "thr_crew", parentThreadId: "thr_mate" }),
        lastAssistantText: "Captain, shipshape.",
      });
      expect(harness.sdk.callsTo("threads.markRead")).toEqual([]);
    });
  });

  it("checks nothing on load, and stops autocompact at once on abort", async () => {
    const { harness } = await load({ mateId: "thr_mate" });
    await harness.setSettings({ mateAutoCompact: true, crewAutoCompact: true });
    const service = harness.runService("autocompact");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(harness.sdk.calls).toEqual([]);

    service.controller.abort();
    await service.done;
  });

  describe("autocompact's service", () => {
    /** A first mate idle for ages with a large context; `events` is how bb answers its event reads. */
    async function idleMate(events: () => Promise<unknown[]>) {
      const loaded = await load({ mateId: "thr_mate" });
      await loaded.harness.setSettings({ mateAutoCompact: true });
      const { sdk } = loaded.harness;
      sdk.stub("threads.get", () => makeThreadResponse({ id: "thr_mate", status: "idle" }));
      sdk.stub("threads.list", () => []);
      sdk.stub("threads.events.list", events);
      sdk.stub("threads.context", () => ({ usage: { usedTokens: 900_000, estimated: false, modelContextWindow: 1_000_000 } }));
      sdk.stub("threads.interactions.list", () => []);
      sdk.stub("threads.compact", () => ({ ok: true }));
      return loaded;
    }

    it("compacts an idle first mate a minute after loading", async () => {
      vi.useFakeTimers();
      try {
        const { harness } = await idleMate(async () => [{ seq: 7, createdAt: 0, type: "turn/completed" }]);
        const service = harness.runService("autocompact");
        await vi.advanceTimersByTimeAsync(60_000);
        expect(harness.sdk.callsTo("threads.compact")).toEqual([[{ threadId: "thr_mate" }]]);
        service.controller.abort();
        await service.done;
      } finally {
        vi.useRealTimers();
      }
    });

    it("stops at once while another operation holds the mate lock", async () => {
      vi.useFakeTimers();
      let unlock!: () => void;
      const held = withMateLock(() => new Promise<void>((resolve) => (unlock = resolve)));
      try {
        const { harness } = await idleMate(async () => [{ seq: 7, createdAt: 0, type: "turn/completed" }]);
        const service = harness.runService("autocompact");
        await vi.advanceTimersByTimeAsync(60_000);
        expect(harness.sdk.callsTo("threads.context")).toHaveLength(1);

        service.controller.abort();
        let settled = false;
        void service.done.then(() => (settled = true));
        await vi.advanceTimersByTimeAsync(10);
        expect(settled).toBe(true);

        unlock();
        await held;
        await withMateLock(async () => undefined);
        expect(harness.sdk.callsTo("threads.compact")).toEqual([]);
      } finally {
        unlock();
        vi.useRealTimers();
      }
    });

    it("sends nothing once stopped while a check's read is in flight", async () => {
      vi.useFakeTimers();
      try {
        let release!: () => void;
        const held = new Promise<void>((resolve) => (release = resolve));
        const { harness } = await idleMate(async () => {
          await held;
          return [{ seq: 7, createdAt: 0, type: "turn/completed" }];
        });
        const service = harness.runService("autocompact");
        await vi.advanceTimersByTimeAsync(60_000);
        expect(harness.sdk.callsTo("threads.events.list")).toHaveLength(1);

        service.controller.abort();
        release();
        await vi.advanceTimersByTimeAsync(10);
        await service.done;
        expect(harness.sdk.callsTo("threads.compact")).toEqual([]);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it("runs the watches for a prepared home, toggles them in the store, and stops on abort", async () => {
    const { home, bb, harness } = await load();
    await prepareHome(home, { crewProvider: "", crewReasoning: "" });
    const service = harness.runService("watches");
    // Let the service's start reach the runner.
    await new Promise((resolve) => setTimeout(resolve, 20));

    const summaries = (await harness.callRpc("watch.toggle", { name: "pr-watch", enabled: false })) as WatchSummary[];
    expect(summaries.find((watch) => watch.name === "pr-watch")?.enabled).toBe(false);
    expect(await bb.storage.kv.get("disabledWatches")).toEqual(["pr-watch"]);

    const again = (await harness.callRpc("watch.toggle", { name: "pr-watch", enabled: true })) as WatchSummary[];
    expect(again.find((watch) => watch.name === "pr-watch")?.enabled).toBe(true);
    expect(await bb.storage.kv.get("disabledWatches")).toEqual([]);

    service.controller.abort();
    await service.done;
    expect(await harness.callRpc("watch.toggle", { name: "pr-watch", enabled: true })).toEqual([]);
  });

  it("refreshes open boards when the hold label changes, and draws the new one", async () => {
    const { harness } = await load();
    const before = fleetSignals(harness);
    await harness.setSettings({ holdLabel: " Needs you " });
    expect(fleetSignals(harness)).toBe(before + 1);
    expect(((await harness.callRpc("fleet.load", {})) as { holdLabel: string }).holdLabel).toBe("Needs you");
    await harness.setSettings({ refreshSeconds: 5 });
    expect(fleetSignals(harness)).toBe(before + 1);
  });

  it("rebuilds the runner for a new home directory", async () => {
    const { home, harness } = await load();
    await prepareHome(home, { crewProvider: "", crewReasoning: "" });
    const service = harness.runService("watches");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(((await harness.callRpc("watch.toggle", { name: "pr-watch", enabled: true })) as WatchSummary[]).length).toBeGreaterThan(0);

    await harness.setSettings({ homeDirectory: await tempDir() });

    expect(await harness.callRpc("watch.toggle", { name: "pr-watch", enabled: true })).toEqual([]);
    expect(fleetSignals(harness)).toBe(1);
    service.controller.abort();
    await service.done;
  });
});