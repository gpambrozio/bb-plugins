// @vitest-environment jsdom
/**
 * The board stands whatever one card brings. The captain's board crashed whole ("plugin firstmate-crew
 * crashed") the moment 0.12.0 was installed over 0.11.0 with the FirstMate tab open: bb kept the board the
 * old copy had read, whose cards and suggestions have no `files`, and the new Files button read
 * `files.count` from it. These boards are shaped like the captain's: a crewmate on a backlog task with a
 * merge to decide, a captain's decision naming its report, a long Done line, a suggestion naming a file by
 * its absolute path.
 */
import { cleanup, screen, waitFor } from "@testing-library/react";
import { renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Fleet, FleetCard } from "../shared/types";
import { Panel } from "./panel";

vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }));

// Every Files list fails to draw here; only the button may go.
vi.mock("../components/ui/popover", () => {
  const fail = () => {
    throw new Error("the popover is not there");
  };
  return { Popover: fail, PopoverTrigger: fail, PopoverContent: fail };
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  window.localStorage.clear();
});

const FILES = { taskId: "voice-plugin", paths: ["data/voice-plugin/steer-screenshots.md"], count: 36, more: false };

const CREW_CARD: FleetCard = {
  key: "crew:thr_voice",
  column: "idle",
  taskId: "voice-plugin",
  title: "A voice plugin that speaks first with a brief thread list",
  project: "bb-plugins",
  projectId: null,
  kind: "ship",
  backlog: {
    section: "in-flight",
    id: "voice-plugin",
    title: "A voice plugin that speaks first with a brief thread list",
    project: "bb-plugins",
    kind: "ship",
    mode: "reviewed-PR",
    threadId: "thr_voice",
    hold: "merge bb-plugins#130? merging publishes voice-pilot 0.1.0",
    notes: [],
    actions: [{ label: "Merge now", prompt: "Merge https://github.com/you/bb-plugins/pull/130" }],
    blockedBy: null,
    since: "2026-11-23",
    url: "https://github.com/you/bb-plugins/pull/130",
    reportPath: null,
    outcome: null,
    line: "voice-plugin - A voice plugin that speaks first with a brief thread list",
  },
  crew: {
    threadId: "thr_voice",
    title: "voice-plugin: own voice plugin",
    status: "idle",
    pendingInteractions: 0,
    parentNotifications: "auto",
    projectId: "proj_plugins",
    environmentId: "env_voice",
    updatedAt: 0,
    task: "voice-plugin",
    kind: "ship",
    project: "bb-plugins",
  },
  report: { state: "done", text: "voice-pilot updated, settings unchanged" },
  url: "https://github.com/you/bb-plugins/pull/130",
  files: FILES,
};

const DECISION_CARD: FleetCard = {
  key: "backlog:queued:shell-phase-3-decisions:3",
  column: "blocked",
  taskId: "shell-phase-3-decisions",
  title: "Shell phase 3: the 12 decisions in section 7",
  project: null,
  projectId: null,
  kind: "captain",
  backlog: {
    section: "queued",
    id: "shell-phase-3-decisions",
    title: "Shell phase 3: the 12 decisions in section 7",
    project: null,
    kind: "captain",
    mode: null,
    threadId: null,
    hold: "phase 3 decisions; go with the recommendations?",
    notes: [],
    actions: [{ label: "Go with recommendations", prompt: "Accept all 12 recommendations in /home/firstmate/data/scout-shell/report.md" }],
    blockedBy: null,
    since: null,
    url: null,
    reportPath: "data/scout-shell/report.md",
    outcome: null,
    line: "shell-phase-3-decisions - Shell phase 3: the 12 decisions in data/scout-shell/report.md",
  },
  crew: null,
  report: null,
  url: null,
  files: { taskId: "shell-phase-3-decisions", paths: ["data/scout-shell/report.md"], count: 1, more: false },
};

const DONE_CARD: FleetCard = {
  key: "backlog:done:sheet-overlap:10",
  column: "done",
  taskId: "sheet-overlap",
  title: "Sheets covered by the toolbar (merged 2026-12-03; found: a fresh install crashes at launch, not fixed)",
  project: null,
  projectId: null,
  kind: null,
  backlog: {
    section: "done",
    id: "sheet-overlap",
    title: "Sheets covered by the toolbar (merged 2026-12-03; found: a fresh install crashes at launch, not fixed)",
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
    line: "sheet-overlap - Sheets covered by the toolbar",
  },
  crew: null,
  report: null,
  url: null,
  files: { taskId: "sheet-overlap", paths: [], count: 21, more: false },
};

const BOARD: Fleet = {
  home: "/home/firstmate",
  homeReady: true,
  mate: { threadId: "thr_mate", status: "active", title: "FirstMate" },
  mateMissing: false,
  cards: [CREW_CARD, DECISION_CARD, DONE_CARD],
  suggestions: [
    {
      label: "Phase 3 with recommendations",
      prompt: "Accept all 12 recommendations in section 7 of /home/firstmate/data/scout-shell/report.md",
      files: { taskId: null, paths: ["data/scout-shell/report.md"], count: 1, more: false },
    },
  ],
  charter: { edited: false, outdated: false },
  watches: [],
  holdLabel: "Captain's call",
};

/** The same board as plugin 0.11.0 read it: no `files` on anything, no backlog `line`. */
function asOldCopyReadIt(board: Fleet): Fleet {
  const old = structuredClone(board) as unknown as {
    cards: Array<{ files?: unknown; backlog: { line?: unknown } | null }>;
    suggestions: Array<{ files?: unknown }>;
  };
  for (const card of old.cards) {
    delete card.files;
    if (card.backlog !== null) delete card.backlog.line;
  }
  for (const suggestion of old.suggestions) delete suggestion.files;
  return old as unknown as Fleet;
}

function renderBoard(board: Fleet) {
  return renderSlot({ component: Panel }, { threadId: "thr_mate" }, { rpc: { "fleet.load": () => board } });
}

describe("a board the Files button cannot use", () => {
  it("draws every card and suggestion of a board read by 0.11.0, with no Files buttons", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    renderBoard(asOldCopyReadIt(BOARD));
    await waitFor(() => expect(screen.getByText("Shell phase 3: the 12 decisions in section 7")).toBeTruthy());
    expect(screen.getAllByText("A voice plugin that speaks first with a brief thread list").length).toBeGreaterThan(0);
    expect(screen.getByText("Phase 3 with recommendations")).toBeTruthy();
    expect(screen.queryAllByRole("button", { name: /^Files of / })).toEqual([]);
    expect(screen.queryAllByRole("alert")).toEqual([]);
    expect(errors).not.toHaveBeenCalled();
  });

  it("takes only the Files button away when its list cannot be drawn", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    renderBoard(BOARD);
    await waitFor(() => expect(screen.getByText("Shell phase 3: the 12 decisions in section 7")).toBeTruthy());
    expect(screen.getByRole("button", { name: /^Go with recommendations: send/ })).toBeTruthy();
    expect(screen.getByText("Phase 3 with recommendations")).toBeTruthy();
    expect(screen.queryAllByRole("button", { name: /^Files of / })).toEqual([]);
    expect(screen.queryAllByRole("alert")).toEqual([]);
    expect(errors.mock.calls.some(([message]) => String(message).startsWith("FirstMate: the Files of "))).toBe(true);
  });

  it("puts a note in place of a card that cannot be drawn, and keeps the others", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    // A backlog item with no actions list, which the card reads as a list.
    const broken = structuredClone(DECISION_CARD) as unknown as { backlog: { actions?: unknown } };
    delete broken.backlog.actions;
    renderBoard({ ...BOARD, cards: [CREW_CARD, broken as unknown as FleetCard] });
    const note = await screen.findByRole("alert");
    expect(note.textContent).toContain("Shell phase 3: the 12 decisions in section 7");
    expect(note.textContent).toContain("this card could not be drawn");
    expect(screen.getAllByText("A voice plugin that speaks first with a brief thread list").length).toBeGreaterThan(0);
    expect(screen.getByText("Phase 3 with recommendations")).toBeTruthy();
  });
});
