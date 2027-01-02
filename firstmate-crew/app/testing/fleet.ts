/** Cards and boards for the app's tests, each with plain defaults. */
import { NO_FILES, type BacklogItem, type ColumnId, type CrewSummary, type Fleet, type FleetCard } from "../../shared/types";

export function item(id: string, overrides: Partial<BacklogItem> = {}): BacklogItem {
  return {
    section: "queued",
    id,
    title: `Task ${id}`,
    project: "web",
    kind: "ship",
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
    line: id,
    ...overrides,
  };
}

export function crew(overrides: Partial<CrewSummary> = {}): CrewSummary {
  return {
    threadId: "thr_worker",
    title: null,
    status: "idle",
    pendingInteractions: 0,
    parentNotifications: "auto",
    projectId: "proj_web",
    environmentId: null,
    updatedAt: 0,
    task: null,
    kind: null,
    project: null,
    ...overrides,
  };
}

/** A card of this column; `project` null is a task of no project. */
export function card(id: string, column: ColumnId, overrides: Partial<FleetCard> & { item?: Partial<BacklogItem> } = {}): FleetCard {
  const { item: fields, ...rest } = overrides;
  const project = rest.project === undefined ? "web" : rest.project;
  const backlog = item(id, { project, section: column === "done" ? "done" : column === "queued" ? "queued" : "in-flight", ...fields });
  return { key: `backlog:${id}`, column, taskId: id, title: backlog.title, project, projectId: null, kind: backlog.kind, backlog, crew: null, report: null, url: backlog.url, files: NO_FILES, ...rest };
}

/** A card the first mate holds for the captain. */
export function held(id: string, overrides: Parameters<typeof card>[2] = {}): FleetCard {
  return card(id, "blocked", { ...overrides, item: { hold: `${id}?`, ...overrides.item } });
}

export function fleet(cards: FleetCard[], overrides: Partial<Fleet> = {}): Fleet {
  return {
    home: "/h",
    homeReady: true,
    mate: { threadId: "thr_mate", status: "idle", title: "First mate" },
    mateMissing: false,
    cards,
    suggestions: [],
    charter: { edited: false, outdated: false },
    watches: [],
    holdLabel: "Captain's call",
    ...overrides,
  };
}
