import { createFakeSdk, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import { describe, expect, it } from "vitest";

import { bbThreads } from "./bb-ports";
import { CompactFirstRefused } from "./ports";

const SERVER_HOST = "host_server";

function source(hostId: string, isDefault: boolean) {
  return { hostId, isDefault, path: `/checkouts/${hostId}`, type: "local_path" };
}

function fakeSdk(sources: ReturnType<typeof source>[] = []) {
  return createFakeSdk({
    pluginId: "firstmate-crew",
    overrides: {
      system: { config: () => ({ primaryHostId: SERVER_HOST }) },
      projects: { get: ({ projectId }) => ({ id: projectId, name: "web", sources }) },
      threads: { spawn: () => makeThreadResponse({ id: "thr_new" }) },
    },
  });
}

function spawnedEnvironment(harness: ReturnType<typeof fakeSdk>["harness"]): unknown {
  const [args] = harness.callsTo("threads.spawn")[0] as [{ environment: unknown }];
  return args.environment;
}

describe("bbThreads.spawn", () => {
  it("starts a thread in a plain directory on the bb server's own machine", async () => {
    const { sdk, harness } = fakeSdk();
    await bbThreads(sdk).spawn({ projectId: "proj_home", title: "First mate", prompt: "hi", environment: { kind: "path", path: "/home/fm" }, metadata: {} });
    expect(spawnedEnvironment(harness)).toEqual({ type: "host", hostId: SERVER_HOST, workspace: { type: "unmanaged", path: "/home/fm" } });
  });

  it("starts a worktree on the server's machine when the project has a checkout there", async () => {
    const { sdk, harness } = fakeSdk([source("host_other", true), source(SERVER_HOST, false)]);
    await bbThreads(sdk).spawn({ projectId: "proj_web", title: "t", prompt: "p", environment: { kind: "worktree" }, metadata: {} });
    expect(spawnedEnvironment(harness)).toEqual({
      type: "host",
      hostId: SERVER_HOST,
      workspace: { type: "managed-worktree", baseBranch: { kind: "default" } },
    });
  });

  it("starts a worktree on the machine of the project's default checkout when the server has none", async () => {
    const { sdk, harness } = fakeSdk([source("host_a", false), source("host_b", true)]);
    await bbThreads(sdk).spawn({ projectId: "proj_web", title: "t", prompt: "p", environment: { kind: "worktree" }, metadata: {} });
    expect(spawnedEnvironment(harness)).toMatchObject({ type: "host", hostId: "host_b" });
  });

  it("names no machine when reusing an environment, which already has one", async () => {
    const { sdk, harness } = fakeSdk();
    await bbThreads(sdk).spawn({ projectId: "proj_web", title: "t", prompt: "p", environment: { kind: "reuse", environmentId: "env_1" }, metadata: {} });
    expect(spawnedEnvironment(harness)).toEqual({ type: "reuse", environmentId: "env_1" });
  });

  it("asks bb to create the thread pinned only when told to", async () => {
    const { sdk, harness } = fakeSdk();
    const threads = bbThreads(sdk);
    await threads.spawn({ projectId: "proj_home", title: "First mate", prompt: "hi", environment: { kind: "path", path: "/home/fm" }, metadata: {}, pinned: true });
    await threads.spawn({ projectId: "proj_web", title: "t", prompt: "p", environment: { kind: "reuse", environmentId: "env_1" }, metadata: {} });
    const pinned = harness.callsTo("threads.spawn").map(([args]) => (args as { pinned?: boolean }).pinned);
    expect(pinned).toEqual([true, undefined]);
  });

  it("passes Notify parent through when given, and leaves bb's default otherwise", async () => {
    const { sdk, harness } = fakeSdk();
    const threads = bbThreads(sdk);
    const reuse = { kind: "reuse", environmentId: "env_1" } as const;
    await threads.spawn({ projectId: "proj_web", title: "t", prompt: "p", parentThreadId: "thr_mate", parentNotifications: "auto", environment: reuse, metadata: {} });
    await threads.spawn({ projectId: "proj_web", title: "t", prompt: "p", environment: reuse, metadata: {} });
    const values = harness.callsTo("threads.spawn").map(([args]) => (args as { parentNotifications?: string }).parentNotifications);
    expect(values).toEqual(["auto", undefined]);
  });

  it("passes any reasoning level through for bb to check against the model", async () => {
    const { sdk, harness } = fakeSdk();
    const threads = bbThreads(sdk);
    for (const reasoningLevel of ["minimal", "high", ""]) {
      await threads.spawn({ projectId: "proj_web", title: "t", prompt: "p", environment: { kind: "reuse", environmentId: "env_1" }, reasoningLevel, metadata: {} });
    }
    const levels = harness.callsTo("threads.spawn").map(([args]) => (args as { reasoningLevel?: string }).reasoningLevel);
    expect(levels).toEqual(["minimal", "high", undefined]);
  });

  it("passes the agent options through, and none when there are none", async () => {
    const { sdk, harness } = fakeSdk();
    const threads = bbThreads(sdk);
    const reuse = { kind: "reuse", environmentId: "env_1" } as const;
    await threads.spawn({ projectId: "proj_web", title: "t", prompt: "p", environment: reuse, sessionOptions: { speed: "fast", web: true }, metadata: {} });
    await threads.spawn({ projectId: "proj_web", title: "t", prompt: "p", environment: reuse, metadata: {} });
    const options = harness.callsTo("threads.spawn").map(([args]) => (args as { sessionOptions?: unknown }).sessionOptions);
    expect(options).toEqual([{ speed: "fast", web: true }, undefined]);
  });
});

describe("bbThreads.send", () => {
  it("asks bb to compact first, queued as queue-if-active, for compact-first, and passes other modes as they are", async () => {
    const { sdk, harness } = createFakeSdk({ pluginId: "firstmate-crew", overrides: { threads: { send: () => ({ delivery: "sent" }) } } });
    const threads = bbThreads(sdk);
    await threads.send("thr_1", "hi", "compact-first");
    await threads.send("thr_1", "hi", "steer");
    const sent = harness.callsTo("threads.send").map(([args]) => {
      const { mode, compactFirst } = args as { mode: string; compactFirst?: boolean };
      return { mode, compactFirst };
    });
    expect(sent).toEqual([
      { mode: "queue-if-active", compactFirst: true },
      { mode: "steer", compactFirst: undefined },
    ]);
  });
});

describe("bbThreads.send refusals", () => {
  /** bb's client error: `HTTP <status>: <message>` with the status on it, as `BbHttpError` has. */
  function httpError(status: number, message: string): Error {
    return Object.assign(new Error(`HTTP ${status}: ${message}`), { name: "BbHttpError", status, code: "invalid_request" });
  }

  function failingSdk(error: unknown) {
    return createFakeSdk({
      pluginId: "firstmate-crew",
      overrides: {
        threads: {
          send: () => {
            throw error;
          },
        },
      },
    });
  }

  it.each([400, 409])("names a compact-first send bb answered with %i a refusal", async (status) => {
    const { sdk } = failingSdk(httpError(status, "Context can only be compacted while the thread is idle or errored"));
    const failure = await bbThreads(sdk).send("thr_1", "hi", "compact-first").catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(CompactFirstRefused);
    expect((failure as Error).message).toContain("Context can only be compacted");
  });

  it.each([
    ["a server error", httpError(500, "boom")],
    ["a lost connection", new TypeError("fetch failed")],
    ["a timeout", Object.assign(new Error("BB request timed out after 75 seconds."), { name: "BbRequestTimeoutError" })],
  ])("passes %s on as it is, since bb may have accepted the send", async (_what, error) => {
    const { sdk } = failingSdk(error);
    await expect(bbThreads(sdk).send("thr_1", "hi", "compact-first")).rejects.toBe(error);
  });

  it("never names a refusal for a send that did not ask to compact first", async () => {
    const error = httpError(409, "conflict");
    const { sdk } = failingSdk(error);
    await expect(bbThreads(sdk).send("thr_1", "hi", "auto")).rejects.toBe(error);
  });
});

describe("bbThreads.workspacePath", () => {
  function sdkWithEnvironment(environment: { hostId: string; path: string | null }) {
    return createFakeSdk({
      pluginId: "firstmate-crew",
      overrides: {
        system: { config: () => ({ primaryHostId: SERVER_HOST }) },
        environments: { get: ({ environmentId }) => ({ id: environmentId, ...environment }) },
      },
    });
  }

  it("is the environment's directory when it is on the bb server's machine", async () => {
    const { sdk } = sdkWithEnvironment({ hostId: SERVER_HOST, path: "/home/fm" });
    expect(await bbThreads(sdk).workspacePath("env_1")).toBe("/home/fm");
  });

  it("is null for an environment on another machine", async () => {
    const { sdk } = sdkWithEnvironment({ hostId: "host_other", path: "/home/fm" });
    expect(await bbThreads(sdk).workspacePath("env_1")).toBeNull();
  });
});

describe("bbThreads.origin", () => {
  function notFound(): Error {
    return Object.assign(new Error("not found"), { status: 404 });
  }

  // The getters are async, as the real SDK's requests are: a 404 arrives as a rejection, not a throw.
  function sdkWithThread(options: { environmentId?: string | null; projectGone?: boolean; threadGone?: boolean } = {}) {
    return createFakeSdk({
      pluginId: "firstmate-crew",
      overrides: {
        threads: {
          get: async ({ threadId }) => {
            if (options.threadGone) throw notFound();
            return makeThreadResponse({ id: threadId, projectId: "proj_web", environmentId: options.environmentId === undefined ? "env_1" : options.environmentId });
          },
        },
        projects: {
          get: async ({ projectId }) => {
            if (options.projectGone) throw notFound();
            return { id: projectId, name: "web", sources: [] };
          },
        },
        environments: { get: ({ environmentId }) => ({ id: environmentId, branchName: "fix/login-redirect" }) },
      },
    });
  }

  it("names the thread's project and its environment's branch", async () => {
    const { sdk } = sdkWithThread();
    expect(await bbThreads(sdk).origin("thr_1")).toEqual({ projectName: "web", branchName: "fix/login-redirect" });
  });

  it("has no branch for a thread without an environment, and no project name for a project bb no longer has", async () => {
    expect(await bbThreads(sdkWithThread({ environmentId: null }).sdk).origin("thr_1")).toEqual({ projectName: "web", branchName: null });
    expect(await bbThreads(sdkWithThread({ projectGone: true }).sdk).origin("thr_1")).toEqual({ projectName: null, branchName: "fix/login-redirect" });
  });

  it("is null for a thread bb does not have", async () => {
    expect(await bbThreads(sdkWithThread({ threadGone: true }).sdk).origin("thr_1")).toBeNull();
  });
});

describe("bbThreads.children", () => {
  it("reads each live child's Notify parent setting from its row", async () => {
    const { sdk } = createFakeSdk({
      pluginId: "firstmate-crew",
      overrides: {
        threads: {
          list: () => [
            makeThreadResponse({ id: "thr_auto", parentThreadId: "thr_mate", parentNotifications: "auto" }),
            makeThreadResponse({ id: "thr_off", parentThreadId: "thr_mate", parentNotifications: "off" }),
            makeThreadResponse({ id: "thr_gone", parentThreadId: "thr_mate", parentNotifications: "stuck", archivedAt: 1 }),
          ],
        },
      },
    });
    const children = await bbThreads(sdk).children("thr_mate");
    expect(children.map((child) => [child.id, child.parentNotifications])).toEqual([
      ["thr_auto", "auto"],
      ["thr_off", "off"],
    ]);
  });
});

describe("a thread's title", () => {
  it("is what bb's sidebar calls a thread without one", async () => {
    const titled = async (fields: object) => {
      const { sdk } = createFakeSdk({ pluginId: "firstmate-crew", overrides: { threads: { get: () => makeThreadResponse({ id: "thr_1", ...fields }) } } });
      return (await bbThreads(sdk).get("thr_1"))?.title;
    };
    expect(await titled({ title: "Footer", titleFallback: "Look at the footer" })).toBe("Footer");
    expect(await titled({ title: null, titleFallback: "Look at the footer" })).toBe("Look at the footer");
    expect(await titled({ title: null, titleFallback: null })).toBeNull();
  });
});

describe("bbThreads.children, past a page", () => {
  // bb 0.51 lists at most `limit` rows; a crew past one page must still all reach the board.
  it("asks for page after page until one comes back short", async () => {
    const crew = Array.from({ length: 450 }, (_, index) => makeThreadResponse({ id: `thr_${index}`, parentThreadId: "thr_mate" }));
    const { sdk, harness } = createFakeSdk({
      pluginId: "firstmate-crew",
      overrides: {
        threads: {
          list: ({ limit, offset }) => crew.slice(offset ?? 0, (offset ?? 0) + limit),
        },
      },
    });
    const children = await bbThreads(sdk).children("thr_mate");
    expect(children.map((child) => child.id)).toEqual(crew.map((thread) => thread.id));
    const calls = harness.callsTo("threads.list") as Array<[{ limit: number; offset?: number }]>;
    expect(calls.map(([{ limit, offset }]) => [limit, offset])).toEqual([
      [200, 0],
      [200, 200],
      [200, 400],
    ]);
  });
});

describe("bbThreads.ownThreads and find", () => {
  it("lists the plugin's threads page by page, archived ones included and deleted ones not", async () => {
    const rows = Array.from({ length: 201 }, (_, index) => makeThreadResponse({ id: `thr_${index}`, archivedAt: index % 2 === 0 ? 5 : null, deletedAt: index === 200 ? 9 : null }));
    const { sdk, harness } = createFakeSdk({
      pluginId: "firstmate-crew",
      overrides: { threads: { list: ({ limit, offset }) => rows.slice(offset ?? 0, (offset ?? 0) + limit) } },
    });
    const own = await bbThreads(sdk, "my-plugin").ownThreads();
    expect(own).toHaveLength(200);
    expect(own[0]).toMatchObject({ id: "thr_0", archivedAt: 5 });
    expect(harness.callsTo("threads.list")).toEqual([
      [{ originPluginId: "my-plugin", limit: 200, offset: 0 }],
      [{ originPluginId: "my-plugin", limit: 200, offset: 200 }],
    ]);
  });

  it("finds an archived thread, and answers null for a deleted one", async () => {
    const at = (deletedAt: number | null) =>
      createFakeSdk({ pluginId: "firstmate-crew", overrides: { threads: { get: ({ threadId }) => makeThreadResponse({ id: threadId, archivedAt: 5, deletedAt }) } } }).sdk;
    expect(await bbThreads(at(null)).find("thr_a")).toMatchObject({ id: "thr_a", archivedAt: 5 });
    expect(await bbThreads(at(9)).find("thr_a")).toBeNull();
  });
});

describe("bbThreads.metadataOf", () => {
  function sdkWithMetadata(metadata: Record<string, Record<string, string>>) {
    return createFakeSdk({
      pluginId: "firstmate-crew",
      overrides: {
        threads: {
          experimental_listPluginMetadata: ({ threadIds }) => ({
            threads: threadIds.filter((threadId) => threadId in metadata).map((threadId) => ({ threadId, metadata: metadata[threadId]! })),
          }),
        },
      },
    });
  }

  it("reads every thread's metadata in one request, leaving out a thread with none", async () => {
    const { sdk, harness } = sdkWithMetadata({ thr_a: { task: "a" }, thr_c: { task: "c" } });
    const found = await bbThreads(sdk).metadataOf(["thr_a", "thr_b", "thr_c"]);
    expect(found).toEqual(new Map([["thr_a", { task: "a" }], ["thr_c", { task: "c" }]]));
    expect(harness.callsTo("threads.experimental_listPluginMetadata")).toEqual([[expect.objectContaining({ threadIds: ["thr_a", "thr_b", "thr_c"] })]]);
  });

  it("splits a crew larger than bb answers for at once into requests of 200, and sends none for no threads", async () => {
    const ids = Array.from({ length: 450 }, (_, index) => `thr_${index}`);
    const { sdk, harness } = sdkWithMetadata({ thr_0: { task: "first" }, thr_449: { task: "last" } });
    const found = await bbThreads(sdk).metadataOf(ids);
    expect(found).toEqual(new Map([["thr_0", { task: "first" }], ["thr_449", { task: "last" }]]));
    const batches = harness.callsTo("threads.experimental_listPluginMetadata").map(([args]) => (args as { threadIds: string[] }).threadIds);
    expect(batches.map((batch) => batch.length)).toEqual([200, 200, 50]);
    expect(batches.flat()).toEqual(ids);

    const empty = sdkWithMetadata({});
    expect(await bbThreads(empty.sdk).metadataOf([])).toEqual(new Map());
    expect(empty.harness.callsTo("threads.experimental_listPluginMetadata")).toEqual([]);
  });
});

describe("bbThreads, autocompact's reads", () => {
  it("reads a thread's rest state from its row and its pending interactions", async () => {
    const { sdk, harness } = fakeSdk();
    harness.stub("threads.get", () =>
      makeThreadResponse({
        id: "thr_1",
        status: "idle",
        parentThreadId: "thr_mate",
        runtime: { displayStatus: "waiting-for-host", failure: null },
        queuedMessageCount: 2,
        activeBackgroundAgentCount: 1,
      }),
    );
    harness.stub("threads.interactions.list", () => [{ status: "pending" }, { status: "resolved" }]);

    expect(await bbThreads(sdk).restState("thr_1")).toEqual({
      status: "idle",
      parentThreadId: "thr_mate",
      runtimeStatus: "waiting-for-host",
      queuedMessages: 2,
      pendingInteractions: 1,
      backgroundAgents: 1,
    });
  });

  it("has no rest state for an archived thread", async () => {
    const { sdk, harness } = fakeSdk();
    harness.stub("threads.get", () => makeThreadResponse({ id: "thr_1", archivedAt: 5 }));
    expect(await bbThreads(sdk).restState("thr_1")).toBeNull();
  });

  it("takes the end of the last turn from the newest turn/completed event", async () => {
    const { sdk, harness } = fakeSdk();
    harness.stub("threads.events.list", () => [{ seq: 42, createdAt: 1_700_000_000_000, type: "turn/completed" }]);

    expect(await bbThreads(sdk).lastTurnEnd("thr_1")).toEqual({ seq: 42, at: 1_700_000_000_000 });
    expect(harness.callsTo("threads.events.list")[0]).toEqual([{ threadId: "thr_1", types: ["turn/completed"], order: "desc", limit: "1" }]);
  });

  it("reads the last message of the thread's own from its log, skipping subagents' and paging 100 rows at a time", async () => {
    const { sdk, harness } = fakeSdk();
    const message = (seq: number, item: Record<string, unknown>) => ({ seq, createdAt: seq, type: "item/completed", data: { item } });
    const tools = Array.from({ length: 100 }, (_, index) => message(300 - index, { type: "commandExecution", id: `c${index}` }));
    harness.stub("threads.events.list", (input: { limit: string; beforeSeq?: string }) => {
      if (Number(input.limit) > 100) throw new Error("HTTP 400: Thread event limit cannot exceed 100");
      if (input.beforeSeq === undefined) return tools;
      return [
        message(150, { type: "agentMessage", id: "s", text: "done: the subagent's", parentToolCallId: "tool_1" }),
        message(149, { type: "agentMessage", id: "e", text: "  " }),
        message(148, { type: "agentMessage", id: "m", text: "blocked: need a key" }),
        message(147, { type: "agentMessage", id: "o", text: "working: older" }),
      ];
    });

    expect(await bbThreads(sdk).lastAgentMessage("thr_1")).toBe("blocked: need a key");
    expect(harness.callsTo("threads.events.list").map(([input]) => input)).toEqual([
      { threadId: "thr_1", types: ["item/completed"], order: "desc", limit: "100" },
      { threadId: "thr_1", types: ["item/completed"], order: "desc", limit: "100", beforeSeq: "201" },
    ]);
  });

  it("has no last message when the log holds none, and stops at its first row", async () => {
    const { sdk, harness } = fakeSdk();
    harness.stub("threads.events.list", () => [{ seq: 3, createdAt: 3, type: "item/completed", data: { item: { type: "reasoning", id: "r" } } }]);
    expect(await bbThreads(sdk).lastAgentMessage("thr_1")).toBeNull();
    expect(harness.callsTo("threads.events.list")).toHaveLength(1);
  });

  it("has no last turn for a thread that has never finished one", async () => {
    const { sdk, harness } = fakeSdk();
    harness.stub("threads.events.list", () => []);
    expect(await bbThreads(sdk).lastTurnEnd("thr_1")).toBeNull();
  });

  it("counts turn/started events after a sequence, no further than the limit", async () => {
    const { sdk, harness } = fakeSdk();
    harness.stub("threads.events.list", () => [{ seq: 43 }, { seq: 50 }]);

    expect(await bbThreads(sdk).turnsStartedAfter("thr_1", 42, 2)).toBe(2);
    expect(harness.callsTo("threads.events.list")[0]).toEqual([
      { threadId: "thr_1", types: ["turn/started"], afterSeq: "42", order: "asc", limit: "2" },
    ]);
  });

  it("reads context usage, and none when bb has no figure", async () => {
    const { sdk, harness } = fakeSdk();
    harness.stub("threads.context", () => ({ usage: { usedTokens: 250_000, estimated: true, modelContextWindow: 1_000_000 } }));
    expect(await bbThreads(sdk).contextUsage("thr_1")).toEqual({ usedTokens: 250_000, estimated: true, cacheExpiresAt: null });

    harness.stub("threads.context", () => ({ usage: null }));
    expect(await bbThreads(sdk).contextUsage("thr_1")).toBeNull();
  });

  it("reads when bb says the prompt cache expires, as epoch milliseconds", async () => {
    const { sdk, harness } = fakeSdk();
    const usage = { usedTokens: 250_000, estimated: false, modelContextWindow: 1_000_000, compactionOfferAt: "2026-10-28T12:00:00.000Z" };
    harness.stub("threads.context", () => ({ usage }));
    expect((await bbThreads(sdk).contextUsage("thr_1"))?.cacheExpiresAt).toBe(Date.UTC(2026, 9, 28, 12));
  });
});

describe("bbThreads read state and turn events", () => {
  it("reads the latest turn events newest first, and the read watermark", async () => {
    const { sdk, harness } = createFakeSdk({
      pluginId: "firstmate-crew",
      overrides: {
        threads: {
          get: () => makeThreadResponse({ id: "thr_mate", lastReadAt: 1_500, latestAttentionAt: 5_000 }),
          events: {
            list: () =>
              [
                { seq: 4, createdAt: 5_000, type: "turn/completed" },
                { seq: 3, createdAt: 4_000, type: "turn/started" },
              ] as never,
          },
        },
      },
    });
    const threads = bbThreads(sdk);
    expect(await threads.recentTurnEvents("thr_mate", 3)).toEqual([
      { type: "completed", seq: 4, at: 5_000 },
      { type: "started", seq: 3, at: 4_000 },
    ]);
    expect(harness.callsTo("threads.events.list")[0]?.[0]).toMatchObject({
      threadId: "thr_mate",
      types: ["turn/started", "turn/completed"],
      order: "desc",
      limit: "3",
    });
    expect(await threads.readState("thr_mate")).toEqual({ lastReadAt: 1_500, latestAttentionAt: 5_000 });
  });

  it("reads no watermark for an archived thread", async () => {
    const { sdk } = createFakeSdk({
      pluginId: "firstmate-crew",
      overrides: { threads: { get: () => makeThreadResponse({ id: "thr_mate", archivedAt: 9 }) } },
    });
    expect(await bbThreads(sdk).readState("thr_mate")).toBeNull();
  });
});

describe("bbThreads.dependents", () => {
  const row = (id: string, fields: Record<string, unknown> = {}) =>
    makeThreadResponse({ id, status: "idle", parentThreadId: null, lifecycleOwnerThreadId: null, sourceThreadId: null, visibility: "visible", ...fields } as never);
  const notFound = () => Object.assign(new Error("HTTP 404: not found"), { status: 404 });

  it("finds threads at any depth, across pages, through an archived thread, and stops at a deleted one", async () => {
    const { sdk, harness } = fakeSdk();
    const filler = Array.from({ length: 200 }, (_, index) => row(`thr_other${index}`));
    const live = [
      row("thr_mate"),
      row("thr_fork", { visibility: "hidden", sourceThreadId: "thr_mate" }),
      ...filler,
      // On the second page, under the fork on the first.
      row("thr_fork_child", { visibility: "hidden", parentThreadId: "thr_fork", status: "active" }),
      // Under an archived side chat of the first mate, which no live page has.
      row("thr_owned", { lifecycleOwnerThreadId: "thr_archived" }),
      // Under a deleted thread that was the first mate's child: bb's archive no longer reaches it.
      row("thr_orphan", { parentThreadId: "thr_deleted" }),
      // A visible fork is not taken along.
      row("thr_visible_fork", { sourceThreadId: "thr_mate" }),
      // Its parent is gone from bb altogether.
      row("thr_stray", { parentThreadId: "thr_missing" }),
    ];
    harness.stub("threads.list", ({ limit, offset }: { limit: number; offset?: number }) => live.slice(offset ?? 0, (offset ?? 0) + limit));
    // Async, as the real SDK's requests are: a 404 arrives as a rejection.
    harness.stub("threads.get", async ({ threadId }: { threadId: string }) => {
      if (threadId === "thr_archived") return row("thr_archived", { visibility: "hidden", sourceThreadId: "thr_mate", archivedAt: 5 });
      if (threadId === "thr_deleted") return row("thr_deleted", { parentThreadId: "thr_mate", archivedAt: 5, deletedAt: 6 });
      throw notFound();
    });

    const found = await bbThreads(sdk).dependents("thr_mate");

    expect(found.map((dependent) => dependent.id).sort()).toEqual(["thr_fork", "thr_fork_child", "thr_owned"]);
    expect(found.find((dependent) => dependent.id === "thr_fork_child")).toEqual({ id: "thr_fork_child", status: "active", parentThreadId: "thr_fork", hidden: true });
    expect(harness.callsTo("threads.list").map(([args]) => (args as { offset: number }).offset)).toEqual([0, 200]);
  });

  it("keeps a live worker it found only by its id, when the pages shifted under the scan", async () => {
    const { sdk, harness } = fakeSdk();
    const filler = Array.from({ length: 198 }, (_, index) => row(`thr_other${index}`));
    const before = [
      row("thr_mate"),
      row("thr_gone"),
      ...filler,
      // First on page two: an active hidden fork of the first mate, then its own idle, parentless hidden fork.
      row("thr_worker", { visibility: "hidden", sourceThreadId: "thr_mate", status: "active" }),
      row("thr_nested", { visibility: "hidden", sourceThreadId: "thr_worker" }),
    ];
    // thr_gone is archived between the two pages: everything after it moves up one, so the worker, the last
    // row of page one now, is read on neither page.
    const after = before.filter((thread) => thread.id !== "thr_gone");
    harness.stub("threads.list", ({ limit, offset }: { limit: number; offset?: number }) =>
      (offset ?? 0) === 0 ? before.slice(0, limit) : after.slice(offset, (offset ?? 0) + limit),
    );
    harness.stub("threads.get", async ({ threadId }: { threadId: string }) => {
      const found = after.find((thread) => thread.id === threadId);
      if (found === undefined) throw notFound();
      return found;
    });

    const found = await bbThreads(sdk).dependents("thr_mate");

    expect(found).toContainEqual({ id: "thr_worker", status: "active", parentThreadId: null, hidden: true });
    expect(found.map((dependent) => dependent.id).sort()).toEqual(["thr_nested", "thr_worker"]);
  });

  it("ends a loop of links", async () => {
    const { sdk, harness } = fakeSdk();
    const live = [row("thr_mate"), row("thr_a", { parentThreadId: "thr_b" }), row("thr_b", { lifecycleOwnerThreadId: "thr_a" }), row("thr_c", { parentThreadId: "thr_mate" })];
    harness.stub("threads.list", () => live);

    expect((await bbThreads(sdk).dependents("thr_mate")).map((dependent) => dependent.id)).toEqual(["thr_c"]);
  });
});

describe("bbThreads.queuedSubmissions and presence", () => {
  it("lists who asked for each turn since the last one ended, reading no further back", async () => {
    const { sdk, harness } = fakeSdk();
    harness.stub("threads.events.list", (input: { types: string[] }) =>
      input.types[0] === "turn/completed"
        ? [{ seq: 40, createdAt: 1, type: "turn/completed" }]
        : [
            { seq: 41, type: "client/turn/requested", data: { initiator: "system" } },
            { seq: 42, type: "client/turn/requested", data: { initiator: "user" } },
            { seq: 43, type: "client/turn/requested", data: {} },
          ],
    );

    expect(await bbThreads(sdk).turnRequestsSinceLastTurn("thr_mate")).toEqual(["system", "user", "unknown"]);
    expect(harness.callsTo("threads.events.list")[1]).toEqual([
      { threadId: "thr_mate", types: ["client/turn/requested"], order: "asc", limit: "100", afterSeq: "40" },
    ]);
  });

  it("tells a retry of a failed turn, which bb records as system, by its retry marker", async () => {
    const { sdk, harness } = fakeSdk();
    harness.stub("threads.events.list", (input: { types: string[] }) =>
      input.types[0] === "turn/completed"
        ? []
        : [
            // bb 0.52's turn-retry: a retry is dispatched as `system` (dispatch-author.ts) with its marker.
            { seq: 7, type: "client/turn/requested", data: { initiator: "system", retryOfRequestId: "req_1", retryAttempt: 2 } },
            // An ordinary notice, a crewmate moved off: `system` with no marker.
            { seq: 8, type: "client/turn/requested", data: { initiator: "system" } },
          ],
    );

    expect(await bbThreads(sdk).turnRequestsSinceLastTurn("thr_mate")).toEqual(["retry", "system"]);
  });

  it("counts the queued messages that are not bb's own notices", async () => {
    const { sdk, harness } = fakeSdk();
    const inline = { kind: "inline" };
    harness.stub("threads.queuedMessages.list", () => [
      { initiator: "system", payload: inline },
      { initiator: "user", payload: inline },
      { initiator: "agent", payload: inline },
      { initiator: "system", payload: inline },
    ]);

    expect(await bbThreads(sdk).queuedSubmissions("thr_mate")).toBe(2);
    expect(harness.callsTo("threads.queuedMessages.list")[0]).toEqual([{ threadId: "thr_mate" }]);
  });

  it("counts a scheduled retry of a failed turn, though bb queues it as system, and not a notice", async () => {
    const { sdk, harness } = fakeSdk();
    harness.stub("threads.queuedMessages.list", () => [
      { initiator: "system", payload: { kind: "retry", attempt: 2, reason: "rate-limit", retryOfTurnRequestId: "req_1" } },
      { initiator: "system", payload: { kind: "inline" } },
    ]);

    expect(await bbThreads(sdk).queuedSubmissions("thr_mate")).toBe(1);
  });

  it("gives each queued message's words", async () => {
    const { sdk, harness } = fakeSdk();
    harness.stub("threads.queuedMessages.list", () => [
      { content: [{ type: "text", text: "one", mentions: [] }, { type: "image", url: "x" }] },
      { content: [{ type: "text", text: "two", mentions: [] }, { type: "text", text: "three", mentions: [] }] },
    ]);
    expect(await bbThreads(sdk).queuedTexts("thr_mate")).toEqual(["one", "two\nthree"]);
  });

  describe("textsBeingAnswered", () => {
    const requested = (at: number, text: string) => ({ type: "client/turn/requested", createdAt: at, data: { input: [{ type: "text", text, mentions: [] }] } });
    const completed = (at: number) => ({ type: "turn/completed", createdAt: at, data: {} });
    const mainRun = (at: number, state: string) => ({ type: "turn/mainRun/updated", createdAt: at, data: { state } });

    /** Reads a thread whose log is `rows`, newest first as bb answers a `desc` page, with questions asked at `pending`. */
    function read(status: "active" | "idle" | "error", rows: unknown[], pending: number[] = []) {
      const { sdk, harness } = fakeSdk();
      harness.stub("threads.get", () => makeThreadResponse({ id: "thr_mate", status }));
      harness.stub("threads.events.list", () => rows);
      harness.stub("threads.interactions.list", () => [{ status: "resolved", createdAt: 15 }, ...pending.map((createdAt) => ({ status: "pending", createdAt }))]);
      return bbThreads(sdk).textsBeingAnswered("thr_mate");
    }

    it("gives the messages of the turn under way, what joined it included, and none before", async () => {
      expect(await read("active", [requested(40, "joined"), requested(30, "asked"), completed(20), requested(10, "older")])).toEqual(["joined", "asked"]);
    });

    it("counts a run as over when only a background task keeps its turn open, until it starts again", async () => {
      expect(await read("active", [mainRun(20, "idle"), requested(10, "asked")])).toEqual([]);
      expect(await read("active", [mainRun(20, "running"), requested(10, "asked")])).toEqual(["asked"]);
    });

    it("gives none between turns", async () => {
      expect(await read("idle", [completed(20), requested(10, "asked")])).toEqual([]);
      expect(await read("error", [completed(20), requested(10, "asked")])).toEqual([]);
    });

    it("keeps the messages of a turn that ended with its question still open, and of no other turn", async () => {
      const log = [completed(60), requested(50, "later"), completed(20), requested(10, "asked")];
      expect(await read("idle", log, [15])).toEqual(["asked"]);
      expect(await read("idle", log, [55])).toEqual(["later"]);
    });
  });

  /** Serves `log` (newest first) as bb does: by type, before a sequence number, at most `limit` rows. */
  function serveLog(harness: ReturnType<typeof fakeSdk>["harness"], log: { type: string; createdAt: number; data?: unknown }[]) {
    const rows = log.map((row, index) => ({ ...row, seq: log.length - index }));
    harness.stub("threads.events.list", (input: { types: string[]; limit: string; beforeSeq?: string }) =>
      rows.filter((row) => input.types.includes(row.type) && (input.beforeSeq === undefined || row.seq < Number(input.beforeSeq))).slice(0, Number(input.limit)),
    );
  }

  it("restAfter is the first end since, and whether it finished", async () => {
    const { sdk, harness } = fakeSdk();
    const threads = bbThreads(sdk);
    serveLog(harness, [
      { type: "turn/completed", createdAt: 60, data: { status: "completed" } },
      { type: "turn/completed", createdAt: 50, data: { status: "interrupted" } },
      { type: "turn/mainRun/updated", createdAt: 40, data: { state: "running" } },
      { type: "turn/mainRun/updated", createdAt: 30, data: { state: "idle" } },
      { type: "turn/completed", createdAt: 20, data: { status: "completed" } },
    ]);
    expect(await threads.restAfter("thr_mate", 25)).toEqual({ at: 30, finished: true });
    expect(await threads.restAfter("thr_mate", 45)).toEqual({ at: 50, finished: false });
    expect(await threads.restAfter("thr_mate", 61)).toBeNull();
  });

  it("finds the messages of a run with an open question past a full page of later turns", async () => {
    const { sdk, harness } = fakeSdk();
    harness.stub("threads.get", () => makeThreadResponse({ id: "thr_mate", status: "idle" }));
    harness.stub("threads.interactions.list", () => [{ status: "pending", createdAt: 15 }]);
    const later = Array.from({ length: 120 }, (_, index) => [
      { type: "turn/completed", createdAt: 1_000 - index * 2, data: {} },
      { type: "client/turn/requested", createdAt: 999 - index * 2, data: { input: [{ type: "text", text: "crew" }] } },
    ]).flat();
    serveLog(harness, [...later, { type: "turn/completed", createdAt: 20, data: {} }, { type: "client/turn/requested", createdAt: 10, data: { input: [{ type: "text", text: "Yes, ask me." }] } }]);
    expect(await bbThreads(sdk).textsBeingAnswered("thr_mate")).toEqual(["Yes, ask me."]);
  });

  it("listWords keeps what only the agent reads out of the shown text, and stops at `since`", async () => {
    const { sdk, harness } = fakeSdk();
    const said = (createdAt: number, input: object[]) => ({ type: "client/turn/requested", createdAt, data: { initiator: "user", source: "tell", input } });
    serveLog(harness, [
      said(30, [{ type: "text", text: "Look at @card" }, { type: "text", text: "HIDDEN", visibility: "agent-only" }]),
      said(20, [{ type: "localImage", path: "/x.png" }]),
      said(10, [{ type: "text", text: "older" }]),
    ]);
    const words = await bbThreads(sdk).listWords("thr_mate", () => true, { limit: 9, since: 20 });
    expect(words?.map(({ text, full }) => [text, full])).toEqual([["Look at @card", "Look at @card\nHIDDEN"], ["(an attachment)", ""]]);
    expect((await bbThreads(sdk).listWords("thr_mate", () => true, { limit: 9, until: 15 }))?.map(({ text }) => text)).toEqual(["older"]);
  });

  it("listWords tells a thread bb no longer has from any other failure", async () => {
    const { sdk, harness } = fakeSdk();
    const fail = (status: number) => harness.stub("threads.events.list", async () => {
      throw Object.assign(new Error(`HTTP ${status}`), { status });
    });
    fail(404);
    expect(await bbThreads(sdk).listWords("thr_gone", () => true, { limit: 1 })).toBeNull();
    fail(500);
    await expect(bbThreads(sdk).listWords("thr_gone", () => true, { limit: 1 })).rejects.toThrow("HTTP 500");
  });

  describe("sendNow", () => {
    async function send(answer: () => unknown, status: "idle" | "active" = "idle", remove: () => unknown = () => ({ ok: true })) {
      const { sdk, harness } = fakeSdk();
      harness.stub("threads.send", answer);
      harness.stub("threads.get", () => makeThreadResponse({ id: "thr_mate", status }));
      harness.stub("threads.queuedMessages.delete", remove);
      const result = await bbThreads(sdk).sendNow("thr_mate", "Yes, ask me.").catch((error: Error) => error.message);
      return { result, harness };
    }
    const refuse = (status: number) => async () => {
      throw Object.assign(new Error(`HTTP ${status}`), { status });
    };

    it("asks bb to start a turn, never to queue or join one", async () => {
      const { result, harness } = await send(() => ({ ok: true, delivery: "sent" }));
      expect(result).toBe("sent");
      expect(harness.callsTo("threads.send")[0]).toEqual([expect.objectContaining({ threadId: "thr_mate", mode: "start" })]);
    });

    it("takes back what bb queued, unless it has gone already", async () => {
      const queued = () => ({ ok: true, delivery: "queued", queuedMessage: { id: "qmsg_1" } });
      const { result, harness } = await send(queued);
      expect(result).toBe("held");
      expect(harness.callsTo("threads.queuedMessages.delete")).toEqual([[{ threadId: "thr_mate", queuedMessageId: "qmsg_1" }]]);
      expect((await send(queued, "idle", refuse(404))).result).toBe("sent");
    });

    it("tells a turn under way from any other refusal", async () => {
      expect((await send(refuse(409), "active")).result).toBe("busy");
      expect((await send(refuse(409), "idle")).result).toBe("HTTP 409");
    });
  });

  it("leaves out queued messages bb will not send by itself, and keeps one it is retrying", async () => {
    const { sdk, harness } = fakeSdk();
    const row = (text: string, fields: object) => ({ content: [{ type: "text", text }], waitingOn: null, payload: { kind: "inline" }, ...fields });
    harness.stub("threads.queuedMessages.list", () => [
      row("given up", { state: "failed_exhausted" }),
      row("superseded", { state: "waiting", waitingOn: { kind: "superseded" }, payload: { kind: "retry" } }),
      row("tomorrow", { state: "scheduled", waitingOn: { kind: "time" } }),
      row("retrying", { state: "failed_retrying" }),
      row("retried turn", { state: "scheduled", waitingOn: { kind: "time" }, payload: { kind: "retry" } }),
      row("behind a question", { state: "waiting", waitingOn: { kind: "interaction" } }),
    ]);
    expect(await bbThreads(sdk).queuedTexts("thr_mate")).toEqual(["retrying", "retried turn", "behind a question"]);
  });

  describe("listWords", () => {
    const said = (createdAt: number, text: string, data: object = {}) => ({ type: "client/turn/requested", createdAt, data: { initiator: "user", source: "tell", input: [{ type: "text", text }], ...data } });
    const settled = (createdAt: number, interaction: object) => ({ type: "system/interaction/lifecycle", createdAt, data: { interaction: { status: "resolved", ...interaction } } });
    const native = (answers: object) => ({ origin: { kind: "provider" }, payload: { kind: "user_question", questions: [{ id: "q1", prompt: "Serif or sans?" }] }, resolution: { kind: "user_answer", answers } });
    const form = (answers: object) => ({ origin: { kind: "plugin", pluginId: "ask-user-question" }, payload: { kind: "plugin", title: "Font" }, resolution: { kind: "plugin_submitted", description: { payload: { answers } } } });

    async function newest(log: { type: string; createdAt: number; data?: unknown }[]) {
      const { sdk, harness } = fakeSdk();
      serveLog(harness, log);
      return (await bbThreads(sdk).listWords("thr_mate", () => true, { limit: 1 }))?.[0] ?? null;
    }

    it.each([
      ["Claude Code's own question", native({ q1: { selected: ["o1"] } }), "Serif or sans?"],
      ["the plugin's card", form({ "Serif or sans?": "Sans" }), "Serif or sans? Sans"],
    ])("counts an answer to %s", async (_what, interaction, text) => {
      expect(await newest([settled(30, interaction), said(10, "older")])).toEqual({ at: 30, kind: "answer", text, full: text, byPlugin: false });
    });

    it.each([
      ["a question dismissed", settled(30, { ...native({}), status: "interrupted", resolution: null })],
      ["a card sent in empty", settled(30, form({}))],
      ["an approval", settled(30, { origin: { kind: "provider" }, payload: { kind: "approval" }, resolution: { decision: "allow" } })],
      ["bb's own notice", said(30, "[bb system] completed", { initiator: "system" })],
      ["another agent's message", said(30, "hi", { initiator: "agent" })],
      ["the plugin's opening", said(30, "ahoy!", { source: "spawn", originPluginId: "firstmate-crew" })],
    ])("passes over %s", async (_what, event) => {
      expect(await newest([event, said(10, "Ship it.")])).toMatchObject({ at: 10, text: "Ship it." });
    });
  });

  it("reports an archived thread, which get does not, and nothing for a deleted or missing one", async () => {
    const { sdk, harness } = fakeSdk();
    const threads = bbThreads(sdk);
    harness.stub("threads.get", () => makeThreadResponse({ id: "thr_1", status: "active", archivedAt: 5 }));
    expect(await threads.presence("thr_1")).toEqual({ status: "active", archived: true });
    expect(await threads.get("thr_1")).toBeNull();

    harness.stub("threads.get", () => makeThreadResponse({ id: "thr_1", archivedAt: 5, deletedAt: 6 }));
    expect(await threads.presence("thr_1")).toBeNull();

    harness.stub("threads.get", async () => {
      throw Object.assign(new Error("HTTP 404"), { status: 404 });
    });
    expect(await threads.presence("thr_1")).toBeNull();
  });
});
