import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { CREW_METADATA, type ThreadStatus } from "../shared/types";
import { readOpening } from "./home";
import { firstmateCli } from "./cli";
import { RELAY_PREFIX } from "./relay";
import { createHandover, HANDOVER_REFUSAL } from "./handover";
import { askMate, MATE_TITLE, type MateDeps } from "./mate";
import type { AgentPick, PanelTab } from "./ports";
import { mateAgent, restartMate, type RestartOptions } from "./restart";
import { defaultSettings, type FirstmateSettings } from "./settings";
import type { Store, Succession } from "./store";
import { TEMPLATES, message } from "./templates";
import { fakeLog, fakeProjects, fakeThreads, memoryStore, type FakeThreads } from "./testing/fakes";

const tempDirs: string[] = [];
afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

const OPUS: AgentPick = { providerId: "claude-code", model: "claude-opus-5-5", reasoningLevel: "high" };
const CODEX: AgentPick = { providerId: "codex", model: "gpt-6", reasoningLevel: "medium" };

/** A first mate aboard in its home, on Opus, with `crew` children. */
async function setup(options: { status?: ThreadStatus; crew?: number } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "firstmate-restart-"));
  tempDirs.push(dir);
  const home = join(dir, "home");
  const threads = fakeThreads();
  const store = memoryStore();
  const log = fakeLog();
  const settings: FirstmateSettings = { ...defaultSettings(), homeDirectory: home };
  const deps: MateDeps = { threads, projects: fakeProjects(), store, settings: async () => settings, log };
  const previous = threads.add({ status: options.status ?? "idle", projectId: "prj_home", environmentId: "env_home", title: MATE_TITLE });
  threads.setWorkspace("env_home", home);
  threads.setAgent(previous.id, OPUS);
  await store.setMateThreadId(previous.id);
  const crew = Array.from({ length: options.crew ?? 0 }, (_, index) =>
    threads.add({ parentThreadId: previous.id, title: `Crewmate ${index + 1}`, status: "active" }),
  );
  return { home, threads, store, log, deps, previous, crew };
}

/** A clock that moves on a millisecond each time it is read, from well after the fake threads' own times. */
function ticking(start = 1_000_000): () => number {
  let time = start;
  return () => time++;
}

async function restart(deps: MateDeps, options: RestartOptions = {}) {
  return restartMate(deps, { now: ticking(), ...options });
}

function spawnedMate(threads: FakeThreads) {
  expect(threads.spawned).toHaveLength(1);
  return threads.spawned[0]!;
}

describe("mateAgent", () => {
  it("reads the first mate's agent", async () => {
    const { deps } = await setup();
    expect(await mateAgent(deps)).toEqual(OPUS);
  });

  it("is null with no first mate aboard", async () => {
    const { deps, store } = await setup();
    await store.setMateThreadId(null);
    expect(await mateAgent(deps)).toBeNull();
  });

  it("says what failed when bb cannot be read", async () => {
    const { deps, threads } = await setup();
    threads.failNext("agent", new Error("HTTP 500"));
    await expect(mateAgent(deps)).rejects.toThrow("The first mate's agent could not be read: HTTP 500");
  });
});

describe("restartMate refuses", () => {
  for (const status of ["active", "starting", "pending", "stopping"] as const) {
    it(`mid-turn (${status}), touching nothing`, async () => {
      const { threads, store, deps, previous } = await setup({ status, crew: 1 });

      await expect(restart(deps)).rejects.toThrow("Restart refused: the first mate is mid-turn.");
      expect(threads.spawned).toEqual([]);
      expect(threads.callsTo("setParent")).toEqual([]);
      expect(await store.mateThreadId()).toBe(previous.id);
    });
  }

  it("with no first mate aboard", async () => {
    const { threads, store, deps } = await setup();
    await store.setMateThreadId(null);

    await expect(restart(deps)).rejects.toThrow("No first mate aboard.");
    expect(threads.spawned).toEqual([]);
  });

  it("when the first mate's agent cannot be read and none was picked, before starting anything", async () => {
    const { threads, deps } = await setup();
    threads.failNext("agent", new Error("HTTP 500"));

    await expect(restart(deps)).rejects.toThrow("The first mate's agent could not be read: HTTP 500");
    expect(threads.spawned).toEqual([]);
  });

  it("when bb knows no agent for the first mate and none was picked, pointing at the other way", async () => {
    const { deps, previous, store } = await setup();
    const unknown = fakeThreads();
    unknown.add({ id: previous.id, status: "idle", projectId: "prj_home" });
    await store.setMateThreadId(previous.id);

    await expect(restart({ ...deps, threads: unknown })).rejects.toThrow(
      "The first mate's agent could not be read. Use Restart with another agent to pick one.",
    );
    expect(unknown.spawned).toEqual([]);
  });
});

describe("restartMate", () => {
  for (const status of ["idle", "error"] as const) {
    it(`starts a new pinned first mate in the same home and project, on the same agent (${status})`, async () => {
      const { home, threads, deps, previous } = await setup({ status });

      const outcome = await restart(deps);

      const spawn = spawnedMate(threads);
      expect(spawn).toMatchObject({
        projectId: "prj_home",
        title: MATE_TITLE,
        environment: { kind: "path", path: home },
        providerId: OPUS.providerId,
        model: OPUS.model,
        reasoningLevel: OPUS.reasoningLevel,
        pinned: true,
      });
      expect(spawn.metadata[CREW_METADATA.role]).toBe(CREW_METADATA.mateRole);
      expect(spawn.prompt).toBe(`${await readOpening(home)}\n\n${await message(TEMPLATES.restartNote)}`);
      expect(spawn.parentThreadId).toBeUndefined();
      expect(outcome.previousThreadId).toBe(previous.id);
      expect(outcome.threadId).not.toBe(previous.id);
      // A fresh session in a new thread: the previous one is not reused.
      expect(threads.callsTo("send").filter((args) => args[0] === previous.id)).toEqual([]);
    });
  }

  it("starts the new first mate on the agent picked for it", async () => {
    const { threads, deps } = await setup();

    await restart(deps, { agent: CODEX });

    expect(spawnedMate(threads)).toMatchObject({ providerId: "codex", model: "gpt-6", reasoningLevel: "medium" });
    expect(threads.callsTo("agent")).toEqual([]);
  });

  it("leaves the reasoning level to bb when the pick has none", async () => {
    const { threads, deps } = await setup();

    await restart(deps, { agent: { providerId: "codex", model: "gpt-6", reasoningLevel: "" } });

    expect(spawnedMate(threads).reasoningLevel).toBeUndefined();
  });

  it("stores the new first mate's id and moves every crewmate to it, hidden ones included", async () => {
    const { threads, store, deps, previous, crew } = await setup({ crew: 2 });
    const helper = threads.add({ parentThreadId: previous.id, title: "Hidden helper" });
    threads.setHidden(helper.id);
    const gone = threads.add({ parentThreadId: previous.id, title: "Done long ago" });
    threads.archiveNow(gone.id);

    const outcome = await restart(deps);

    expect(await store.mateThreadId()).toBe(outcome.threadId);
    for (const child of [...crew, helper]) {
      expect(threads.threads.get(child.id)?.parentThreadId).toBe(outcome.threadId);
      expect(threads.threads.get(child.id)?.archivedAt).toBeNull();
    }
    // An archived crewmate stays with the previous first mate, archived.
    expect(threads.threads.get(gone.id)?.parentThreadId).toBe(previous.id);
    expect(outcome.moved).toBe(3);
    expect(outcome.warnings).toEqual([]);
  });

  it("archives the previous first mate once nothing is left under it, after stopping it", async () => {
    const { threads, deps, previous } = await setup({ crew: 1 });

    await restart(deps);

    expect(threads.threads.get(previous.id)?.archivedAt).not.toBeNull();
    const methods = threads.calls.map((call) => call.method);
    expect(methods.indexOf("stop")).toBeLessThan(methods.indexOf("archive"));
    expect(threads.callsTo("stop")).toEqual([[previous.id]]);
  });

  it("starts the new first mate, then stores it, then moves the crew, and archives the previous one last", async () => {
    const { threads, deps } = await setup({ crew: 1 });
    const order: string[] = [];
    const store = deps.store;
    const recording: Store = {
      ...store,
      async setMateThreadId(id) {
        order.push("store");
        await store.setMateThreadId(id);
      },
    };

    await restart({ ...deps, store: recording });

    const thread = threads.calls.map((call) => call.method);
    const at = (method: string) => thread.indexOf(method as never);
    expect(at("childIds")).toBeLessThan(at("spawn"));
    expect(at("spawn")).toBeLessThan(at("setParent"));
    expect(at("setParent")).toBeLessThan(at("archive"));
    expect(order).toEqual(["store"]);
  });

  it("records the hand-over and announces it, so open windows can follow", async () => {
    const { store, deps, previous } = await setup({ crew: 1 });
    const announced: Succession[] = [];

    const outcome = await restart(deps, { onSuccession: (succession) => announced.push(succession) });

    const succession = await store.succession();
    expect(succession).toEqual({ from: previous.id, to: outcome.threadId, at: expect.any(Number) });
    expect(announced).toEqual([succession]);
  });

  it("prepares the home again, so the charter carries the current settings", async () => {
    const { home, deps } = await setup();

    await restart(deps);

    expect((await stat(join(home, "AGENTS.md"))).isFile()).toBe(true);
  });
});

describe("restartMate when something fails", () => {
  it("a failed start leaves everything as it was", async () => {
    const { threads, store, deps, previous, crew } = await setup({ crew: 1 });
    threads.failSpawn(new Error("HTTP 409: no such model"));

    await expect(restart(deps)).rejects.toThrow("The new first mate could not be started: HTTP 409: no such model");
    expect(await store.mateThreadId()).toBe(previous.id);
    expect(threads.threads.get(crew[0]!.id)?.parentThreadId).toBe(previous.id);
    expect(threads.threads.get(previous.id)?.archivedAt).toBeNull();
    expect(await store.succession()).toBeNull();
  });

  it("a failed store write archives the new thread again and leaves the crew and the previous first mate alone", async () => {
    const { threads, store, deps, previous, crew } = await setup({ crew: 1 });
    const failing: Store = {
      ...store,
      async setMateThreadId() {
        throw new Error("disk full");
      },
    };

    await expect(restart({ ...deps, store: failing })).rejects.toThrow(
      "The new first mate could not be recorded: disk full. Nothing changed; the first mate is the one you had.",
    );
    const started = [...threads.threads.values()].find((thread) => thread.id !== previous.id && thread.title === MATE_TITLE)!;
    expect(started.archivedAt).not.toBeNull();
    expect(await store.mateThreadId()).toBe(previous.id);
    expect(threads.threads.get(crew[0]!.id)?.parentThreadId).toBe(previous.id);
    expect(threads.threads.get(previous.id)?.archivedAt).toBeNull();
  });

  it("a crewmate that could not be moved keeps the previous first mate from being archived, and is named", async () => {
    const { threads, store, deps, previous, crew } = await setup({ crew: 2 });
    const setParent = threads.setParent.bind(threads);
    threads.setParent = async (id, parentId) => {
      if (id === crew[0]!.id) throw new Error("HTTP 500");
      return setParent(id, parentId);
    };

    const outcome = await restart(deps);

    expect(await store.mateThreadId()).toBe(outcome.threadId);
    expect(outcome.moved).toBe(1);
    const stuck = crew.find((child) => threads.threads.get(child.id)?.parentThreadId === previous.id)!;
    expect(threads.threads.get(stuck.id)?.archivedAt).toBeNull();
    expect(threads.threads.get(previous.id)?.archivedAt).toBeNull();
    expect(outcome.warnings[0]).toBe(`1 crewmate could not be moved and still report to the previous first mate: ${stuck.id}.`);
    expect(outcome.warnings[1]).toContain("The previous first mate's thread was kept");
  });

  it("keeps the previous first mate when archiving it would take other threads with it", async () => {
    const { threads, deps, previous } = await setup();
    // Not a child, so not moved, but bb's archive would take it: a thread whose lifecycle the first mate owns.
    const owned = threads.add({ title: "Owned" });
    const original = threads.archiveTakes.bind(threads);
    threads.archiveTakes = async (id) => (id === previous.id ? [owned.id] : original(id));

    const outcome = await restart(deps);

    expect(threads.threads.get(previous.id)?.archivedAt).toBeNull();
    expect(threads.callsTo("archive")).toEqual([]);
    expect(outcome.warnings).toEqual([
      `The previous first mate's thread was kept, because archiving it would also archive 1 thread still under it: ${owned.id}.`,
    ]);
  });

  it("an archive that fails keeps the previous first mate, told to stand down, and is not a failed restart", async () => {
    const { threads, store, deps, previous, crew } = await setup({ crew: 1 });
    threads.failNext("archive", new Error("HTTP 409: busy"));

    const outcome = await restart(deps);

    expect(await store.mateThreadId()).toBe(outcome.threadId);
    expect(threads.threads.get(crew[0]!.id)?.parentThreadId).toBe(outcome.threadId);
    expect(threads.threads.get(previous.id)?.archivedAt).toBeNull();
    const why = "it could not be archived (HTTP 409: busy)";
    expect(outcome.warnings).toEqual([`The previous first mate's thread was kept, because ${why}.`]);
    expect(threads.sent.filter((sent) => sent.id === previous.id)).toEqual([
      { id: previous.id, text: await message(TEMPLATES.restartRetired, { threadId: outcome.threadId, reason: why }), mode: "queue-if-active" },
    ]);
  });

  it("an archive that fails but went through all the same keeps nothing and tells no one", async () => {
    const { threads, deps, previous } = await setup();
    const archive = threads.archive.bind(threads);
    threads.archive = async (id) => {
      await archive(id);
      throw new Error("socket hang up");
    };

    const outcome = await restart(deps);

    expect(threads.threads.get(previous.id)?.archivedAt).not.toBeNull();
    expect(outcome.warnings).toEqual([]);
    expect(threads.sent.filter((sent) => sent.id === previous.id)).toEqual([]);
  });
});

describe("restartMate and the side panel", () => {
  const README: PanelTab = { id: "workspace-file-preview:README.md:env_home", kind: "workspace-file-preview", environmentId: "env_home", path: "README.md" };
  const BOARD: PanelTab = { id: "plugin-panel:firstmate-crew:firstmate", kind: "plugin-panel", pluginId: "firstmate-crew", actionId: "firstmate" };

  it("opens the previous first mate's tabs on the new one", async () => {
    const { threads, deps, previous } = await setup();
    threads.setTabs(previous.id, [BOARD, README], 7);

    const outcome = await restart(deps);

    expect(threads.tabsOf(outcome.threadId).tabs).toEqual([BOARD, README]);
    expect(outcome.warnings).toEqual([]);
  });

  it("writes nothing when the previous first mate had no tabs", async () => {
    const { threads, deps } = await setup();

    await restart(deps);

    expect(threads.callsTo("setPanelTabs")).toEqual([]);
  });

  it("says which tabs stayed with the previous thread", async () => {
    const { threads, deps, previous } = await setup();
    threads.setTabs(previous.id, [README, { id: "terminal:t1", kind: "terminal", terminalId: "t1", target: { kind: "thread", threadId: previous.id } }]);

    const outcome = await restart(deps);

    expect(threads.tabsOf(outcome.threadId).tabs).toEqual([README]);
    expect(outcome.warnings).toEqual(["Left with the previous first mate's thread: a terminal of the previous first mate."]);
  });

  it("a failed copy costs only the tabs", async () => {
    const { threads, store, deps, previous } = await setup({ crew: 1 });
    threads.setTabs(previous.id, [README]);
    threads.failNext("setPanelTabs", new Error("HTTP 409: stale"));

    const outcome = await restart(deps);

    expect(await store.mateThreadId()).toBe(outcome.threadId);
    expect(outcome.moved).toBe(1);
    expect(outcome.warnings).toEqual(["The previous first mate's side-panel tabs could not be opened on the new one."]);
  });
});

describe("restartMate and a crewmate finishing mid-move", () => {
  it("tells the new first mate about a crewmate whose turn ended after the restart began and before its move", async () => {
    const { threads, deps, crew } = await setup({ crew: 3 });
    const [early, during, after] = crew as [(typeof crew)[0], (typeof crew)[0], (typeof crew)[0]];
    // Before the restart began: the previous first mate heard of it, idle as it was.
    threads.runTurn(early.id, 500_000);
    let clock = 1_000_000;
    const now = () => clock++;
    const release = threads.hold("setParent");
    const restarting = restartMate(deps, { now });
    // Wait for the moves to be under way, then end a turn while they are.
    while (threads.callsTo("setParent").length === 0) await new Promise((done) => setTimeout(done, 0));
    threads.runTurn(during.id, clock);
    release();
    const outcome = await restarting;
    // After its move, bb reported it to the new first mate itself.
    threads.runTurn(after.id, clock + 1_000);

    const notes = threads.sent.filter((sent) => sent.id === outcome.threadId);
    expect(notes).toEqual([
      { id: outcome.threadId, text: await message(TEMPLATES.restartMissed, { crew: `- ${during.title} (thread: ${during.id})` }), mode: "auto" },
    ]);
  });

  it("sends no note when no crewmate ended a turn during the restart", async () => {
    const { threads, deps } = await setup({ crew: 2 });

    await restart(deps);

    expect(threads.sent).toEqual([]);
  });
});

/** Waits until the fake has seen a call to `method`. */
async function until(threads: FakeThreads, method: Parameters<FakeThreads["callsTo"]>[0], count = 1): Promise<void> {
  while (threads.callsTo(method).length < count) await new Promise((done) => setTimeout(done, 0));
}

describe("restartMate refuses a first mate that is not at rest", () => {
  it("with a message waiting in its queue, though idle", async () => {
    const { threads, store, deps, previous } = await setup({ crew: 1 });
    threads.setRest(previous.id, { queuedMessages: 1 });

    await expect(restart(deps)).rejects.toThrow("Restart refused: 1 message waits in the first mate's queue.");
    expect(threads.spawned).toEqual([]);
    expect(await store.mateThreadId()).toBe(previous.id);
  });

  it("failed, with a message waiting", async () => {
    const { threads, deps, previous } = await setup({ status: "error" });
    threads.setRest(previous.id, { queuedMessages: 2 });

    await expect(restart(deps)).rejects.toThrow("Restart refused: 2 messages wait in the first mate's queue.");
    expect(threads.spawned).toEqual([]);
  });

  it("with a question waiting on the captain", async () => {
    const { threads, deps, previous } = await setup();
    threads.setRest(previous.id, { pendingInteractions: 1 });

    await expect(restart(deps)).rejects.toThrow("Restart refused: the first mate is waiting on 1 question or approval.");
    expect(threads.spawned).toEqual([]);
  });

  it("with a background agent still running", async () => {
    const { threads, deps, previous } = await setup();
    threads.setRest(previous.id, { backgroundAgents: 1 });

    await expect(restart(deps)).rejects.toThrow("Restart refused: 1 background agent of the first mate is still running.");
    expect(threads.spawned).toEqual([]);
  });

  it("when a turn starts while the restart prepares, before anything is started", async () => {
    const { threads, store, deps, previous } = await setup({ crew: 1 });
    const release = threads.hold("childIds");
    const restarting = restart(deps);
    await until(threads, "childIds");
    threads.setStatus(previous.id, "active");
    release();

    await expect(restarting).rejects.toThrow("Restart refused: the first mate is mid-turn.");
    expect(threads.spawned).toEqual([]);
    expect(await store.mateThreadId()).toBe(previous.id);
  });

  it("when the first mate is no longer the one the captain confirmed for", async () => {
    const { threads, deps } = await setup();

    await expect(restart(deps, { shownThreadId: "thr_other" })).rejects.toThrow("The first mate changed since this was shown");
    expect(threads.spawned).toEqual([]);
  });
});

describe("restartMate and the messages around it", () => {
  it("a message to the first mate sent during a restart waits for it and goes to the new first mate", async () => {
    const { threads, deps, previous } = await setup({ crew: 1 });
    const release = threads.hold("agent");
    const restarting = restart(deps);
    await until(threads, "agent");
    const asking = askMate(deps, "Status?");
    await new Promise((done) => setTimeout(done, 5));
    const sentMeanwhile = [...threads.sent];
    release();
    expect(sentMeanwhile).toEqual([]);

    const outcome = await restarting;
    await asking;
    expect(threads.sent.filter((sent) => sent.text === "Status?")).toEqual([{ id: outcome.threadId, text: "Status?", mode: "auto" }]);
    expect(threads.sent.filter((sent) => sent.id === previous.id && sent.text === "Status?")).toEqual([]);
  });

  it("tells the new first mate about a crewmate that finished while the restart was still preparing", async () => {
    const { threads, deps, crew } = await setup({ crew: 1 });
    let clock = 1_000_000;
    const now = () => clock++;
    const release = threads.hold("agent");
    const restarting = restartMate(deps, { now });
    await until(threads, "agent");
    // Time passes while the agent is read; the crewmate finishes in the middle of it.
    clock += 10;
    threads.runTurn(crew[0]!.id, clock - 5);
    release();
    const outcome = await restarting;

    expect(threads.sent).toEqual([
      { id: outcome.threadId, text: await message(TEMPLATES.restartMissed, { crew: `- ${crew[0]!.title} (thread: ${crew[0]!.id})` }), mode: "auto" },
    ]);
  });
});

describe("restartMate and what bb's archive would take", () => {
  it("keeps the previous first mate when a moved, hidden crewmate's lifecycle is still its own", async () => {
    const { threads, deps, previous } = await setup();
    const worker = threads.add({ parentThreadId: previous.id, title: "Hidden worker", status: "active" });
    threads.setHidden(worker.id);
    threads.setLifecycleOwner(worker.id, previous.id);

    const outcome = await restart(deps);

    expect(threads.threads.get(worker.id)).toMatchObject({ parentThreadId: outcome.threadId, archivedAt: null });
    expect(threads.threads.get(previous.id)?.archivedAt).toBeNull();
    expect(threads.callsTo("archive")).toEqual([]);
    expect(outcome.warnings).toEqual([
      `The previous first mate's thread was kept, because archiving it would also archive 1 thread still under it: ${worker.id}.`,
    ]);
  });

  it("keeps the previous first mate for a hidden fork of it that is at work", async () => {
    const { threads, deps, previous } = await setup();
    const fork = threads.add({ title: "Fork", status: "active" });
    threads.setHidden(fork.id);
    threads.setSource(fork.id, previous.id);

    const outcome = await restart(deps);

    expect(threads.threads.get(fork.id)?.archivedAt).toBeNull();
    expect(threads.threads.get(previous.id)?.archivedAt).toBeNull();
    expect(outcome.warnings[0]).toContain(fork.id);
  });

  it("lets an idle side chat about the previous first mate's conversation go with it", async () => {
    const { threads, deps, previous } = await setup();
    const sideChat = threads.add({ title: "Side chat" });
    threads.setHidden(sideChat.id);
    threads.setSource(sideChat.id, previous.id);
    threads.setLifecycleOwner(sideChat.id, previous.id);

    const outcome = await restart(deps);

    expect(threads.threads.get(previous.id)?.archivedAt).not.toBeNull();
    expect(threads.threads.get(sideChat.id)?.archivedAt).not.toBeNull();
    expect(outcome.warnings).toEqual([]);
  });

  it("checks after the stop, so a child attached while it was stopping keeps the thread", async () => {
    const { threads, deps, previous } = await setup();
    const release = threads.hold("stop");
    const restarting = restart(deps);
    await until(threads, "stop");
    const late = threads.add({ parentThreadId: previous.id, title: "Dispatched during the stop", status: "active" });
    release();
    const outcome = await restarting;

    expect(threads.threads.get(late.id)?.archivedAt).toBeNull();
    expect(threads.threads.get(previous.id)?.archivedAt).toBeNull();
    expect(outcome.warnings[0]).toContain(late.id);
  });

  it("keeps the previous first mate when it cannot be stopped", async () => {
    const { threads, deps, previous } = await setup();
    threads.failNext("stop", new Error("HTTP 409: the stop did not finish"));

    const outcome = await restart(deps);

    expect(threads.threads.get(previous.id)?.archivedAt).toBeNull();
    expect(threads.callsTo("archive")).toEqual([]);
    expect(outcome.warnings[0]).toBe("The previous first mate's thread was kept, because it could not be stopped (HTTP 409: the stop did not finish).");
  });

  it("keeps the previous first mate when it is still at work after the stop", async () => {
    const { threads, deps, previous } = await setup();
    const stop = threads.stop.bind(threads);
    threads.stop = async (id) => {
      await stop(id);
      if (id === previous.id) threads.setStatus(id, "stopping");
    };

    const outcome = await restart(deps);

    expect(threads.threads.get(previous.id)?.archivedAt).toBeNull();
    expect(outcome.warnings[0]).toBe("The previous first mate's thread was kept, because it was still stopping after being stopped.");
  });

  it("tells a kept previous first mate to stand down and pass reports on to the new one", async () => {
    const { threads, deps, previous, crew } = await setup({ crew: 1 });
    const setParent = threads.setParent.bind(threads);
    threads.setParent = async (id, parentId) => {
      if (id === crew[0]!.id) throw new Error("HTTP 500");
      return setParent(id, parentId);
    };

    const outcome = await restart(deps);

    const why = `archiving it would also archive 1 thread still under it: ${crew[0]!.id}`;
    expect(threads.sent.filter((sent) => sent.id === previous.id)).toEqual([
      { id: previous.id, text: await message(TEMPLATES.restartRetired, { threadId: outcome.threadId, reason: why }), mode: "queue-if-active" },
    ]);
  });

  it("tries a failed move once more before leaving a crewmate behind", async () => {
    const { threads, deps, previous, crew } = await setup({ crew: 1 });
    threads.failNext("setParent", new Error("HTTP 500"));

    const outcome = await restart(deps);

    expect(threads.callsTo("setParent")).toEqual([
      [crew[0]!.id, outcome.threadId],
      [crew[0]!.id, outcome.threadId],
    ]);
    expect(outcome.moved).toBe(1);
    expect(threads.threads.get(previous.id)?.archivedAt).not.toBeNull();
  });
});

describe("restartMate when the new first mate cannot be recorded", () => {
  const failing = (store: Store): Store => ({
    ...store,
    async setMateThreadId() {
      throw new Error("disk full");
    },
  });

  it("stops the new thread before archiving it", async () => {
    const { threads, store, deps, previous } = await setup();

    await expect(restart({ ...deps, store: failing(store) })).rejects.toThrow("Nothing changed");
    const started = [...threads.threads.values()].find((thread) => thread.id !== previous.id)!;
    expect(threads.callsTo("stop")).toEqual([[started.id]]);
    expect(threads.callsTo("archive")).toEqual([[started.id]]);
  });

  it("names the new thread when it cannot be archived, and refuses another restart until it is gone", async () => {
    const { threads, store, deps, previous } = await setup();
    threads.failNext("archive", new Error("HTTP 500"));

    const broken = { ...deps, store: failing(store) };
    const error = (await restart(broken).then(
      () => new Error("the restart did not fail"),
      (caught: unknown) => caught,
    )) as Error;
    const started = [...threads.threads.values()].find((thread) => thread.id !== previous.id)!;
    expect(error.message).toContain(`Its thread (${started.id}) could not be archived (archive: HTTP 500), so it may still be running; archive ${started.id} before restarting again.`);
    expect(error.message).not.toContain("Nothing changed");

    await expect(restart(broken)).rejects.toThrow(`An earlier restart started a first mate (${started.id}) it could not record or archive.`);
    expect(threads.spawned).toHaveLength(1);

    threads.archiveNow(started.id);
    const outcome = await restart(broken).catch(() => null);
    expect(outcome).toBeNull();
    expect(threads.spawned).toHaveLength(2);
  });

  it("starts again once the thread an earlier restart left is gone", async () => {
    const { threads, store, deps, previous } = await setup();
    threads.failNext("archive", new Error("HTTP 500"));
    await expect(restart({ ...deps, store: failing(store) })).rejects.toThrow("may still be running");
    const started = [...threads.threads.values()].find((thread) => thread.id !== previous.id)!;
    threads.archiveNow(started.id);

    const outcome = await restart(deps);
    expect(outcome.previousThreadId).toBe(previous.id);
    expect(threads.spawned).toHaveLength(2);
  });
});

describe("restartMate and an archived new thread still at work", () => {
  const failing = (store: Store): Store => ({
    ...store,
    async setMateThreadId() {
      throw new Error("disk full");
    },
  });

  it("refuses another restart while the unrecorded thread is archived but its turn still runs", async () => {
    const { threads, store, deps: base, previous } = await setup();
    // The stop does not finish (bb answers 409 while the turn winds down); the archive goes through.
    threads.failNext("stop", new Error("HTTP 409: thread_stop_unfinished"));
    let failWrites = true;
    const deps = {
      ...base,
      store: {
        ...store,
        async setMateThreadId(id: string | null) {
          if (failWrites) throw new Error("disk full");
          await store.setMateThreadId(id);
        },
      },
    };

    const error = (await restart(deps).then(
      () => new Error("the restart did not fail"),
      (caught: unknown) => caught,
    )) as Error;
    const started = [...threads.threads.values()].find((thread) => thread.id !== previous.id)!;
    expect(started).toMatchObject({ status: "starting" });
    expect(started.archivedAt).not.toBeNull();
    expect(error.message).toContain(`Its thread (${started.id}) was archived but is still starting; wait for it to stop, or stop it, before restarting again.`);
    expect(error.message).not.toContain("Nothing changed");

    await expect(restart(deps)).rejects.toThrow(`An earlier restart's first mate (${started.id}) is archived but still starting.`);
    expect(threads.spawned).toHaveLength(1);

    failWrites = false;
    threads.setStatus(started.id, "idle");
    const outcome = await restart(deps);
    expect(outcome.previousThreadId).toBe(previous.id);
    expect(threads.spawned).toHaveLength(2);
  });

  it("says nothing changed when the new thread ended up archived and at rest though its stop failed", async () => {
    const { threads, store, deps } = await setup();
    const stop = threads.stop.bind(threads);
    threads.stop = async (id) => {
      await stop(id);
      throw new Error("HTTP 504");
    };

    await expect(restart({ ...deps, store: failing(store) })).rejects.toThrow("Nothing changed; the first mate is the one you had.");
    threads.stop = stop;
    await restart(deps);
    expect(threads.spawned).toHaveLength(2);
  });
});

describe("restartMate and threads deep under the previous first mate", () => {
  it("keeps the previous first mate for an idle hidden fork whose own hidden child is at work", async () => {
    const { threads, deps, previous } = await setup();
    const fork = threads.add({ title: "Idle fork" });
    threads.setHidden(fork.id);
    threads.setSource(fork.id, previous.id);
    const worker = threads.add({ title: "Its worker", parentThreadId: fork.id, status: "active" });
    threads.setHidden(worker.id);

    const outcome = await restart(deps);

    expect(threads.threads.get(previous.id)?.archivedAt).toBeNull();
    expect(threads.threads.get(fork.id)?.archivedAt).toBeNull();
    expect(threads.threads.get(worker.id)?.archivedAt).toBeNull();
    expect(outcome.warnings).toEqual([
      `The previous first mate's thread was kept, because archiving it would also archive 1 thread still under it: ${worker.id}.`,
    ]);
  });

  it("follows the links through an archived thread, as bb's archive does", async () => {
    const { threads, deps, previous } = await setup();
    const fork = threads.add({ title: "Archived fork" });
    threads.setHidden(fork.id);
    threads.setSource(fork.id, previous.id);
    threads.archiveNow(fork.id);
    const owned = threads.add({ title: "Owned by the archived fork", status: "active" });
    threads.setLifecycleOwner(owned.id, fork.id);

    const outcome = await restart(deps);

    expect(threads.threads.get(previous.id)?.archivedAt).toBeNull();
    expect(threads.threads.get(owned.id)?.archivedAt).toBeNull();
    expect(outcome.warnings[0]).toContain(owned.id);
  });

  it("still lets a hidden side chat with idle side chats of its own go along", async () => {
    const { threads, deps, previous } = await setup();
    const sideChat = threads.add({ title: "Side chat" });
    threads.setHidden(sideChat.id);
    threads.setSource(sideChat.id, previous.id);
    const nested = threads.add({ title: "Side chat of the side chat" });
    threads.setHidden(nested.id);
    threads.setSource(nested.id, sideChat.id);

    const outcome = await restart(deps);

    for (const thread of [previous, sideChat, nested]) expect(threads.threads.get(thread.id)?.archivedAt).not.toBeNull();
    expect(outcome.warnings).toEqual([]);
  });
});

describe("restartMate checks again just before the archive", () => {
  it("keeps the previous first mate for a child attached while every thread was being scanned", async () => {
    const { threads, deps, previous } = await setup();
    const scan = threads.dependents.bind(threads);
    let late: string | undefined;
    // The scan reads pages one after another: a child attached to a page already read, while later pages are
    // still loading, is not in its answer.
    threads.dependents = async (id) => {
      const found = await scan(id);
      await new Promise((done) => setTimeout(done, 5));
      late = threads.add({ parentThreadId: previous.id, title: "Attached mid-scan", status: "active" }).id;
      return found;
    };

    const outcome = await restart(deps);

    expect(threads.threads.get(late!)?.archivedAt).toBeNull();
    expect(threads.threads.get(previous.id)?.archivedAt).toBeNull();
    expect(outcome.warnings).toEqual([`The previous first mate's thread was kept, because archiving it would also archive 1 thread still under it: ${late}.`]);
  });

  it("keeps the previous first mate when a turn starts in it during the scan", async () => {
    const { threads, deps, previous } = await setup();
    const scan = threads.dependents.bind(threads);
    threads.dependents = async (id) => {
      const found = await scan(id);
      threads.setStatus(previous.id, "active");
      return found;
    };

    const outcome = await restart(deps);

    expect(threads.threads.get(previous.id)?.archivedAt).toBeNull();
    expect(outcome.warnings).toEqual(["The previous first mate's thread was kept, because it was still active after being stopped."]);
  });

  it("reads the previous thread again after the scan, not before it", async () => {
    const { threads, deps, previous } = await setup();

    await restart(deps);

    const reads = threads.calls.filter((call) => call.args[0] === previous.id).map((call) => call.method);
    const scanned = reads.indexOf("dependents");
    expect(reads.indexOf("archive")).toBeGreaterThan(scanned);
    for (const method of ["restState", "queuedSubmissions", "childIds", "archiveTakes"] as const) {
      expect(reads.lastIndexOf(method)).toBeGreaterThan(scanned);
      expect(reads.lastIndexOf(method)).toBeLessThan(reads.indexOf("archive"));
    }
  });
});

describe("restartMate and work that reaches the previous first mate during the hand-over", () => {
  const cases = [
    {
      what: "a message queued by the captain",
      give: (threads: FakeThreads, id: string) => threads.setQueuedSubmissions(id, 1),
      why: "1 message sent to it or retried during the restart waits in its queue",
    },
    {
      what: "a question for the captain",
      give: (threads: FakeThreads, id: string) => threads.setRest(id, { pendingInteractions: 1 }),
      why: "it is waiting on 1 question or approval",
    },
    {
      what: "a background agent",
      give: (threads: FakeThreads, id: string) => threads.setRest(id, { backgroundAgents: 2 }),
      why: "2 background agents of it are still running",
    },
  ];
  for (const { what, give, why } of cases) {
    it(`keeps it, unstopped, for ${what} that came while the tabs were copied`, async () => {
      const { threads, deps, previous } = await setup({ crew: 1 });
      const release = threads.hold("panelTabs");
      const restarting = restart(deps);
      await until(threads, "panelTabs");
      give(threads, previous.id);
      release();
      const outcome = await restarting;

      expect(threads.threads.get(previous.id)?.archivedAt).toBeNull();
      expect(threads.callsTo("stop")).toEqual([]);
      expect(outcome.warnings).toEqual([`The previous first mate's thread was kept, because ${why}.`]);
      expect(threads.sent.filter((sent) => sent.id === previous.id).map((sent) => sent.text)).toEqual([
        await message(TEMPLATES.restartRetired, { threadId: outcome.threadId, reason: why }),
      ]);
    });
  }

  it("still archives it when what waits in its queue is bb's own notice of the crew moving off", async () => {
    const { threads, deps, previous } = await setup({ crew: 1 });
    const release = threads.hold("panelTabs");
    const restarting = restart(deps);
    await until(threads, "panelTabs");
    // bb counts its own notices in the queue; none of them was sent by anyone.
    threads.setRest(previous.id, { queuedMessages: 1 });
    release();
    const outcome = await restarting;

    expect(threads.threads.get(previous.id)?.archivedAt).not.toBeNull();
    expect(outcome.warnings).toEqual([]);
  });

  it("refuses what the captain or an agent sends to the previous thread from the last check until the restart is done", async () => {
    const { threads, deps, previous } = await setup({ crew: 1 });
    const handover = createHandover("firstmate-crew");
    const send = (threadId: string, initiator: "user" | "agent" | "system", originPluginId: string | null = null) =>
      handover.decide({ thread: { id: threadId }, initiator, originPluginId, queuedMessages: [] });
    const release = threads.hold("panelTabs");
    const restarting = restart(deps, { handover });
    await until(threads, "panelTabs");

    const during = [send(previous.id, "user"), send(previous.id, "agent"), send(previous.id, "system"), send(previous.id, "user", "firstmate-crew")];
    const elsewhere = send("thr_elsewhere", "user");
    release();
    await restarting;

    expect(during).toEqual([
      { action: "reject", message: HANDOVER_REFUSAL },
      { action: "reject", message: HANDOVER_REFUSAL },
      { action: "proceed" },
      { action: "proceed" },
    ]);
    expect(elsewhere).toEqual({ action: "proceed" });
    expect(send(previous.id, "user")).toEqual({ action: "proceed" });
  });

  it("refuses nothing once a restart is refused", async () => {
    const { threads, deps, previous } = await setup();
    const handover = createHandover("firstmate-crew");
    const release = threads.hold("childIds");
    const restarting = restart(deps, { handover });
    await until(threads, "childIds");
    threads.setStatus(previous.id, "active");
    release();

    await expect(restarting).rejects.toThrow("Restart refused: the first mate is mid-turn.");
    expect(handover.decide({ thread: { id: previous.id }, initiator: "user", originPluginId: null, queuedMessages: [] })).toEqual({ action: "proceed" });
  });
});

describe("restartMate and reports a kept first mate passes on", () => {
  it("tells a kept first mate to pass reports through FirstMate, which reaches the first mate after another restart", async () => {
    const { threads, deps, previous, crew } = await setup({ crew: 1 });
    const stuck = crew[0]!;
    const setParent = threads.setParent.bind(threads);
    threads.setParent = async (id, parentId) => {
      if (id === stuck.id) throw new Error("HTTP 500");
      return setParent(id, parentId);
    };

    // A → B: the crewmate stays with A, which is kept and told to stand down.
    const first = await restart(deps);
    const note = threads.sent.find((sent) => sent.id === previous.id)!.text;
    expect(note).toContain("bb firstmate-crew tell --message-base64-stdin");
    expect(note).not.toContain("bb thread tell");
    // B → C.
    threads.setStatus(first.threadId, "idle");
    const second = await restart(deps, { agent: OPUS });
    expect(threads.threads.get(first.threadId)?.archivedAt).not.toBeNull();

    // A follows its note for the crewmate's late report.
    const report = `Crewmate @thread:${stuck.id} reported to the previous first mate:\n\nPR is green.`;
    const result = await firstmateCli(deps).run(["tell", "--message-base64", Buffer.from(report, "utf8").toString("base64")], { threadId: previous.id });

    expect(result.exitCode).toBe(0);
    expect(threads.sent.at(-1)).toEqual({
      id: second.threadId,
      text: `${RELAY_PREFIX}, from thread ${previous.id} as the sender claims:\n\n${report}`,
      mode: "auto",
    });
  });
});

describe("restartMate and a replacement that never started", () => {
  it("counts an archived replacement still pending, whose stop had nothing to end, as cleaned up", async () => {
    const { threads, store, deps: base, previous } = await setup();
    let failWrites = true;
    const deps = {
      ...base,
      store: {
        ...store,
        async setMateThreadId(id: string | null) {
          if (failWrites) throw new Error("disk full");
          await store.setMateThreadId(id);
        },
      },
    };
    // A dispatch hook held the first prompt: bb created the thread pending, with nothing provisioned.
    const spawn = threads.spawn.bind(threads);
    threads.spawn = async (args) => {
      const thread = await spawn(args);
      threads.setStatus(thread.id, "pending");
      return { ...thread, status: "pending" };
    };
    // bb leaves an unprovisioned pending thread as it is on a stop, and answers success.
    const stop = threads.stop.bind(threads);
    threads.stop = async (id) => {
      if (threads.threads.get(id)?.status !== "pending") await stop(id);
    };

    await expect(restart(deps)).rejects.toThrow("Nothing changed; the first mate is the one you had.");
    const started = [...threads.threads.values()].find((thread) => thread.id !== previous.id)!;
    expect(started).toMatchObject({ status: "pending" });
    expect(started.archivedAt).not.toBeNull();

    failWrites = false;
    const outcome = await restart(deps);
    expect(outcome.previousThreadId).toBe(previous.id);
    expect(threads.spawned).toHaveLength(2);
  });

  for (const status of ["starting", "active", "stopping"] as const) {
    it(`still refuses a retry while an archived replacement is ${status}`, async () => {
      const { threads, store, deps } = await setup();
      const broken = { ...deps, store: { ...store, setMateThreadId: async () => Promise.reject(new Error("disk full")) } };
      const stop = threads.stop.bind(threads);
      threads.stop = async (id) => {
        await stop(id);
        threads.setStatus(id, status);
      };

      await expect(restart(broken)).rejects.toThrow(`was archived but is still ${status}`);
      threads.stop = stop;
      await expect(restart(broken)).rejects.toThrow(`is archived but still ${status}`);
      expect(threads.spawned).toHaveLength(1);
    });
  }
});

describe("restartMate and a turn already under way in the previous first mate", () => {
  async function turnDuringTabs(start: (threads: FakeThreads, id: string) => void) {
    const env = await setup({ crew: 1 });
    const release = env.threads.hold("panelTabs");
    const restarting = restart(env.deps, { handover: createHandover("firstmate-crew") });
    await until(env.threads, "panelTabs");
    start(env.threads, env.previous.id);
    release();
    return { ...env, outcome: await restarting };
  }

  it("keeps it, unstopped, for a turn an edited message's re-send started, which leaves no request", async () => {
    const { threads, previous, outcome } = await turnDuringTabs((fake, id) => fake.setStatus(id, "active"));

    expect(threads.callsTo("stop")).toEqual([]);
    expect(threads.threads.get(previous.id)?.archivedAt).toBeNull();
    expect(outcome.warnings).toEqual([
      "The previous first mate's thread was kept, because it started a turn during the restart that FirstMate cannot trace to bb's own notices.",
    ]);
  });

  it("keeps it, unstopped, for a turn a Send now started from the captain's queued message", async () => {
    const { threads, previous, outcome } = await turnDuringTabs((fake, id) => {
      fake.requestTurn(id, "user");
      fake.setStatus(id, "active");
    });

    expect(threads.callsTo("stop")).toEqual([]);
    expect(threads.threads.get(previous.id)?.archivedAt).toBeNull();
    expect(outcome.warnings).toEqual(["The previous first mate's thread was kept, because it started a turn on a message sent to it during the restart."]);
  });

  it("keeps it when a notice and the captain's message started the turn together", async () => {
    const { threads, outcome } = await turnDuringTabs((fake, id) => {
      fake.requestTurn(id, "system");
      fake.requestTurn(id, "user");
      fake.setStatus(id, "starting");
    });

    expect(threads.callsTo("stop")).toEqual([]);
    expect(outcome.warnings[0]).toContain("started a turn on a message sent to it");
  });

  it("stops and archives it for a turn bb's own notice of a crewmate started", async () => {
    const { threads, previous, outcome } = await turnDuringTabs((fake, id) => {
      fake.requestTurn(id, "system");
      fake.setStatus(id, "active");
    });

    expect(threads.callsTo("stop")).toEqual([[previous.id]]);
    expect(threads.threads.get(previous.id)?.archivedAt).not.toBeNull();
    expect(outcome.warnings).toEqual([]);
  });

  it("keeps it, unstopped, for a retry of its failed turn under way, which bb records as system", async () => {
    const env = await setup({ crew: 1 });
    env.threads.setStatus(env.previous.id, "error");
    const release = env.threads.hold("panelTabs");
    const restarting = restart(env.deps, { handover: createHandover("firstmate-crew") });
    await until(env.threads, "panelTabs");
    env.threads.requestTurn(env.previous.id, "retry");
    env.threads.setStatus(env.previous.id, "active");
    release();
    const outcome = await restarting;

    expect(env.threads.callsTo("stop")).toEqual([]);
    expect(env.threads.threads.get(env.previous.id)?.archivedAt).toBeNull();
    expect(outcome.warnings).toEqual(["The previous first mate's thread was kept, because it started a retry of its failed turn during the restart."]);
  });

  it("keeps it, unstopped, for a retry of its failed turn waiting in its queue", async () => {
    const env = await setup({ crew: 1 });
    env.threads.setStatus(env.previous.id, "error");
    const release = env.threads.hold("panelTabs");
    const restarting = restart(env.deps, { handover: createHandover("firstmate-crew") });
    await until(env.threads, "panelTabs");
    env.threads.queueRetry(env.previous.id);
    release();
    const outcome = await restarting;

    expect(env.threads.callsTo("stop")).toEqual([]);
    expect(env.threads.threads.get(env.previous.id)?.archivedAt).toBeNull();
    expect(outcome.warnings).toEqual([
      "The previous first mate's thread was kept, because 1 message sent to it or retried during the restart waits in its queue.",
    ]);
  });

  it("does not count a request from before the last turn ended", async () => {
    const { threads, outcome } = await turnDuringTabs((fake, id) => {
      fake.requestTurn(id, "user");
      fake.runTurn(id, 900_000);
      fake.setStatus(id, "active");
    });

    expect(threads.callsTo("stop")).toEqual([]);
    expect(outcome.warnings[0]).toContain("cannot trace to bb's own notices");
  });

  it("keeps it, unstopped, when what started the turn cannot be read", async () => {
    const { threads, previous, outcome } = await turnDuringTabs((fake, id) => {
      fake.setStatus(id, "active");
      fake.failNext("turnRequestsSinceLastTurn", new Error("HTTP 502"));
    });

    expect(threads.callsTo("stop")).toEqual([]);
    expect(threads.threads.get(previous.id)?.archivedAt).toBeNull();
    expect(outcome.warnings).toEqual(["The previous first mate's thread was kept, because FirstMate could not check it for new work."]);
  });

  it("reads no requests when the previous first mate is between turns", async () => {
    const { threads, deps } = await setup();

    await restart(deps);

    expect(threads.callsTo("turnRequestsSinceLastTurn")).toEqual([]);
  });
});

describe("restartMate and hidden helpers that would go along", () => {
  function helper(threads: FakeThreads, sourceId: string, title = "Side chat") {
    const thread = threads.add({ title });
    threads.setHidden(thread.id);
    threads.setSource(thread.id, sourceId);
    return thread;
  }

  const cases = [
    { what: "a queued message", give: (threads: FakeThreads, id: string) => threads.setQueuedSubmissions(id, 1), shows: "1 queued message" },
    { what: "a question", give: (threads: FakeThreads, id: string) => threads.setRest(id, { pendingInteractions: 1 }), shows: "1 question or approval waiting" },
    { what: "a background agent", give: (threads: FakeThreads, id: string) => threads.setRest(id, { backgroundAgents: 1 }), shows: "1 background agent running" },
    { what: "a scheduled retry of its failed turn", give: (threads: FakeThreads, id: string) => threads.queueRetry(id), shows: "1 queued message" },
    { what: "bb's own notice queued", give: (threads: FakeThreads, id: string) => threads.setRest(id, { queuedMessages: 1 }), shows: "1 queued message" },
  ];
  for (const { what, give, shows } of cases) {
    it(`keeps the previous first mate for an idle hidden helper with ${what}`, async () => {
      const { threads, deps, previous } = await setup();
      const sideChat = helper(threads, previous.id);
      give(threads, sideChat.id);

      const outcome = await restart(deps);

      expect(threads.threads.get(previous.id)?.archivedAt).toBeNull();
      expect(threads.threads.get(sideChat.id)?.archivedAt).toBeNull();
      expect(outcome.warnings).toEqual([
        `The previous first mate's thread was kept, because archiving it would also archive 1 hidden helper that must stay: ${sideChat.id} (${shows}).`,
      ]);
    });
  }

  it("keeps the previous first mate for a nested helper's queued message", async () => {
    const { threads, deps, previous } = await setup();
    const sideChat = helper(threads, previous.id);
    const nested = helper(threads, sideChat.id, "Side chat of the side chat");
    threads.setQueuedSubmissions(nested.id, 2);

    const outcome = await restart(deps);

    expect(threads.threads.get(nested.id)?.archivedAt).toBeNull();
    expect(outcome.warnings[0]).toContain(`${nested.id} (2 queued messages)`);
  });

  it("keeps the previous first mate for an errored helper with a retry queued", async () => {
    const { threads, deps, previous } = await setup();
    const sideChat = helper(threads, previous.id);
    threads.setStatus(sideChat.id, "error");
    threads.queueRetry(sideChat.id);

    const outcome = await restart(deps);

    expect(threads.threads.get(sideChat.id)?.archivedAt).toBeNull();
    expect(outcome.warnings[0]).toContain(`${sideChat.id} (1 queued message)`);
  });

  it("keeps the previous first mate for a helper another thread adopted after the scan", async () => {
    const { threads, deps, previous } = await setup();
    const sideChat = helper(threads, previous.id);
    const adopter = threads.add({ title: "Someone else" });
    const dependents = threads.dependents.bind(threads);
    threads.dependents = async (id) => {
      const found = await dependents(id);
      // Parentless when the scan read it; adopted before the last reads.
      threads.threads.set(sideChat.id, { ...threads.threads.get(sideChat.id)!, parentThreadId: adopter.id });
      return found;
    };

    const outcome = await restart(deps);

    expect(threads.threads.get(previous.id)?.archivedAt).toBeNull();
    expect(threads.threads.get(sideChat.id)?.archivedAt).toBeNull();
    expect(outcome.warnings).toEqual([
      `The previous first mate's thread was kept, because archiving it would also archive 1 hidden helper that must stay: ${sideChat.id} (now a child of ${adopter.id}).`,
    ]);
  });

  it("keeps the previous first mate when a helper cannot be read", async () => {
    const { threads, deps, previous } = await setup();
    const sideChat = helper(threads, previous.id);
    const restState = threads.restState.bind(threads);
    threads.restState = async (id, signal) => {
      if (id === sideChat.id) throw new Error("HTTP 502");
      return restState(id, signal);
    };

    const outcome = await restart(deps);

    expect(threads.threads.get(previous.id)?.archivedAt).toBeNull();
    expect(outcome.warnings).toEqual(["The previous first mate's thread was kept, because FirstMate could not check it again just before its archive."]);
  });

  it("archives a quiet helper with it, after reading it in full", async () => {
    const { threads, deps, previous } = await setup();
    const sideChat = helper(threads, previous.id);

    const outcome = await restart(deps);

    expect(threads.callsTo("restState")).toContainEqual([sideChat.id]);
    expect(threads.threads.get(sideChat.id)?.archivedAt).not.toBeNull();
    expect(outcome.warnings).toEqual([]);
  });
});
