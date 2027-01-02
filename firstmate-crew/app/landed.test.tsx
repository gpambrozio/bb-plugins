// @vitest-environment jsdom
/**
 * What has landed, folded away at the foot of the board: an item opens to its links, files and threads, archived
 * ones included, and a box to ask the first mate about it. Its threads are asked for only then.
 */
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import type { FleetCard, TaskThreads } from "../shared/types";
import { Board } from "./board";
import { stubBrowser } from "./testing/browser";
import { card, fleet } from "./testing/fleet";

vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn(), info: vi.fn() }) }));

beforeAll(stubBrowser);
afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

const LOGIN = card("login", "done", {
  item: {
    outcome: "merged 2026-12-31",
    notes: ["old", "2026-12-31: on the captain's word"],
    threadId: "thr_a",
    line: "login - Fix login https://github.com/you/web/pull/42 (note: design https://claude.ai/artifact/AbC)",
  },
  files: { taskId: "login", paths: [], count: 2, more: false },
});
const DEPS = card("deps", "done", { item: { outcome: "done 2026-12-30" } });

function renderLanded(threads: () => TaskThreads | Promise<TaskThreads>, cards: FleetCard[] = [LOGIN, DEPS]) {
  const view = renderSlot({ component: Board }, { fleet: fleet(cards), mateThreadId: "thr_mate", onChanged: () => undefined }, { rpc: { "task.threads": threads, "mate.ask": () => null } });
  fireEvent.click(screen.getByRole("button", { name: /^Landed/ }));
  return view;
}
const name = (title: string) => screen.getByRole("button", { name: new RegExp(title) });
const at = Date.now() - 3 * 60 * 60 * 1000;

describe("landed tasks", () => {
  it("are folded to a count, and listed with how each ended, asking for no threads", () => {
    const view = renderLanded(() => ({ threads: [], gone: false }));
    expect(screen.getByRole("button", { name: /^Landed/ }).textContent).toBe("Landed2");
    expect(name("Task login").textContent).toContain("merged 2026-12-31 · web");
    expect(name("Task login").getAttribute("aria-expanded")).toBe("false");
    expect(view.rpcCalls).toEqual([]);
  });

  it("draw nothing when nothing has landed", () => {
    renderSlot({ component: Board }, { fleet: fleet([]), mateThreadId: "thr_mate", onChanged: () => undefined }, { rpc: {} });
    expect(screen.queryByRole("button", { name: /^Landed/ })).toBeNull();
  });

  it("open to their note, links, files and threads, and go to an archived thread", async () => {
    const view = renderLanded(() => ({ threads: [{ threadId: "thr_a", title: "Fix login", archived: true, at }], gone: false }));
    fireEvent.click(name("Task login"));
    expect(screen.getByText("on the captain's word")).toBeTruthy();
    expect(within(screen.getByRole("list", { name: "Links" })).getAllByRole("link").map((link) => [link.textContent, link.getAttribute("href")])).toEqual([
      ["you/web#42", "https://github.com/you/web/pull/42"],
      ["Artifact", "https://claude.ai/artifact/AbC"],
    ]);
    expect(screen.getByRole("button", { name: "Files of login: 2" })).toBeTruthy();
    const thread = await screen.findByRole("button", { name: /Fix login.*archived 3h ago/ });
    expect(view.rpcCalls).toEqual([{ method: "task.threads", input: { taskId: "login", threadId: "thr_a" } }]);
    fireEvent.click(thread);
    expect(view.navigateCalls).toEqual([{ method: "toThread", threadId: "thr_a" }]);
  });

  it("ask the first mate about them under their id and title", async () => {
    const view = renderLanded(() => ({ threads: [], gone: false }));
    fireEvent.click(name("Task login"));
    const box = screen.getByRole("textbox", { name: "Answer for login" }) as HTMLTextAreaElement;
    expect(box.placeholder).toBe("Ask the first mate about this…");
    fireEvent.change(box, { target: { value: "Is it released?" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(view.rpcCalls).toContainEqual({ method: "mate.ask", input: { text: "login — Task login: Is it released?" } }));
  });

  it.each<[string, TaskThreads, string]>([
    ["its only thread is gone", { threads: [], gone: true }, "Its thread is gone: it was deleted in bb."],
    ["one of its threads is gone", { threads: [{ threadId: "thr_b", title: "Review", archived: false, at }], gone: true }, "Another thread of this task is gone: it was deleted in bb."],
    ["it never had one", { threads: [], gone: false }, "bb has no thread for this task."],
  ])("say plainly when %s", async (_when, result, words) => {
    renderLanded(() => result);
    fireEvent.click(name("Task login"));
    expect(await screen.findByText(words)).toBeTruthy();
  });

  it("say why when the threads cannot be looked for, and keep the rest", async () => {
    renderLanded(() => Promise.reject(new Error("bb did not answer")));
    fireEvent.click(name("Task login"));
    expect((await screen.findByRole("alert")).textContent).toBe("Could not look for its threads: bb did not answer");
    expect(screen.getByRole("link", { name: "you/web#42" })).toBeTruthy();
  });

  it("read a line from an older copy of the plugin, which has none", async () => {
    const { line: _dropped, ...backlog } = LOGIN.backlog!;
    renderLanded(() => ({ threads: [], gone: false }), [{ ...LOGIN, backlog: backlog as never, url: "https://github.com/you/web/pull/42", files: undefined as never }]);
    fireEvent.click(name("Task login"));
    expect(screen.getByRole("link", { name: "you/web#42" })).toBeTruthy();
    expect(await screen.findByText("bb has no thread for this task.")).toBeTruthy();
  });
});
