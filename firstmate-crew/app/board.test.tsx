// @vitest-environment jsdom
/** The board as a whole: shelves and folds, the counts that filter, one open card, two columns, the charter notice and the watches. */
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import type { Fleet, FleetCard, WatchSummary } from "../shared/types";
import { Board } from "./board";
import { stubBrowser } from "./testing/browser";
import { card, fleet, held } from "./testing/fleet";

vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn(), info: vi.fn() }) }));

beforeAll(stubBrowser);
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

function renderBoard(board: Fleet, rpc: Record<string, (input: unknown) => unknown> = {}) {
  return renderSlot({ component: Board }, { fleet: board, mateThreadId: "thr_mate", onChanged: () => undefined }, { rpc });
}

const shelf = (name: string) => screen.getByRole("region", { name });
const shown = (root: HTMLElement = document.body) => within(root).queryAllByRole("article").map((each) => each.getAttribute("aria-label"));
const count = (label: string) => screen.getByRole("button", { name: new RegExp(`^${label}: `) });

const WORK = [held("merge"), card("build", "working"), card("later", "queued"), card("broke", "failed", { project: "api" }), card("docs", "idle", { project: "api" })];

describe("the board's shelves", () => {
  it("stand by project, each heading saying what waits, what is in trouble and what runs", () => {
    renderBoard(fleet(WORK));
    expect(shown(shelf("web"))).toEqual(["Task merge", "Task build", "Task later"]);
    expect(shown(shelf("api"))).toEqual(["Task broke", "Task docs"]);
    expect(within(shelf("web")).getByRole("heading", { level: 3 }).textContent).toBe("web1 for you1 running");
    expect(within(shelf("api")).getByRole("heading", { level: 3 }).textContent).toBe("api1 in trouble0 running");
  });

  it("fold without hiding what waits on the captain or is in trouble, and stay folded for the next board", () => {
    renderBoard(fleet(WORK));
    fireEvent.click(within(shelf("web")).getByRole("button", { name: /^web/ }));
    expect(shown(shelf("web"))).toEqual(["Task merge"]);
    expect(within(shelf("web")).getByRole("button", { name: /^web/ }).getAttribute("aria-expanded")).toBe("false");
    cleanup();

    renderBoard(fleet(WORK));
    expect(shown(shelf("web"))).toEqual(["Task merge"]);
    fireEvent.click(screen.getByRole("button", { name: "2 others folded away: Task build, Task later" }));
    expect(shown(shelf("web"))).toHaveLength(3);
  });

  it("keep a fold made before bb's project for the name was known, until it is changed", () => {
    renderBoard(fleet(WORK));
    fireEvent.click(within(shelf("web")).getByRole("button", { name: /^web/ }));
    cleanup();

    const known = fleet(WORK.map((each) => (each.project === "web" ? { ...each, projectId: "proj_web1" } : each)));
    renderBoard(known);
    expect(shown(shelf("web"))).toEqual(["Task merge"]);
    fireEvent.click(within(shelf("web")).getByRole("button", { name: /^web/ }));
    cleanup();

    renderBoard(known);
    expect(shown(shelf("web"))).toHaveLength(3);
  });

  it("start folded on a board with many tasks", () => {
    renderBoard(fleet([held("merge"), ...Array.from({ length: 15 }, (_, index) => card(`t${index}`, "queued"))]));
    expect(shown()).toEqual(["Task merge"]);
  });

  it("keep the note of a card that could not be drawn in sight when its shelf is folded", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const broken = { ...card("odd", "queued"), crew: undefined } as unknown as FleetCard;
    broken.backlog!.actions = undefined as never;
    broken.crew = null;
    renderBoard(fleet([broken, card("fine", "queued")]));
    expect(screen.getByRole("alert").textContent).toContain("Task odd: this card could not be drawn.");
    fireEvent.click(within(shelf("web")).getByRole("button", { name: /^web/ }));
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(shown()).toEqual([]);
  });

  it("name the project on the cards of the shelf that projects with one task share", () => {
    renderBoard(fleet([card("a", "idle", { project: "web" }), card("b", "idle", { project: "web" }), card("c", "idle", { project: "docs" })]));
    expect(within(shelf("One task each")).getByText("docs")).toBeTruthy();
    expect(within(shelf("web")).getAllByText("web")).toHaveLength(1);
  });
});

describe("the counts at the top", () => {
  it("leave only the cards they count, and say when there are none", () => {
    renderBoard(fleet([held("merge"), card("build", "working")]));
    expect(["All", "For you", "Running", "Trouble"].map((label) => count(label).getAttribute("aria-label"))).toEqual(["All: 2", "For you: 1", "Running: 1", "Trouble: 0"]);
    fireEvent.click(count("For you"));
    expect(count("For you").getAttribute("aria-pressed")).toBe("true");
    expect(shown()).toEqual(["Task merge"]);
    fireEvent.click(count("Trouble"));
    expect(screen.getByText("Nothing here now.")).toBeTruthy();
    fireEvent.click(count("All"));
    expect(shown()).toHaveLength(2);
  });

  it("do not count what has landed", () => {
    renderBoard(fleet([card("old", "done")]));
    expect(count("All").getAttribute("aria-label")).toBe("All: 0");
  });
});

describe("an open card", () => {
  const open = (title: string) => screen.getByRole("button", { name: new RegExp(title) });

  it("is one at a time, and still open after a thread switch", () => {
    renderBoard(fleet(WORK));
    fireEvent.click(open("Task build"));
    fireEvent.click(open("Task later"));
    expect(open("Task build").getAttribute("aria-expanded")).toBe("false");
    expect(open("Task later").getAttribute("aria-expanded")).toBe("true");
    cleanup();
    renderBoard(fleet(WORK));
    expect(open("Task later").getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(open("Task later"));
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("leads to the card it waits for, past a filter and a fold, and puts the keyboard there", () => {
    const first = card("first", "working", { project: "api" });
    const second = held("second", { item: { blockedBy: "first" } });
    renderBoard(fleet([first, card("other", "idle", { project: "api" }), second, card("more", "idle")]));
    fireEvent.click(within(shelf("api")).getByRole("button", { name: /^api/ }));
    fireEvent.click(count("For you"));
    fireEvent.click(open("Task second"));
    fireEvent.click(screen.getByRole("button", { name: "Task first" }));
    expect(count("All").getAttribute("aria-pressed")).toBe("true");
    expect(open("Task first").getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(open("Task first"));
  });
});

describe("the board's width", () => {
  it("decides between one column and two, and an opened card moves no shelf", () => {
    const width = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(900);
    renderBoard(fleet(WORK));
    const columns = () => [shelf("web").parentElement, shelf("api").parentElement];
    expect(columns()[0]).not.toBe(columns()[1]);
    fireEvent.click(screen.getByRole("button", { name: /Task build/ }));
    expect(columns()[0]).not.toBe(columns()[1]);
    cleanup();
    width.mockReturnValue(400);
    renderBoard(fleet(WORK));
    expect(columns()[0]).toBe(columns()[1]);
  });
});

describe("the charter notice", () => {
  it("shows only when the charter is outdated, and Done acknowledges it", async () => {
    renderBoard(fleet([]));
    expect(screen.queryByRole("button", { name: "Compare" })).toBeNull();
    cleanup();
    const view = renderBoard(fleet([], { charter: { edited: true, outdated: true } }), { "charter.acknowledge": () => null });
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(view.rpcCalls).toEqual([{ method: "charter.acknowledge", input: {} }]));
    await act(async () => undefined);
  });
});

describe("the watches", () => {
  function watch(name: string, overrides: Partial<WatchSummary> = {}): WatchSummary {
    return {
      name,
      schedule: "*/5 * * * *",
      enabled: true,
      invalid: null,
      running: false,
      lastRunAt: null,
      lastResult: "silent",
      lastOutput: null,
      lastOutputAt: null,
      lastError: null,
      builtIn: false,
      outdated: false,
      ...overrides,
    };
  }

  it("fold to one line that says how many are on, or failing; one that is off does not count", () => {
    renderBoard(fleet([], { watches: [watch("pr-watch"), watch("idle", { enabled: false, lastResult: "failed" })] }));
    expect(screen.getByRole("button", { name: /Watches/ }).textContent).toBe("Watches1 on");
    expect(screen.queryByRole("switch")).toBeNull();
    cleanup();
    renderBoard(fleet([], { watches: [watch("pr-watch", { lastResult: "failed", lastError: "no answer" })] }));
    expect(screen.getByRole("button", { name: /Watches/ }).textContent).toBe("Watches1 watch failing");
  });

  it("show each one's schedule, trouble, outdated mark, last output and switch when opened", async () => {
    const view = renderBoard(fleet([], { watches: [watch("pr-watch", { lastResult: "failed", lastError: "no answer", outdated: true, lastOutput: "asking GitHub" })] }), {
      "watch.toggle": () => [],
    });
    fireEvent.click(screen.getByRole("button", { name: /Watches/ }));
    expect(screen.getByText("no answer")).toBeTruthy();
    expect(screen.getByText("outdated")).toBeTruthy();
    expect(screen.queryByText("asking GitHub")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Last output of pr-watch" }));
    expect(screen.getByText("asking GitHub")).toBeTruthy();
    fireEvent.click(screen.getByRole("switch", { name: "pr-watch" }));
    await waitFor(() => expect(view.rpcCalls).toEqual([{ method: "watch.toggle", input: { name: "pr-watch", enabled: false } }]));
  });
});
