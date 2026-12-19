// @vitest-environment jsdom
/**
 * A card's backlog actions and its Answer box: an action sends its prompt to the first mate, the Answer box —
 * on every card — sends the typed words under the card's id and title, and both wait while another send is out.
 */
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";

import { NO_FILES, type BacklogItem, type CrewSummary, type FleetCard } from "../shared/types";
import { Card } from "./card";
import { answerText } from "./format";

vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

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
    { card: cardOf(item), mateThreadId: "thr_mate", onChanged: () => changed.push(null), holdLabel },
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
  it("shows a held card's actions under the captain's call, most likely first", () => {
    renderCard(backlog());
    expect(screen.getByText("Captain's call:")).toBeTruthy();
    const labels = screen.getAllByRole("button").map((button) => button.textContent);
    expect(labels.slice(0, 2)).toEqual(["Merge", "Wait"]);
  });

  it("puts the hold label setting in front of the hold", () => {
    renderCard(backlog(), undefined, "Needs you");
    expect(screen.getByText("Needs you:")).toBeTruthy();
    expect(screen.queryByText("Captain's call:")).toBeNull();
  });

  it("says Captain's call when no label is given", () => {
    renderCard(backlog(), undefined, undefined);
    expect(screen.getByText("Captain's call:")).toBeTruthy();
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
    expect(actionButton(MERGE)).toBeTruthy();
    expect(answerBox().placeholder).toBe("Tell the first mate about this…");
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
    expect(answerBox().placeholder).toBe("Answer the first mate…");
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
      { card, mateThreadId: "thr_mate", onChanged: () => changed.push(null) },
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
    const item = backlog({ section: "in-flight", hold: null, actions: [], threadId: "thr_worker" });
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

  it("folds a long title and a long hold to three lines, each with the whole text a click away", () => {
    const restore = layOutLongTextAsOverflowing();
    try {
      renderCard(backlog({ title: `Fix login ${LONG}`, hold: `Which one? ${LONG}` }));
      const title = screen.getByText(`Fix login ${LONG}`);
      expect(title.className).toContain("line-clamp-3");
      expect(title.getAttribute("title")).toBe(`Fix login ${LONG}`);

      fireEvent.click(screen.getByRole("button", { name: "Show all of the title" }));
      expect(title.className).not.toContain("line-clamp-3");
      expect(screen.getByRole("button", { name: "Show less of the title" }).getAttribute("aria-expanded")).toBe("true");

      const hold = screen.getByRole("button", { name: "Show all of the Captain's call" });
      expect(hold.previousElementSibling?.className).toContain("line-clamp-3");
      expect(hold.previousElementSibling?.textContent).toBe(`Captain's call: Which one? ${LONG}`);
      fireEvent.click(hold);
      expect(screen.getByRole("button", { name: "Show less of the Captain's call" }).previousElementSibling?.className).not.toContain(
        "line-clamp-3",
      );

      fireEvent.click(screen.getByRole("button", { name: "Show less of the title" }));
      expect(title.className).toContain("line-clamp-3");
    } finally {
      restore();
    }
  });

  it("folds a long latest note too, and opens it whole", () => {
    const restore = layOutLongTextAsOverflowing();
    try {
      renderCard(backlog({ hold: null, kind: "ship", notes: [LONG] }));
      const note = screen.getByRole("button", { name: "Show all of the latest note" });
      expect(note.previousElementSibling?.className).toContain("line-clamp-3");
      fireEvent.click(note);
      expect(screen.getByRole("button", { name: "Show less of the latest note" }).previousElementSibling?.textContent).toBe(`Latest: ${LONG}`);
    } finally {
      restore();
    }
  });

  it("shows no button for text that fits", () => {
    const restore = layOutLongTextAsOverflowing();
    try {
      renderCard(backlog());
      expect(screen.getByText("Choose the database").getAttribute("title")).toBeNull();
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

  it("puts a Files button with the count beside the title of a card that has files", () => {
    renderWithFiles({ taskId: "pick-db", paths: [], count: 3, more: false });
    expect(screen.getByRole("button", { name: "Files of pick-db: 3" })).toBeTruthy();
  });

  it("draws no Files button on a card without files", () => {
    renderWithFiles(NO_FILES);
    expect(screen.queryByRole("button", { name: /^Files of/ })).toBeNull();
  });
});

describe("Card latest note", () => {
  const NOTES = ["started on the phone", "merged main (#206) in; runs 1-3 done"];

  it("shows a queued item's newest note, muted, under its hold", () => {
    renderCard(backlog({ notes: NOTES }));
    const note = screen.getByText("Latest:").parentElement;
    expect(note?.textContent).toBe(`Latest: ${NOTES[1]}`);
    expect(note?.className).toContain("text-muted-foreground");
    expect(note?.className).toContain("line-clamp-3");
    expect(screen.queryByText(NOTES[0] ?? "", { exact: false })).toBeNull();
    const hold = screen.getByText("Captain's call:").parentElement as HTMLElement;
    expect(hold.compareDocumentPosition(note as HTMLElement) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("shows the note without a leading date, and keeps dates elsewhere in it", () => {
    renderCard(backlog({ notes: ["old", "2026-12-18 14:05: merged main in; retry after 2026-12-20"] }));
    expect(screen.getByText("Latest:").parentElement?.textContent).toBe("Latest: merged main in; retry after 2026-12-20");
  });

  it("shows an in-flight item's newest note", () => {
    renderCard(backlog({ section: "in-flight", hold: null, kind: "ship", notes: NOTES }));
    expect(screen.getByText("Latest:").parentElement?.textContent).toBe(`Latest: ${NOTES[1]}`);
  });

  it("shows no note on a Done card, which keeps its outcome", () => {
    renderCard(backlog({ section: "done", hold: null, kind: "ship", actions: [], notes: NOTES, outcome: "merged 2026-09-21" }));
    expect(screen.queryByText("Latest:")).toBeNull();
    expect(screen.getByText("merged 2026-09-21")).toBeTruthy();
  });

  it("shows nothing for an item with no notes, or one from a board read before notes existed", () => {
    renderCard(backlog({ notes: [] }));
    expect(screen.queryByText("Latest:")).toBeNull();
    cleanup();
    const { notes: _dropped, ...older } = backlog();
    renderCard(older as BacklogItem);
    expect(screen.queryByText("Latest:")).toBeNull();
    expect(screen.getByText("Captain's call:")).toBeTruthy();
  });
});
