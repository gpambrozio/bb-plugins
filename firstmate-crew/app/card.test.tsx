// @vitest-environment jsdom
/**
 * A card, closed and opened: what it says, its backlog actions, its Answer box (the typed words go under the
 * card's id and title; both wait while another send is out) and its worker's controls.
 */
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { toast } from "sonner";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { NO_FILES, type BacklogItem, type CrewSummary, type FleetCard } from "../shared/types";
import { Card } from "./card";
import { writeDraft } from "./drafts";
import { answerText } from "./format";
import { stubBrowser } from "./testing/browser";

vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

beforeAll(stubBrowser);
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  // Unsent words outlive a card (`./drafts`); each test starts with none.
  window.localStorage.clear();
});

const MERGE = { label: "Merge", prompt: "Merge https://github.com/you/web/pull/42 once its checks are green" };
const WAIT = { label: "Wait", prompt: "Leave https://github.com/you/web/pull/42 open until Monday" };

function backlog(overrides: Partial<BacklogItem> = {}): BacklogItem {
  return {
    section: "queued",
    id: "pick-db",
    title: "Choose the database",
    project: "web",
    kind: "captain",
    mode: null,
    threadId: null,
    hold: "Postgres or SQLite?",
    notes: [],
    actions: [MERGE, WAIT],
    blockedBy: null,
    since: null,
    url: null,
    reportPath: null,
    outcome: null,
    line: "",
    ...overrides,
  };
}

function cardOf(item: BacklogItem): FleetCard {
  return {
    key: item.id,
    column: item.hold === null ? "queued" : "blocked",
    taskId: item.id,
    title: item.title,
    project: item.project,
    projectId: null,
    kind: item.kind,
    backlog: item,
    crew: null,
    report: null,
    url: null,
    files: NO_FILES,
  };
}

/** `ask` answers `mate.ask`; a promise that has not settled keeps the send in flight. */
function renderCard(item: BacklogItem, ask: () => unknown = () => null, holdLabel?: string) {
  const changed: unknown[] = [];
  const view = renderSlot(
    { component: Card },
    { card: cardOf(item), open: true, mateThreadId: "thr_mate", onChanged: () => changed.push(null), holdLabel },
    { rpc: { "mate.ask": ask } },
  );
  return { ...view, changed };
}

function actionButton(action: { label: string; prompt: string }): HTMLButtonElement {
  return screen.getByRole("button", { name: `${action.label}: send "${action.prompt}" to the first mate` }) as HTMLButtonElement;
}

const answerBox = () => screen.getByRole("textbox", { name: "Answer for pick-db" }) as HTMLTextAreaElement;
const sendButton = () => screen.getByRole("button", { name: "Send" }) as HTMLButtonElement;

describe("Card actions", () => {
  it("shows what a held card asks, and its actions, most likely first and standing out", () => {
    renderCard(backlog());
    expect(screen.getByText("Postgres or SQLite?")).toBeTruthy();
    const answers = screen.getAllByRole("button", { name: /to the first mate$/ });
    expect(answers.map((button) => button.textContent)).toEqual(["Merge", "Wait"]);
    expect(answers[0]!.className).toContain("bg-foreground");
    expect(answers[1]!.className).not.toContain("bg-foreground");
  });

  it("names a held card's mark by the hold label setting, else Captain's call", () => {
    renderCard(backlog(), undefined, "Needs you");
    expect(screen.getByRole("img", { name: "Needs you" })).toBeTruthy();
    cleanup();
    renderCard(backlog(), undefined, undefined);
    expect(screen.getByRole("img", { name: "Captain's call" })).toBeTruthy();
  });

  it("says a decision of the captain's with no words on it is theirs", () => {
    renderCard(backlog({ hold: null }));
    expect(screen.getByText("This is yours to decide.")).toBeTruthy();
  });

  it("sends an action's prompt to the first mate and brings its thread into view", async () => {
    const view = renderCard(backlog());
    fireEvent.click(actionButton(WAIT));
    await waitFor(() => expect(view.changed).toHaveLength(1));
    expect(view.rpcCalls).toEqual([{ method: "mate.ask", input: { text: WAIT.prompt } }]);
    expect(toast.success).toHaveBeenCalledWith("Sent to the first mate.");
    expect(view.navigateCalls).toEqual([{ method: "toThread", threadId: "thr_mate" }]);
  });

  it("shows actions on a card with no hold, and the Answer box there too", () => {
    renderCard(backlog({ hold: null, kind: "ship", actions: [MERGE] }));
    expect(actionButton(MERGE).className).not.toContain("bg-foreground");
    expect(answerBox().placeholder).toBe("Or answer in your own words…");
  });

  it("draws no actions where the item has none", () => {
    renderCard(backlog({ actions: [] }));
    expect(screen.queryByRole("button", { name: /to the first mate$/ })).toBeNull();
    expect(answerBox()).toBeTruthy();
  });

  it("keeps every action and the Answer box disabled while a send is out, and sends once", async () => {
    let land: (value: null) => void = () => {};
    const view = renderCard(backlog(), () => new Promise((resolve) => (land = resolve)));
    fireEvent.click(actionButton(MERGE));
    fireEvent.click(actionButton(MERGE));
    await waitFor(() => expect(actionButton(MERGE).disabled).toBe(true));
    expect(actionButton(WAIT).disabled).toBe(true);
    fireEvent.change(answerBox(), { target: { value: "Postgres" } });
    expect(sendButton().disabled).toBe(true);
    expect(view.rpcCalls).toHaveLength(1);

    land(null);
    await waitFor(() => expect(actionButton(MERGE).disabled).toBe(false));
    expect(sendButton().disabled).toBe(false);
  });

  it("keeps the card as it was, and says why, when the send fails", async () => {
    const view = renderCard(backlog(), () => {
      throw new Error("The first mate is not aboard.");
    });
    fireEvent.change(answerBox(), { target: { value: "Postgres" } });
    fireEvent.click(sendButton());
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("The first mate is not aboard."));
    expect(answerBox().value).toBe("Postgres");
    expect(view.changed).toEqual([]);
    expect(view.navigateCalls).toEqual([]);
  });
});

describe("Answer box", () => {
  it("sends the typed words under the task's id and title, then clears", async () => {
    const view = renderCard(backlog());
    expect(sendButton().disabled).toBe(true);
    fireEvent.change(answerBox(), { target: { value: "  SQLite, for now  " } });
    fireEvent.click(sendButton());
    await waitFor(() => expect(view.changed).toHaveLength(1));
    expect(view.rpcCalls).toEqual([{ method: "mate.ask", input: { text: "pick-db — Choose the database: SQLite, for now" } }]);
    expect(answerBox().value).toBe("");
    expect(view.navigateCalls).toEqual([{ method: "toThread", threadId: "thr_mate" }]);
  });

  it("shuts the line while its send is out, so nothing newer can be typed and lost", async () => {
    let land: (value: null) => void = () => {};
    const view = renderCard(backlog(), () => new Promise((resolve) => (land = resolve)));
    fireEvent.change(answerBox(), { target: { value: "Postgres" } });
    fireEvent.click(sendButton());
    await waitFor(() => expect(answerBox().disabled).toBe(true));
    expect(sendButton().disabled).toBe(true);

    land(null);
    await waitFor(() => expect(view.changed).toHaveLength(1));
    expect(answerBox().disabled).toBe(false);
    expect(answerBox().value).toBe("");
    expect(view.rpcCalls).toEqual([{ method: "mate.ask", input: { text: "pick-db — Choose the database: Postgres" } }]);
  });

  it("sends on Enter", async () => {
    const view = renderCard(backlog({ actions: [] }));
    fireEvent.change(answerBox(), { target: { value: "Postgres" } });
    fireEvent.submit(answerBox().form as HTMLFormElement);
    await waitFor(() => expect(view.changed).toHaveLength(1));
    expect(view.rpcCalls).toEqual([{ method: "mate.ask", input: { text: answerText(backlog(), "Postgres") } }]);
  });

  it("keeps words over several lines and sends them as typed", async () => {
    const view = renderCard(backlog({ actions: [] }));
    fireEvent.change(answerBox(), { target: { value: "Postgres.\nSQLite can wait." } });
    expect(answerBox().value).toBe("Postgres.\nSQLite can wait.");
    fireEvent.click(sendButton());
    await waitFor(() => expect(view.changed).toHaveLength(1));
    expect(view.rpcCalls).toEqual([{ method: "mate.ask", input: { text: answerText(backlog(), "Postgres.\nSQLite can wait.") } }]);
  });

  it("sends when Enter is pressed in the box", async () => {
    const view = renderCard(backlog({ actions: [] }));
    fireEvent.change(answerBox(), { target: { value: "Postgres" } });
    fireEvent.keyDown(answerBox(), { key: "Enter" });
    await waitFor(() => expect(view.changed).toHaveLength(1));
    expect(view.rpcCalls).toEqual([{ method: "mate.ask", input: { text: answerText(backlog(), "Postgres") } }]);
  });

  it("does not send on Shift+Enter, which starts a new line, or on Enter that ends an IME composition", () => {
    const view = renderCard(backlog({ actions: [] }));
    fireEvent.change(answerBox(), { target: { value: "Postgres" } });
    expect(fireEvent.keyDown(answerBox(), { key: "Enter", shiftKey: true })).toBe(true);
    fireEvent.keyDown(answerBox(), { key: "Enter", isComposing: true });
    fireEvent.keyDown(answerBox(), { key: "Enter", keyCode: 229 });
    expect(view.rpcCalls).toEqual([]);
    expect(answerBox().value).toBe("Postgres");
  });

  it("grows with its words and shrinks back once they are sent, where the browser cannot size it itself", async () => {
    // A browser without CSS `field-sizing`; jsdom lays nothing out, so let each line of the value count 16px.
    vi.stubGlobal("CSS", { supports: () => false });
    const scrollHeight = vi
      .spyOn(HTMLTextAreaElement.prototype, "scrollHeight", "get")
      .mockImplementation(function (this: HTMLTextAreaElement) {
        return this.value.split("\n").length * 16;
      });
    try {
      const view = renderCard(backlog({ actions: [] }));
      await waitFor(() => expect(answerBox().style.height).toBe("16px"));
      fireEvent.change(answerBox(), { target: { value: "one\ntwo\nthree" } });
      await waitFor(() => expect(answerBox().style.height).toBe("48px"));
      fireEvent.click(sendButton());
      await waitFor(() => expect(view.changed).toHaveLength(1));
      await waitFor(() => expect(answerBox().style.height).toBe("16px"));
    } finally {
      scrollHeight.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it("shrinks when the words are replaced by as many or more that wrap onto fewer lines, where the browser cannot size it itself", async () => {
    // As a browser does, `scrollHeight` is never below the box's current height, so only a reset lets it shrink.
    // Wrapping stands in as: each "W" ends a line, 16px per line.
    vi.stubGlobal("CSS", { supports: () => false });
    const scrollHeight = vi
      .spyOn(HTMLTextAreaElement.prototype, "scrollHeight", "get")
      .mockImplementation(function (this: HTMLTextAreaElement) {
        const content = (this.value.split("W").length) * 16;
        const height = this.style.height === "auto" ? 0 : parseFloat(this.style.height) || 0;
        return Math.max(content, height);
      });
    try {
      renderCard(backlog({ actions: [] }));
      fireEvent.change(answerBox(), { target: { value: "aWbWc" } });
      await waitFor(() => expect(answerBox().style.height).toBe("48px"));
      // Select all, paste something longer that wraps onto one line.
      fireEvent.change(answerBox(), { target: { value: "abcdefghij" } });
      await waitFor(() => expect(answerBox().style.height).toBe("16px"));
      // Letters typed at the end only add; the box grows without being reset.
      fireEvent.change(answerBox(), { target: { value: "abcdefghijWk" } });
      await waitFor(() => expect(answerBox().style.height).toBe("32px"));
    } finally {
      scrollHeight.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it("shrinks when a space typed inside a long word lets it wrap onto fewer lines, where the browser cannot size it itself", async () => {
    // As a browser does, `scrollHeight` is never below the box's current height, so only a reset lets it shrink.
    // Wrapping stands in as: a word of ten letters or more takes a line of its own, 16px per line.
    vi.stubGlobal("CSS", { supports: () => false });
    const scrollHeight = vi
      .spyOn(HTMLTextAreaElement.prototype, "scrollHeight", "get")
      .mockImplementation(function (this: HTMLTextAreaElement) {
        const content = (1 + this.value.split(/\s+/).filter((word) => word.length >= 10).length) * 16;
        const height = this.style.height === "auto" ? 0 : parseFloat(this.style.height) || 0;
        return Math.max(content, height);
      });
    try {
      renderCard(backlog({ actions: [] }));
      fireEvent.change(answerBox(), { target: { value: "Hold it until the releasenotes are out" } });
      await waitFor(() => expect(answerBox().style.height).toBe("32px"));
      fireEvent.change(answerBox(), { target: { value: "Hold it until the release notes are out" } });
      await waitFor(() => expect(answerBox().style.height).toBe("16px"));
    } finally {
      scrollHeight.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it("leaves the sizing to the browser where it has CSS field-sizing", () => {
    vi.stubGlobal("CSS", { supports: (property: string, value: string) => property === "field-sizing" && value === "content" });
    try {
      renderCard(backlog({ actions: [] }));
      expect(answerBox().style.getPropertyValue("field-sizing")).toBe("content");
      fireEvent.change(answerBox(), { target: { value: "one\ntwo" } });
      expect(answerBox().style.height).toBe("");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("asks a held card's question back as an answer", () => {
    renderCard(backlog());
    expect(answerBox().placeholder).toBe("Or answer in your own words…");
  });

  it("is on a backlog card with no hold and no actions, and sends under its id and title", async () => {
    const view = renderCard(backlog({ hold: null, actions: [] }));
    expect(screen.queryByRole("button", { name: /to the first mate$/ })).toBeNull();
    fireEvent.change(answerBox(), { target: { value: "Start this one next" } });
    fireEvent.click(sendButton());
    await waitFor(() => expect(view.changed).toHaveLength(1));
    expect(view.rpcCalls).toEqual([{ method: "mate.ask", input: { text: "pick-db — Choose the database: Start this one next" } }]);
  });

  it("sends nothing for blank words", () => {
    const view = renderCard(backlog());
    fireEvent.change(answerBox(), { target: { value: "   " } });
    fireEvent.submit(answerBox().form as HTMLFormElement);
    expect(view.rpcCalls).toEqual([]);
  });
});

describe("Notify parent", () => {
  function crewCard(parentNotifications: CrewSummary["parentNotifications"]): FleetCard {
    return {
      ...cardOf(backlog({ hold: null, actions: [], section: "in-flight" })),
      column: "working",
      crew: {
        threadId: "thr_worker",
        title: "Choose the database",
        status: "active",
        pendingInteractions: 0,
        parentNotifications,
        projectId: "proj_web",
        environmentId: "env_w",
        updatedAt: 0,
        task: "pick-db",
        kind: null,
        project: "web",
      },
    };
  }

  function renderCrewCard(parentNotifications: CrewSummary["parentNotifications"]) {
    return renderSlot({ component: Card }, { card: crewCard(parentNotifications), onChanged: () => {} });
  }

  it("says nothing for a worker that tells the first mate everything", () => {
    renderCrewCard("auto");
    expect(screen.queryByText(/Notify parent/)).toBeNull();
  });

  it("flags a worker whose finished turns the first mate isn't told about", () => {
    renderCrewCard("stuck");
    expect(screen.getByText("Notify parent is When stuck: the first mate isn't told when this worker finishes a turn.")).toBeTruthy();
  });

  it("flags a worker the first mate hears nothing from", () => {
    renderCrewCard("off");
    expect(screen.getByText("Notify parent is Off: the first mate isn't told anything about this worker.")).toBeTruthy();
  });
});

describe("Answer box on a crewmate card", () => {
  function workerCard(overrides: { taskId: string | null; backlog: BacklogItem | null; title: string }): FleetCard {
    return {
      key: "thr_worker",
      column: "idle",
      taskId: overrides.taskId,
      title: overrides.title,
      project: "web",
      projectId: null,
      kind: "ship",
      backlog: overrides.backlog,
      crew: {
        threadId: "thr_worker",
        title: overrides.title,
        status: "idle",
        pendingInteractions: 0,
        parentNotifications: "auto",
        projectId: "proj_web",
        environmentId: "env_w",
        updatedAt: 0,
        task: overrides.taskId,
        kind: "ship",
        project: "web",
      },
      report: { state: "done", text: "PR https://github.com/you/web/pull/42" },
      url: "https://github.com/you/web/pull/42",
      files: NO_FILES,
    };
  }

  function renderWorker(card: FleetCard) {
    const changed: unknown[] = [];
    const view = renderSlot(
      { component: Card },
      { card, open: true, mateThreadId: "thr_mate", onChanged: () => changed.push(null) },
      { rpc: { "mate.ask": () => null } },
    );
    return { ...view, changed };
  }

  async function send(view: ReturnType<typeof renderWorker>, name: string, words: string) {
    const box = screen.getByRole("textbox", { name }) as HTMLInputElement;
    expect(box.placeholder).toBe("Tell the first mate about this…");
    fireEvent.change(box, { target: { value: words } });
    fireEvent.click(sendButton());
    await waitFor(() => expect(view.changed).toHaveLength(1));
  }

  it("is on a worker's card with no actions, and sends under its backlog item", async () => {
    const item = backlog({ section: "in-flight", kind: "ship", hold: null, actions: [], threadId: "thr_worker" });
    const view = renderWorker(workerCard({ taskId: "pick-db", backlog: item, title: item.title }));
    expect(screen.queryByRole("button", { name: /to the first mate$/ })).toBeNull();
    await send(view, "Answer for pick-db", "Is the PR green?");
    expect(view.rpcCalls).toEqual([{ method: "mate.ask", input: { text: "pick-db — Choose the database: Is the PR green?" } }]);
  });

  it("sends under the worker's task id when no backlog item matches it", async () => {
    const view = renderWorker(workerCard({ taskId: "crw-picker", backlog: null, title: "Pick the review agent" }));
    await send(view, "Answer for crw-picker", "Merge it");
    expect(view.rpcCalls).toEqual([{ method: "mate.ask", input: { text: "crw-picker — Pick the review agent: Merge it" } }]);
  });

  it("sends under the worker's thread id when it has no task id", async () => {
    const view = renderWorker(workerCard({ taskId: null, backlog: null, title: "A loose worker" }));
    await send(view, "Answer for thr_worker", "What is this one doing?");
    expect(view.rpcCalls).toEqual([{ method: "mate.ask", input: { text: "thr_worker — A loose worker: What is this one doing?" } }]);
  });
});

describe("Long card text", () => {
  /** jsdom lays nothing out; make every box report a height past three lines when its text is long. */
  function layOutLongTextAsOverflowing(): () => void {
    const scroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollHeight");
    const client = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight");
    Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
      configurable: true,
      get(this: HTMLElement) {
        return (this.textContent ?? "").length > 200 ? 400 : 60;
      },
    });
    Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => 60 });
    return () => {
      if (scroll !== undefined) Object.defineProperty(HTMLElement.prototype, "scrollHeight", scroll);
      if (client !== undefined) Object.defineProperty(HTMLElement.prototype, "clientHeight", client);
    };
  }

  const LONG = "Merged main in; runs 1-3 done on the phone, prompts and all. ".repeat(20).trim();

  it("cuts a long title to one line on a closed card, and shows it whole on an open one", () => {
    const card = cardOf(backlog({ title: `Fix login ${LONG}` }));
    const view = renderSlot({ component: Card }, { card, onToggle: () => undefined, onChanged: () => undefined }, { rpc: {} });
    const name = screen.getByText(`Fix login ${LONG}`);
    expect(name.className).toContain("truncate");
    expect(name.closest("button")?.getAttribute("title")).toBe(`Fix login ${LONG}`);
    view.rerender(<Card card={card} open onToggle={() => undefined} onChanged={() => undefined} />);
    expect(screen.getByText(`Fix login ${LONG}`).className).not.toContain("truncate");
  });

  it("folds a long question, and a long note, to three lines, each with the whole text a click away", () => {
    const restore = layOutLongTextAsOverflowing();
    try {
      renderCard(backlog({ hold: `Which one? ${LONG}`, notes: [LONG] }));
      const hold = screen.getByText(`Which one? ${LONG}`);
      expect(hold.className).toContain("line-clamp-3");
      fireEvent.click(screen.getByRole("button", { name: "Show all of the question" }));
      expect(hold.className).not.toContain("line-clamp-3");
      expect(screen.getByRole("button", { name: "Show less of the question" }).getAttribute("aria-expanded")).toBe("true");
      fireEvent.click(screen.getByRole("button", { name: "Show all of the latest note" }));
      expect(screen.getByText(LONG).className).not.toContain("line-clamp-3");
    } finally {
      restore();
    }
  });

  it("shows no button for text that fits", () => {
    const restore = layOutLongTextAsOverflowing();
    try {
      renderCard(backlog());
      expect(screen.getByText("Postgres or SQLite?").getAttribute("title")).toBeNull();
      expect(screen.queryByRole("button", { name: /^Show (all|less) of/ })).toBeNull();
    } finally {
      restore();
    }
  });
});

describe("Files on a card", () => {
  function renderWithFiles(files: FleetCard["files"], mateThreadId: string | null = "thr_mate") {
    return renderSlot({ component: Card }, { card: { ...cardOf(backlog()), files }, mateThreadId, onChanged: () => undefined }, { rpc: {} });
  }

  const THREE = { taskId: "pick-db", paths: [], count: 3, more: false };

  it("gives a closed card that waits on the captain its files, and any other card only when it is open", () => {
    renderWithFiles(THREE);
    expect(screen.getByRole("button", { name: "Files of pick-db: 3" })).toBeTruthy();
    cleanup();
    const card = { ...cardOf(backlog({ hold: null, kind: "ship", actions: [] })), files: THREE };
    const view = renderSlot({ component: Card }, { card, mateThreadId: "thr_mate", onChanged: () => undefined }, { rpc: {} });
    expect(screen.queryByRole("button", { name: /^Files of/ })).toBeNull();
    view.rerender(<Card card={card} open mateThreadId="thr_mate" onChanged={() => undefined} />);
    expect(screen.getByRole("button", { name: "Files of pick-db: 3" }).textContent).toBe("3 files");
  });

  it("draws no Files button on a card without files", () => {
    renderWithFiles(NO_FILES);
    expect(screen.queryByRole("button", { name: /^Files of/ })).toBeNull();
  });
});

describe("Card latest note", () => {
  const NOTES = ["started on the phone", "2026-12-18 14:05: merged main (#206) in; retry after 2026-12-20"];

  it("shows the newest note, without its leading date, on an open card only", () => {
    const card = cardOf(backlog({ notes: NOTES }));
    const view = renderSlot({ component: Card }, { card, onChanged: () => undefined }, { rpc: {} });
    expect(screen.queryByText(/merged main/)).toBeNull();
    view.rerender(<Card card={card} open onChanged={() => undefined} />);
    expect(screen.getByText("merged main (#206) in; retry after 2026-12-20").className).toContain("text-muted-foreground");
    expect(screen.queryByText(NOTES[0]!)).toBeNull();
  });

  it("shows nothing for an item with no notes, or one from a board read before notes existed", () => {
    const { notes: _dropped, ...older } = backlog();
    renderCard(older as BacklogItem);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("Postgres or SQLite?")).toBeTruthy();
  });
});

describe("a card, closed and opened", () => {
  const HELD = backlog({ section: "in-flight" });

  function crewCard(overrides: Partial<FleetCard> = {}, crew: Partial<CrewSummary> = {}): FleetCard {
    return {
      ...cardOf(backlog({ section: "in-flight", hold: null, kind: "ship", actions: [] })),
      column: "idle",
      crew: {
        threadId: "thr_worker",
        title: "Choose the database",
        status: "idle",
        pendingInteractions: 0,
        parentNotifications: "auto",
        projectId: "proj_web",
        environmentId: "env_w",
        updatedAt: Date.now() - 2 * 60 * 60 * 1000,
        task: "pick-db",
        kind: "ship",
        project: "web",
        ...crew,
      },
      report: { state: "done", text: "PR ready" },
      url: "https://github.com/you/web/pull/42",
      ...overrides,
    };
  }

  function renderCrew(card: FleetCard, props: Record<string, unknown> = {}, rpc: Record<string, (input: unknown) => unknown> = {}) {
    const changed: unknown[] = [];
    const view = renderSlot({ component: Card }, { card, mateThreadId: "thr_mate", onChanged: () => changed.push(null), ...props }, { rpc });
    return { ...view, changed };
  }

  async function pick(label: string) {
    fireEvent.pointerDown(screen.getByRole("button", { name: "Worker of pick-db: more actions" }), { button: 0, ctrlKey: false, pointerType: "mouse" });
    fireEvent.click(await screen.findByRole("menuitem", { name: label }));
  }

  it("is a button that says whether it is open, and a region of details only when it is", () => {
    const onToggle = vi.fn();
    const card = crewCard();
    const view = renderCrew(card, { onToggle });
    const name = screen.getByRole("button", { name: /Choose the database/ });
    expect(name.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("textbox")).toBeNull();
    fireEvent.click(name);
    expect(onToggle).toHaveBeenCalledTimes(1);
    view.rerender(<Card card={card} open onToggle={onToggle} mateThreadId="thr_mate" onChanged={() => undefined} />);
    const open = screen.getByRole("button", { name: /Choose the database/ });
    expect(open.getAttribute("aria-expanded")).toBe("true");
    expect(document.getElementById(open.getAttribute("aria-controls") ?? "")).toBeTruthy();
    expect(screen.getByRole("link", { name: "you/web#42" }).getAttribute("href")).toBe("https://github.com/you/web/pull/42");
  });

  it("says what its worker last said and when it stopped; while it works, that those words are from before", () => {
    renderCrew(crewCard());
    expect(screen.getByText(/^Done: PR ready/).textContent).toBe("Done: PR ready 2h ago");
    expect(screen.getByRole("img", { name: "Idle" })).toBeTruthy();
    cleanup();
    renderCrew(crewCard({ column: "working" }, { status: "active" }));
    expect(screen.getByText("Working. Before that: Done: PR ready")).toBeTruthy();
    cleanup();
    renderCrew(crewCard({ column: "working", report: null }, { status: "active" }));
    expect(screen.getByText("Working.")).toBeTruthy();
    cleanup();
    renderCrew(crewCard({ crew: null, report: null }));
    expect(screen.getByText("No worker is running for this item.")).toBeTruthy();
  });

  it("offers the worker's thread when the worker itself waits on an answer", () => {
    const view = renderCrew(crewCard({ column: "blocked" }, { pendingInteractions: 2 }));
    expect(screen.getByText("The worker waits on 2 answers.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open its thread" }));
    expect(view.navigateCalls).toEqual([{ method: "toThread", threadId: "thr_worker" }]);
  });

  it("has the worker's controls in a menu when open, and no menu with nobody on it", async () => {
    renderCrew(crewCard());
    expect(screen.queryByRole("button", { name: /^Worker of/ })).toBeNull();
    cleanup();
    renderCrew(crewCard(), { open: true });
    fireEvent.pointerDown(screen.getByRole("button", { name: "Worker of pick-db: more actions" }), { button: 0, ctrlKey: false, pointerType: "mouse" });
    await screen.findByRole("menu");
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Open thread", "Steer", "Interrupt", "Relaunch", "End"]);
    expect(screen.getByRole("menuitem", { name: "Interrupt" }).getAttribute("aria-disabled")).toBe("true");
    cleanup();
    renderCrew(crewCard({ crew: null }), { open: true });
    expect(screen.queryByRole("button", { name: /^Worker of/ })).toBeNull();
  });

  it("steers the worker from a line that takes the keyboard, and keeps the words when that fails", async () => {
    let fails = true;
    const view = renderCrew(crewCard(), { open: true }, {
      "crew.steer": () => {
        if (fails) throw new Error("The worker is gone.");
        return null;
      },
    });
    await pick("Steer");
    const line = await screen.findByRole("textbox", { name: "Steer the worker of pick-db" });
    await waitFor(() => expect(document.activeElement).toBe(line));
    fireEvent.change(line, { target: { value: " Use Postgres " } });
    const send = screen.getAllByRole("button", { name: "Send" }).at(-1)!;
    fireEvent.click(send);
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("The worker is gone."));
    expect((line as HTMLTextAreaElement).value).toBe(" Use Postgres ");
    fails = false;
    fireEvent.click(send);
    await waitFor(() => expect(screen.queryByRole("textbox", { name: /^Steer/ })).toBeNull());
    expect(view.rpcCalls.at(-1)).toEqual({ method: "crew.steer", input: { threadId: "thr_worker", text: "Use Postgres" } });
    expect(view.changed).toHaveLength(1);
  });

  it("asks before it ends a worker whose task is not done", async () => {
    const view = renderCrew(crewCard(), { open: true }, {
      "crew.end": (input) => {
        const { confirmed } = input as { confirmed: boolean };
        return { ended: confirmed, needsConfirmation: !confirmed };
      },
    });
    await pick("End");
    fireEvent.click(await screen.findByRole("button", { name: "End it" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("The worker was ended."));
    expect(view.rpcCalls.map((call) => call.input)).toEqual([
      { threadId: "thr_worker", confirmed: false },
      { threadId: "thr_worker", confirmed: true },
    ]);
  });

  it("says, closed, that words typed on it were not sent", () => {
    const card = { ...cardOf(HELD) };
    const view = renderCrew(card, { open: true });
    fireEvent.change(screen.getByRole("textbox", { name: "Answer for pick-db" }), { target: { value: "SQLite, for now" } });
    view.rerender(<Card card={card} mateThreadId="thr_mate" onChanged={() => undefined} />);
    expect(screen.getByText("Not sent: SQLite, for now")).toBeTruthy();
  });

  it("mentions an unsent Steer line only while there is a worker to send it to", () => {
    writeDraft(window.localStorage, "pick-db", "worker", { kind: "steer", text: "Rebase first" });
    renderCrew(crewCard());
    expect(screen.getByText("Not sent: Rebase first")).toBeTruthy();
    cleanup();
    renderCrew(crewCard({ crew: null }));
    expect(screen.queryByText(/^Not sent/)).toBeNull();
  });
});
