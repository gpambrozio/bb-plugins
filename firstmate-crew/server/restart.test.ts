import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { CREW_METADATA, type ThreadStatus } from "../shared/types";
import { readOpening } from "./home";
import { MATE_TITLE, type MateDeps } from "./mate";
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
    threads.failNext("setParent", new Error("HTTP 500"));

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

  it("an archive that fails is a warning, not a failed restart", async () => {
    const { threads, store, deps } = await setup();
    threads.failNext("archive", new Error("HTTP 409: busy"));

    const outcome = await restart(deps);

    expect(await store.mateThreadId()).toBe(outcome.threadId);
    expect(outcome.warnings).toEqual(["The previous first mate's thread could not be archived: HTTP 409: busy"]);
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
