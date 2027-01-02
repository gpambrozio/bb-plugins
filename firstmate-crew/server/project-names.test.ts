import { describe, expect, it } from "vitest";

import { card, crew } from "../app/testing/fleet";
import type { FleetCard } from "../shared/types";
import { nameProjects, ProjectList, projectIdsOf, PROJECTS_FRESH_MS, UNKNOWN_PROJECT } from "./project-names";
import { fakeLog, fakeProjects } from "./testing/fakes";

const WEB = { id: "proj_web1", name: "web" };
const API = { id: "proj_api1", name: "api" };

/** A worker's card: its thread's project, the tag `crew spawn` left, and what its backlog line says, if it has one. */
function worker(id: string, projectId: string, tag: string | null, line: string | null = null): FleetCard {
  const base = card(id, "idle", { project: tag ?? line, item: { project: line }, crew: crew({ threadId: `thr_${id}`, projectId, project: tag }) });
  return line === null ? { ...base, backlog: null } : base;
}
const task = (id: string, project: string | null) => card(id, "queued", { project });
const filed = (cards: FleetCard[], projects = [WEB, API]) => nameProjects(cards, projects).map((each) => [each.project, each.projectId]);

describe("nameProjects", () => {
  it("names a project by bb's name for the thread's own project, whether its tag is an id or a name", () => {
    expect(filed([worker("a", WEB.id, WEB.id), worker("b", WEB.id, "web"), worker("c", API.id, API.id, "web")])).toEqual([
      ["web", WEB.id],
      ["web", WEB.id],
      ["api", API.id],
    ]);
  });

  it("puts a backlog line in the project of its name, however it is spelled, and landed ones too", () => {
    const projects = [{ id: "proj_acme", name: "Acme Web" }, { id: "proj_near", name: "acme_web" }];
    expect(filed([task("a", "Acme-Web"), task("b", "acme_web"), card("c", "done", { project: "Acme Web" }), task("d", "proj_acme")], projects)).toEqual([
      ["Acme Web", "proj_acme"],
      ["acme_web", "proj_near"],
      ["Acme Web", "proj_acme"],
      ["Acme Web", "proj_acme"],
    ]);
  });

  it("leaves a name bb has no project for as written, and a task of no project without one", () => {
    expect(filed([task("a", "garden"), task("b", null)])).toEqual([
      ["garden", null],
      [null, null],
    ]);
  });

  it("files a worker without a tag by its backlog line, else by its thread's project, else nowhere", () => {
    expect(filed([worker("a", API.id, null, "web"), worker("b", API.id, null), worker("c", "proj_personal", null)])).toEqual([
      ["web", WEB.id],
      ["api", API.id],
      [null, null],
    ]);
  });

  it("calls a project bb does not list what the first mate's words call it, and never by its id", () => {
    const cards = [
      worker("bare", "proj_gone", "proj_gone"),
      worker("lined", "proj_gone", "proj_gone", "old-web"),
      worker("tagged", "proj_gone2", "shop"),
      worker("lost", "proj_gone3", "proj_gone3"),
      task("queued", "Old Web"),
      task("raw", "proj_gone4"),
    ];
    expect(filed(cards)).toEqual([
      ["old-web", "proj_gone"],
      ["old-web", "proj_gone"],
      ["shop", "proj_gone2"],
      [UNKNOWN_PROJECT, "proj_gone3"],
      ["old-web", "proj_gone"],
      [UNKNOWN_PROJECT, "proj_gone4"],
    ]);
  });

  it("keeps a renamed project's tasks together while a worker's line still has the old name", () => {
    expect(filed([worker("a", API.id, API.id, "backend"), task("b", "Backend"), worker("c", API.id, "web"), task("d", "web")])).toEqual([
      ["api", API.id],
      ["api", API.id],
      ["api", API.id],
      ["web", WEB.id],
    ]);
  });

  it("keeps two projects of one name apart, and gives their name to the one being worked in", () => {
    const twins = [{ id: "proj_here", name: "web" }, { id: "proj_there", name: "web" }];
    expect(filed([worker("a", "proj_there", "proj_there"), task("b", "web")], twins)).toEqual([
      ["web", "proj_there"],
      ["web", "proj_there"],
    ]);
    expect(filed([worker("a", "proj_there", "proj_there"), worker("b", "proj_here", "proj_here"), task("c", "web")], twins).map(([, id]) => id)).toEqual(["proj_there", "proj_here", "proj_here"]);
    expect(filed([task("c", "web")], twins)).toEqual([["web", "proj_here"]]);
  });
});

describe("projectIdsOf", () => {
  it("is each project id the cards carry, once, and no names", () => {
    expect(projectIdsOf([worker("a", WEB.id, WEB.id, "web"), worker("b", WEB.id, "web"), task("c", "proj_line"), task("d", "web"), task("e", null)])).toEqual([WEB.id, "proj_line"]);
  });
});

describe("ProjectList", () => {
  function setup() {
    const projects = fakeProjects([{ ...WEB, path: "/web" }]);
    const log = fakeLog();
    let now = 1_000_000;
    const list = new ProjectList(() => projects, log, () => now);
    return { projects, log, list, later: (ms: number) => (now += ms) };
  }

  it("is read once a minute, and once for boards that ask together", async () => {
    const { projects, list, later } = setup();
    const both = await Promise.all([list.read([WEB.id]), list.read([WEB.id])]);
    expect(both).toEqual([[WEB], [WEB]]);
    await list.read([WEB.id]);
    expect(projects.lists).toBe(1);

    projects.projects[0]!.name = "website";
    later(PROJECTS_FRESH_MS);
    expect(await list.read([WEB.id])).toEqual([{ id: WEB.id, name: "website" }]);
    expect(projects.lists).toBe(2);
  });

  it("is read at once for a project just added, but not again and again for one that is gone", async () => {
    const { projects, list } = setup();
    await list.read([WEB.id]);
    projects.projects.push({ ...API, path: "/api" });
    expect(await list.read([WEB.id, API.id])).toEqual([WEB, API]);
    expect(projects.lists).toBe(2);
    await list.read([WEB.id, "proj_gone"]);
    await list.read([WEB.id, "proj_gone"]);
    expect(projects.lists).toBe(3);
  });

  it("keeps the last list when a read fails, says so once, and tries again a minute later", async () => {
    const { projects, log, list, later } = setup();
    await list.read([WEB.id]);
    projects.listFailure = new Error("bb is busy");
    later(PROJECTS_FRESH_MS);
    expect(await list.read([WEB.id])).toEqual([WEB]);
    expect(await list.read([WEB.id])).toEqual([WEB]);
    expect(projects.lists).toBe(2);
    expect(log.errors).toEqual(["Could not read bb's projects: bb is busy"]);
    projects.listFailure = null;
    later(PROJECTS_FRESH_MS);
    await list.read([WEB.id]);
    expect(projects.lists).toBe(3);
  });
});
