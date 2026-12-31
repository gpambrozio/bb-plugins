import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { afterEach, describe, expect, it } from "vitest";

import { sdkReads } from "./bb-reads";

type SdkStubs = NonNullable<NonNullable<Parameters<typeof createFakePluginHost>[0]>["sdk"]>;

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
  for (const each of cleanup.splice(0)) await each();
});

/** The fields of a `threads.list` row that `sdkReads` reads: an idle, read, visible root thread. */
function listRow(fields: Record<string, unknown> & { id: string }) {
  return {
    title: `Thread ${fields.id}`,
    titleFallback: null,
    projectId: "proj_web",
    parentThreadId: null,
    status: "idle",
    runtime: { displayStatus: fields.status ?? "idle", failure: null },
    hasPendingInteraction: false,
    visibility: "visible",
    archivedAt: null,
    deletedAt: null,
    pinnedAt: null,
    lastReadAt: 100,
    latestAttentionAt: 100,
    updatedAt: 100,
    ...fields,
  };
}

const PROJECTS = [
  { id: "proj_web", name: "web" },
  { id: "proj_personal", name: "Personal" },
];

function load(sdk: SdkStubs) {
  const host = createFakePluginHost({ pluginId: "voice-pilot", sdk });
  cleanup.push(() => host.harness.lifecycle.dispose());
  return { reads: sdkReads(host.bb), calls: (path: string) => host.harness.sdk.callsTo(path) };
}

/** A bb whose `threads.list` serves these rows in pages, as bb does. */
function withThreads(rows: Array<ReturnType<typeof listRow>>, projects = PROJECTS) {
  return load({
    threads: { list: ({ limit, offset = 0 }) => rows.slice(offset, offset + limit) },
    projects: { list: () => projects },
  });
}

describe("sdkReads: threads", () => {
  it("sdkReads never asks bb for hidden threads and maps every status", async () => {
    const { reads, calls } = withThreads([
      listRow({ id: "thr_idle" }),
      listRow({ id: "thr_active", status: "active" }),
      listRow({ id: "thr_stopping", status: "stopping" }),
      listRow({ id: "thr_error", status: "error" }),
      listRow({ id: "thr_pending", status: "pending" }),
      listRow({ id: "thr_starting", status: "starting" }),
      listRow({ id: "thr_provisioning", status: "idle", runtime: { displayStatus: "provisioning", failure: null } }),
      listRow({ id: "thr_no_host", status: "idle", runtime: { displayStatus: "waiting-for-host", failure: null } }),
      listRow({ id: "thr_asking", status: "active", hasPendingInteraction: true }),
      listRow({ id: "thr_asking_after_error", status: "error", hasPendingInteraction: true }),
    ]);
    const { rows, complete } = await reads.threads();
    expect(complete).toBe(true);
    expect(Object.fromEntries(rows.map((row) => [row.id, row.state]))).toEqual({
      thr_idle: "idle",
      thr_active: "working",
      thr_stopping: "working",
      thr_error: "failed",
      thr_pending: "starting",
      thr_starting: "starting",
      thr_provisioning: "starting",
      thr_no_host: "starting",
      thr_asking: "waiting",
      thr_asking_after_error: "waiting",
    });
    expect(calls("threads.list")).toEqual([[{ archived: false, limit: 200, offset: 0 }]]);
    expect(JSON.stringify(calls("threads.list"))).not.toContain("includeHidden");
  });

  it("maps a row: title, project by name, parent, pin, unread and when it last moved", async () => {
    const { reads, calls } = withThreads([
      listRow({ id: "thr_root", title: "Ship the release", pinnedAt: 5, lastReadAt: 10, latestAttentionAt: 20, updatedAt: 30 }),
      listRow({ id: "thr_child", title: null, titleFallback: "Fix the tests", parentThreadId: "thr_root", projectId: "proj_personal", lastReadAt: null }),
      listRow({ id: "thr_bare", title: null, projectId: "proj_gone", lastReadAt: 20, latestAttentionAt: 20 }),
    ]);
    expect((await reads.threads()).rows).toEqual([
      { id: "thr_root", title: "Ship the release", projectId: "proj_web", projectName: "web", root: true, parentId: null, state: "idle", pinned: true, unread: true, updatedAt: 30 },
      { id: "thr_child", title: "Fix the tests", projectId: "proj_personal", projectName: "Personal", root: false, parentId: "thr_root", state: "idle", pinned: false, unread: true, updatedAt: 100 },
      { id: "thr_bare", title: "", projectId: "proj_gone", projectName: "", root: true, parentId: null, state: "idle", pinned: false, unread: false, updatedAt: 100 },
    ]);
    expect(calls("projects.list")).toEqual([[{ includePersonal: true }]]);
  });

  it("reads every page, until one comes back short", async () => {
    const many = Array.from({ length: 450 }, (_, index) => listRow({ id: `thr_${index}` }));
    const { reads, calls } = withThreads(many);
    const all = await reads.threads();
    expect(all.rows).toHaveLength(450);
    expect(all.complete).toBe(true);
    expect(calls("threads.list").map(([args]) => (args as { offset: number }).offset)).toEqual([0, 200, 400]);
  });

  it("asks once more after a full last page, and keeps a thread the pages gave twice only once", async () => {
    const full = Array.from({ length: 200 }, (_, index) => listRow({ id: `thr_${index}` }));
    const { reads, calls } = load({
      threads: { list: ({ offset = 0 }) => (offset === 0 ? full : [listRow({ id: "thr_199" }), listRow({ id: "thr_late" })]) },
      projects: { list: () => PROJECTS },
    });
    const { rows } = await reads.threads();
    expect(rows).toHaveLength(201);
    expect(rows.at(-1)?.id).toBe("thr_late");
    expect(calls("threads.list")).toHaveLength(2);
  });

  it("C-10: stops after fifty pages, and says the list is not complete: a bb that ignores the offset would be read for ever", async () => {
    const full = Array.from({ length: 200 }, (_, index) => listRow({ id: `thr_${index}` }));
    const { reads, calls } = load({ threads: { list: () => full }, projects: { list: () => PROJECTS } });
    const { rows, complete } = await reads.threads();
    expect(calls("threads.list")).toHaveLength(50);
    expect(rows).toHaveLength(200);
    expect(complete).toBe(false);
  });

  it("PS-4: leaves out a hidden, archived or deleted thread even if bb hands one over", async () => {
    const { reads } = withThreads([
      listRow({ id: "thr_hidden", visibility: "hidden" }),
      listRow({ id: "thr_archived", archivedAt: 50 }),
      listRow({ id: "thr_deleted", deletedAt: 50 }),
      listRow({ id: "thr_seen" }),
    ]);
    expect((await reads.threads()).rows.map((row) => row.id)).toEqual(["thr_seen"]);
  });

  it("throws when bb cannot be read", async () => {
    const { reads } = load({
      threads: {
        list: () => {
          throw new Error("HTTP 503: bb is restarting");
        },
      },
      projects: { list: () => PROJECTS },
    });
    await expect(reads.threads()).rejects.toThrow("HTTP 503: bb is restarting");
  });
});

/** A stored event as `threads.events.list` gives it, with only what `sdkReads` reads. */
function completedItem(seq: number, item: Record<string, unknown>) {
  return { seq, createdAt: seq * 1000, type: "item/completed", data: { item } };
}

describe("sdkReads: latestReply", () => {
  it("gives the latest turn's reply, and when that turn ended", async () => {
    const { reads, calls } = load({
      threads: {
        output: () => ({ output: "All tests pass." }),
        events: { list: () => [{ seq: 41, createdAt: 41_000, type: "turn/completed", data: {} }] },
      },
    });
    expect(await reads.latestReply("thr_a")).toEqual({ text: "All tests pass.", at: 41_000 });
    expect(calls("threads.output")).toEqual([[{ threadId: "thr_a" }]]);
    expect(calls("threads.events.list")).toEqual([[{ threadId: "thr_a", types: ["turn/started", "turn/completed"], order: "desc", limit: 1 }]]);
  });

  it("goes back to the reply before when the latest turn wrote nothing: the thread's own last message", async () => {
    const { reads, calls } = load({
      threads: {
        output: () => ({ output: null }),
        events: {
          list: () => [
            completedItem(9, { type: "compaction" }),
            completedItem(8, { type: "agentMessage", text: "   " }),
            completedItem(7, { type: "agentMessage", text: "A subagent's words.", parentToolCallId: "call_1" }),
            completedItem(6, { type: "commandExecution", command: "npm test" }),
            completedItem(5, { type: "agentMessage", text: "The build is green." }),
            completedItem(4, { type: "agentMessage", text: "An older reply." }),
          ],
        },
      },
    });
    expect(await reads.latestReply("thr_a")).toEqual({ text: "The build is green.", at: 5000 });
    expect(calls("threads.events.list")).toEqual([[{ threadId: "thr_a", types: ["item/completed"], order: "desc", limit: 100 }]]);
  });

  it("reads further back a page at a time, never more than bb's hundred events, and gives up after a few pages", async () => {
    const page = (from: number) => Array.from({ length: 100 }, (_, index) => completedItem(from - index, { type: "commandExecution", command: "ls" }));
    const found = load({
      threads: {
        output: () => ({ output: "" }),
        events: { list: ({ beforeSeq }) => (beforeSeq === undefined ? page(500) : [completedItem(400, { type: "agentMessage", text: "Found it." })]) },
      },
    });
    expect(await found.reads.latestReply("thr_a")).toEqual({ text: "Found it.", at: 400_000 });
    expect(found.calls("threads.events.list")[1]).toEqual([{ threadId: "thr_a", types: ["item/completed"], order: "desc", limit: 100, beforeSeq: 401 }]);

    const endless = load({
      threads: { output: () => ({ output: null }), events: { list: ({ beforeSeq }) => page(Number(beforeSeq ?? 100_000) - 1) } },
    });
    expect(await endless.reads.latestReply("thr_a")).toBeNull();
    expect(endless.calls("threads.events.list")).toHaveLength(3);
  });

  it("gives nothing for a thread that never replied", async () => {
    const { reads } = load({ threads: { output: () => ({ output: null }), events: { list: () => [] } } });
    expect(await reads.latestReply("thr_a")).toBeNull();
  });
});

describe("sdkReads: projects", () => {
  it("gives every project a thread can be started in by its name, and leaves the personal one out", async () => {
    const { reads, calls } = load({
      projects: {
        list: () => [
          { id: "proj_web", name: "web", kind: "standard" },
          { id: "proj_personal", name: "Personal", kind: "personal" },
          { id: "proj_api", name: "api", kind: "standard" },
        ],
      },
    });
    expect(await reads.projects()).toEqual([
      { id: "proj_web", name: "web" },
      { id: "proj_api", name: "api" },
    ]);
    // bb is not asked for the personal project; the filter holds even if it hands one over.
    expect(calls("projects.list")).toEqual([[]]);
  });

  it("throws when bb cannot be read", async () => {
    const { reads } = load({
      projects: {
        list: () => {
          throw new Error("HTTP 503: bb is restarting");
        },
      },
    });
    await expect(reads.projects()).rejects.toThrow("HTTP 503: bb is restarting");
  });
});

describe("sdkReads: search", () => {
  it("gives the ids of the threads bb's search found among those not archived, best first", async () => {
    const { reads, calls } = load({
      threads: {
        search: () => ({
          active: { results: [{ thread: { id: "thr_b" }, matches: [] }, { thread: { id: "thr_a" }, matches: [] }], total: 2, totalCapped: false },
          archived: { results: [{ thread: { id: "thr_old" }, matches: [] }], total: 1, totalCapped: false },
        }),
      },
    });
    expect(await reads.search("  payments ")).toEqual(["thr_b", "thr_a"]);
    expect(calls("threads.search")).toEqual([[{ query: "payments", limitPerGroup: 8 }]]);
  });

  it("does not ask bb for less than two characters, which bb refuses", async () => {
    const { reads, calls } = load({ threads: { search: () => ({ active: { results: [] } }) } });
    expect(await reads.search(" a ")).toEqual([]);
    expect(await reads.search("")).toEqual([]);
    expect(calls("threads.search")).toEqual([]);
  });
});
