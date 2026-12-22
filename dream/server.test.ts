/**
 * The tweak thread end to end: the whole server on the SDK's fake host, with the dream machine's real
 * code over a temporary folder. bb's threads are a small fake that keeps what the server spawned. No
 * running bb, no agent, and made-up memory only.
 */
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createFakePluginHost, makePluginAgentConfigurationContext, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import plugin, { RUN_METADATA_KEY } from "./server";
import { createDreams } from "./host/dreams";
import { projectSlug } from "./host/slug";
import { TWEAK_METADATA_KEY } from "./server/tweak";
import { DEFAULT_THRESHOLDS } from "./shared/gate";
import type { ProjectInput, ProposalDiff } from "./shared/types";

interface FakeThread {
  id: string;
  projectId: string;
  createdAt: number;
  archived: boolean;
  status: "idle" | "active";
  metadata: Record<string, unknown>;
  args?: Record<string, unknown>;
}

let root: string;
let checkout: string;
let memory: string;

function write(file: string, content: string): string {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content);
  return file;
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "dream-server-")));
  checkout = path.join(root, "repos", "app");
  mkdirSync(checkout, { recursive: true });
  memory = path.join(root, "home", ".claude", "projects", projectSlug(checkout), "memory");
  write(path.join(memory, "MEMORY.md"), "- [Build](build.md) — make\n");
  write(path.join(memory, "build.md"), "builds with make\n");
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

/** The server over a dream machine with one waiting dry run, of build.md, MEMORY.md and a new ci.md. */
async function start() {
  const host = createDreams({
    dataDir: path.join(root, "bbdata", "plugins", "dream", "host-data"),
    workspacesRoot: path.join(root, "cache", "bb-dream", "workspaces"),
    home: path.join(root, "home"),
    env: {},
    managedDirs: [path.join(root, "managed")],
    platform: process.platform,
    pid: process.pid,
    nodePath: process.execPath,
    electron: false,
    guardSource: "// guard\n",
    lockSettle: { settleMs: 0, sleep: async () => undefined },
  });
  const project: ProjectInput = { projectId: "proj_app", name: "app", checkout, enabled: true, worktreeFolders: [] };
  const dryRun = async (runId: string) => {
    const run = await host.prepare({ runId, project, mode: "dry-run", manual: true, thresholds: DEFAULT_THRESHOLDS, backupsToKeep: 20 });
    if (!run.ok || run.proposal === null) throw new Error("no dry run");
    write(path.join(run.targetDir, "build.md"), `builds with ninja (${runId})\n`);
    write(path.join(run.targetDir, "ci.md"), "ci runs nightly\n");
    write(path.join(run.targetDir, "MEMORY.md"), "- [Build](build.md) — ninja\n- [CI](ci.md)\n");
    await host.finish({ runId, ok: true, summary: "Make became ninja.", threadId: null });
    return run.proposal;
  };
  const stamp = await dryRun("run1");

  const threads = new Map<string, FakeThread>();
  const stopped: string[] = [];
  const hostCalls: Record<string, (input: never) => unknown> = {
    scan: () => host.scan(),
    activeRuns: () => ({ runs: host.activeRuns() }),
    prepareTweak: (input: { project: ProjectInput; stamp: string }) => host.prepareTweak(input.project, input.stamp),
    proposalDiff: (input: { project: ProjectInput; stamp?: string }) => host.proposalDiff(input.project, input.stamp),
    editProposal: (input: { project: ProjectInput; stamp: string; path: string; edit: never; version?: string }) => host.editProposal(input.project, input.stamp, input.path, input.edit, input.version),
    apply: (input: { project: ProjectInput; stamp?: string; backupsToKeep: number; revision?: number }) => host.apply(input.project, input.stamp, input.backupsToKeep, input.revision),
    discard: (input: { project: ProjectInput; stamp?: string }) => host.discard(input.project, input.stamp),
  };
  const row = (thread: FakeThread) => makeThreadResponse({ id: thread.id, projectId: thread.projectId, createdAt: thread.createdAt, status: thread.status, environmentId: "env_1", originPluginId: "dream" });
  const { bb, harness } = createFakePluginHost({
    pluginId: "dream",
    agentSkillIds: ["dream", "dream-plugin"],
    sdk: {
      subscribe: () => () => undefined,
      system: { config: async () => ({ primaryHostId: "host_1" }) as never },
      projects: { list: async () => [{ id: "proj_app", name: "app", kind: "standard", sources: [{ hostId: "host_1", path: checkout }] }] as never },
      environments: { get: async () => ({ hostId: "host_1" }) as never },
      files: { read: async ({ path: file }: { path: string }) => ({ content: readFileSync(file, "utf8"), contentEncoding: "utf8" }) as never },
      threads: {
        spawn: async (args) => {
          const id = `thr_${threads.size + 1}`;
          threads.set(id, { id, projectId: args.projectId, createdAt: threads.size, archived: false, status: "active", metadata: args.pluginMetadata ?? {}, args: args as never });
          return row(threads.get(id) as FakeThread);
        },
        list: async () => [...threads.values()].filter((thread) => !thread.archived).map(row) as never,
        experimental_listPluginMetadata: async ({ threadIds }: { threadIds: readonly string[] }) =>
          ({ threads: threadIds.map((threadId) => ({ threadId, metadata: threads.get(threadId)?.metadata ?? {} })) }) as never,
        getPluginMetadata: async ({ threadId }: { threadId: string }) => (threads.get(threadId)?.metadata ?? {}) as never,
        get: async ({ threadId }: { threadId: string }) => row(threads.get(threadId) as FakeThread) as never,
        stop: async ({ threadId }: { threadId: string }) => {
          stopped.push(threadId);
          (threads.get(threadId) as FakeThread).status = "idle";
          return { ok: true } as never;
        },
        archive: async ({ threadId }: { threadId: string }) => {
          (threads.get(threadId) as FakeThread).archived = true;
          return { ok: true } as never;
        },
      },
    },
    experimental_callHostRpc: ({ method, input }) => {
      const call = hostCalls[method];
      if (call === undefined) throw new Error(`unexpected host call ${method}`);
      return call(input as never);
    },
  });
  await plugin(bb);
  const tweak = async (of = stamp) => ((await harness.callRpc("tweak", { projectId: "proj_app", stamp: of })) as { threadId: string }).threadId;
  const proposal = async () => (await harness.callRpc("proposal", { projectId: "proj_app", stamp })) as ProposalDiff;
  const cli = (argv: string[], threadId?: string) => harness.runCli(argv, { cwd: root, ...(threadId === undefined ? {} : { threadId }) });
  return { harness, host, project, stamp, dryRun, threads, stopped, tweak, proposal, cli };
}

describe("opening a thread to tweak a dry run", () => {
  it("starts a visible thread in the project, on the dream machine, with the project's own model and permissions", async () => {
    const context = await start();
    const threadId = await context.tweak();
    const args = context.threads.get(threadId)?.args as { input: Array<{ text: string; visibility?: string }>; environment: { workspace: { path: string } } } & Record<string, unknown>;
    expect(args).toMatchObject({ projectId: "proj_app", visibility: "visible", environment: { type: "host", hostId: "host_1", workspace: { type: "unmanaged" } } });
    for (const chosen of ["providerId", "model", "reasoningLevel", "permissionMode", "parentThreadId"]) expect(args).not.toHaveProperty(chosen);

    // The owner sees one line; the agent gets the proposal, the commands and the limits beside it.
    const [message, brief] = args.input;
    expect(message.visibility).toBeUndefined();
    expect(message.text).toMatch(/^Help me tweak the memory dry run of app from /);
    expect(brief.visibility).toBe("agent-only");
    for (const part of [context.stamp, "Make became ninja.", "- ci.md (added by the dream)", "bb dream proposal proj_app", "bb dream edit-file", "bb dream delete-file", "bb dream revert-file", "Never apply or discard", "Change nothing until the owner asks"]) {
      expect(brief.text).toContain(part);
    }
  });

  it("works outside the checkout, so its sessions never count, with auto memory off", async () => {
    const context = await start();
    const args = context.threads.get(await context.tweak())?.args as { environment: { workspace: { path: string } } };
    const workspace = args.environment.workspace.path;
    expect(JSON.parse(readFileSync(path.join(workspace, ".claude", "settings.json"), "utf8"))).toEqual({ autoMemoryEnabled: false, permissions: { allow: [`Read(/${checkout}/**)`] } });

    const sessions = () => context.host.status([context.project], DEFAULT_THRESHOLDS)[0].sessions;
    write(path.join(context.host.projectsDir, projectSlug(workspace), "tweak.jsonl"), "{}\n");
    expect(sessions()).toBe(0);
    // The control: a session in the checkout does count.
    write(path.join(context.host.projectsDir, projectSlug(checkout), "work.jsonl"), "{}\n");
    expect(sessions()).toBe(1);
  });

  it("opens the same thread again while the dry run waits, two presses at once included, and a new one once it is archived", async () => {
    const context = await start();
    const [first, second] = await Promise.all([context.tweak(), context.tweak()]);
    expect(second).toBe(first);
    expect(await context.tweak()).toBe(first);
    expect(context.threads.size).toBe(1);

    (context.threads.get(first) as FakeThread).archived = true;
    const next = await context.tweak();
    expect(next).not.toBe(first);
    expect(await context.tweak()).toBe(next);
    context.threads.delete(next);
    await context.tweak();
    expect([...context.threads.values()].filter((thread) => !thread.archived)).toHaveLength(1);
  });

  it("gives another dry run of the project a thread of its own, and refuses one that no longer waits", async () => {
    const context = await start();
    const first = await context.tweak();
    await context.host.discard(context.project, context.stamp);
    await expect(context.tweak()).rejects.toThrow(/No dry run .* waits for app/);
    expect(await context.tweak(await context.dryRun("run2"))).not.toBe(first);
  });

  it("is never stopped as a dream nobody watches, while a lost dream thread is", async () => {
    const context = await start();
    const tweak = await context.tweak();
    context.threads.set("thr_lost", { id: "thr_lost", projectId: "proj_app", createdAt: 9, archived: false, status: "active", metadata: { [RUN_METADATA_KEY]: "run9" } });
    const service = context.harness.runService("sweep");
    await expect.poll(() => context.threads.get("thr_lost")?.archived).toBe(true);
    service.controller.abort();
    await service.done;
    expect(context.stopped).toEqual(["thr_lost"]);
    expect(context.threads.get(tweak)?.archived).toBe(false);
  });

  it("gets the operator skill, which a dream's own thread does not", async () => {
    const { harness } = await start();
    const skills = async (pluginMetadata: Record<string, string>) => (await harness.resolveAgentConfiguration(makePluginAgentConfigurationContext({ pluginMetadata }))).skills;
    expect(await skills({ [TWEAK_METADATA_KEY]: "s" })).toEqual(["dream-plugin"]);
    expect(await skills({ [RUN_METADATA_KEY]: "r" })).toEqual([]);
  });
});

describe("the commands a tweak thread uses", () => {
  const versionOf = async (context: Awaited<ReturnType<typeof start>>, file: string) => (await context.proposal()).files.find((entry) => entry.path === file)?.version as string;

  it("show the proposal and one file with its version", async () => {
    const context = await start();
    const all = (await context.cli(["proposal", "app"])).stdout;
    expect(all).toContain(`Dry run ${context.stamp}`);
    expect(all).toContain("ci.md — added by the dream; version none");
    expect(all).toContain("│ Make became ninja.");
    const one = (await context.cli(["proposal", "proj_app", context.stamp, "--file", "build.md"])).stdout;
    expect(one).toContain("build.md — changed by the dream; version none");
    expect(one).toContain("- builds with make\n+ builds with ninja (run1)");
    expect(one).toContain("--- Its text after apply\nbuilds with ninja (run1)\n");
    expect((await context.cli(["proposal", "app", "--file", "other.md"])).exitCode).not.toBe(0);
  });

  it("edit, delete and revert through the owner's edits, tell open pages, and leave the memory alone until Apply", async () => {
    const context = await start();
    const thread = await context.tweak();
    const signals = context.harness.realtimeSignals.length;
    write(path.join(root, "drafts", "build.md"), "builds with ninja -j8\n");
    const edited = await context.cli(["edit-file", "app", context.stamp, "build.md", "--file-version", "none", "--from", "drafts/build.md"], thread);
    expect(edited).toMatchObject({ exitCode: 0 });
    const version = await versionOf(context, "build.md");
    expect(edited.stdout).toContain(`edited since; version ${version}`);
    expect(context.harness.realtimeSignals.length).toBe(signals + 1);

    // A deletion that breaks a link says so.
    const deleted = await context.cli(["delete-file", "app", context.stamp, "ci.md", "--file-version", "none"], thread);
    expect(deleted.stdout).toContain("1 link points at memory files that are gone: MEMORY.md → ci.md");
    const reverted = await context.cli(["revert-file", "app", context.stamp, "ci.md", "--file-version", await versionOf(context, "ci.md")], thread);
    expect(reverted.stdout).toContain("Now added by the dream; version none.");

    const view = await context.proposal();
    expect(view.files.map((file) => [file.path, file.edit])).toEqual([["MEMORY.md", null], ["build.md", "edited"], ["ci.md", null]]);
    expect(readFileSync(path.join(memory, "build.md"), "utf8")).toBe("builds with make\n");

    await context.harness.callRpc("apply", { projectId: "proj_app", stamp: context.stamp, revision: view.revision });
    expect(readFileSync(path.join(memory, "build.md"), "utf8")).toBe("builds with ninja -j8\n");
    expect(readFileSync(path.join(memory, "ci.md"), "utf8")).toBe("ci runs nightly\n");
  });

  it("refuse a version from before the owner's own change, a file the dream did not touch, and a call without a version", async () => {
    const context = await start();
    await context.harness.callRpc("editProposal", { projectId: "proj_app", stamp: context.stamp, path: "build.md", edit: { kind: "edited", text: "the owner's text\n" }, version: "none" });
    write(path.join(root, "draft.md"), "the agent's text\n");
    const stale = await context.cli(["edit-file", "app", context.stamp, "build.md", "--file-version", "none", "--from", "draft.md"]);
    expect(stale.exitCode).not.toBe(0);
    expect(`${stale.stdout}${stale.stderr}`).toContain("changed elsewhere since you opened it");
    expect((await context.cli(["delete-file", "app", context.stamp, "build.md", "--file-version", "none"])).exitCode).not.toBe(0);
    expect((await context.cli(["revert-file", "app", context.stamp, "build.md"])).exitCode).not.toBe(0);
    expect((await context.cli(["delete-file", "app", context.stamp, "other.md", "--file-version", "none"])).exitCode).not.toBe(0);
    expect((await context.proposal()).files.find((file) => file.path === "build.md")?.result).toBe("the owner's text\n");
  });

  it("leave Apply, Discard and Restore to the owner", async () => {
    const context = await start();
    const thread = await context.tweak();
    for (const command of ["apply", "discard", "restore"]) {
      const refused = await context.cli([command, "app"], thread);
      expect(refused.exitCode).not.toBe(0);
      expect(`${refused.stdout}${refused.stderr}`).toContain("that is for the owner to do");
    }
    expect((await context.proposal()).stamp).toBe(context.stamp);
    // Any other thread, asked by the user, still can.
    context.threads.set("thr_other", { id: "thr_other", projectId: "proj_app", createdAt: 9, archived: false, status: "idle", metadata: {} });
    expect(await context.cli(["discard", "app"], "thr_other")).toMatchObject({ exitCode: 0 });
  });
});
