import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CREW_METADATA, NO_FILES, type BacklogItem, type CrewReport, type CrewSummary, type ThreadStatus, type WatchSummary } from "../shared/types";
import { parseBacklog } from "./backlog";
import { ReportCache, backlogColumn, buildCards, crewColumn, loadCrewHeader, loadFleet, loadWaiting, type FleetDeps } from "./fleet";
import { countWaiting } from "../shared/waiting";
import { ProjectList } from "./project-names";
import { defaultSettings, type FirstmateSettings } from "./settings";
import { fakeLog, fakeProjects, fakeThreads, memoryStore } from "./testing/fakes";

function crew(overrides: Partial<CrewSummary> = {}): CrewSummary {
  return {
    threadId: "thr_1",
    title: "Fix login",
    status: "idle",
    pendingInteractions: 0,
    parentNotifications: "auto",
    projectId: "prj_web",
    environmentId: "env_1",
    updatedAt: 1_000,
    task: "fix-login",
    kind: null,
    project: null,
    ...overrides,
  };
}

describe("crewColumn", () => {
  const done = { state: "done" as const, text: "PR" };

  it("lets what bb knows win while the thread is busy or stuck", () => {
    expect(crewColumn(crew({ pendingInteractions: 1, status: "active" }), done)).toBe("blocked");
    expect(crewColumn(crew({ pendingInteractions: 2, status: "idle" }), null)).toBe("blocked");
    expect(crewColumn(crew({ status: "error" }), done)).toBe("failed");
  });

  it.each<[ThreadStatus, string]>([
    ["active", "working"],
    ["starting", "working"],
    ["pending", "working"],
    ["stopping", "working"],
  ])("files a %s thread as %s whatever its last status line said", (status, column) => {
    expect(crewColumn(crew({ status }), done)).toBe(column);
    expect(crewColumn(crew({ status }), { state: "blocked", text: "" })).toBe(column);
    expect(crewColumn(crew({ status }), null)).toBe(column);
  });

  it("files an idle thread by its status line", () => {
    expect(crewColumn(crew(), { state: "done", text: "" })).toBe("idle");
    expect(crewColumn(crew(), { state: "resolved", text: "" })).toBe("idle");
    expect(crewColumn(crew(), { state: "blocked", text: "" })).toBe("blocked");
    expect(crewColumn(crew(), { state: "needs-decision", text: "" })).toBe("blocked");
    expect(crewColumn(crew(), { state: "paused", text: "" })).toBe("parked");
    expect(crewColumn(crew(), { state: "failed", text: "" })).toBe("failed");
    expect(crewColumn(crew(), { state: "working", text: "" })).toBe("idle");
    expect(crewColumn(crew(), null)).toBe("idle");
  });
});

describe("backlogColumn", () => {
  const item = (overrides: Partial<BacklogItem>): BacklogItem => ({
    section: "queued",
    id: "x",
    title: "X",
    project: null,
    kind: null,
    mode: null,
    threadId: null,
    hold: null,
    notes: [],
    actions: [],
    blockedBy: null,
    since: null,
    url: null,
    reportPath: null,
    outcome: null,
    line: "",
    ...overrides,
  });

  it("puts a captain's hold with the blocked work and everything else where its section says", () => {
    expect(backlogColumn(item({ kind: "captain" }))).toBe("blocked");
    expect(backlogColumn(item({ hold: "which?" }))).toBe("blocked");
    expect(backlogColumn(item({}))).toBe("queued");
    expect(backlogColumn(item({ section: "done" }))).toBe("done");
    expect(backlogColumn(item({ section: "in-flight" }))).toBe("idle");
  });
});

describe("buildCards", () => {
  const backlog = parseBacklog(`## In flight
- [ ] fix-login - Fix the login (project: web) (kind: ship)
- [ ] by-id - Found by thread (thread: thr_2)
- [ ] orphan - Nobody on it
## Queued
- [ ] next - Next thing
## Done
- [x] fix-login - An older task with the same id https://github.com/o/r/pull/1 (merged 2026-09-01)
`);

  it("joins a crewmate to its item by metadata task or by backlog (thread: …), and keeps the rest", () => {
    const cards = buildCards(backlog, [
      { summary: crew(), report: { state: "done", text: "PR https://github.com/o/r/pull/42" } },
      { summary: crew({ threadId: "thr_2", task: null }), report: null },
      { summary: crew({ threadId: "thr_3", title: "Stray", task: null }), report: null },
    ]);
    const byKey = new Map(cards.map((card) => [card.key, card]));

    expect(byKey.get("crew:thr_1")).toMatchObject({
      column: "idle",
      taskId: "fix-login",
      title: "Fix the login",
      project: "web",
      kind: "ship",
      url: "https://github.com/o/r/pull/42",
    });
    expect(byKey.get("crew:thr_2")).toMatchObject({ taskId: "by-id", title: "Found by thread" });
    expect(byKey.get("crew:thr_3")).toMatchObject({ taskId: null, title: "Stray", backlog: null });
    expect(cards.filter((card) => card.crew === null).map((card) => [card.taskId, card.column])).toEqual([
      ["orphan", "idle"],
      ["next", "queued"],
      ["fix-login", "done"],
    ]);
  });

  it("gives a backlog item with no crew its own card in the backlog's column", () => {
    const cards = buildCards(backlog, []);
    expect(cards.map((card) => [card.taskId, card.column, card.crew, card.report])).toEqual([
      ["fix-login", "idle", null, null],
      ["by-id", "idle", null, null],
      ["orphan", "idle", null, null],
      ["next", "queued", null, null],
      ["fix-login", "done", null, null],
    ]);
  });

  it("makes a child with no firstmate metadata a card, filed by its status", () => {
    const [card] = buildCards([], [{ summary: crew({ task: null, kind: null, project: null, status: "active", title: null }), report: null }]);
    expect(card).toMatchObject({
      column: "working",
      taskId: null,
      kind: null,
      project: null,
      backlog: null,
      title: "Untitled crewmate",
    });
  });

  it("prefers the thread's own project and kind over the backlog's, and lists the most recently moved crewmate first", () => {
    const cards = buildCards(backlog, [
      { summary: crew({ threadId: "thr_old", task: "orphan", updatedAt: 1 }), report: null },
      { summary: crew({ threadId: "thr_new", project: "api", kind: "fix", updatedAt: 2 }), report: null },
    ]);
    expect(cards.slice(0, 2).map((card) => card.key)).toEqual(["crew:thr_new", "crew:thr_old"]);
    expect(cards[0]).toMatchObject({ project: "api", kind: "fix" });
  });
});

describe("ReportCache", () => {
  it("fetches lastText once per updatedAt and never mid-turn", async () => {
    const threads = fakeThreads();
    const thread = threads.add({ id: "thr_1" });
    threads.setText(thread.id, "All green.\ndone: PR https://x/1");
    const cache = new ReportCache(threads);

    expect(await cache.report(crew({ status: "active" }))).toBeNull();
    expect(threads.callsTo("lastText")).toEqual([]);

    const first = await cache.report(crew({ updatedAt: 5 }));
    expect(first).toEqual({ state: "done", text: "PR https://x/1" });
    expect(await cache.report(crew({ updatedAt: 5 }))).toEqual(first);
    expect(threads.callsTo("lastText")).toHaveLength(1);

    // A turn in flight keeps the previous line on the card.
    expect(await cache.report(crew({ updatedAt: 6, status: "active" }))).toEqual(first);
    expect(threads.callsTo("lastText")).toHaveLength(1);

    threads.setText(thread.id, "blocked: need a key");
    expect(await cache.report(crew({ updatedAt: 7, status: "error" }))).toEqual({ state: "blocked", text: "need a key" });
    expect(threads.callsTo("lastText")).toHaveLength(2);
  });

  it("remember() spares the fetch", async () => {
    const threads = fakeThreads();
    threads.add({ id: "thr_1" });
    const cache = new ReportCache(threads);
    cache.remember("thr_1", 9, "done: shipped");
    expect(await cache.report(crew({ updatedAt: 9 }))).toEqual({ state: "done", text: "shipped" });
    expect(threads.callsTo("lastText")).toEqual([]);

    cache.remember("thr_1", 10, "Looked around; nothing to report.");
    expect(await cache.report(crew({ updatedAt: 10 }))).toBeNull();
    expect(threads.callsTo("lastText")).toEqual([]);
  });

  it("keeps the status line through a turn that said nothing, such as a compaction (bb 0.49)", async () => {
    const threads = fakeThreads();
    threads.add({ id: "thr_1" });
    const cache = new ReportCache(threads);
    cache.remember("thr_1", 9, "blocked: need a key");
    const blocked: CrewReport = { state: "blocked", text: "need a key" };

    cache.remember("thr_1", 10, null);
    expect(await cache.report(crew({ updatedAt: 10 }))).toEqual(blocked);
    cache.remember("thr_1", 11, "  \n");
    expect(await cache.report(crew({ updatedAt: 11 }))).toEqual(blocked);
    expect(crewColumn(crew({ updatedAt: 11 }), await cache.report(crew({ updatedAt: 11 })))).toBe("blocked");

    // Read again with nothing from the latest turn: still the cached line, and no log read.
    expect(await cache.report(crew({ updatedAt: 12 }))).toEqual(blocked);
    expect(threads.callsTo("lastText")).toHaveLength(1);
    expect(threads.callsTo("lastAgentMessage")).toEqual([]);
  });

  it("with nothing cached, reads the status line from the thread's last message when its latest turn said nothing", async () => {
    const threads = fakeThreads();
    threads.add({ id: "thr_1" });
    threads.setAgentMessage("thr_1", "Waiting on the captain.\nneeds-decision: which API version?");
    const cache = new ReportCache(threads);

    // A turn that said nothing, as after a restart: no fetch until the board asks, then the log.
    cache.remember("thr_1", 10, null);
    expect(threads.calls).toEqual([]);
    expect(await cache.report(crew({ updatedAt: 10 }))).toEqual({ state: "needs-decision", text: "which API version?" });
    expect(threads.callsTo("lastAgentMessage")).toHaveLength(1);

    // A turn that did say something is read from bb's reply, not the log.
    threads.setText("thr_1", "done: shipped");
    expect(await cache.report(crew({ updatedAt: 11 }))).toEqual({ state: "done", text: "shipped" });
    expect(threads.callsTo("lastAgentMessage")).toHaveLength(1);
  });

  it("forgets crewmates no longer aboard", async () => {
    const threads = fakeThreads();
    threads.add({ id: "thr_1" });
    threads.setText("thr_1", "done: x");
    const cache = new ReportCache(threads);
    await cache.report(crew({ updatedAt: 1 }));
    cache.retain(new Set());
    await cache.report(crew({ updatedAt: 1 }));
    expect(threads.callsTo("lastText")).toHaveLength(2);
  });
});

describe("loadFleet", () => {
  const tempDirs: string[] = [];
  afterEach(async () => {
    vi.restoreAllMocks();
    await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });

  async function setup(files: Record<string, string> = {}, watches: WatchSummary[] = [], projects = fakeProjects()) {
    const home = await mkdtemp(join(tmpdir(), "firstmate-fleet-"));
    tempDirs.push(home);
    await mkdir(join(home, "data"), { recursive: true });
    for (const [name, text] of Object.entries(files)) await writeFile(join(home, name), text, "utf8");
    const threads = fakeThreads();
    const store = memoryStore();
    const settings: FirstmateSettings = { ...defaultSettings(), homeDirectory: home };
    const log = fakeLog();
    const deps: FleetDeps = {
      threads,
      projects,
      store,
      settings: async () => settings,
      reports: new ReportCache(threads),
      projectList: new ProjectList(() => projects, log),
      watches: async () => watches,
      log,
    };
    return { home, threads, store, deps, log, projects };
  }

  it("with no stored first mate, draws the backlog alone", async () => {
    const { deps, threads, home } = await setup({ "data/backlog.md": "## Queued\n- [ ] next - Next thing\n" });
    threads.add({ id: "thr_stray", parentThreadId: "thr_other" });
    const fleet = await loadFleet(deps);
    expect(fleet).toMatchObject({ home, mate: null, mateMissing: false });
    expect(fleet.cards.map((card) => [card.taskId, card.column])).toEqual([["next", "queued"]]);
    expect(threads.callsTo("children")).toEqual([]);
  });

  it("sends the hold label setting, trimmed, and the default for an empty one", async () => {
    const { deps } = await setup();
    const base = await deps.settings();
    expect((await loadFleet(deps)).holdLabel).toBe("Captain's call");
    expect((await loadFleet({ ...deps, settings: async () => ({ ...base, holdLabel: "  Held " }) })).holdLabel).toBe("Held");
    expect((await loadFleet({ ...deps, settings: async () => ({ ...base, holdLabel: " " }) })).holdLabel).toBe("Captain's call");
  });

  it("with a stored id that no longer resolves, says the first mate is missing", async () => {
    const { deps, store, threads } = await setup();
    await store.setMateThreadId("thr_gone");
    expect(await loadFleet(deps)).toMatchObject({ mate: null, mateMissing: true, cards: [] });

    const archived = threads.add({ id: "thr_archived" });
    threads.archiveNow(archived.id);
    await store.setMateThreadId(archived.id);
    expect((await loadFleet(deps)).mateMissing).toBe(true);
  });

  it("joins the mate's children to the backlog, with their metadata, pending interactions and status line", async () => {
    const { deps, store, threads } = await setup({
      "data/backlog.md": "## In flight\n- [ ] fix-login - Fix the login (project: web)\n## Queued\n- [ ] next - Next\n",
      "data/suggestions.md": "- Bearings :: ahoy\n",
    });
    const mate = threads.add({ id: "thr_mate", title: "First mate", status: "active" });
    await store.setMateThreadId(mate.id);
    threads.add({ id: "thr_a", title: "Login", parentThreadId: mate.id, status: "idle", environmentId: "env_a" });
    threads.setMetadata("thr_a", { [CREW_METADATA.role]: CREW_METADATA.crewRole, [CREW_METADATA.task]: "fix-login", [CREW_METADATA.kind]: "ship" });
    threads.setText("thr_a", "Landed.\ndone: PR https://github.com/o/r/pull/9");
    threads.add({ id: "thr_b", title: "Bare", parentThreadId: mate.id, status: "active" });
    threads.setPendingInteractions("thr_b", 1);
    threads.add({ id: "thr_elsewhere", title: "Not mine", parentThreadId: "thr_other" });

    const fleet = await loadFleet(deps);
    expect(fleet.mate).toEqual({ threadId: "thr_mate", status: "active", title: "First mate" });
    expect(fleet.mateMissing).toBe(false);
    const byKey = new Map(fleet.cards.map((card) => [card.key, card]));
    expect([...byKey.keys()].some((key) => key.includes("thr_elsewhere"))).toBe(false);
    expect(byKey.get("crew:thr_a")).toMatchObject({
      column: "idle",
      taskId: "fix-login",
      title: "Fix the login",
      project: "web",
      kind: "ship",
      url: "https://github.com/o/r/pull/9",
      crew: { threadId: "thr_a", task: "fix-login", kind: "ship", environmentId: "env_a", pendingInteractions: 0 },
    });
    expect(byKey.get("crew:thr_b")).toMatchObject({ column: "blocked", taskId: null, crew: { task: null, pendingInteractions: 1 } });
    expect(fleet.cards.find((card) => card.taskId === "next")).toMatchObject({ column: "queued", crew: null });
  });

  describe("loadWaiting", () => {
    const BACKLOG = [
      "## In flight",
      "- [ ] fix-login - Fix the login (hold: merge web#42?)",
      "- [ ] dark-mode - Add dark mode",
      "- [ ] orphan - Nobody on it (hold: relaunch it?)",
      "## Queued",
      "- [ ] pick-db - Choose the database (kind: captain)",
      "- [ ] search - Add search (blocked-by: pick-db)",
      "## Done",
      "- [x] old - Landed with its hold left on (hold: merge?) (done 2026-12-01)",
      "",
    ].join("\n");

    it("counts what the board shows as waiting on the captain, card for card, and reads no status line", async () => {
      const { deps, store, threads } = await setup({ "data/backlog.md": BACKLOG });
      const mate = threads.add({ id: "thr_mate" });
      await store.setMateThreadId(mate.id);
      // Held and asking: one card. Two workers on one task, both asking: two cards.
      for (const [id, task, pending] of [
        ["thr_login", "fix-login", 1],
        ["thr_dark_old", "dark-mode", 1],
        ["thr_dark", "dark-mode", 2],
        ["thr_quiet", "search", 0],
      ] as const) {
        threads.add({ id, parentThreadId: mate.id });
        threads.setMetadata(id, { [CREW_METADATA.task]: task });
        threads.setPendingInteractions(id, pending);
      }
      // Stuck, but on the first mate: it has not held the task for the captain.
      threads.setText("thr_quiet", "blocked: need a deploy key");

      expect(await loadWaiting(deps, mate.id)).toBe(5);
      expect(threads.callsTo("lastText")).toEqual([]);
      const { cards } = await loadFleet(deps);
      expect(countWaiting(cards)).toBe(5);

      threads.setPendingInteractions("thr_dark", 0);
      expect(await loadWaiting(deps, mate.id)).toBe(4);
    });

    it("is 0 off the first mate's thread, asking bb nothing, and once the first mate is gone", async () => {
      const { deps, store, threads } = await setup({ "data/backlog.md": BACKLOG });
      expect(await loadWaiting(deps, "thr_mate")).toBe(0);
      await store.setMateThreadId("thr_mate");
      expect(await loadWaiting(deps, "thr_other")).toBe(0);
      expect(threads.calls).toEqual([]);
      expect(await loadWaiting(deps, "thr_mate")).toBe(0);
    });
  });

  describe("loadCrewHeader", () => {
    it("gives a crewmate's row its card's task, title, column and status line, and the first mate's id", async () => {
      const { deps, store, threads } = await setup({ "data/backlog.md": "## In flight\n- [ ] fix-login - Fix the login (project: web)\n" });
      const mate = threads.add({ id: "thr_mate" });
      await store.setMateThreadId(mate.id);
      threads.add({ id: "thr_a", title: "Login", parentThreadId: mate.id, status: "idle" });
      threads.setMetadata("thr_a", { [CREW_METADATA.task]: "fix-login" });
      threads.setText("thr_a", "Waiting on a key.\nblocked: need a deploy key");

      expect(await loadCrewHeader(deps, "thr_a")).toEqual({
        mateThreadId: "thr_mate",
        taskId: "fix-login",
        title: "Fix the login",
        column: "blocked",
        report: { state: "blocked", text: "need a deploy key" },
      });
      // One crewmate's row reads that crewmate, never the whole crew.
      expect(threads.callsTo("children")).toEqual([]);
    });

    it("is null for the first mate, another thread, or any thread with no first mate aboard", async () => {
      const { deps, store, threads } = await setup();
      threads.add({ id: "thr_mate" });
      threads.add({ id: "thr_stray", parentThreadId: "thr_other" });
      expect(await loadCrewHeader(deps, "thr_stray")).toBeNull();
      await store.setMateThreadId("thr_mate");
      expect(await loadCrewHeader(deps, "thr_mate")).toBeNull();
      expect(await loadCrewHeader(deps, "thr_stray")).toBeNull();
      expect(await loadCrewHeader(deps, "thr_unknown")).toBeNull();
    });
  });

  it("carries each crewmate's Notify parent setting onto its card", async () => {
    const { deps, store, threads } = await setup();
    const mate = threads.add({ id: "thr_mate" });
    await store.setMateThreadId(mate.id);
    threads.add({ id: "thr_auto", parentThreadId: mate.id });
    threads.add({ id: "thr_stuck", parentThreadId: mate.id, parentNotifications: "stuck" });
    threads.add({ id: "thr_off", parentThreadId: mate.id, parentNotifications: "off" });

    const fleet = await loadFleet(deps);
    const settingOf = new Map(fleet.cards.map((card) => [card.crew?.threadId, card.crew?.parentNotifications]));
    expect(Object.fromEntries(settingOf)).toEqual({ thr_auto: "auto", thr_stuck: "stuck", thr_off: "off" });
  });

  it("shows a card without a status line when reading it fails, and says why", async () => {
    const { deps, store, threads, log } = await setup();
    const mate = threads.add({ id: "thr_mate" });
    await store.setMateThreadId(mate.id);
    threads.add({ id: "thr_a", parentThreadId: mate.id });
    threads.failNext("lastText", new Error("timeline unavailable"));

    const fleet = await loadFleet(deps);
    expect(fleet.cards).toHaveLength(1);
    expect(fleet.cards[0]).toMatchObject({ column: "idle", report: null });
    expect(log.errors).toEqual([expect.stringMatching(/status line of thr_a.*timeline unavailable/)]);
  });

  it("names and groups workers started by project id with the backlog's names, also when bb's list cannot be read", async () => {
    const files = { "data/backlog.md": "## In flight\n- [ ] fix-login - Fix the login (project: acme-web)\n## Queued\n- [ ] next - Next (project: acme-web)\n## Done\n- [x] old - Old (project: acme-web)\n" };
    const at = { id: "proj_c5y4", name: "Acme Web", path: "/web" };
    for (const reachable of [true, false]) {
      const { deps, store, threads, projects, log } = await setup(files, [], fakeProjects([at]));
      if (!reachable) projects.listFailure = new Error("bb is busy");
      const mate = threads.add({ id: "thr_mate" });
      await store.setMateThreadId(mate.id);
      for (const [id, tag, task] of [["thr_id", at.id, "fix-login"], ["thr_name", "Acme Web", "side"]] as const) {
        threads.add({ id, parentThreadId: mate.id, projectId: at.id });
        threads.setMetadata(id, { [CREW_METADATA.task]: task, [CREW_METADATA.project]: tag });
      }

      const { cards } = await loadFleet(deps);
      await loadFleet(deps);
      expect(cards).toHaveLength(4);
      expect(new Set(cards.map((card) => card.project))).toEqual(new Set([reachable ? "Acme Web" : "acme-web"]));
      expect(new Set(cards.map((card) => card.projectId))).toEqual(new Set([at.id]));
      expect(projects.lists).toBe(1);
      expect(log.errors).toEqual(reachable ? [] : ["Could not read bb's projects: bb is busy"]);
    }
  });

  it("with backlog.md and suggestions.md missing, draws an empty board without throwing", async () => {
    const { deps, home } = await setup();
    expect(await loadFleet(deps)).toMatchObject({ home, homeReady: false, cards: [], suggestions: [], watches: [] });
  });

  it("with backlog.md and suggestions.md empty, draws an empty board without throwing", async () => {
    const { deps } = await setup({ "data/backlog.md": "", "data/suggestions.md": "" });
    expect(await loadFleet(deps)).toMatchObject({ cards: [], suggestions: [] });
  });

  it("loads the board from the crew alone when the backlog cannot be read, and says why", async () => {
    const { deps, store, threads, home, log } = await setup();
    // A directory where the file should be: readFile fails with EISDIR, not ENOENT.
    await mkdir(join(home, "data", "backlog.md"));
    const mate = threads.add({ id: "thr_mate" });
    await store.setMateThreadId(mate.id);
    threads.add({ id: "thr_a", parentThreadId: mate.id });

    const fleet = await loadFleet(deps);
    expect(fleet.cards.map((card) => card.key)).toEqual(["crew:thr_a"]);
    expect(log.errors).toHaveLength(1);
    expect(log.errors[0]).toMatch(/backlog/);
    expect(log.errors[0]).toContain(home);
    expect(log.errors[0]).toMatch(/EISDIR/);
  });

  it("falls back to nothing for a suggestions file that cannot be read, and logs it", async () => {
    const { deps, home, log } = await setup({ "data/backlog.md": "## Queued\n- [ ] next - Next\n" });
    await mkdir(join(home, "data", "suggestions.md"));

    const fleet = await loadFleet(deps);
    expect(fleet.suggestions).toEqual([]);
    expect(fleet.cards).toHaveLength(1);
    expect(log.errors).toEqual([expect.stringMatching(/suggestions/)]);
    expect(log.errors[0]).toContain(home);
  });

  it("falls back to an untouched charter when the charter cannot be read, and logs it", async () => {
    const { deps, home, log } = await setup();
    await mkdir(join(home, "data", "charter.md"));

    const fleet = await loadFleet(deps);
    expect(fleet.charter).toMatchObject({ edited: false, outdated: false });
    expect(log.errors).toEqual([expect.stringMatching(/charter/)]);
    expect(log.errors[0]).toContain(home);
  });

  it("shows no watches when reading them fails, and logs it", async () => {
    const { deps, home, log } = await setup({ "data/backlog.md": "## Queued\n- [ ] next - Next\n" });
    const fleet = await loadFleet({ ...deps, watches: async () => Promise.reject(new Error("watch state corrupt")) });
    expect(fleet.watches).toEqual([]);
    expect(fleet.cards).toHaveLength(1);
    expect(log.errors).toEqual([expect.stringMatching(/watches.*watch state corrupt/)]);
    expect(log.errors[0]).toContain(home);
  });

  it("reads the whole crew's metadata in one request, and none for a mate with no crew", async () => {
    const { deps, store, threads } = await setup();
    const mate = threads.add({ id: "thr_mate" });
    await store.setMateThreadId(mate.id);
    await loadFleet(deps);
    expect(threads.callsTo("metadataOf")).toEqual([]);

    threads.add({ id: "thr_a", parentThreadId: mate.id });
    threads.add({ id: "thr_b", parentThreadId: mate.id });
    threads.add({ id: "thr_c", parentThreadId: mate.id });
    threads.setMetadata("thr_b", { [CREW_METADATA.task]: "b-task" });

    const fleet = await loadFleet(deps);
    expect(threads.callsTo("metadataOf")).toEqual([[["thr_a", "thr_b", "thr_c"]]]);
    expect(threads.callsTo("metadata")).toEqual([]);
    const tasks = new Map(fleet.cards.map((card) => [card.crew?.threadId, card.crew?.task]));
    expect(tasks).toEqual(new Map([["thr_a", null], ["thr_b", "b-task"], ["thr_c", null]]));
  });

  it("keeps the crew on the board when reading its metadata or a child's pending interactions fails", async () => {
    const { deps, store, threads, log } = await setup();
    const mate = threads.add({ id: "thr_mate" });
    await store.setMateThreadId(mate.id);
    threads.add({ id: "thr_a", title: "A", parentThreadId: mate.id });
    threads.add({ id: "thr_b", title: "B", parentThreadId: mate.id });
    threads.setMetadata("thr_a", { [CREW_METADATA.task]: "a-task" });
    threads.failNext("metadataOf", new Error("metadata unavailable"));

    const fleet = await loadFleet(deps);
    expect(fleet.cards).toHaveLength(2);
    expect(fleet.cards.every((card) => card.crew !== null && card.crew.task === null)).toBe(true);
    expect(log.errors).toEqual([expect.stringMatching(/metadata of the crew.*metadata unavailable/)]);

    threads.failNext("pendingInteractions", new Error("interactions unavailable"));
    const again = await loadFleet(deps);
    expect(again.cards).toHaveLength(2);
    expect(again.cards.every((card) => card.crew?.pendingInteractions === 0)).toBe(true);
  });

  it("does not throw on a half-written backlog.md or suggestions.md", async () => {
    const half = await setup({ "data/backlog.md": "## In fli", "data/suggestions.md": "- [ " });
    expect(await loadFleet(half.deps)).toMatchObject({ cards: [] });

    const partial = await setup({ "data/backlog.md": "## In flight\n- [ ] ok - Fine\n- [ ", "data/suggestions.md": "- Good :: prompt\n- [ " });
    const fleet = await loadFleet(partial.deps);
    expect(fleet.cards.map((card) => card.taskId)).toEqual(["ok"]);
    expect(fleet.suggestions).toEqual([{ label: "Good", prompt: "prompt", files: NO_FILES }]);
  });

  it("gives every kind of card the files of its task and the files its words name, and none to the rest", async () => {
    const { deps, store, threads, home } = await setup({
      "data/backlog.md": [
        "## In flight",
        "- [ ] fix-login - Fix login (thread: thr_a)",
        "## Queued",
        "- [ ] dark-mode - Dark mode",
        "- [ ] pick-db - Choose the database (kind: captain) (hold: see notes/db.md)",
        "## Done",
        "- [x] old-task - Old thing (merged 2026-09-01) data/old-task/report.md",
        "",
      ].join("\n"),
      "data/suggestions.md": "- Review :: Read data/old-task/report.md and decide\n- Plain :: Nothing to read\n",
    });
    for (const path of ["data/fix-login/brief.md", "data/fix-login/report.md", "data/old-task/report.md", "notes/db.md", "data/fix-login/.env"]) {
      await mkdir(join(home, path, ".."), { recursive: true });
      await writeFile(join(home, path), "x");
    }
    const mate = threads.add({ id: "thr_mate" });
    await store.setMateThreadId(mate.id);
    threads.add({ id: "thr_a", title: "Fix login", parentThreadId: mate.id });
    threads.setMetadata("thr_a", { [CREW_METADATA.task]: "fix-login" });
    threads.add({ id: "thr_b", title: "Untagged", parentThreadId: mate.id });
    threads.setText("thr_b", "done: wrote notes/db.md");

    const fleet = await loadFleet(deps);
    const files = new Map(fleet.cards.map((card) => [card.crew?.threadId ?? card.taskId, card.files]));
    expect(files.get("thr_a")).toEqual({ taskId: "fix-login", paths: [], count: 2, more: false });
    expect(files.get("thr_b")).toEqual({ taskId: null, paths: ["notes/db.md"], count: 1, more: false });
    expect(files.get("dark-mode")).toEqual(NO_FILES);
    expect(files.get("pick-db")).toEqual({ taskId: "pick-db", paths: ["notes/db.md"], count: 1, more: false });
    expect(files.get("old-task")).toEqual({ taskId: "old-task", paths: ["data/old-task/report.md"], count: 1, more: false });
    expect(fleet.suggestions).toEqual([
      { label: "Review", prompt: "Read data/old-task/report.md and decide", files: { taskId: null, paths: ["data/old-task/report.md"], count: 1, more: false } },
      { label: "Plain", prompt: "Nothing to read", files: NO_FILES },
    ]);
  });

  it("carries the suggestions, the watches and the charter state", async () => {
    const watch: WatchSummary = {
      name: "pr-watch",
      schedule: "*/5 * * * *",
      enabled: true,
      invalid: null,
      running: false,
      lastRunAt: null,
      lastResult: "never",
      lastOutput: null,
      lastOutputAt: null,
      lastError: null,
      builtIn: true,
      outdated: false,
    };
    const { deps } = await setup({ "data/suggestions.md": "- Go :: do the thing\n" }, [watch]);
    const fleet = await loadFleet(deps);
    expect(fleet.watches).toEqual([watch]);
    expect(fleet.suggestions).toEqual([{ label: "Go", prompt: "do the thing", files: NO_FILES }]);
    // Only what the board acts on crosses the wire, never the ~30 KB charter text.
    expect(fleet.charter).toEqual({ edited: false, outdated: false });
  });
});
