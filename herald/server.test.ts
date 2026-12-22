/**
 * The whole server against the SDK's fake host: a thread event becomes an
 * entry with its sentence, and the app hears about it. Nothing here talks to
 * a running bb.
 */
import { createFakePluginHost, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import plugin, { ABANDONED_AFTER_MS } from "./server";
import { announceDrained } from "./server/reload-signal";
import type { AttentionEntry } from "./shared/herald";
import { DEFAULT_STORED_CONFIG, ENTRIES_CHANNEL, SENTENCES_CHANNEL, TOOL_COMMANDS } from "./shared/herald";
import { MUTE_CHANNEL } from "./shared/mute";
import { CHOICES_CHANNEL } from "./shared/thread-choice";

/**
 * A "tool" that answers with whether the prompt carried the request: real process, no model. It
 * holds its answer until the file `gate` exists, so a test sees the sentence pending for as long as
 * it needs, however slowly a loaded machine runs it.
 */
function gatedEchoTool(gate: string): string {
  const answer = "process.stdout.write(s.includes('Fix the login bug')?'Login fix is done; nothing is left for you.':'No request seen.')";
  const script = `let s='';process.stdin.on('data',c=>s+=c).on('end',()=>{const t=setInterval(()=>{if(require('fs').existsSync(process.argv[1])){clearInterval(t);${answer}}},5)})`;
  return `"${process.execPath}" -e "${script}" "${gate}"`;
}
const SLOW_TOOL = `"${process.execPath}" -e "setTimeout(()=>{},60000)"`;

const USER_THREAD = makeThreadResponse({
  id: "thr_user",
  projectId: "prj_shop",
  environmentId: "env_1",
  title: "Login fix",
  latestAttentionAt: 2,
  lastReadAt: 1,
});

const OTHER_THREAD = makeThreadResponse({ id: "thr_other", projectId: "prj_shop", title: "Docs", latestAttentionAt: 2, lastReadAt: 1 });

/** A thread `USER_THREAD` started, for the choices a worker inherits. */
const WORKER_THREAD = makeThreadResponse({
  id: "thr_worker",
  projectId: "prj_shop",
  parentThreadId: USER_THREAD.id,
  title: "Worker",
  latestAttentionAt: 2,
  lastReadAt: 1,
});

/** Archived before Herald loaded, so no archive event ever reaches it. */
const ARCHIVED_THREAD = makeThreadResponse({ id: "thr_archived", projectId: "prj_shop", title: "Old", archivedAt: 5 });

const KNOWN_THREADS = [USER_THREAD, OTHER_THREAD, WORKER_THREAD, ARCHIVED_THREAD];

/**
 * Plugin metadata on the known threads, kept the way bb keeps it, for the
 * thread menu's choice: the batched read, the ancestors, and the update.
 */
function metadataStubs() {
  const metadata = new Map<string, Record<string, unknown>>();
  /**
   * Set `ancestors` to make bb's ancestor read fail, as a lost connection
   * would; name threads in `updates` to make their metadata writes fail.
   */
  const failures = { ancestors: false, updates: new Set<string>() };
  const ancestorsOf = (threadId: string) => {
    const ids: string[] = [];
    for (let at = KNOWN_THREADS.find((known) => known.id === threadId)?.parentThreadId ?? null; at !== null; ) {
      ids.push(at);
      at = KNOWN_THREADS.find((known) => known.id === at)?.parentThreadId ?? null;
    }
    return ids;
  };
  const stubs = {
    experimental_listAncestors: async ({ threadIds }: { threadIds: readonly string[] }) => {
      if (failures.ancestors) throw new Error("bb is away");
      return {
        threads: threadIds
          .filter((id) => KNOWN_THREADS.some((known) => known.id === id))
          .map((threadId) => ({ threadId, ancestorIds: ancestorsOf(threadId) })),
      };
    },
    experimental_listPluginMetadata: async ({ threadIds }: { threadIds: readonly string[] }) => ({
      threads: threadIds.flatMap((threadId) => {
        const value = metadata.get(threadId);
        return value === undefined ? [] : [{ threadId, metadata: value }];
      }),
    }),
    updatePluginMetadata: async ({ threadId, set, remove }: { threadId: string; set?: Record<string, unknown>; remove?: string[] }) => {
      if (failures.updates.has(threadId)) throw new Error("thread not found");
      const next = { ...metadata.get(threadId), ...set };
      for (const key of remove ?? []) delete next[key];
      if (Object.keys(next).length === 0) metadata.delete(threadId);
      else metadata.set(threadId, next);
      return next;
    },
  };
  return { metadata, failures, stubs };
}

/**
 * bb's push-notifications plugin as Herald reaches it through `bb.sdk.plugins`:
 * the per-thread levels, the send, its settings and whether it is there. No
 * real level is changed and nothing is sent.
 */
function pushStubs() {
  const levels = new Map<string, string>();
  const sent: Array<{ title: string; body?: string; threadId?: string }> = [];
  const state = { available: true };
  /** Whether bb still finds Herald among its plugins; it stops before Herald's dispose runs. */
  const herald = { registered: true };
  /** The phone app's bridge: what it was handed, and how it answers; absent by default, as on most servers. */
  const alertTexts: unknown[] = [];
  const alertSkips: unknown[] = [];
  const bridge: { answer: () => Promise<unknown> } = { answer: () => Promise.reject(new Error("Plugin not found")) };
  const stubs = {
    experimental_discoverRpc: async () =>
      state.available
        ? [
            {
              pluginId: "push-notifications",
              method: "notifications.send",
              displayName: "Push notifications",
              inputSchema: {},
              outputSchema: {},
              methodDescription: null,
              registrationDescription: null,
            },
          ]
        : [],
    getSettings: async () => ({ ok: true as const, schema: {}, values: { defaultLevel: "all", childLevel: "input-only" } }),
    callRpc: async ({ pluginId, method, input }: { pluginId: string; method: string; input?: unknown }) => {
      if (pluginId === "herald" && method === "registered") {
        if (!herald.registered) throw new Error("Plugin not running");
        return null;
      }
      if (pluginId === "bb-shell-bridge" && method === "alerts.text") {
        alertTexts.push(input);
        return bridge.answer();
      }
      if (pluginId === "bb-shell-bridge" && method === "alerts.skip") {
        alertSkips.push(input);
        return bridge.answer();
      }
      const args = input as { threadIds?: string[]; threadId?: string; level?: string; title?: string; body?: string };
      switch (method) {
        case "threadNotifications.list":
          return {
            threads: Object.fromEntries(
              (args.threadIds ?? []).flatMap((id) => {
                const own = levels.get(id);
                return own === undefined ? [] : [[id, { own, ancestorCap: null }]];
              }),
            ),
          };
        case "threadNotifications.set":
          if (args.level === "inherit") levels.delete(args.threadId ?? "");
          else levels.set(args.threadId ?? "", args.level ?? "");
          return { own: args.level, ancestorCap: null };
        case "notifications.send":
          sent.push({ title: args.title ?? "", body: args.body, threadId: args.threadId });
          return { ok: true, channels: ["desktop"] };
        default:
          throw new Error(`No such method: ${method}`);
      }
    },
  };
  return { levels, sent, state, herald, alertTexts, alertSkips, bridge, stubs };
}

async function settle(): Promise<void> {
  for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

/** The top-level messages of every thread's timeline, as `threads.timeline` serves them; one page, one turn. */
let timelineMessages: Array<{ id: string; createdAt: number; role: "user" | "assistant"; initiator: "user" | null; messageSeq?: number }> = [];

/** What the host entry answers, for the speech hooks; set per test. */
let callHostRpc: ((call: { method: string; input: unknown; hostId: string }) => unknown) | undefined;

async function load(settings: Record<string, string | number | boolean> = {}) {
  const { metadata, failures, stubs } = metadataStubs();
  const push = pushStubs();
  const host = createFakePluginHost({
    pluginId: "herald",
    settings,
    ...(callHostRpc === undefined ? {} : { experimental_callHostRpc: callHostRpc }),
    sdk: {
      projects: { get: async () => ({ id: "prj_shop", name: "Shop" }) as never },
      environments: { get: async () => ({ id: "env_1", path: "/Users/me/shop" }) as never },
      plugins: push.stubs as never,
      threads: {
        get: async ({ threadId }: { threadId: string }) =>
          KNOWN_THREADS.find((known) => known.id === threadId) ?? makeThreadResponse({ id: threadId }),
        ...stubs,
        promptHistory: async () =>
          [{ id: "m1", createdAt: 1, input: [{ type: "text", text: "Fix the login bug", mentions: [] }] }] as never,
        interactions: { list: async () => [], get: async () => ({ status: "pending" }) as never },
        timeline: async () =>
          ({
            rows: timelineMessages.map((message) => ({
              kind: "conversation",
              ...message,
              turnId: "turn_1",
              turnRequest: message.role === "user" ? { isGrouped: false, kind: "message", status: "accepted" } : null,
            })),
            timelinePage: { olderCursor: null },
          }) as never,
      },
    },
  });
  await plugin(host.bb);
  live.push(host);
  return Object.assign(host, { metadata, failures, push });
}

/** Every host a test made: instances of one plugin share in-process channels, so each test disposes its own. */
const live: Array<{ harness: { lifecycle: { dispose(): Promise<void> } } }> = [];

function track<T extends { harness: { lifecycle: { dispose(): Promise<void> } } }>(host: T): T {
  live.push(host);
  return host;
}

function entriesOf(result: unknown): AttentionEntry[] {
  return (result as { entries: AttentionEntry[] }).entries;
}

describe("herald server", () => {
  afterEach(async () => {
    await Promise.all(live.splice(0).map((host) => host.harness.lifecycle.dispose().catch(() => {})));
    timelineMessages = [];
    callHostRpc = undefined;
  });

  it("runs no speech hook by default, and reaches no machine for one", async () => {
    callHostRpc = () => {
      throw new Error("no machine should be reached");
    };
    const { harness } = await load();
    await expect(harness.callRpc("hooks.list", {})).resolves.toEqual({ hooks: {} });
    await expect(harness.callRpc("hooks.begin", { hostId: "host_mac", runId: "r1" })).resolves.toEqual({ open: false, error: null });
    expect(harness.experimental_hostRpcCalls).toEqual([]);
  });

  it("opens and ends a run with the machine's own stored hooks on its host entry, and logs one that fails", async () => {
    const ok = { exitCode: 0, signal: null, timedOut: false, durationMs: 3, stderr: "" };
    callHostRpc = ({ method }) => {
      if (method === "begin") return { open: true, before: ok };
      if (method === "renew") return { open: true };
      return { after: { ...ok, exitCode: 1, stderr: "boom" } };
    };
    const { harness } = await load();
    await harness.callRpc("hooks.set", { hostId: "host_mac", before: "pause-music", after: "resume-music" });
    await expect(harness.callRpc("hooks.begin", { hostId: "host_mac", runId: "r1" })).resolves.toEqual({ open: true, error: null });
    await expect(harness.callRpc("hooks.renew", { hostId: "host_mac", runId: "r1" })).resolves.toEqual({ open: true });
    await expect(harness.callRpc("hooks.end", { hostId: "host_mac", runId: "r1" })).resolves.toEqual({
      error: "The after-speaking hook on host_mac failed: it exited with 1: boom",
    });
    // Another machine has none of its own.
    await expect(harness.callRpc("hooks.begin", { hostId: "host_other", runId: "r2" })).resolves.toEqual({ open: false, error: null });
    expect(harness.experimental_hostRpcCalls.map(({ method, input, hostId }) => ({ method, input, hostId }))).toEqual([
      { method: "begin", input: { runId: "r1", before: "pause-music", after: "resume-music", leaseMs: 30_000 }, hostId: "host_mac" },
      { method: "renew", input: { runId: "r1", leaseMs: 30_000 }, hostId: "host_mac" },
      { method: "end", input: { runId: "r1" }, hostId: "host_mac" },
    ]);
  });

  it("logs a run a machine ended by itself when the window speaking there went away", async () => {
    const { harness } = await load();
    const ok = { exitCode: 0, signal: null, timedOut: false, durationMs: 3, stderr: "" };
    await harness.experimental_emitHostSignal("host_mac", "afterWithoutWindow", { reason: "expired", runIds: ["r1"], after: ok });
    await settle();
    const messages = harness.logEntries.map((line) => line.message);
    expect(messages).toContain("A window speaking on host_mac stopped answering, so its run of speech was ended there.");
    expect(messages).toContain("Ran the after-speaking hook on host_mac (3 ms).");
  });

  it("announces a finished turn with its plain sentence, tells the app, and starts no thread", async () => {
    const { harness } = await load();
    await harness.emitThreadEvent("thread.idle", { thread: USER_THREAD, lastAssistantText: "I fixed auth.ts." });
    await settle();
    const [entry] = entriesOf(await harness.callRpc("list", {}));
    expect(entry).toMatchObject({
      threadId: "thr_user",
      reason: "finished",
      projectName: "Shop",
      lastRequest: "Fix the login bug",
      summary: { status: "ready", text: "Login fix finished. I fixed auth.ts." },
    });
    expect(harness.realtimeSignals.filter((signal) => signal.channel === ENTRIES_CHANNEL)).toHaveLength(1);
    expect(harness.sdk.callsTo("threads.spawn")).toEqual([]);
  });

  it("reaches bb for nothing while it loads", async () => {
    const { harness } = await load();
    await settle();
    expect(harness.sdk.calls).toEqual([]);
  });

  it("lists a switched-off kind without announcing it", async () => {
    const { harness } = await load({ announceQuestions: false });
    await harness.emitThreadEvent("interaction.pending", {
      thread: USER_THREAD,
      interaction: {
        createdAt: 1,
        id: "int_1",
        payload: { kind: "user_question", questions: [{ id: "q", prompt: "Ship it?", allowFreeText: true, multiSelect: false, required: true }] },
        providerId: "claude-code",
        providerRequestId: "r",
        providerThreadId: "p",
        resolution: null,
        resolvedAt: null,
        status: "pending",
        statusReason: null,
        threadId: USER_THREAD.id,
        turnId: "turn",
      },
    });
    await settle();
    const [entry] = entriesOf(await harness.callRpc("list", {}));
    expect(entry).toMatchObject({ reason: "question", headline: "Ship it?", summary: { status: "off" } });
  });

  it("stores a thread's choice in its own metadata, and tells every open menu", async () => {
    const { harness, metadata } = await load();
    expect(await harness.callRpc("choices.set", { threadId: USER_THREAD.id, choice: "questions" })).toEqual({ own: "questions", inherited: null });
    expect(metadata.get(USER_THREAD.id)).toEqual({ announce: "questions" });
    expect(harness.realtimeSignals.filter((signal) => signal.channel === CHOICES_CHANNEL)).toHaveLength(1);
    expect(await harness.callRpc("choices.list", { threadIds: [USER_THREAD.id, WORKER_THREAD.id, "thr_unknown"] })).toEqual({
      threads: {
        [USER_THREAD.id]: { own: "questions", inherited: null },
        [WORKER_THREAD.id]: { own: null, inherited: { choice: "questions", threadId: USER_THREAD.id, fromParent: true } },
      },
    });
    await harness.callRpc("choices.set", { threadId: USER_THREAD.id, choice: "default" });
    expect(metadata.has(USER_THREAD.id)).toBe(false);
  });

  it("tells every open menu about a saved choice even when reading it back fails", async () => {
    const { harness, metadata, failures } = await load();
    failures.ancestors = true;
    await expect(harness.callRpc("choices.set", { threadId: USER_THREAD.id, choice: "silent" })).rejects.toThrow();
    expect(metadata.get(USER_THREAD.id)).toEqual({ announce: "silent" });
    expect(harness.realtimeSignals.filter((signal) => signal.channel === CHOICES_CHANNEL)).toHaveLength(1);
  });

  it("stores one choice on several threads, and tells every open menu once", async () => {
    const { harness, metadata } = await load();
    expect(await harness.callRpc("choices.setMany", { threadIds: [USER_THREAD.id, OTHER_THREAD.id], choice: "silent" })).toBeNull();
    expect(metadata.get(USER_THREAD.id)).toEqual({ announce: "silent" });
    expect(metadata.get(OTHER_THREAD.id)).toEqual({ announce: "silent" });
    expect(harness.realtimeSignals.filter((signal) => signal.channel === CHOICES_CHANNEL)).toHaveLength(1);
    await harness.callRpc("choices.setMany", { threadIds: [USER_THREAD.id, OTHER_THREAD.id], choice: "default" });
    expect(metadata.size).toBe(0);
  });

  it("saves the rest of a selection when one thread fails, says so, and still tells the menus", async () => {
    const { harness, metadata, failures } = await load();
    failures.updates.add(USER_THREAD.id);
    await expect(
      harness.callRpc("choices.setMany", { threadIds: [USER_THREAD.id, OTHER_THREAD.id, WORKER_THREAD.id], choice: "questions" }),
    ).rejects.toThrow(/1 of 3 threads were not saved/);
    expect(metadata.has(USER_THREAD.id)).toBe(false);
    expect(metadata.get(OTHER_THREAD.id)).toEqual({ announce: "questions" });
    expect(metadata.get(WORKER_THREAD.id)).toEqual({ announce: "questions" });
    expect(harness.realtimeSignals.filter((signal) => signal.channel === CHOICES_CHANNEL)).toHaveLength(1);
  });

  it("checks the thread's choice before it announces", async () => {
    const { harness } = await load({ announceSubagents: true });
    await harness.callRpc("choices.set", { threadId: USER_THREAD.id, choice: "silent" });
    await harness.emitThreadEvent("thread.idle", { thread: USER_THREAD, lastAssistantText: "I fixed auth.ts." });
    // The worker follows the thread that started it.
    await harness.emitThreadEvent("thread.idle", { thread: WORKER_THREAD, lastAssistantText: "Tests pass." });
    await harness.emitThreadEvent("thread.idle", { thread: OTHER_THREAD, lastAssistantText: "Docs updated." });
    await settle();
    const status = Object.fromEntries(entriesOf(await harness.callRpc("list", {})).map((entry) => [entry.threadId, entry.summary.status]));
    expect(status).toEqual({ [USER_THREAD.id]: "off", [WORKER_THREAD.id]: "off", [OTHER_THREAD.id]: "ready" });
  });

  it("keeps the voices it is given, and falls back to defaults", async () => {
    const { harness } = await load();
    expect(await harness.callRpc("config.get", {})).toEqual(DEFAULT_STORED_CONFIG);
    await harness.callRpc("config.set", { voices: { say: "Zoe (Premium)", web: "" } });
    expect(await harness.callRpc("config.get", {})).toEqual({ ...DEFAULT_STORED_CONFIG, voices: { say: "Zoe (Premium)", web: "" } });
  });

  it("keeps the sentence when the thread starts a new turn, and when the user has read the thread", async () => {
    const { harness } = await load({ announceFinished: false });
    await harness.emitThreadEvent("thread.idle", { thread: USER_THREAD, lastAssistantText: "Done." });
    expect(entriesOf(await harness.callRpc("list", {}))).toHaveLength(1);
    await harness.emitThreadEvent("thread.active", { thread: USER_THREAD });
    expect(entriesOf(await harness.callRpc("list", {}))).toHaveLength(1);
    // USER_THREAD is read (lastReadAt 1 < latestAttentionAt 2 says unread; flip it) — still listed.
    await harness.emitThreadEvent("thread.active", { thread: { ...USER_THREAD, lastReadAt: 10 } });
    expect(entriesOf(await harness.callRpc("list", {}))).toHaveLength(1);
  });

  it("takes back a sentence still being written when the thread starts a new turn", async () => {
    const { harness } = await load({ writeWithModel: true });
    await harness.callRpc("config.set", { sentenceTool: "custom", sentenceCommand: SLOW_TOOL });
    await harness.emitThreadEvent("thread.idle", { thread: USER_THREAD, lastAssistantText: "Done." });
    await settle();
    expect(entriesOf(await harness.callRpc("list", {}))[0]?.summary.status).toBe("pending");
    await harness.emitThreadEvent("thread.active", { thread: USER_THREAD });
    expect(entriesOf(await harness.callRpc("list", {}))).toEqual([]);
  });

  it("keeps its entries across a reload, even one written while the reload ran", async () => {
    const host = await load({ announceFinished: false });
    // No wait for the write to land: the replacement loads first, and reads
    // storage again once the old instance says it has drained.
    await host.harness.emitThreadEvent("thread.idle", { thread: USER_THREAD, lastAssistantText: "Done." });
    const reloaded = track(await host.harness.lifecycle.reload(plugin));
    await settle();
    expect(entriesOf(await reloaded.harness.callRpc("list", {})).map((entry) => entry.threadId)).toEqual(["thr_user"]);
  });

  it("has the configured tool write the sentence, listing the plain one while it does", async () => {
    const gateDir = mkdtempSync(join(tmpdir(), "herald-gate-"));
    const gate = join(gateDir, "open");
    try {
      const { harness } = await load({ writeWithModel: true });
      await harness.callRpc("config.set", { sentenceTool: "custom", sentenceCommand: gatedEchoTool(gate) });
      await harness.emitThreadEvent("thread.idle", { thread: USER_THREAD, lastAssistantText: "I fixed auth.ts." });
      await settle();
      const [pending] = entriesOf(await harness.callRpc("list", {}));
      expect(pending?.summary).toEqual({ status: "pending", fallback: "Login fix finished. I fixed auth.ts." });
      writeFileSync(gate, "");
      await vi.waitFor(async () => {
        const [entry] = entriesOf(await harness.callRpc("list", {}));
        expect(entry?.summary).toEqual({ status: "ready", text: "Login fix is done; nothing is left for you." });
      });
      expect(harness.realtimeSignals.filter((signal) => signal.channel === ENTRIES_CHANNEL)).toHaveLength(2);
      expect(harness.sdk.callsTo("threads.spawn")).toEqual([]);
    } finally {
      rmSync(gateDir, { recursive: true, force: true });
    }
  });

  it("says nothing and remembers nothing for a finished turn the tool answered with nothing", async () => {
    const { harness } = await load({ writeWithModel: true });
    await harness.callRpc("config.set", { sentenceTool: "custom", sentenceCommand: `"${process.execPath}" -e "process.exit(0)"` });
    await harness.emitThreadEvent("thread.idle", { thread: USER_THREAD, lastAssistantText: "Captain, shipshape." });
    await vi.waitFor(async () => {
      expect(entriesOf(await harness.callRpc("list", {})).map((entry) => entry.summary)).toEqual([{ status: "quiet", attentionAt: USER_THREAD.latestAttentionAt }]);
      expect(harness.realtimeSignals.filter((signal) => signal.channel === ENTRIES_CHANNEL)).toHaveLength(2);
    });
    expect(await harness.callRpc("history.list", { threadId: "thr_user" })).toEqual({ items: [] });
    // The turn's end still tells the thread's timeline to place its sentences again: a question's may move to the answer.
    expect(harness.realtimeSignals.filter((signal) => signal.channel === SENTENCES_CHANNEL)).toEqual([
      { channel: SENTENCES_CHANNEL, payload: { threadId: "thr_user" } },
    ]);
  });

  it("tells a thread's timeline to place its sentences again when a turn fails", async () => {
    const { harness } = await load({ announceErrors: false });
    await harness.emitThreadEvent("thread.failed", { thread: USER_THREAD, error: "Rate limited" });
    expect(harness.realtimeSignals).toContainEqual({ channel: SENTENCES_CHANNEL, payload: { threadId: "thr_user" } });
  });

  it("drops, unspoken, a sentence the instance before it was still writing — a question answered meanwhile included", async () => {
    const host = await load({ writeWithModel: true });
    await host.harness.callRpc("config.set", { sentenceTool: "custom", sentenceCommand: SLOW_TOOL });
    await host.harness.emitThreadEvent("interaction.pending", {
      thread: USER_THREAD,
      interaction: {
        createdAt: 1,
        id: "int_1",
        payload: { kind: "user_question", questions: [{ id: "q", prompt: "Ship it?", allowFreeText: true, multiSelect: false, required: true }] },
        providerId: "claude-code",
        providerRequestId: "r",
        providerThreadId: "p",
        resolution: null,
        resolvedAt: null,
        status: "pending",
        statusReason: null,
        threadId: USER_THREAD.id,
        turnId: "turn",
      },
    });
    await settle();
    expect(entriesOf(await host.harness.callRpc("list", {}))[0]?.summary.status).toBe("pending");
    // The replacement never promotes what it did not write: nothing to announce, nothing to resurrect.
    const reloaded = track(await host.harness.lifecycle.reload(plugin));
    await settle();
    expect(entriesOf(await reloaded.harness.callRpc("list", {}))).toEqual([]);
    expect(reloaded.harness.sdk.callsTo("threads.interactions.get")).toEqual([]);
  });

  it("starts the custom command from the tool selected before, in the answer to the save itself", async () => {
    const { harness } = await load();
    await harness.callRpc("config.set", { sentenceTool: "codex" });
    expect(await harness.callRpc("config.set", { sentenceTool: "custom" })).toMatchObject({ sentenceTool: "custom", sentenceCommand: TOOL_COMMANDS.codex });
    // Cleared while on custom: stays blank.
    expect(await harness.callRpc("config.set", { sentenceCommand: "" })).toMatchObject({ sentenceCommand: "" });
  });

  it("keeps the voices when the model settings are saved, and the other way round", async () => {
    const { harness } = await load();
    await harness.callRpc("config.set", { voices: { say: "Zoe (Premium)", web: "" } });
    await harness.callRpc("config.set", { sentencePrompt: "Say: {{headline}}" });
    expect(await harness.callRpc("config.get", {})).toEqual({
      ...DEFAULT_STORED_CONFIG,
      voices: { say: "Zoe (Premium)", web: "" },
      sentencePrompt: "Say: {{headline}}",
    });
  });

  it("keeps each thread's past sentences for its panel, and forgets a deleted thread", async () => {
    const { harness } = await load();
    await harness.emitThreadEvent("thread.idle", { thread: USER_THREAD, lastAssistantText: "I fixed auth.ts." });
    await settle();
    await harness.emitThreadEvent("thread.active", { thread: USER_THREAD });
    await harness.emitThreadEvent("thread.idle", { thread: USER_THREAD, lastAssistantText: "And the tests pass." });
    await settle();
    const { items } = (await harness.callRpc("history.list", { threadId: "thr_user" })) as { items: Array<{ text: string }> };
    expect(items.map((item) => item.text)).toEqual(["Login fix finished. And the tests pass.", "Login fix finished. I fixed auth.ts."]);
    await harness.emitThreadEvent("thread.deleted", { thread: USER_THREAD });
    await settle();
    expect(await harness.callRpc("history.list", { threadId: "thr_user" })).toEqual({ items: [] });
  });

  it("places each sentence on the message that led to it as soon as it is saved, and keeps the place", async () => {
    const { harness } = await load();
    timelineMessages = [
      { id: "m_prompt", createdAt: Date.now() - 2000, role: "user", initiator: "user" },
      { id: "m_answer", createdAt: Date.now() - 1000, role: "assistant", initiator: null },
    ];
    await harness.emitThreadEvent("thread.idle", { thread: USER_THREAD, lastAssistantText: "I fixed auth.ts." });
    await vi.waitFor(async () =>
      expect(await harness.callRpc("history.placed", { threadId: "thr_user" })).toEqual({
        sentences: [expect.objectContaining({ text: "Login fix finished. I fixed auth.ts.", reason: "finished", messageId: "m_answer" })],
      }),
    );
    // Once saved, its thread hears so; the turn's end told it too.
    expect(harness.realtimeSignals.filter((signal) => signal.channel === SENTENCES_CHANNEL).length).toBeGreaterThanOrEqual(2);
    // Kept with the sentence: the timeline is not read again for it.
    timelineMessages = [];
    await settle();
    expect(await harness.callRpc("history.placed", { threadId: "thr_user" })).toMatchObject({ sentences: [{ messageId: "m_answer" }] });
    const { items } = (await harness.callRpc("history.list", { threadId: "thr_user" })) as { items: Array<{ messageId?: string | null }> };
    expect(items.map((item) => item.messageId)).toEqual(["m_answer"]);
  });

  it("places a sentence from the server as it lands, so the page opens it at its message with no thread on screen", async () => {
    const { bb, harness } = await load();
    timelineMessages = [
      { id: "m_prompt", createdAt: Date.now() - 2000, role: "user", initiator: "user", messageSeq: 4 },
      { id: "m_answer", createdAt: Date.now() - 1000, role: "assistant", initiator: null, messageSeq: 9 },
    ];
    await harness.emitThreadEvent("thread.idle", { thread: USER_THREAD, lastAssistantText: "I fixed auth.ts." });
    // No history.placed call: nothing in the app asked.
    await vi.waitFor(async () => {
      const { items } = (await harness.callRpc("history.recent", {})) as { items: Array<{ messageId?: string | null; messageSeq?: number }> };
      expect(items).toEqual([expect.objectContaining({ messageId: "m_answer", messageSeq: 9 })]);
    });
    const [entry] = entriesOf(await harness.callRpc("list", {}));
    expect(entry).toMatchObject({ threadId: "thr_user", messageSeq: 9 });
    // The page heard of it: one nudge for the sentence, one for its place.
    await vi.waitFor(() => expect(harness.realtimeSignals.filter((signal) => signal.channel === ENTRIES_CHANNEL)).toHaveLength(2));
    // Never stored with the entry: it comes from the history each time the list is read.
    const keys = (await bb.storage.kv.list()).filter((key) => !key.startsWith("history:"));
    expect(keys.length).toBeGreaterThan(0);
    expect(JSON.stringify(await Promise.all(keys.map((key) => bb.storage.kv.get(key))))).not.toContain("messageSeq");
  });

  it("keeps a place without a link sequence on a bb before 0.51, and the page opens the thread as it is", async () => {
    const { harness } = await load();
    timelineMessages = [
      { id: "m_prompt", createdAt: Date.now() - 2000, role: "user", initiator: "user" },
      { id: "m_answer", createdAt: Date.now() - 1000, role: "assistant", initiator: null },
    ];
    await harness.emitThreadEvent("thread.idle", { thread: USER_THREAD, lastAssistantText: "I fixed auth.ts." });
    await vi.waitFor(async () => {
      const { items } = (await harness.callRpc("history.recent", {})) as { items: Array<{ messageId?: string | null }> };
      expect(items).toEqual([expect.objectContaining({ messageId: "m_answer" })]);
    });
    const { items } = (await harness.callRpc("history.recent", {})) as { items: object[] };
    expect(items[0]).not.toHaveProperty("messageSeq");
    expect(entriesOf(await harness.callRpc("list", {}))[0]).not.toHaveProperty("messageSeq");
    // No place with a sequence was kept, so the page is not nudged a second time.
    await settle();
    expect(harness.realtimeSignals.filter((signal) => signal.channel === ENTRIES_CHANNEL)).toHaveLength(1);
    // And the server stops reading timelines for nothing: the next sentence is placed only by a thread on screen.
    const reads = harness.sdk.callsTo("threads.timeline").length;
    await harness.emitThreadEvent("thread.idle", { thread: OTHER_THREAD, lastAssistantText: "Docs updated." });
    await vi.waitFor(async () => {
      const { items } = (await harness.callRpc("history.recent", {})) as { items: unknown[] };
      expect(items).toHaveLength(2);
    });
    await settle();
    expect(harness.sdk.callsTo("threads.timeline")).toHaveLength(reads);
  });

  describe("every way a thread's work ends", () => {
    it("hears each end once on bb 0.51, which fires experimental_thread.settled beside the separate events", async () => {
      const { harness } = await load();
      const { errors } = await harness.emitThreadEvent("thread.failed", { thread: USER_THREAD, error: "Rate limited" });
      await settle();
      expect(errors).toEqual([]);
      // One failure read, not one per event: the separate thread.failed is not listened to as well.
      expect(harness.sdk.callsTo("threads.interactions.list")).toHaveLength(1);
      expect(entriesOf(await harness.callRpc("list", {}))).toEqual([expect.objectContaining({ reason: "error", headline: "Rate limited" })]);
      expect(harness.logEntries.map((line) => line.message).join("\n")).not.toContain("no experimental_thread.settled");
    });

    it("says nothing for a queued message removed before it ran", async () => {
      const { harness } = await load();
      const { errors } = await harness.emitThreadEvent("experimental_thread.settled", {
        outcome: "cancelled",
        thread: USER_THREAD,
        entry: {} as never,
      });
      await settle();
      expect(errors).toEqual([]);
      expect(entriesOf(await harness.callRpc("list", {}))).toEqual([]);
      expect(harness.realtimeSignals).toEqual([]);
    });

    it("falls back to the separate thread events on a bb that refuses experimental_thread.settled", async () => {
      const host = createFakePluginHost({
        pluginId: "herald",
        sdk: {
          projects: { get: async () => ({ id: "prj_shop", name: "Shop" }) as never },
          environments: { get: async () => ({ id: "env_1", path: "/Users/me/shop" }) as never },
          threads: {
            get: async ({ threadId }: { threadId: string }) => KNOWN_THREADS.find((known) => known.id === threadId) ?? makeThreadResponse({ id: threadId }),
            promptHistory: async () => [{ id: "m1", createdAt: 1, input: [{ type: "text", text: "Fix the login bug", mentions: [] }] }] as never,
            interactions: { list: async () => [], get: async () => ({ status: "pending" }) as never },
            timeline: async () => ({ rows: [], timelinePage: { olderCursor: null } }) as never,
          },
        },
      });
      track(host);
      // bb 0.50's events.on throws for an event it does not know.
      const on = host.bb.events.on.bind(host.bb.events);
      const events = {
        on: ((event: string, handler: never) => {
          if (event === "experimental_thread.settled") throw new Error(`unknown event "${event}"`);
          on(event as never, handler);
        }) as typeof host.bb.events.on,
      };
      await plugin({ ...host.bb, events } as typeof host.bb);
      const { harness } = host;
      expect(harness.logEntries.map((line) => line.message).join("\n")).toContain("no experimental_thread.settled");

      await harness.emitThreadEvent("thread.idle", { thread: USER_THREAD, lastAssistantText: "I fixed auth.ts." });
      await settle();
      expect(entriesOf(await harness.callRpc("list", {}))).toEqual([
        expect.objectContaining({ reason: "finished", summary: { status: "ready", text: "Login fix finished. I fixed auth.ts." } }),
      ]);
      await harness.emitThreadEvent("thread.failed", { thread: OTHER_THREAD, error: "Rate limited" });
      await settle();
      expect(harness.sdk.callsTo("threads.interactions.list")).toHaveLength(1);
      await harness.emitThreadEvent("thread.archived", { thread: OTHER_THREAD });
      await settle();
      expect(entriesOf(await harness.callRpc("list", {})).map((listed) => listed.threadId)).toEqual(["thr_user"]);
      await harness.emitThreadEvent("thread.deleted", { thread: USER_THREAD });
      await settle();
      expect(entriesOf(await harness.callRpc("list", {}))).toEqual([]);
      // The deleted thread's history goes; the archived one's stays.
      const { items } = (await harness.callRpc("history.recent", {})) as { items: Array<{ threadId: string }> };
      expect(items.map((item) => item.threadId)).toEqual(["thr_other"]);
    });
  });

  it("lists the newest sentences of every thread for the Herald page, as many as configured", async () => {
    const { harness } = await load();
    await harness.emitThreadEvent("thread.idle", { thread: USER_THREAD, lastAssistantText: "I fixed auth.ts." });
    await settle();
    await harness.emitThreadEvent("thread.idle", { thread: OTHER_THREAD, lastAssistantText: "Wrote the guide." });
    await settle();
    await harness.emitThreadEvent("thread.active", { thread: USER_THREAD });
    await harness.emitThreadEvent("thread.idle", { thread: USER_THREAD, lastAssistantText: "And the tests pass." });
    await settle();
    type Recent = { items: Array<{ threadId: string; threadTitle: string | null; projectName: string | null; threadExists: boolean; text: string }> };
    const all = (await harness.callRpc("history.recent", {})) as Recent;
    expect(all.items.map(({ threadId, threadTitle, projectName, threadExists, text }) => ({ threadId, threadTitle, projectName, threadExists, text }))).toEqual([
      { threadId: "thr_user", threadTitle: "Login fix", projectName: "Shop", threadExists: true, text: "Login fix finished. And the tests pass." },
      { threadId: "thr_other", threadTitle: "Docs", projectName: "Shop", threadExists: true, text: "Docs finished. Wrote the guide." },
      { threadId: "thr_user", threadTitle: "Login fix", projectName: "Shop", threadExists: true, text: "Login fix finished. I fixed auth.ts." },
    ]);

    const signals = harness.realtimeSignals.length;
    expect(await harness.callRpc("config.set", { recentHistoryLimit: 2 })).toMatchObject({ recentHistoryLimit: 2 });
    // An open page re-reads at its new length.
    expect(harness.realtimeSignals.slice(signals).map((signal) => signal.channel)).toEqual([ENTRIES_CHANNEL]);
    expect(((await harness.callRpc("history.recent", {})) as Recent).items.map((item) => item.threadId)).toEqual(["thr_user", "thr_other"]);

    await harness.emitThreadEvent("thread.deleted", { thread: USER_THREAD });
    await settle();
    expect(((await harness.callRpc("history.recent", {})) as Recent).items.map((item) => item.threadId)).toEqual(["thr_other"]);
  });

  it("tells an open page when a deleted thread's sentences go, though archiving already took its entry", async () => {
    const { harness } = await load();
    await harness.emitThreadEvent("thread.idle", { thread: USER_THREAD, lastAssistantText: "I fixed auth.ts." });
    await settle();
    await harness.emitThreadEvent("thread.archived", { thread: USER_THREAD });
    await settle();
    expect(((await harness.callRpc("history.recent", {})) as { items: unknown[] }).items).toHaveLength(1);
    const signals = harness.realtimeSignals.length;
    await harness.emitThreadEvent("thread.deleted", { thread: USER_THREAD });
    await settle();
    expect(harness.realtimeSignals.slice(signals).map((signal) => signal.channel)).toContain(ENTRIES_CHANNEL);
    expect(await harness.callRpc("history.recent", {})).toEqual({ items: [] });
  });

  it("lists 20 by default, refuses a length out of bounds, and reads an unreadable one as the default", async () => {
    const { bb, harness } = await load();
    expect(await harness.callRpc("config.get", {})).toMatchObject({ recentHistoryLimit: 20 });
    await expect(harness.callRpc("config.set", { recentHistoryLimit: 0 })).rejects.toThrow();
    await expect(harness.callRpc("config.set", { recentHistoryLimit: 51 })).rejects.toThrow();
    await expect(harness.callRpc("config.set", { recentHistoryLimit: 2.5 })).rejects.toThrow();
    await harness.callRpc("config.set", { recentHistoryLimit: 50 });
    expect(await harness.callRpc("config.get", {})).toMatchObject({ recentHistoryLimit: 50 });
    // A configuration saved before the setting existed has none.
    const { recentHistoryLimit: _, ...older } = DEFAULT_STORED_CONFIG;
    await bb.storage.kv.set("config", older);
    expect(await harness.callRpc("config.get", {})).toEqual(DEFAULT_STORED_CONFIG);
  });

  it("still drops what the instance before left when the read after its drain fails once", async () => {
    const host = await load({ writeWithModel: true });
    await host.harness.callRpc("config.set", { sentenceTool: "custom", sentenceCommand: SLOW_TOOL });
    await host.harness.emitThreadEvent("thread.idle", { thread: USER_THREAD, lastAssistantText: "Done." });
    await settle();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      // The replacement's second read of storage — the one after the drain — fails.
      const reloaded = track(
        await host.harness.lifecycle.reload((bb) => {
          const kv = bb.storage.kv;
          const list = kv.list.bind(kv);
          let reads = 0;
          kv.list = async (prefix?: string) => {
            reads += 1;
            if (reads === 2) throw new Error("kv away");
            return list(prefix);
          };
          return plugin(bb);
        }),
      );
      await vi.advanceTimersByTimeAsync(0);
      expect(entriesOf(await reloaded.harness.callRpc("list", {}))[0]?.summary.status).toBe("pending");
      await vi.advanceTimersByTimeAsync(ABANDONED_AFTER_MS);
      expect(entriesOf(await reloaded.harness.callRpc("list", {}))).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps both of two saves made at once", async () => {
    const { harness } = await load();
    await Promise.all([harness.callRpc("config.set", { sentenceTool: "codex" }), harness.callRpc("config.set", { sentencePrompt: "Say: {{headline}}" })]);
    expect(await harness.callRpc("config.get", {})).toMatchObject({ sentenceTool: "codex", sentencePrompt: "Say: {{headline}}" });
  });

  it("does not give up on a sentence it is itself still writing when the instance before it drains", async () => {
    const { harness, bb } = await load({ writeWithModel: true });
    await harness.callRpc("config.set", { sentenceTool: "custom", sentenceCommand: SLOW_TOOL });
    await harness.emitThreadEvent("thread.idle", { thread: USER_THREAD, lastAssistantText: "Done." });
    await settle();
    expect(entriesOf(await harness.callRpc("list", {}))[0]?.summary.status).toBe("pending");
    announceDrained(bb.pluginId, "the-instance-before");
    await settle();
    expect(entriesOf(await harness.callRpc("list", {}))[0]?.summary.status).toBe("pending");
  });

  describe("with Herald's sentences as push notifications", () => {
    /** Loaded with the switch on, past the wait for an instance before it. */
    async function loadPushing(settings: Record<string, string | number | boolean> = {}) {
      const host = await load({ pushSentences: true, ...settings });
      announceDrained(host.bb.pluginId, "the-instance-before");
      await settle();
      return host;
    }

    it("mutes bb for an announced thread as its turn starts, and sends the turn's end with Herald's sentence, opening that thread", async () => {
      const { harness, push } = await loadPushing();
      await harness.emitThreadEvent("thread.active", { thread: USER_THREAD });
      await settle();
      expect(push.levels.get(USER_THREAD.id)).toBe("muted");
      await harness.emitThreadEvent("thread.idle", { thread: USER_THREAD, lastAssistantText: "I fixed auth.ts." });
      await settle();
      expect(push.sent).toEqual([{ title: "Login fix · Shop", body: "Login fix finished. I fixed auth.ts.", threadId: USER_THREAD.id }]);
      expect(await harness.callRpc("push.status", {})).toEqual({ state: "on", message: null });
    });

    it.each<[string, () => Promise<unknown>]>([
      ["answers", async () => ({ accepted: true })],
      ["is missing", () => Promise.reject(new Error("Plugin not found"))],
      ["hangs", () => new Promise(() => {})],
    ])("hands the turn's sentence to the phone app's bridge, and sends its notification all the same when the bridge %s", async (_how, answer) => {
      const { harness, push } = await loadPushing();
      push.bridge.answer = answer;
      await harness.emitThreadEvent("thread.active", { thread: USER_THREAD });
      await settle();
      await harness.emitThreadEvent("thread.idle", { thread: USER_THREAD, lastAssistantText: "I fixed auth.ts." });
      await settle();
      const sentence = "Login fix finished. I fixed auth.ts.";
      expect(push.alertTexts).toEqual([{ threadId: USER_THREAD.id, kind: "turn-finished", body: sentence }]);
      expect(push.sent).toEqual([{ title: "Login fix · Shop", body: sentence, threadId: USER_THREAD.id }]);
      expect(push.levels.get(USER_THREAD.id)).toBe("muted");
    });

    it("has the phone app's bridge skip a turn the tool answered with nothing, and lets it be when the bridge is missing", async () => {
      const { harness, push } = await loadPushing({ writeWithModel: true });
      await harness.callRpc("config.set", { sentenceTool: "custom", sentenceCommand: `"${process.execPath}" -e "process.exit(0)"` });
      await harness.emitThreadEvent("thread.active", { thread: USER_THREAD });
      await harness.emitThreadEvent("thread.idle", { thread: USER_THREAD, lastAssistantText: "Captain, shipshape." });
      await vi.waitFor(() => expect(push.alertSkips).toEqual([{ threadId: USER_THREAD.id, kind: "turn-finished" }]));
      await settle();
      expect(push.alertTexts).toEqual([]);
      expect(push.sent).toEqual([]);
      expect(entriesOf(await harness.callRpc("list", {}))[0]?.summary.status).toBe("quiet");
    });

    it("tells the phone app's bridge nothing once bb has unregistered Herald, while its host clean-up still runs", async () => {
      const { harness, push } = await loadPushing();
      expect(await harness.callRpc("registered", {})).toBeNull();
      await harness.emitThreadEvent("thread.active", { thread: USER_THREAD });
      await settle();
      push.herald.registered = false;
      await harness.emitThreadEvent("thread.idle", { thread: USER_THREAD, lastAssistantText: "I fixed auth.ts." });
      await settle();
      await harness.lifecycle.dispose();
      expect(push.sent).toHaveLength(1);
      expect(push.alertTexts).toEqual([]);
    });

    it("gives the level back when the switch goes off, and when the thread is set to Silent", async () => {
      const host = await loadPushing();
      await host.harness.emitThreadEvent("thread.active", { thread: USER_THREAD });
      await host.harness.emitThreadEvent("thread.active", { thread: OTHER_THREAD });
      await settle();
      await host.harness.callRpc("choices.set", { threadId: OTHER_THREAD.id, choice: "silent" });
      await settle();
      expect([...host.push.levels]).toEqual([[USER_THREAD.id, "muted"]]);
      await host.harness.setSettings({ pushSentences: false });
      await settle();
      expect(host.push.levels.size).toBe(0);
    });

    it("gives an archived thread back, and takes it over again once unarchived", async () => {
      const { harness, push } = await loadPushing();
      await harness.emitThreadEvent("thread.active", { thread: USER_THREAD });
      await settle();
      expect(push.levels.get(USER_THREAD.id)).toBe("muted");
      await harness.emitThreadEvent("thread.archived", { thread: USER_THREAD });
      await settle();
      expect(push.levels.has(USER_THREAD.id)).toBe(false);
      await harness.emitThreadEvent("thread.unarchived", { thread: USER_THREAD });
      await harness.emitThreadEvent("thread.active", { thread: USER_THREAD });
      await settle();
      expect(push.levels.get(USER_THREAD.id)).toBe("muted");
    });

    it("never takes over a thread archived before it loaded, whichever way its choice is set", async () => {
      const { harness, push, metadata } = await loadPushing();
      const refused = await harness.runCli(["thread", ARCHIVED_THREAD.id, "announce", "--json"]);
      expect(refused.exitCode).not.toBe(0);
      expect(JSON.parse(refused.stdout)).toMatchObject({ ok: false, error: { code: "thread_archived" } });
      expect(metadata.has(ARCHIVED_THREAD.id)).toBe(false);
      // The menu's own path, and an event, reach the takeover itself, which checks too.
      await harness.callRpc("choices.set", { threadId: ARCHIVED_THREAD.id, choice: "announce" });
      await harness.emitThreadEvent("thread.active", { thread: ARCHIVED_THREAD });
      await settle();
      expect(push.levels.has(ARCHIVED_THREAD.id)).toBe(false);
      // An open thread is still taken over.
      expect((await harness.runCli(["thread", USER_THREAD.id, "announce"])).exitCode).toBe(0);
      await settle();
      expect(push.levels.get(USER_THREAD.id)).toBe("muted");
    });

    it("gives every level back when Herald unloads", async () => {
      const { harness, push } = await loadPushing();
      await harness.emitThreadEvent("thread.active", { thread: USER_THREAD });
      await settle();
      await harness.lifecycle.dispose();
      expect(push.levels.size).toBe(0);
    });

    it("changes no level when bb cannot send, and says why on the Herald page", async () => {
      const { harness, push } = await load({ pushSentences: true });
      push.state.available = false;
      announceDrained("herald", "the-instance-before");
      await settle();
      await harness.emitThreadEvent("thread.active", { thread: USER_THREAD });
      await harness.emitThreadEvent("thread.idle", { thread: USER_THREAD, lastAssistantText: "Done." });
      await settle();
      expect(push.levels.size).toBe(0);
      expect(push.sent).toEqual([]);
      expect(await harness.callRpc("push.status", {})).toMatchObject({ state: "unavailable" });
    });

    it("touches no level before the instance before it has had its last word", async () => {
      const { harness, push } = await load({ pushSentences: true });
      await harness.emitThreadEvent("thread.active", { thread: USER_THREAD });
      await settle();
      expect(push.levels.size).toBe(0);
    });

    it("reaches bb's notifications for nothing while the switch is off", async () => {
      const { harness } = await load();
      announceDrained("herald", "the-instance-before");
      await harness.emitThreadEvent("thread.active", { thread: USER_THREAD });
      await harness.emitThreadEvent("thread.idle", { thread: USER_THREAD, lastAssistantText: "Done." });
      await settle();
      expect(harness.sdk.calls.filter((call) => call.path.startsWith("plugins."))).toEqual([]);
    });
  });
});

describe("herald's mute and thread commands", () => {
  afterEach(async () => {
    await Promise.all(live.splice(0).map((host) => host.harness.lifecycle.dispose().catch(() => {})));
  });

  const muteSignals = (harness: { realtimeSignals: Array<{ channel: string; payload: unknown }> }) =>
    harness.realtimeSignals.filter((signal) => signal.channel === MUTE_CHANNEL).map((signal) => signal.payload);

  it("mutes by switching Speak announcements off, tells every window, and writes nothing on a repeat", async () => {
    const { harness } = await load();
    expect((await harness.runCli(["mute"])).exitCode).toBe(0);
    // Published from the settings' own change listener, with the value stored.
    expect(muteSignals(harness)).toEqual([{ muted: true }]);
    expect(JSON.parse((await harness.runCli(["mute", "--json"])).stdout)).toEqual({ muted: true, changed: false });
    expect(muteSignals(harness)).toEqual([{ muted: true }]);
    expect(await harness.callRpc("mute.get", {})).toEqual({ muted: true });
    expect(JSON.parse((await harness.runCli(["status", "--json"])).stdout)).toEqual({ muted: true });
    expect((await harness.runCli(["unmute"])).exitCode).toBe(0);
    expect(await harness.callRpc("mute.get", {})).toEqual({ muted: false });
    expect(muteSignals(harness)).toEqual([{ muted: true }, { muted: false }]);
  });

  it("tells every window when the switch is flipped in the settings form, and from the page", async () => {
    const { harness } = await load();
    await harness.setSettings({ speak: false });
    expect(muteSignals(harness)).toEqual([{ muted: true }]);
    expect(await harness.callRpc("mute.set", { muted: false })).toEqual({ muted: false, changed: true });
    expect(muteSignals(harness)).toEqual([{ muted: true }, { muted: false }]);
    expect(await harness.callRpc("mute.set", { muted: false })).toEqual({ muted: false, changed: false });
  });

  it("keeps listing what waits while muted", async () => {
    const { harness } = await load({ speak: false });
    await harness.emitThreadEvent("thread.idle", { thread: USER_THREAD, lastAssistantText: "Done." });
    await settle();
    expect(entriesOf(await harness.callRpc("list", {}))).toHaveLength(1);
  });

  it("sets a thread's choice as the thread menu does, and every open menu hears of it", async () => {
    const { harness, metadata } = await load();
    const set = await harness.runCli(["thread", USER_THREAD.id, "questions-only", "--json"]);
    expect(set.exitCode).toBe(0);
    expect(JSON.parse(set.stdout)).toEqual({
      threadId: USER_THREAD.id,
      choice: "questions-only",
      effective: { choice: "questions-only", source: "self", fromThreadId: null },
    });
    expect(metadata.get(USER_THREAD.id)).toEqual({ announce: "questions" });
    expect(harness.realtimeSignals.filter((signal) => signal.channel === CHOICES_CHANNEL)).toHaveLength(1);
    // What the menu reads is what the command wrote.
    expect(await harness.callRpc("choices.list", { threadIds: [USER_THREAD.id] })).toEqual({
      threads: { [USER_THREAD.id]: { own: "questions", inherited: null } },
    });
    expect((await harness.runCli(["thread", USER_THREAD.id, "default"])).exitCode).toBe(0);
    expect(metadata.has(USER_THREAD.id)).toBe(false);
  });

  it("shows a worker's own choice and the one it follows, by Herald's rule", async () => {
    const { harness } = await load({ announceSubagents: true });
    await harness.runCli(["thread", USER_THREAD.id, "silent"]);
    expect((await harness.runCli(["thread", WORKER_THREAD.id])).stdout).toBe(
      `${WORKER_THREAD.id}: default\nEffective: silent (following the thread that started it, ${USER_THREAD.id})\n`,
    );
    const off = await load();
    expect(JSON.parse((await off.harness.runCli(["thread", WORKER_THREAD.id, "--json"])).stdout)).toMatchObject({
      effective: { choice: "silent", source: "subagent" },
    });
  });

  it("refuses to set an archived thread's choice, as the thread menu offers none, but shows it", async () => {
    const { harness, metadata } = await load();
    const result = await harness.runCli(["thread", ARCHIVED_THREAD.id, "silent"]);
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain("thr_archived is archived or deleted");
    expect(metadata.size).toBe(0);
    expect(harness.realtimeSignals.filter((signal) => signal.channel === CHOICES_CHANNEL)).toHaveLength(0);
    expect((await harness.runCli(["thread", ARCHIVED_THREAD.id])).exitCode).toBe(0);
  });

  it("refuses a thread bb does not know, and writes nothing", async () => {
    const { harness, metadata } = await load();
    const result = await harness.runCli(["thread", "thr_unknown", "silent", "--json"]);
    expect(result.exitCode).not.toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ ok: false, error: { code: "thread_not_found" } });
    expect(metadata.size).toBe(0);
    expect(harness.realtimeSignals.filter((signal) => signal.channel === CHOICES_CHANNEL)).toHaveLength(0);
  });
});
