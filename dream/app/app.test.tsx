// @vitest-environment jsdom
/**
 * The app against a fake server: the page lists a project with why it is due, its warnings and a
 * waiting dry run, says the schedule is off, and shows a dream's summary in the history. Also the
 * boundaries a build does not check: the app takes the SDK root and the contract as types only, and
 * every icon it names is one bb draws.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import type { PluginNavPanelProps } from "@get-bb/plugin-sdk/app";
import { renderSlot, type PluginRpcTestHandlers } from "@get-bb/plugin-sdk/testing/app";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { RpcContract } from "../shared/contract";
import { DEFAULT_CHOICES, DREAM_CHANGED, type Overview, type RunRecord, type Waiting, type WaitingProposal } from "../shared/contract-types";
import { DreamPage } from "./dream-page";
import { REFRESH_MS } from "./use-dream";
import { useWaitingBadge } from "./waiting-badge";
import { BB_ICON_NAMES } from "./testing/bb-icon-names";

/** Lets every answer already given reach the screen: promises settle before the next timer, however slow the machine. */
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));

afterEach(() => cleanup());

const root = join(import.meta.dirname, "..");
const appFiles = ["app.tsx", "shared/contract-types.ts", "shared/types.ts", "shared/gate.ts", "shared/format.ts", "shared/window.ts", "shared/filters.ts", "shared/line-diff.ts", "shared/edit-start.ts", ...readdirSync(join(root, "app")).filter((name) => /\.tsx?$/.test(name) && !name.includes(".test.")).map((name) => join("app", name))];

const overview: Overview = {
  host: { id: "host_1", name: "Studio", connected: true },
  hosts: [{ id: "host_1", name: "Studio", connected: true }],
  choices: DEFAULT_CHOICES,
  schedule: { enabled: false, windowStart: "01:00", windowEnd: "06:00", inWindow: false, nextChange: null, lastSweepAt: null },
  alwaysDryRun: false,
  active: null,
  error: null,
  projects: [
    {
      projectId: "proj_app",
      name: "app",
      checkout: "/repos/app",
      enabled: true,
      memory: {
        dir: "/home/agent-memory/app",
        source: "projectSettings",
        configured: "~/agent-memory/app",
        defaultDir: "/home/.claude/projects/-repos-app/memory",
        autoMemoryEnabled: true,
        warnings: ["The default memory folder still holds 3 .md files; Dream leaves it alone."],
        files: 12,
        indexLines: 40,
        indexBytes: 3000,
      },
      gate: { due: false, code: "proposal-pending", reason: "A dry-run proposal waits to be applied or discarded.", lastDreamAt: null, sessionsSince: 9, daysSince: 3 },
      folders: 4,
      sessions: 20,
      inPlace: false,
      pendingProposal: {
        stamp: "20261117T010500000Z",
        createdAt: Date.UTC(2026, 10, 17, 1, 5),
        status: "ready",
        changes: { added: ["ci.md"], changed: ["build.md", "MEMORY.md"], deleted: [] },
        dir: "/data/proposals/proj_app/20261117T010500000Z",
        edits: 0,
        revision: 3,
      },
      lastBackup: null,
    },
  ],
};

const run: RunRecord = {
  runId: "abc",
  projectId: "proj_app",
  projectName: "app",
  hostId: "host_1",
  mode: "dry-run",
  trigger: "schedule",
  startedAt: Date.UTC(2026, 10, 17, 1, 5),
  endedAt: Date.UTC(2026, 10, 17, 1, 15),
  outcome: "proposed",
  threadId: "thr_dream",
  changes: { added: ["ci.md"], changed: ["build.md"], deleted: [] },
  summary: "Merged the build notes. **CLAUDE.md to check:** none.",
  backup: null,
  proposal: "20261117T010500000Z",
  error: null,
};

function stubs(handlers: Partial<PluginRpcTestHandlers<RpcContract>>): PluginRpcTestHandlers<RpcContract> {
  return handlers as PluginRpcTestHandlers<RpcContract>;
}

describe("the Dream page", () => {
  it("shows a project's memory, why it is waiting, its warnings and dry run, and the history", async () => {
    const applied: unknown[] = [];
    renderSlot<PluginNavPanelProps, RpcContract>({ component: DreamPage }, { subPath: "" }, {
      rpc: stubs({
        overview: () => overview,
        history: () => [run],
        apply: (input) => {
          applied.push(input);
          return { stamp: run.proposal as string, changes: run.changes as NonNullable<RunRecord["changes"]>, backup: "20261117T090000000Z" };
        },
      }),
    });
    expect(await screen.findByText("app")).toBeTruthy();
    expect(screen.getByText(/The schedule is off/)).toBeTruthy();
    expect(screen.getByText("Proposal waiting")).toBeTruthy();
    expect(screen.getByText("/home/agent-memory/app")).toBeTruthy();
    expect(screen.getByText("Sessions (never dreamed: all count)")).toBeTruthy();
    expect(screen.getByText(/still holds 3 .md files/)).toBeTruthy();
    expect(screen.getByText(/would update 2, add 1 memory files/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Dream now/ }).hasAttribute("disabled")).toBe(true);

    // The card applies the dry run and the edits it shows, so one changed elsewhere since is refused.
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(applied).toEqual([{ projectId: "proj_app", stamp: "20261117T010500000Z", revision: 3 }]));

    fireEvent.click(screen.getByRole("tab", { name: /History/ }));
    fireEvent.click(await screen.findByRole("button", { expanded: false }));
    expect(await screen.findByText(/Merged the build notes/)).toBeTruthy();
    expect(screen.getByText("+ ci.md")).toBeTruthy();
  });

  it("discards the dry run the card shows, not whichever waits by then", async () => {
    const discarded: unknown[] = [];
    renderSlot<PluginNavPanelProps, RpcContract>({ component: DreamPage }, { subPath: "" }, {
      rpc: stubs({
        overview: () => overview,
        history: () => [],
        discard: (input) => {
          discarded.push(input);
          return { stamp: input.stamp as string };
        },
      }),
    });
    fireEvent.click(await screen.findByRole("button", { name: "Discard" }));
    await waitFor(() => expect(discarded).toEqual([{ projectId: "proj_app", stamp: "20261117T010500000Z" }]));
  });

  it("shows the project as it now is when the card's Apply is refused", async () => {
    let overviews = 0;
    renderSlot<PluginNavPanelProps, RpcContract>({ component: DreamPage }, { subPath: "" }, {
      rpc: stubs({
        overview: () => {
          overviews++;
          return overview;
        },
        history: () => [],
        apply: () => {
          throw new Error("The edits to the dry run from 20261117T010500000Z changed since you reviewed it.");
        },
      }),
    });
    fireEvent.click(await screen.findByRole("button", { name: "Apply" }));
    const before = overviews;
    await waitFor(() => expect(overviews).toBeGreaterThan(before));
  });
});

describe("the proposal view", () => {
  const diff = (baseChanged: boolean) => ({
    stamp: "20261117T010500000Z",
    createdAt: Date.UTC(2026, 10, 17, 1, 5),
    summary: "Fixed the build tool.",
    changes: { added: ["ci.md"], changed: ["MEMORY.md"], deleted: [] },
    files: [
      { path: "MEMORY.md", kind: "changed" as const, current: "- [Build](build.md) — make\n", proposed: "- [Build](build.md) — ninja\n", baseChanged, truncated: false },
      { path: "ci.md", kind: "added" as const, current: null, proposed: "ci runs nightly\n", baseChanged: false, truncated: false },
    ],
    danglingLinks: [] as Array<{ file: string; link: string }>,
    target: "/home/owner/.claude/projects/-app/memory",
  });

  it("opens from the project, shows the counts and each file's diff, and applies from there", async () => {
    const applied: Array<string | undefined> = [];
    renderSlot<PluginNavPanelProps, RpcContract>({ component: DreamPage }, { subPath: "proj_app" }, {
      rpc: stubs({
        overview: () => overview,
        history: () => [],
        proposal: () => diff(false),
        apply: ({ stamp }) => {
          applied.push(stamp);
          return { stamp: stamp as string, changes: diff(false).changes, backup: "b" };
        },
      }),
    });
    expect(await screen.findByText(/1 changed, 1 added, 0 deleted/)).toBeTruthy();
    const index = screen.getByRole("table", { name: "Changes to MEMORY.md" });
    expect(index.querySelector('[data-kind="del"]')?.textContent).toContain("— make");
    expect(index.querySelector('[data-kind="add"]')?.textContent).toContain("— ninja");
    expect(screen.getByRole("table", { name: "Changes to ci.md" }).textContent).toContain("ci runs nightly");
    expect(screen.getByText("/home/owner/.claude/projects/-app/memory")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(applied).toEqual(["20261117T010500000Z"]));
  });

  it("keeps the dry run shown in the page's route, so opening a thread beside it does not lose the view", async () => {
    const rpc = stubs({ overview: () => overview, history: () => [], proposal: () => diff(false) });
    const list = renderSlot<PluginNavPanelProps, RpcContract>({ component: DreamPage }, { subPath: "" }, { rpc });
    fireEvent.click(await screen.findByRole("button", { name: "View changes" }));
    expect(list.navigateCalls).toEqual([{ method: "toPluginPanel", path: "dream", options: { subPath: "proj_app" } }]);
    list.unmount();
    const view = renderSlot<PluginNavPanelProps, RpcContract>({ component: DreamPage }, { subPath: "proj_app" }, { rpc });
    await screen.findByRole("table", { name: "Changes to MEMORY.md" });
    fireEvent.click(screen.getByRole("button", { name: "Projects" }));
    expect(view.navigateCalls).toEqual([{ method: "toPluginPanel", path: "dream" }]);
  });

  it("lists the links the proposal leaves pointing at memory files that would be gone", async () => {
    renderSlot<PluginNavPanelProps, RpcContract>({ component: DreamPage }, { subPath: "proj_app" }, {
      rpc: stubs({ overview: () => overview, history: () => [], proposal: () => ({ ...diff(false), danglingLinks: [{ file: "ci.md", link: "[[old-build]]" }] }) }),
    });
    const warning = await screen.findByRole("status");
    expect(warning.textContent).toContain("1 link points at memory files that are gone");
    expect(warning.textContent).toContain("ci.md → [[old-build]]");
  });

  it("says when an edit leaves a file as it is, and keeps Edit off when the editor's text would be cut", async () => {
    const files = [
      { path: "MEMORY.md", kind: "changed" as const, current: "a session's index\n", proposed: "- index\n", edit: "edited" as const, result: "a session's index\n", untouched: true, version: "v1", baseChanged: false, truncated: false, editTruncated: false },
      { path: "ci.md", kind: "added" as const, current: null, proposed: "x".repeat(50), edit: "deleted" as const, result: null, untouched: true, version: "v2", baseChanged: false, truncated: false, editTruncated: true },
    ];
    renderSlot<PluginNavPanelProps, RpcContract>({ component: DreamPage }, { subPath: "proj_app" }, {
      rpc: stubs({ overview: () => overview, history: () => [], proposal: () => ({ ...diff(false), files }) }),
    });
    expect(await screen.findByText(/so Apply leaves it as it is in the memory now/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Edit MEMORY.md" }).hasAttribute("disabled")).toBe(false);
    expect(screen.getByRole("button", { name: "Edit ci.md" }).hasAttribute("disabled")).toBe(true);
  });

  it("says plainly when the memory changed since the dry run, and turns Apply off", async () => {
    renderSlot<PluginNavPanelProps, RpcContract>({ component: DreamPage }, { subPath: "proj_app" }, {
      rpc: stubs({ overview: () => overview, history: () => [], proposal: () => diff(true) }),
    });
    expect((await screen.findByRole("alert")).textContent).toContain("The memory has changed since this dry run: MEMORY.md");
    expect(screen.getByRole("button", { name: "Apply" }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("button", { name: "Discard" }).hasAttribute("disabled")).toBe(false);
  });
});

describe("editing a dry run before applying it", () => {
  type Edit = { kind: "edited"; text: string } | { kind: "deleted" };
  const base = {
    stamp: "20261117T010500000Z",
    createdAt: Date.UTC(2026, 10, 17, 1, 5),
    summary: null,
    files: [
      { path: "MEMORY.md", kind: "changed" as const, current: "- [Build](build.md) — make\n", proposed: "- [Build](build.md) — ninja\n- [CI](ci.md)\n", baseChanged: false, truncated: false },
      { path: "ci.md", kind: "added" as const, current: null, proposed: "ci runs nightly\n", baseChanged: false, truncated: false },
      { path: "huge.md", kind: "changed" as const, current: "a\n", proposed: "b\n", baseChanged: false, truncated: true },
    ],
  };

  /**
   * A server that keeps the owner's edits as the dream machine does, and answers the proposal with
   * them: it refuses an edit made from an older version of the file's edit, and one to a dry run that
   * no longer waits. `edit` changes a file as another window would; `replace` discards the dry run
   * and finishes another, which changes the same files.
   */
  function server() {
    const edits = new Map<string, Edit>();
    let revision = 0;
    let stamp = base.stamp;
    const calls: Array<{ path: string; edit: Edit | null }> = [];
    const sent: Array<{ stamp: string; version: string | undefined }> = [];
    const loads: Array<string | undefined> = [];
    const applied: Array<number | undefined> = [];
    const versionOf = (path: string) => (edits.has(path) ? JSON.stringify(edits.get(path)) : "none");
    const change = (path: string, edit: Edit | null) => {
      if (edit === null) edits.delete(path);
      else edits.set(path, edit);
      revision++;
    };
    const diff = () => {
      const files = base.files.map((file) => {
        const edit = edits.get(file.path) ?? null;
        return { ...file, edit: edit?.kind ?? null, version: versionOf(file.path), result: edit === null ? file.proposed : edit.kind === "edited" ? edit.text : null };
      });
      const ciGone = edits.get("ci.md")?.kind === "deleted";
      return {
        ...base,
        stamp,
        files,
        revision,
        changes: { added: ciGone ? [] : ["ci.md"], changed: ["MEMORY.md", "huge.md"], deleted: [] },
        danglingLinks: ciGone && edits.get("MEMORY.md") === undefined ? [{ file: "MEMORY.md", link: "ci.md" }] : [],
      };
    };
    const rpc = stubs({
      overview: () => overview,
      history: () => [],
      proposal: (input) => {
        loads.push(input.stamp);
        if (input.stamp !== undefined && input.stamp !== stamp) throw new Error(`No dry run ${input.stamp} waits for app.`);
        return diff();
      },
      editProposal: (input) => {
        sent.push({ stamp: input.stamp, version: input.version });
        if (input.stamp !== stamp) throw new Error(`No dry run ${input.stamp} waits for app.`);
        if (input.version !== undefined && input.version !== versionOf(input.path)) throw new Error(`${input.path} was changed elsewhere since you opened it.`);
        calls.push({ path: input.path, edit: input.edit });
        change(input.path, input.edit);
        return diff();
      },
      apply: ({ stamp, revision: reviewed }) => {
        applied.push(reviewed);
        return { stamp: stamp as string, changes: diff().changes, backup: "b", edited: [], removed: ["ci.md"] };
      },
    });
    const replace = () => {
      stamp = "20261118T010500000Z";
      edits.clear();
      revision = 0;
    };
    return { rpc, calls, sent, loads, applied, edit: change, replace };
  }

  async function open(rpc: ReturnType<typeof server>["rpc"]) {
    const view = renderSlot<PluginNavPanelProps, RpcContract>({ component: DreamPage }, { subPath: "proj_app" }, { rpc });
    await screen.findByRole("table", { name: "Changes to MEMORY.md" });
    return view;
  }

  it("edits a file in place, shows the memory against the edit, goes back to the dream's version, and applies the revision shown", async () => {
    const fake = server();
    await open(fake.rpc);
    fireEvent.click(screen.getByRole("button", { name: "Edit MEMORY.md" }));
    const editor = screen.getByRole("textbox", { name: "Text of MEMORY.md after Apply" }) as HTMLTextAreaElement;
    expect(editor.value).toBe("- [Build](build.md) — ninja\n- [CI](ci.md)\n");
    fireEvent.change(editor, { target: { value: "- [Build](build.md) — ninja, release mode\n" } });
    fireEvent.click(screen.getByRole("button", { name: "Save edit" }));

    expect(await screen.findByText("Edited in review")).toBeTruthy();
    expect(fake.calls).toEqual([{ path: "MEMORY.md", edit: { kind: "edited", text: "- [Build](build.md) — ninja, release mode\n" } }]);
    expect(screen.queryByRole("textbox")).toBeNull();
    const index = screen.getByRole("table", { name: "Changes to MEMORY.md" });
    expect(index.querySelector('[data-kind="del"]')?.textContent).toContain("— make");
    expect(Array.from(index.querySelectorAll('[data-kind="add"]')).map((row) => row.textContent)).toEqual(["+- [Build](build.md) — ninja, release mode"]);
    expect(screen.getByText(/Changed in review: 1 edited/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Use the dream's version of MEMORY.md" }));
    await waitFor(() => expect(screen.queryByText("Edited in review")).toBeNull());
    expect(fake.calls[1]).toEqual({ path: "MEMORY.md", edit: null });
    expect(screen.getByRole("table", { name: "Changes to MEMORY.md" }).textContent).toContain("[CI](ci.md)");

    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(fake.applied).toEqual([2]));
  });

  it("deletes a file the dream would add, shows the link that breaks, and undoes it", async () => {
    const fake = server();
    await open(fake.rpc);
    expect(screen.queryByRole("status")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Delete ci.md" }));
    expect(await screen.findByText("Deleted in review")).toBeTruthy();
    expect(fake.calls).toEqual([{ path: "ci.md", edit: { kind: "deleted" } }]);
    expect(screen.getByText("Deleted in review: Apply will not add this file.")).toBeTruthy();
    expect(screen.getByText("This file will not be added.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Delete ci.md" })).toBeNull();
    expect(screen.getByRole("status").textContent).toContain("MEMORY.md → ci.md");
    expect(screen.getByText(/Would update 2 memory files/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Use the dream's version of ci.md" }));
    await waitFor(() => expect(screen.queryByText("Deleted in review")).toBeNull());
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByRole("table", { name: "Changes to ci.md" }).textContent).toContain("ci runs nightly");
  });

  it("does not offer to edit a file shown only in part, but still to delete it", async () => {
    await open(server().rpc);
    expect(screen.getByRole("button", { name: "Edit huge.md" }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("button", { name: "Delete huge.md" }).hasAttribute("disabled")).toBe(false);
  });

  it("keeps a draft another window's save got ahead of, shows that version, and saves over it only when asked again", async () => {
    const fake = server();
    await open(fake.rpc);
    fireEvent.click(screen.getByRole("button", { name: "Edit MEMORY.md" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Text of MEMORY.md after Apply" }), { target: { value: "my draft\n" } });
    // Another window saves the same file first.
    fake.edit("MEMORY.md", { kind: "edited", text: "the other window's text\n" });
    fireEvent.click(screen.getByRole("button", { name: "Save edit" }));
    expect((await screen.findByRole("alert")).textContent).toContain("changed elsewhere since you opened it");
    expect((screen.getByRole("textbox", { name: "Text of MEMORY.md after Apply" }) as HTMLTextAreaElement).value).toBe("my draft\n");
    expect(screen.getByRole("table", { name: "Changes to MEMORY.md" }).textContent).toContain("the other window's text");
    expect(fake.calls).toEqual([]);

    fireEvent.click(screen.getByRole("button", { name: "Replace with my text" }));
    await waitFor(() => expect(fake.calls).toEqual([{ path: "MEMORY.md", edit: { kind: "edited", text: "my draft\n" } }]));
    expect(fake.sent.map((entry) => entry.version)).toEqual(["none", JSON.stringify({ kind: "edited", text: "the other window's text\n" })]);
  });

  it("shows an agent's tweaks as they are made, and keeps the text the owner is typing in another file and in the same one", async () => {
    const fake = server();
    const view = await open(fake.rpc);
    fireEvent.click(screen.getByRole("button", { name: "Edit MEMORY.md" }));
    const editor = () => screen.getByRole("textbox", { name: "Text of MEMORY.md after Apply" }) as HTMLTextAreaElement;
    const typed = editor();
    fireEvent.change(typed, { target: { value: "half a sen" } });

    fake.edit("ci.md", { kind: "deleted" });
    await view.emitRealtime(DREAM_CHANGED, { at: 1 });
    expect(await screen.findByText("Deleted in review")).toBeTruthy();
    expect(editor()).toBe(typed);
    expect(typed.value).toBe("half a sen");
    expect(screen.queryByRole("alert")).toBeNull();

    fake.edit("MEMORY.md", { kind: "edited", text: "the agent's text\n" });
    await view.emitRealtime(DREAM_CHANGED, { at: 2 });
    expect((await screen.findByRole("alert")).textContent).toContain("by an agent");
    expect(typed.value).toBe("half a sen");
    expect(screen.getByRole("table", { name: "Changes to MEMORY.md" }).textContent).toContain("the agent's text");
    // Saving now says that it replaces the agent's version.
    expect(screen.queryByRole("button", { name: "Save edit" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Replace with my text" }));
    await waitFor(() => expect(fake.calls).toEqual([{ path: "MEMORY.md", edit: { kind: "edited", text: "half a sen" } }]));
  });

  it("finds a memory changed by a session on focus and on its timer, keeping the text being typed", async () => {
    const fake = server();
    let changed = false;
    const proposal = fake.rpc.proposal;
    const current = async (input: Parameters<typeof proposal>[0]) => {
      const view = await proposal(input);
      return { ...view, files: view.files.map((file) => ({ ...file, baseChanged: changed && file.path === "MEMORY.md" })) };
    };
    await open({ ...fake.rpc, proposal: current });
    fireEvent.click(screen.getByRole("button", { name: "Edit MEMORY.md" }));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "half a sent" } });
    changed = true;
    fireEvent.focus(window);
    expect((await screen.findByRole("alert")).textContent).toContain("The memory has changed since this dry run: MEMORY.md");
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("half a sent");
    expect(screen.getByRole("button", { name: "Apply" }).hasAttribute("disabled")).toBe(true);

    vi.useFakeTimers();
    try {
      cleanup();
      const polled = server();
      renderSlot<PluginNavPanelProps, RpcContract>({ component: DreamPage }, { subPath: "proj_app" }, { rpc: polled.rpc });
      // Until the first read is on screen; its request names no dry run.
      await vi.waitFor(() => screen.getByRole("table", { name: "Changes to MEMORY.md" }));
      expect(polled.loads).toEqual([undefined]);
      await vi.advanceTimersByTimeAsync(REFRESH_MS);
      expect(polled.loads).toEqual([undefined, base.stamp]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("ignores an older answer that arrives late, and its error", async () => {
    const fake = server();
    const waiting: Array<(outcome: { baseChanged: boolean } | Error) => void> = [];
    const proposal = fake.rpc.proposal;
    let hold = false;
    const slow = async (input: Parameters<typeof proposal>[0]) => {
      const view = await proposal(input);
      if (!hold) return view;
      const outcome = await new Promise<{ baseChanged: boolean } | Error>((resolve) => waiting.push(resolve));
      if (outcome instanceof Error) throw outcome;
      return { ...view, files: view.files.map((file) => ({ ...file, baseChanged: outcome.baseChanged && file.path === "MEMORY.md" })) };
    };
    await open({ ...fake.rpc, proposal: slow });
    hold = true;
    for (let ask = 0; ask < 3; ask++) fireEvent.focus(window);
    await waitFor(() => expect(waiting).toHaveLength(3));
    waiting[2]({ baseChanged: true });
    await screen.findByRole("alert");
    waiting[0]({ baseChanged: false });
    waiting[1](new Error("late trouble"));
    await settle();
    expect(screen.getByRole("alert").textContent).toContain("MEMORY.md");
    expect(screen.queryByText("late trouble")).toBeNull();
  });

  /** A server whose answers wait, in the order asked, until the test lets each go. */
  function held(fake: ReturnType<typeof server>) {
    const proposal = fake.rpc.proposal;
    const waiting: Array<(outcome?: Error) => void> = [];
    const rpc = {
      ...fake.rpc,
      proposal: async (input: Parameters<typeof proposal>[0]) => {
        // Answered as the server was when asked, however late.
        const answer = await (async () => proposal(input))().catch((error: Error) => error);
        const outcome = await new Promise<Error | undefined>((resolve) => waiting.push(resolve));
        if (outcome ?? answer instanceof Error) throw outcome ?? answer;
        return answer as Awaited<ReturnType<typeof proposal>>;
      },
    };
    return { rpc, waiting };
  }

  it("keeps the dry run it shows, and the text being typed, when an answer about an earlier one arrives late", async () => {
    const fake = server();
    const { rpc, waiting } = held(fake);
    renderSlot<PluginNavPanelProps, RpcContract>({ component: DreamPage }, { subPath: "proj_app" }, { rpc });
    await waitFor(() => expect(waiting).toHaveLength(1));
    fake.replace();
    fireEvent.focus(window);
    await waitFor(() => expect(waiting).toHaveLength(2));
    waiting[1]();
    fireEvent.click(await screen.findByRole("button", { name: "Edit MEMORY.md" }));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "half a sent" } });
    waiting[0]();
    await settle();
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("half a sent");
    expect(fake.loads).toEqual([undefined, undefined]);
  });

  it.each(["before", "after"])("says the dry run is gone when an older answer arrives %s that one", async (order) => {
    const fake = server();
    const { rpc, waiting } = held(fake);
    renderSlot<PluginNavPanelProps, RpcContract>({ component: DreamPage }, { subPath: "proj_app" }, { rpc });
    await waitFor(() => expect(waiting).toHaveLength(1));
    waiting[0]();
    fireEvent.click(await screen.findByRole("button", { name: "Edit MEMORY.md" }));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "half a sent" } });
    fireEvent.focus(window);
    await waitFor(() => expect(waiting).toHaveLength(2));
    fake.replace(); // Another window ends it.
    fireEvent.focus(window);
    await waitFor(() => expect(waiting).toHaveLength(3));
    for (const index of order === "before" ? [1, 2] : [2, 1]) {
      waiting[index]();
      await settle();
    }
    expect(screen.getByText(/No dry run .* waits for app/)).toBeTruthy();
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("half a sent");
  });

  it("does not read the dry run again on the announcement of its own Apply, since it no longer waits", async () => {
    const fake = server();
    let finish: () => void = () => undefined;
    const answered = new Promise<void>((resolve) => (finish = resolve));
    const apply = fake.rpc.apply;
    const view = await open({ ...fake.rpc, apply: async (input) => (await answered, apply(input)) });
    const before = fake.loads.length;
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    await view.emitRealtime(DREAM_CHANGED, { at: 1 });
    expect(fake.loads).toHaveLength(before);
    finish();
    await waitFor(() => expect(fake.applied).toHaveLength(1));
    expect(fake.loads).toHaveLength(before);
  });

  it("reads the proposal again after the realtime link was down, when announcements are lost", async () => {
    const fake = server();
    const view = await open(fake.rpc);
    await view.setRealtimeConnectionState("reconnecting");
    fake.edit("ci.md", { kind: "deleted" });
    await view.setRealtimeConnectionState("connected");
    expect(await screen.findByText("Deleted in review")).toBeTruthy();
  });

  it("never goes back to an older version of the proposal when answers arrive out of order", async () => {
    const fake = server();
    const answer = fake.rpc.proposal as (input: { projectId: string; stamp?: string }) => unknown;
    let release = () => {};
    let hold = false;
    const view = await open({
      ...fake.rpc,
      proposal: ((input: { projectId: string; stamp?: string }) => {
        const now = answer(input);
        if (!hold) return now;
        hold = false;
        return new Promise((resolve) => (release = () => resolve(now)));
      }) as never,
    });
    hold = true;
    await view.emitRealtime(DREAM_CHANGED, { at: 1 });
    fake.edit("ci.md", { kind: "deleted" });
    await view.emitRealtime(DREAM_CHANGED, { at: 2 });
    expect(await screen.findByText("Deleted in review")).toBeTruthy();
    release();
    await settle();
    expect(screen.getByText("Deleted in review")).toBeTruthy();
  });

  it("opens a thread on the dry run beside the page, from the card and from the view", async () => {
    const asked: unknown[] = [];
    const rpc = stubs({
      ...server().rpc,
      tweak: (input) => {
        asked.push(input);
        return { threadId: "thr_tweak" };
      },
    });
    const view = renderSlot<PluginNavPanelProps, RpcContract>({ component: DreamPage }, { subPath: "" }, { rpc });
    fireEvent.click(await screen.findByRole("button", { name: "Tweak in a thread" }));
    await waitFor(() => expect(view.navigateCalls).toEqual([{ method: "toThread", threadId: "thr_tweak", options: { split: true } }]));
    view.unmount();
    const changes = await open(rpc);
    fireEvent.click(screen.getByRole("button", { name: "Tweak in a thread" }));
    await waitFor(() => expect(changes.navigateCalls).toEqual([{ method: "toThread", threadId: "thr_tweak", options: { split: true } }]));
    expect(asked).toEqual([1, 2].map(() => ({ projectId: "proj_app", stamp: base.stamp })));
    // Opening a thread can take the page's place on a phone, and an unsaved text with it.
    fireEvent.click(screen.getByRole("button", { name: "Edit ci.md" }));
    expect(screen.getByRole("button", { name: "Tweak in a thread" }).hasAttribute("disabled")).toBe(true);
  });

  it("keeps an unsaved text when the page's list comes back without the project", async () => {
    let listed = true;
    const view = await open(stubs({ ...server().rpc, overview: () => (listed ? overview : { ...overview, projects: [], error: "The dream machine is offline." }) }));
    fireEvent.click(screen.getByRole("button", { name: "Edit MEMORY.md" }));
    const text = () => screen.getByRole("textbox", { name: "Text of MEMORY.md after Apply" }) as HTMLTextAreaElement;
    fireEvent.change(text(), { target: { value: "unsaved\n" } });
    listed = false;
    await view.emitRealtime(DREAM_CHANGED, { at: 1 });
    expect(await screen.findByText("The dream machine is offline.")).toBeTruthy();
    expect(text().value).toBe("unsaved\n");
  });

  it("keeps Apply off while an editor is open, and says why", async () => {
    const fake = server();
    await open(fake.rpc);
    fireEvent.click(screen.getByRole("button", { name: "Edit MEMORY.md" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Text of MEMORY.md after Apply" }), { target: { value: "unsaved\n" } });
    expect(screen.getByRole("button", { name: "Apply" }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByText("Save or cancel your edit to MEMORY.md before applying or opening a thread.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("button", { name: "Apply" }).hasAttribute("disabled")).toBe(false);
    expect(fake.calls).toEqual([]);
  });

  it("never carries a draft into a dry run that finished after the view opened", async () => {
    const fake = server();
    await open(fake.rpc);
    fireEvent.click(screen.getByRole("button", { name: "Edit MEMORY.md" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Text of MEMORY.md after Apply" }), { target: { value: "for the first dry run\n" } });
    // Elsewhere: this dry run is discarded and another one, changing the same files, finishes.
    fake.replace();
    fireEvent.click(screen.getByRole("button", { name: "Save edit" }));
    expect(await screen.findByText(/No dry run 20261117T010500000Z waits/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Save edit" }));
    await waitFor(() => expect(fake.sent).toHaveLength(2));
    expect(fake.sent.map((entry) => entry.stamp)).toEqual(["20261117T010500000Z", "20261117T010500000Z"]);
    expect(fake.loads).toEqual([undefined, "20261117T010500000Z", "20261117T010500000Z"]);
    expect(fake.calls).toEqual([]);
  });

  it("shows in the history what Apply did, not what the dream proposed, with the links it left", async () => {
    // An entry rebuilt for a dry run the log had dropped: nothing says what started it.
    const applied: RunRecord = {
      ...run,
      trigger: "unknown",
      danglingLinks: [{ file: "MEMORY.md", link: "ci.md" }],
      applied: { at: Date.UTC(2026, 10, 17, 9, 0), changes: { added: [], changed: ["build.md"], deleted: [] }, edited: [], removed: ["ci.md"], danglingLinks: [] },
    };
    renderSlot<PluginNavPanelProps, RpcContract>({ component: DreamPage }, { subPath: "" }, { rpc: stubs({ overview: () => overview, history: () => [applied] }) });
    fireEvent.click(await screen.findByRole("tab", { name: /History/ }));
    expect(await screen.findByText("· Updated 1 memory file")).toBeTruthy();
    expect(screen.queryByText(/by hand|scheduled/)).toBeNull();
    fireEvent.click(await screen.findByRole("button", { expanded: false }));
    expect(await screen.findByText("~ build.md")).toBeTruthy();
    expect(screen.queryByText("+ ci.md")).toBeNull();
    expect(screen.getByText("The dream's own proposal: updated 1, added 1 memory files.")).toBeTruthy();
    expect(screen.queryByText(/link points at memory files that are gone/)).toBeNull();
  });

  it("says in the history which files the owner edited or deleted before applying", async () => {
    const applied: RunRecord = { ...run, applied: { at: Date.UTC(2026, 10, 17, 9, 0), changes: { added: [], changed: ["build.md"], deleted: [] }, edited: ["build.md"], removed: ["ci.md"] } };
    renderSlot<PluginNavPanelProps, RpcContract>({ component: DreamPage }, { subPath: "" }, { rpc: stubs({ overview: () => overview, history: () => [applied] }) });
    fireEvent.click(await screen.findByRole("tab", { name: /History/ }));
    expect(screen.getByText("Applied")).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { expanded: false }));
    expect(await screen.findByText(/updated 1 memory file; edited build.md and removed ci.md in review first/)).toBeTruthy();
  });
});

describe("the project filters", () => {
  const base = overview.projects[0];
  const projects = [
    { ...base, projectId: "p_due", name: "due-one", pendingProposal: null, gate: { ...base.gate, due: true, code: "due" as const, reason: "Due now." } },
    { ...base, projectId: "p_off", name: "switched-off", enabled: false, pendingProposal: null, gate: { ...base.gate, due: false, code: "off" as const, reason: "Turned off." } },
    { ...base, projectId: "p_empty", name: "no-memory", pendingProposal: null, memory: { ...base.memory, files: 0, indexLines: null }, gate: { ...base.gate, due: false, code: "no-memory" as const, reason: "No files." } },
  ];

  it("shows all projects, those with or without memory, and those the scheduler would dream", async () => {
    renderSlot<PluginNavPanelProps, RpcContract>({ component: DreamPage }, { subPath: "" }, {
      rpc: stubs({ overview: () => ({ ...overview, projects }), history: () => [], waiting: () => ({ hostId: "host_1", reachable: true, proposals: [] }) }),
    });
    const names = () => ["due-one", "switched-off", "no-memory"].filter((name) => screen.queryByText(name) !== null);
    expect(await screen.findByText("due-one")).toBeTruthy();
    expect(names()).toEqual(["due-one", "switched-off", "no-memory"]);
    fireEvent.click(screen.getByRole("button", { name: "With memory (2)" }));
    expect(names()).toEqual(["due-one", "switched-off"]);
    fireEvent.click(screen.getByRole("button", { name: "Without memory (1)" }));
    expect(names()).toEqual(["no-memory"]);
    fireEvent.click(screen.getByRole("button", { name: "Dream eligible (1)" }));
    expect(names()).toEqual(["due-one"]);
    fireEvent.click(screen.getByRole("button", { name: "All projects (3)" }));
    expect(names()).toEqual(["due-one", "switched-off", "no-memory"]);
  });

  it("shows the projects with a dry run pending, counted from the badge's list, and follows it", async () => {
    let waiting = [{ projectId: "p_off", projectName: "switched-off", stamp: "20261117T010000000Z", createdAt: 1 }];
    const view = renderSlot<PluginNavPanelProps, RpcContract>({ component: DreamPage }, { subPath: "" }, {
      rpc: stubs({ overview: () => ({ ...overview, projects }), history: () => [], waiting: () => ({ hostId: "host_1", reachable: true, proposals: waiting }) }),
    });
    const names = () => ["due-one", "switched-off", "no-memory"].filter((name) => screen.queryByText(name) !== null);
    fireEvent.click(await screen.findByRole("button", { name: "Dry run pending (1)" }));
    expect(names()).toEqual(["switched-off"]);

    // Applied or discarded: the server announces it, and the filter empties.
    waiting = [];
    await view.emitRealtime(DREAM_CHANGED, { at: 1 });
    expect(await screen.findByRole("button", { name: "Dry run pending (0)" })).toBeTruthy();
    expect(screen.getByText("No project matches dry run pending.")).toBeTruthy();
  });

  describe("when the page opens", () => {
    const waitingOn = (...ids: string[]): Waiting => ({
      hostId: "host_1",
      reachable: true,
      proposals: ids.map((projectId) => ({ projectId, projectName: projectId, stamp: "20261117T010000000Z", createdAt: 1 })),
    });
    const selected = () => screen.getAllByRole("button", { pressed: true }).map((button) => button.textContent).find((text) => /\(\d+\)$/.test(text ?? "") && !text?.startsWith("Projects"));
    /** Moves the open page to another route, as bb does without mounting it anew. */
    let goTo: (subPath: string) => void = () => {};
    function RoutedPage(props: PluginNavPanelProps) {
      const [subPath, setSubPath] = useState(props.subPath);
      goTo = (next) => act(() => setSubPath(next));
      return <DreamPage {...props} subPath={subPath} />;
    }
    const open = (waiting: () => Waiting | Promise<Waiting>, subPath = "") =>
      renderSlot<PluginNavPanelProps, RpcContract>({ component: RoutedPage }, { subPath }, {
        rpc: stubs({
          overview: () => ({ ...overview, projects }),
          history: () => [],
          waiting,
          proposal: () => ({ stamp: "20261117T010000000Z", createdAt: 1, summary: "A tidy-up.", changes: { added: [], changed: [], deleted: [] }, files: [], danglingLinks: [], target: "/memory" }),
        }),
      });
    /** An answer given when the test says so. */
    function later() {
      let answer: (value: Waiting) => void = () => {};
      let fail: (error: Error) => void = () => {};
      const promise = new Promise<Waiting>((resolve, reject) => {
        answer = resolve;
        fail = reject;
      });
      return { promise, answer: (value: Waiting) => answer(value), fail: (error: Error) => fail(error) };
    }

    it("starts with the dry runs waiting", async () => {
      open(() => waitingOn("p_off"));
      expect(await screen.findByText("switched-off")).toBeTruthy();
      expect(selected()).toBe("Dry run pending (1)");
      expect(screen.queryByText("due-one")).toBeNull();
    });

    it("starts with all projects when none waits, and stays there when a dry run finishes", async () => {
      let waiting = waitingOn();
      const view = open(() => waiting);
      expect(await screen.findByText("due-one")).toBeTruthy();
      expect(selected()).toBe("All projects (3)");
      waiting = waitingOn("p_off");
      await view.emitRealtime(DREAM_CHANGED, { at: 1 });
      expect(await screen.findByRole("button", { name: "Dry run pending (1)" })).toBeTruthy();
      expect(selected()).toBe("All projects (3)");
    });

    it("shows no list until the waiting dry runs are known, not even from the last count", async () => {
      // The last count, kept from an earlier visit, says none waits.
      const before = open(() => waitingOn());
      await screen.findByText("due-one");
      before.unmount();

      const asked = later();
      open(() => asked.promise);
      expect(await screen.findByRole("tab", { name: "Projects (3)" })).toBeTruthy();
      await settle();
      expect(screen.queryByText("due-one")).toBeNull();
      expect(screen.queryByRole("group", { name: "Filter projects" })).toBeNull();
      expect(screen.getByText("Loading…")).toBeTruthy();
      asked.answer(waitingOn("p_off"));
      expect(await screen.findByText("switched-off")).toBeTruthy();
      expect(selected()).toBe("Dry run pending (1)");
    });

    it("still lists the projects when the waiting dry runs cannot be read", async () => {
      const before = open(() => waitingOn());
      await screen.findByText("due-one");
      before.unmount();

      const asked = later();
      open(() => asked.promise);
      await screen.findByRole("tab", { name: "Projects (3)" });
      asked.fail(new Error("reloading"));
      expect(await screen.findByText("due-one")).toBeTruthy();
      expect(selected()).toBe("All projects (3)");
    });

    it("goes back to all projects once the last dry run it opened on is gone, and not before", async () => {
      let waiting = waitingOn("p_off", "p_due");
      const view = open(() => waiting);
      expect(await screen.findByRole("button", { name: "Dry run pending (2)" })).toBeTruthy();
      waiting = waitingOn("p_off");
      await view.emitRealtime(DREAM_CHANGED, { at: 1 });
      expect(await screen.findByRole("button", { name: "Dry run pending (1)" })).toBeTruthy();
      expect(selected()).toBe("Dry run pending (1)");

      waiting = waitingOn();
      await view.emitRealtime(DREAM_CHANGED, { at: 2 });
      expect(await screen.findByText("due-one")).toBeTruthy();
      expect(selected()).toBe("All projects (3)");

      // The page is still the same visit: another dry run does not take it back.
      waiting = waitingOn("p_due");
      await view.emitRealtime(DREAM_CHANGED, { at: 3 });
      expect(await screen.findByRole("button", { name: "Dry run pending (1)" })).toBeTruthy();
      expect(selected()).toBe("All projects (3)");
    });

    it("keeps the filter the owner picks, whatever waits later", async () => {
      let waiting = waitingOn("p_off");
      const view = open(() => waiting);
      fireEvent.click(await screen.findByRole("button", { name: "With memory (2)" }));
      waiting = waitingOn();
      await view.emitRealtime(DREAM_CHANGED, { at: 1 });
      expect(await screen.findByRole("button", { name: "Dry run pending (0)" })).toBeTruthy();
      expect(selected()).toBe("With memory (2)");
      waiting = waitingOn("p_off", "p_due");
      await view.emitRealtime(DREAM_CHANGED, { at: 2 });
      expect(await screen.findByRole("button", { name: "Dry run pending (2)" })).toBeTruthy();
      expect(selected()).toBe("With memory (2)");
    });

    it("decides again when it is opened again", async () => {
      const first = open(() => waitingOn("p_off"));
      fireEvent.click(await screen.findByRole("button", { name: "All projects (3)" }));
      first.unmount();
      open(() => waitingOn("p_off"));
      expect(await screen.findByText("switched-off")).toBeTruthy();
      expect(selected()).toBe("Dry run pending (1)");
    });

    it("opens the dry run its route names, and decides when the list is first shown", async () => {
      // None waits as the page opens on the route; one does by the time the owner goes back to the list.
      let waiting = waitingOn();
      const view = open(() => waiting, "p_off");
      expect(await screen.findByText("A tidy-up.")).toBeTruthy();
      expect(screen.queryByRole("group", { name: "Filter projects" })).toBeNull();
      waiting = waitingOn("p_due");
      await view.emitRealtime(DREAM_CHANGED, { at: 1 });
      await settle();
      goTo("");
      expect(await screen.findByText("due-one")).toBeTruthy();
      expect(selected()).toBe("Dry run pending (1)");
    });

    it("does not decide on a dry run that was just applied from its own view", async () => {
      const asked = later();
      const answers: Array<Waiting | Promise<Waiting>> = [waitingOn("p_off"), asked.promise];
      const view = open(() => answers.shift() ?? waitingOn(), "p_off");
      await screen.findByText("A tidy-up.");
      await view.emitRealtime(DREAM_CHANGED, { at: 1 });
      goTo("");
      await settle();
      expect(screen.queryByRole("group", { name: "Filter projects" })).toBeNull();
      asked.answer(waitingOn());
      expect(await screen.findByText("due-one")).toBeTruthy();
      expect(selected()).toBe("All projects (3)");
    });
  });
});

describe("Always dry run", () => {
  it("says on the page whether every dream is a dry run, and marks every project's next dream as one", async () => {
    const inPlace = { ...overview.projects[0], projectId: "proj_api", name: "api", inPlace: true, pendingProposal: null, gate: { ...overview.projects[0].gate, code: "too-soon" as const } };
    const view = renderSlot<PluginNavPanelProps, RpcContract>({ component: DreamPage }, { subPath: "" }, {
      rpc: stubs({ overview: () => ({ ...overview, projects: [inPlace] }), history: () => [] }),
    });
    expect(await screen.findByText("api")).toBeTruthy();
    expect(screen.getByText(/A project's first dream is a dry run; once one is applied/)).toBeTruthy();
    expect(screen.queryByText("Next: dry run")).toBeNull();
    view.unmount();

    renderSlot<PluginNavPanelProps, RpcContract>({ component: DreamPage }, { subPath: "" }, {
      rpc: stubs({ overview: () => ({ ...overview, alwaysDryRun: true, projects: [inPlace] }), history: () => [] }),
    });
    expect(await screen.findByText(/Always dry run is on: every dream is a dry run/)).toBeTruthy();
    expect(screen.getByText("Next: dry run")).toBeTruthy();
  });
});

describe("the sidebar badge", () => {
  function BadgeProbe() {
    const badge = useWaitingBadge();
    return <p data-testid="badge">{badge === null ? "none" : `${badge.count} ${badge.tone} ${badge.label}`}</p>;
  }
  const waitingOn = (...names: string[]): WaitingProposal[] => names.map((name, index) => ({ projectId: `proj_${name}`, projectName: name, stamp: `2026111${index}T010000000Z`, createdAt: index }));

  it("counts the dry runs waiting for review, follows the server's announcements, and clears when none waits", async () => {
    let waiting = waitingOn("Acme Web");
    const view = renderSlot<object, RpcContract>({ component: BadgeProbe }, {}, { rpc: stubs({ waiting: () => ({ hostId: "host_1", reachable: true, proposals: waiting }) }) });
    await waitFor(() => expect(screen.getByTestId("badge").textContent).toBe("1 warning 1 dry run waiting for review: Acme Web"));

    waiting = waitingOn("Acme API", "Acme Web");
    await view.emitRealtime(DREAM_CHANGED, { at: 1 });
    await waitFor(() => expect(screen.getByTestId("badge").textContent).toBe("2 warning 2 dry runs waiting for review: Acme API, Acme Web"));

    waiting = [];
    await view.emitRealtime(DREAM_CHANGED, { at: 2 });
    await waitFor(() => expect(screen.getByTestId("badge").textContent).toBe("none"));
  });

  it("asks again when the realtime link comes back, and never on a timer", async () => {
    let waiting: WaitingProposal[] = [];
    const view = renderSlot<object, RpcContract>({ component: BadgeProbe }, {}, { rpc: stubs({ waiting: () => ({ hostId: "host_1", reachable: true, proposals: waiting }) }) });
    await waitFor(() => expect(view.rpcCalls.filter((call) => call.method === "waiting")).toHaveLength(1));
    waiting = waitingOn("Acme Web");
    await view.setRealtimeConnectionState("reconnecting");
    await view.setRealtimeConnectionState("connected");
    await waitFor(() => expect(screen.getByTestId("badge").textContent).toMatch(/^1 warning/));
    expect(view.rpcCalls.filter((call) => call.method === "waiting")).toHaveLength(2);
  });

  it("keeps its count while the dream machine cannot be asked, and catches up when the server says it is back", async () => {
    let answer: Waiting = { hostId: "host_1", reachable: true, proposals: waitingOn("Acme Web") };
    const view = renderSlot<object, RpcContract>({ component: BadgeProbe }, {}, { rpc: stubs({ waiting: () => answer }) });
    await waitFor(() => expect(screen.getByTestId("badge").textContent).toBe("1 warning 1 dry run waiting for review: Acme Web"));

    answer = { hostId: "host_1", reachable: false, proposals: [] };
    await view.emitRealtime(DREAM_CHANGED, { at: 1 });
    await waitFor(() => expect(view.rpcCalls.filter((call) => call.method === "waiting")).toHaveLength(2));
    expect(screen.getByTestId("badge").textContent).toBe("1 warning 1 dry run waiting for review: Acme Web");

    // The machine is back: the server announces it, and the badge reads the proposals again.
    answer = { hostId: "host_1", reachable: true, proposals: waitingOn("Acme API", "Acme Web") };
    await view.emitRealtime(DREAM_CHANGED, { at: 2 });
    await waitFor(() => expect(screen.getByTestId("badge").textContent).toBe("2 warning 2 dry runs waiting for review: Acme API, Acme Web"));
  });

  it("drops the count of the previous dream machine when the dream machine changes to one that is offline", async () => {
    let answer: Waiting = { hostId: "host_a", reachable: true, proposals: waitingOn("Acme API", "Acme Web") };
    const view = renderSlot<object, RpcContract>({ component: BadgeProbe }, {}, { rpc: stubs({ waiting: () => answer }) });
    await waitFor(() => expect(screen.getByTestId("badge").textContent).toBe("2 warning 2 dry runs waiting for review: Acme API, Acme Web"));

    // Machine B, offline, is chosen as the dream machine: saving it announces a change.
    answer = { hostId: "host_b", reachable: false, proposals: [] };
    await view.emitRealtime(DREAM_CHANGED, { at: 1 });
    await waitFor(() => expect(screen.getByTestId("badge").textContent).toBe("none"));

    // B comes back with a dry run of its own.
    answer = { hostId: "host_b", reachable: true, proposals: waitingOn("Docs Site") };
    await view.emitRealtime(DREAM_CHANGED, { at: 2 });
    await waitFor(() => expect(screen.getByTestId("badge").textContent).toBe("1 warning 1 dry run waiting for review: Docs Site"));
  });

  it("is registered on the Dream sidebar entry", () => {
    const source = readFileSync(join(root, "app.tsx"), "utf8");
    expect(source).toMatch(/navPanel\(\{[^}]*experimental_useBadge: useWaitingBadge/);
  });
});

describe("app boundaries", () => {
  it.each(appFiles)("%s takes the SDK root and the contract as types only", (file) => {
    const source = readFileSync(join(root, file), "utf8");
    expect(source.match(/^import\s+(?!type\b)[^;]*from\s+"@get-bb\/plugin-sdk"/m)).toBeNull();
    expect(source.match(/^import\s+(?!type\b)[^;]*from\s+"[./]*shared\/contract"/m)).toBeNull();
    expect(source).not.toMatch(/from\s+"[./]*(server|host)\//);
  });

  it("names only icons bb draws", () => {
    const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { bb: { branding: { icon: string } } };
    const used = new Set([manifest.bb.branding.icon]);
    for (const file of appFiles) {
      for (const match of readFileSync(join(root, file), "utf8").matchAll(/(?:name|icon)[=:]\s*\{?\s*"([A-Za-z]+)"/g)) used.add(match[1]);
      for (const match of readFileSync(join(root, file), "utf8").matchAll(/name=\{[^}]*\?\s*"([A-Za-z]+)"\s*:\s*"([A-Za-z]+)"/g)) {
        used.add(match[1]);
        used.add(match[2]);
      }
    }
    expect(used.size).toBeGreaterThan(5);
    for (const name of used) expect(BB_ICON_NAMES, name).toContain(name);
  });
});
