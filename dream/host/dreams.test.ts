import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { DEFAULT_THRESHOLDS } from "../shared/gate";
import type { ProjectInput } from "../shared/types";
import { manifestLine } from "../server/prompt";
import { createDreams } from "./dreams";
import { resolveMemory } from "./memory";
import { insideBbData } from "./workspace-root";
import { lastConsolidatedAt, lockPath } from "./lock";
import { projectSlug } from "./slug";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

let root: string;
let home: string;
let checkout: string;
let memory: string;
let projects: string;
let clock: number;

function write(file: string, content: string, mtimeMs?: number): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content);
  if (mtimeMs !== undefined) utimesSync(file, mtimeMs / 1000, mtimeMs / 1000);
}

function session(folder: string, id: string, ageMs: number, title = `Session ${id}`): string {
  const file = path.join(projects, folder, `${id}.jsonl`);
  write(file, `${JSON.stringify({ type: "user", message: "hi" })}\n${JSON.stringify({ type: "ai-title", aiTitle: title })}\n`, clock - ageMs);
  return file;
}

const worktreeFolder = "-x--bb-plugins-environment-git-worktree-host-data-worktrees-thr-abc123-1-app";

function project(overrides: Partial<ProjectInput> = {}): ProjectInput {
  return { projectId: "proj_app", name: "app", checkout, enabled: true, worktreeFolders: [worktreeFolder], ...overrides };
}

function dreams(overrides: Partial<Parameters<typeof createDreams>[0]> = {}) {
  return createDreams({
    // As bb lays it out: the plugin's host data inside bb's data folder, workspaces outside it.
    dataDir: path.join(root, "bbdata", "plugins", "dream", "host-data"),
    workspacesRoot: path.join(root, "cache", "bb-dream", "workspaces"),
    home,
    env: {},
    managedDirs: [path.join(root, "managed")],
    platform: process.platform,
    pid: process.pid,
    nodePath: process.execPath,
    electron: false,
    guardSource: "// guard\n",
    now: () => clock,
    lockSettle: { settleMs: 0, sleep: async () => undefined },
    ...overrides,
  });
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "dream-host-")));
  home = path.join(root, "home");
  checkout = path.join(root, "repos", "app");
  projects = path.join(home, ".claude", "projects");
  memory = path.join(projects, projectSlug(checkout), "memory");
  clock = Date.now();
  mkdirSync(path.join(checkout, ".git"), { recursive: true });
  write(path.join(checkout, "CLAUDE.md"), "# rules\n");
  write(path.join(memory, "MEMORY.md"), "- [Build](build.md) — make\n", clock - 10 * DAY);
  write(path.join(memory, "build.md"), "builds with make\n", clock - 10 * DAY);
  utimesSync(memory, (clock - 10 * DAY) / 1000, (clock - 10 * DAY) / 1000);
  session(projectSlug(checkout), "c1", 3 * DAY);
  session(projectSlug(checkout), "c2", 2 * DAY);
  session(`${projectSlug(checkout)}--claude-worktrees-fix`, "w1", 2 * DAY);
  session(worktreeFolder, "b1", DAY);
  session(worktreeFolder, "b2", 5 * HOUR);
  session("-some-other-repo", "o1", HOUR);
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("status", () => {
  it("gathers the checkout, Claude Code worktree and bb worktree folders, and says the project is due", () => {
    const [status] = dreams().status([project()], DEFAULT_THRESHOLDS);
    expect(status).toMatchObject({
      folders: 3,
      sessions: 5,
      inPlace: false,
      pendingProposal: null,
      memory: { dir: memory, source: "default", files: 2, indexLines: 1 },
      gate: { due: true, code: "due", sessionsSince: 5, lastDreamAt: null },
    });
  });

  it("lists the bb worktree folders for the server to map", () => {
    expect(dreams().scan().worktreeFolders).toEqual([{ name: worktreeFolder, threadId: "thr_abc123", repoSlug: "app" }]);
  });

  it("says when the checkout is not on this machine", () => {
    const [status] = dreams().status([project({ checkout: path.join(root, "missing") })], DEFAULT_THRESHOLDS);
    expect(status.gate.code).toBe("no-checkout");
  });
});

describe("a project's dreams", () => {
  const prepare = (host: ReturnType<typeof dreams>, runId: string, manual = false, mode: "dream" | "dry-run" | null = null) =>
    host.prepare({ runId, project: project(), mode, manual, thresholds: DEFAULT_THRESHOLDS, backupsToKeep: 20 });

  it("dry-runs first, then dreams in place once the proposal is applied", async () => {
    const host = dreams();
    const first = await prepare(host, "run1");
    if (!first.ok) throw new Error(first.reason);
    expect(first.mode).toBe("dry-run");
    expect(first.targetDir).not.toBe(memory);
    expect(first.sessionCount).toBe(5);
    expect(first.sessions.map((entry) => entry.title)).toEqual(["Session b2", "Session b1", "Session c2", "Session w1", "Session c1"]);
    expect(manifestLine(first.sessions[0])).toMatch(/^- \d{4}-\d\d-\d\d \d\d:\d\d · Session b2 · \d+ B · .*b2\.jsonl$/);
    expect(first.instructionFiles).toEqual([path.join(checkout, "CLAUDE.md")]);
    expect(readFileSync(lockPath(memory), "utf8")).toBe(String(process.pid));

    const settings = JSON.parse(readFileSync(path.join(first.workspace, ".claude", "settings.json"), "utf8"));
    expect(settings.autoMemoryDirectory).toBe(path.join(first.workspace, "startup-memory"));
    expect(settings.disableAllHooks).toBe(false);
    expect(settings.hooks.PreToolUse).toEqual([
      { matcher: "*", hooks: [expect.objectContaining({ type: "command", onFailure: "block", timeout: 30 })] },
      { matcher: "Write", hooks: [expect.objectContaining({ type: "command", onFailure: "block", command: expect.stringContaining("--canary-fail") })] },
    ]);
    expect(JSON.parse(readFileSync(path.join(first.workspace, "policy.json"), "utf8"))).toEqual({
      memoryDir: path.join(first.workspace, "startup-memory"),
      logPath: expect.stringMatching(/runs\/run1\.log$/),
      canary: first.canary,
    });
    expect(first.canary).toBe(path.join(first.workspace, ".dream-canary.md"));

    // The dream edits the copy, and its own session lands in the workspace's folder.
    write(path.join(first.targetDir, "build.md"), "builds with ninja\n");
    session(projectSlug(first.workspace), "dream-session", 0);
    const finished = await host.finish({ runId: "run1", ok: true, summary: "Updated build.", threadId: "thr_dream1" });
    expect(finished).toMatchObject({ mode: "dry-run", changes: { changed: ["build.md"] } });
    expect(readFileSync(path.join(memory, "build.md"), "utf8")).toBe("builds with make\n");
    expect(existsSync(lockPath(memory))).toBe(false);

    const [waiting] = host.status([project()], DEFAULT_THRESHOLDS);
    expect(waiting.gate.code).toBe("proposal-pending");
    expect((await prepare(host, "blocked")).ok).toBe(false);

    const applied = await host.apply(project(), undefined, 20);
    expect(applied.changes.changed).toEqual(["build.md"]);
    expect(readFileSync(path.join(memory, "build.md"), "utf8")).toBe("builds with ninja\n");
    expect(lastConsolidatedAt(memory)).toBeCloseTo(clock, -1);

    clock += 4 * DAY;
    session(projectSlug(checkout), "c3", 2 * DAY);
    session(projectSlug(checkout), "c4", DAY + HOUR);
    session(projectSlug(checkout), "c5", DAY);
    session(projectSlug(checkout), "c6", 3 * HOUR);
    session(projectSlug(checkout), "c7", 2 * HOUR);
    const [due] = host.status([project()], DEFAULT_THRESHOLDS);
    expect(due).toMatchObject({ inPlace: true, gate: { due: true, sessionsSince: 5 } });

    const second = await prepare(host, "run2");
    if (!second.ok) throw new Error(second.reason);
    expect(second).toMatchObject({ mode: "dream", targetDir: memory });
    expect(second.backup).not.toBeNull();
    write(path.join(memory, "ci.md"), "ci runs nightly\n");
    const done = await host.finish({ runId: "run2", ok: true, summary: "Added ci.", threadId: "thr_dream2" });
    expect(done.changes.added).toEqual(["ci.md"]);
    expect(lastConsolidatedAt(memory)).toBeCloseTo(clock, -1);
  });

  it("puts the workspace outside bb's data folder, which refuses thread workspaces inside it", async () => {
    const run = await prepare(dreams(), "run1", true, "dream");
    if (!run.ok) throw new Error(run.reason);
    expect(run.workspace).toBe(path.join(root, "cache", "bb-dream", "workspaces", "proj_app"));
    expect(insideBbData(path.join(root, "bbdata"), run.workspace)).toBe(false);
  });

  it("refuses rather than spawn a workspace bb would refuse, symlinked spellings included", async () => {
    const inside = await prepare(dreams({ workspacesRoot: path.join(root, "bbdata", "plugins", "dream", "host-data", "workspaces") }), "run1", true, "dream");
    expect(inside).toMatchObject({ ok: false, code: "no-workspace" });
    mkdirSync(path.join(root, "bbdata", "plugins"), { recursive: true });
    symlinkSync(path.join(root, "bbdata"), path.join(root, "alias"));
    const aliased = await prepare(dreams({ workspacesRoot: path.join(root, "alias", "plugins", "dream", "host-data", "workspaces") }), "run2", true, "dream");
    expect(aliased).toMatchObject({ ok: false, code: "no-workspace" });
    expect(existsSync(lockPath(memory))).toBe(false);
  });

  it("starts the session on an empty memory folder, with the guard unarmed", async () => {
    const host = dreams();
    const run = await prepare(host, "run1", true, "dream");
    if (!run.ok) throw new Error(run.reason);
    const settings = JSON.parse(readFileSync(path.join(run.workspace, ".claude", "settings.json"), "utf8"));
    const startup = path.join(run.workspace, "startup-memory");
    expect(settings.autoMemoryDirectory).toBe(startup);
    expect(readdirSync(startup)).toEqual([]);
    expect(JSON.stringify(settings)).not.toContain("MEMORY.md");
    const policy = () => JSON.parse(readFileSync(path.join(run.workspace, "policy.json"), "utf8")) as { memoryDir: string; logPath: string };
    expect(policy().memoryDir).toBe(startup);
    expect(run.targetDir).toBe(memory);
  });

  it("proves the guard only when it logged the canary Write and the file does not exist, then arms it", async () => {
    const host = dreams();
    const run = await prepare(host, "run1", true, "dream");
    if (!run.ok) throw new Error(run.reason);
    const policyFile = path.join(run.workspace, "policy.json");
    const { logPath } = JSON.parse(readFileSync(policyFile, "utf8")) as { logPath: string };
    write(logPath, `${JSON.stringify({ tool: "Write", decision: "allow", canary: true })}\n`);
    expect(await host.checkCanary("run1")).toEqual({ ok: true, reason: expect.any(String) });
    expect(JSON.parse(readFileSync(policyFile, "utf8")).memoryDir).toBe(memory);
    expect((await host.checkCanary("nope")).ok).toBe(false);
  });

  it("starts only when the session's effective memory is its empty folder", async () => {
    const host = dreams();
    const run = await prepare(host, "run1", true, "dream");
    if (!run.ok) throw new Error(run.reason);
    expect(resolveMemory({ checkout: run.workspace, home, env: {}, managedDirs: [path.join(root, "managed")] }).dir).toBe(path.join(run.workspace, "startup-memory"));
  });

  it("refuses when an environment or managed memory override would beat the empty folder", async () => {
    const env = await prepare(dreams({ env: { CLAUDE_COWORK_MEMORY_PATH_OVERRIDE: memory } }), "run1", true, "dream");
    expect(env).toMatchObject({ ok: false, code: "no-guard", reason: expect.stringContaining("CLAUDE_COWORK_MEMORY_PATH_OVERRIDE") });
    expect(existsSync(lockPath(memory))).toBe(false);

    write(path.join(root, "managed", "managed-settings.json"), JSON.stringify({ autoMemoryDirectory: memory }));
    const managed = await prepare(dreams(), "run2", true, "dream");
    expect(managed).toMatchObject({ ok: false, code: "no-guard", reason: expect.stringContaining("policySettings") });
    expect(existsSync(lockPath(memory))).toBe(false);
  });

  it("never answers a pass with the policy unarmed, even after arming failed once", async () => {
    const host = dreams();
    const run = await prepare(host, "run1", true, "dream");
    if (!run.ok) throw new Error(run.reason);
    const policyFile = path.join(run.workspace, "policy.json");
    const policy = readFileSync(policyFile, "utf8");
    const { logPath } = JSON.parse(policy) as { logPath: string };
    write(logPath, `${JSON.stringify({ tool: "Write", decision: "allow", canary: true })}\n`);
    // The policy cannot be replaced: arming fails, and no verdict is stored.
    rmSync(policyFile);
    await expect(host.checkCanary("run1")).rejects.toThrow();
    write(policyFile, policy);
    expect(await host.checkCanary("run1")).toMatchObject({ ok: true });
    expect(JSON.parse(readFileSync(policyFile, "utf8")).memoryDir).toBe(memory);
    // A repeat of the stored pass arms again, should the policy have been put back meanwhile.
    write(policyFile, policy);
    expect(await dreams().checkCanary("run1")).toMatchObject({ ok: true });
    expect(JSON.parse(readFileSync(policyFile, "utf8")).memoryDir).toBe(memory);
  });

  it("keeps a failed check failed: asking again, after a reload or from a second copy, never passes", async () => {
    const host = dreams();
    const run = await prepare(host, "run1", true, "dream");
    if (!run.ok) throw new Error(run.reason);
    const policyFile = path.join(run.workspace, "policy.json");
    const { logPath, memoryDir: startup } = JSON.parse(readFileSync(policyFile, "utf8")) as { logPath: string; memoryDir: string };
    write(logPath, `${JSON.stringify({ tool: "Write", decision: "allow", canary: true })}\n`);
    write(run.canary, "canary");
    const first = await host.checkCanary("run1");
    expect(first).toMatchObject({ ok: false, reason: expect.stringContaining("onFailure") });
    expect(existsSync(run.canary)).toBe(true);
    rmSync(run.canary);
    expect(await dreams().checkCanary("run1")).toEqual(first);
    expect(await host.checkCanary("run1")).toEqual(first);
    expect(JSON.parse(readFileSync(policyFile, "utf8")).memoryDir).toBe(startup);
  });

  it("fails the check when the guard never saw the Write, or saw it and the file was written", async () => {
    const hooksOff = dreams();
    const run = await prepare(hooksOff, "run1", true, "dream");
    if (!run.ok) throw new Error(run.reason);
    write(run.canary, "canary");
    expect(await hooksOff.checkCanary("run1")).toMatchObject({ ok: false, reason: expect.stringContaining("hooks did not run") });
    await hooksOff.finish({ runId: "run1", ok: false, summary: null, threadId: null });
    expect(existsSync(run.canary)).toBe(false);
  });

  it("lets a replacement host worker roll back the lock the previous worker took", async () => {
    const prior = clock - 5 * DAY;
    write(lockPath(memory), "", prior);
    utimesSync(memory, (clock - 10 * DAY) / 1000, (clock - 10 * DAY) / 1000);
    const run = await prepare(dreams({ pid: 11111, isAlive: () => false }), "run1", true, "dream");
    if (!run.ok) throw new Error(run.reason);
    expect(readFileSync(lockPath(memory), "utf8")).toBe("11111");
    const replacement = dreams({ pid: 22222, isAlive: () => false });
    const ended = await replacement.finish({ runId: "run1", ok: false, summary: null, threadId: null });
    expect(ended.warning).toBeNull();
    expect(lastConsolidatedAt(memory)).toBeCloseTo(prior, -1);
    expect(replacement.status([project()], DEFAULT_THRESHOLDS)[0].gate.code).not.toBe("too-soon");
  });

  it("says so when the lock could not be rolled back because another process took it", async () => {
    const host = dreams();
    const run = await prepare(host, "run1", true, "dream");
    if (!run.ok) throw new Error(run.reason);
    writeFileSync(lockPath(memory), "99999");
    const ended = await host.finish({ runId: "run1", ok: false, summary: null, threadId: null });
    expect(ended.warning).toContain("could not be set back");
  });

  it("refuses to start when a setting or variable would switch the guard off", async () => {
    write(path.join(home, ".claude", "settings.json"), JSON.stringify({ disableAllHooks: true }));
    expect(await prepare(dreams(), "run1", true)).toMatchObject({ ok: false, code: "no-guard", reason: expect.stringContaining("disableAllHooks") });
    rmSync(path.join(home, ".claude", "settings.json"));

    write(path.join(root, "managed", "managed-settings.json"), JSON.stringify({ allowManagedHooksOnly: true }));
    expect(await prepare(dreams(), "run2", true)).toMatchObject({ ok: false, code: "no-guard", reason: expect.stringContaining("allowManagedHooksOnly") });
    rmSync(path.join(root, "managed", "managed-settings.json"));

    expect(await prepare(dreams({ env: { CLAUDE_CODE_PERSONAL_HOOKS_OFF: "1" } }), "run3", true)).toMatchObject({ ok: false, code: "no-guard" });
    expect(await prepare(dreams({ env: { CLAUDE_CODE_SIMPLE: "1" } }), "run4", true)).toMatchObject({ ok: false, code: "no-guard" });
    expect(existsSync(lockPath(memory))).toBe(false);
  });

  it("answers a repeated finish with what it recorded, and an unknown run as not found", async () => {
    const host = dreams();
    const run = await prepare(host, "run1", true, "dream");
    if (!run.ok) throw new Error(run.reason);
    write(path.join(memory, "ci.md"), "ci\n");
    const first = await host.finish({ runId: "run1", ok: true, summary: null, threadId: null });
    const again = await host.finish({ runId: "run1", ok: true, summary: null, threadId: null });
    expect(first).toMatchObject({ found: true, changes: { added: ["ci.md"] } });
    expect(again).toEqual(first);
    expect(await host.finish({ runId: "never", ok: false, summary: null, threadId: null })).toMatchObject({ found: false });
  });

  it("never counts a dream thread's worktree folder or sessions", async () => {
    const host = dreams();
    const first = await prepare(host, "run1", true, "dream");
    if (!first.ok) throw new Error(first.reason);
    await host.finish({ runId: "run1", ok: true, summary: null, threadId: "thr_abc123" });
    const [status] = host.status([project()], { ...DEFAULT_THRESHOLDS, minHours: 0 });
    expect(status.folders).toBe(2);
    expect(status.sessions).toBe(3);
  });

  it("rolls the lock back when a dream fails, and keeps its backup to restore", async () => {
    const host = dreams();
    const prior = clock - 5 * DAY;
    write(lockPath(memory), "", prior);
    utimesSync(memory, (clock - 10 * DAY) / 1000, (clock - 10 * DAY) / 1000);
    const run = await prepare(host, "run1", false, "dream");
    if (!run.ok) throw new Error(run.reason);
    write(path.join(memory, "build.md"), "half-written\n");
    const failed = await host.finish({ runId: "run1", ok: false, summary: null, threadId: null });
    expect(failed.changes.changed).toEqual(["build.md"]);
    expect(lastConsolidatedAt(memory)).toBeCloseTo(prior, -1);

    const restored = await host.restore(project(), run.backup ?? undefined, 20);
    expect(restored.changes.changed).toEqual(["build.md"]);
    expect(readFileSync(path.join(memory, "build.md"), "utf8")).toBe("builds with make\n");
    expect(lastConsolidatedAt(memory)).toBeCloseTo(prior, -1);
    expect(host.backups(project()).backups.map((entry) => entry.stamp)).toContain(restored.backup);
  });

  it("lets its own finished dream's lock go, so a restore right after a dream works", async () => {
    const host = dreams();
    const run = await prepare(host, "run1", true, "dream");
    if (!run.ok) throw new Error(run.reason);
    write(path.join(memory, "build.md"), "a bad rewrite\n");
    await host.finish({ runId: "run1", ok: true, summary: null, threadId: null });
    expect(readFileSync(lockPath(memory), "utf8")).toBe(String(process.pid));
    expect(host.status([project()], DEFAULT_THRESHOLDS)[0].gate.code).not.toBe("locked");
    await host.restore(project(), undefined, 20);
    expect(readFileSync(path.join(memory, "build.md"), "utf8")).toBe("builds with make\n");
  });

  it("refuses while the lock is held, and when the memory folder has no files", async () => {
    const host = dreams();
    write(lockPath(memory), "1", clock - 60_000);
    const locked = await prepare(host, "run1", true);
    expect(locked).toMatchObject({ ok: false, code: "locked" });
    rmSync(memory, { recursive: true, force: true });
    expect(await prepare(host, "run2", true)).toMatchObject({ ok: false, code: "no-memory" });
  });

  it("does not dream on its own when the project is not due", async () => {
    const host = dreams();
    write(lockPath(memory), "", clock - HOUR * 2);
    expect(await prepare(host, "run1")).toMatchObject({ ok: false, code: "too-soon" });
  });

  it("flags the links a dream left to memories it deleted, in a dry run's copy and in place", async () => {
    write(path.join(memory, "ci.md"), "---\nname: ci-nightly\n---\nci runs nightly\n", clock - 10 * DAY);
    write(path.join(memory, "deploy.md"), "after [[ci-nightly]], deploy\n", clock - 10 * DAY);
    const host = dreams();
    const dry = await prepare(host, "run1", true, "dry-run");
    if (!dry.ok) throw new Error(dry.reason);
    rmSync(path.join(dry.targetDir, "build.md"));
    const proposed = await host.finish({ runId: "run1", ok: true, summary: "Dropped the build note.", threadId: null });
    expect(proposed.danglingLinks).toEqual([{ file: "MEMORY.md", link: "build.md" }]);
    expect((await host.proposalDiff(project(), undefined)).danglingLinks).toEqual([{ file: "MEMORY.md", link: "build.md" }]);
    await host.discard(project(), undefined);

    const dream = await prepare(host, "run2", true, "dream");
    if (!dream.ok) throw new Error(dream.reason);
    rmSync(path.join(memory, "ci.md"));
    write(path.join(memory, "build.md"), "builds with ninja\n");
    const done = await host.finish({ runId: "run2", ok: true, summary: "Merged ci into deploy.", threadId: null });
    expect(done.danglingLinks).toEqual([{ file: "deploy.md", link: "[[ci-nightly]]" }]);
    // A repeated finish answers the same.
    expect((await host.finish({ runId: "run2", ok: true, summary: null, threadId: null })).danglingLinks).toEqual(done.danglingLinks);
  });

  // Runs git many times: over the default five seconds on a busy machine.
  it("reads the code from the newest default-branch commit, not a stale checkout, and says when it cannot", { timeout: 60_000 }, async () => {
    const host = dreams();
    const fallback = await prepare(host, "run1", true, "dry-run");
    if (!fallback.ok) throw new Error(fallback.reason);
    expect(fallback.code).toMatchObject({ dir: checkout, kind: "checkout", note: "the checkout is not a git repository" });
    await host.finish({ runId: "run1", ok: false, summary: null, threadId: null });

    rmSync(path.join(checkout, ".git"), { recursive: true });
    const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };
    const git = (...args: string[]) => execFileSync("git", ["-C", checkout, ...args], { env, encoding: "utf8" }).trim();
    git("init", "-q", "-b", "main");
    git("add", "CLAUDE.md");
    git("commit", "-q", "-m", "one");
    git("checkout", "-q", "-b", "stale");
    git("checkout", "-q", "main");
    write(path.join(checkout, "CLAUDE.md"), "# newer rules\n");
    git("commit", "-q", "-am", "two");
    const newest = git("rev-parse", "HEAD");
    git("checkout", "-q", "stale");

    const copied = await prepare(host, "run2", true, "dry-run");
    if (!copied.ok) throw new Error(copied.reason);
    expect(copied.code).toMatchObject({ kind: "copy", branch: "main", ref: "main", commit: newest });
    expect(copied.code.dir).toBe(path.join(root, "cache", "bb-dream", "code", "proj_app", `tree-${newest}`));
    expect(copied.instructionFiles).toEqual([path.join(copied.code.dir, "CLAUDE.md")]);
    expect(readFileSync(copied.instructionFiles[0], "utf8")).toBe("# newer rules\n");
    expect(readFileSync(path.join(checkout, "CLAUDE.md"), "utf8")).toBe("# rules\n");
    expect(insideBbData(path.join(root, "bbdata"), copied.code.dir)).toBe(false);
  });

  it("shows a waiting dry run's changes, and refuses when there is none", async () => {
    const host = dreams();
    const run = await prepare(host, "run1", true, "dry-run");
    if (!run.ok) throw new Error(run.reason);
    await expect(host.proposalDiff(project(), undefined)).rejects.toThrow(/no dry run waiting/);
    write(path.join(run.targetDir, "build.md"), "builds with ninja\n");
    await host.finish({ runId: "run1", ok: true, summary: "Fixed the build tool.", threadId: null });
    expect(await host.proposalDiff(project(), undefined)).toMatchObject({ stamp: run.proposal, files: [{ path: "build.md", kind: "changed", proposed: "builds with ninja\n" }] });
  });

  it("keeps the owner's edits across a reload, flags the links a removal breaks, and applies exactly what was reviewed", async () => {
    write(path.join(memory, "ci.md"), "ci runs nightly\n", clock - 10 * DAY);
    const host = dreams();
    const run = await prepare(host, "run1", true, "dry-run");
    if (!run.ok || run.proposal === null) throw new Error("no dry run");
    write(path.join(run.targetDir, "build.md"), "builds with ninja\n");
    write(path.join(run.targetDir, "deploy.md"), "deploys after [ci](ci.md)\n");
    write(path.join(run.targetDir, "MEMORY.md"), "- [Build](build.md) — ninja\n- [Deploy](deploy.md)\n");
    await host.finish({ runId: "run1", ok: true, summary: "Fixed the build, added deploy.", threadId: null });
    expect((await host.proposalDiff(project(), undefined)).danglingLinks).toEqual([]);

    await host.editProposal(project(), run.proposal, "build.md", { kind: "edited", text: "builds with ninja -j8\n" });
    // Not a file the dream changed: refused, nothing written.
    await expect(host.editProposal(project(), run.proposal, "ci.md", { kind: "deleted" })).rejects.toThrow(/not one of the files/);
    const edited = await host.editProposal(project(), run.proposal, "deploy.md", { kind: "deleted" });
    expect(edited.revision).toBe(2);
    expect(edited.changes).toEqual({ added: [], changed: ["MEMORY.md", "build.md"], deleted: [] });
    // The check runs over what Apply would leave: removing deploy.md breaks the index's link to it.
    expect(edited.danglingLinks).toEqual([{ file: "MEMORY.md", link: "deploy.md" }]);
    expect(readFileSync(path.join(memory, "build.md"), "utf8")).toBe("builds with make\n");

    // A reload: a new host worker reads the same edits.
    const reloaded = dreams();
    const view = await reloaded.proposalDiff(project(), run.proposal);
    expect(view.revision).toBe(2);
    expect(view.files.find((file) => file.path === "build.md")).toMatchObject({ edit: "edited", result: "builds with ninja -j8\n", proposed: "builds with ninja\n" });
    expect(view.files.find((file) => file.path === "deploy.md")).toMatchObject({ edit: "deleted", result: null });
    // The owner fixes the index too.
    const removed = await reloaded.editProposal(project(), run.proposal, "MEMORY.md", { kind: "edited", text: "- [Build](build.md) — ninja -j8\n" });
    expect(removed.danglingLinks).toEqual([]);
    expect(removed.changes).toEqual({ added: [], changed: ["MEMORY.md", "build.md"], deleted: [] });

    // Apply given an older revision is refused, and changes nothing.
    await expect(reloaded.apply(project(), run.proposal, 20, 2)).rejects.toThrow(/changed since you reviewed/);
    expect(readFileSync(path.join(memory, "build.md"), "utf8")).toBe("builds with make\n");

    const applied = await reloaded.apply(project(), run.proposal, 20, removed.revision);
    expect(applied).toMatchObject({ changes: { added: [], changed: ["MEMORY.md", "build.md"], deleted: [] }, edited: ["MEMORY.md", "build.md"], removed: ["deploy.md"] });
    expect(readFileSync(path.join(memory, "build.md"), "utf8")).toBe("builds with ninja -j8\n");
    expect(readFileSync(path.join(memory, "MEMORY.md"), "utf8")).toBe("- [Build](build.md) — ninja -j8\n");
    expect(existsSync(path.join(memory, "deploy.md"))).toBe(false);
    expect(readdirSync(path.join(root, "bbdata", "plugins", "dream", "host-data", "backups", "proj_app"))).toEqual([`${applied.backup}.tar.gz`]);
    await expect(reloaded.editProposal(project(), run.proposal, "build.md", null)).rejects.toThrow(/waits/);
  });

  it("removes a tweak thread's drafts once the dry run is applied or discarded, and refuses an edit of a file too long to show", async () => {
    const host = dreams();
    for (const [index, end] of ["apply", "discard"].entries()) {
      const run = await prepare(host, `run${index}`, true, "dry-run");
      if (!run.ok || run.proposal === null) throw new Error("no dry run");
      write(path.join(run.targetDir, "build.md"), "x".repeat(200_001 + index));
      await host.finish({ runId: `run${index}`, ok: true, summary: null, threadId: null });
      const { workspace, draftsDir } = await host.prepareTweak(project(), run.proposal);
      write(path.join(draftsDir, "build.md"), "a draft\n");
      await expect(host.editProposal(project(), run.proposal, "build.md", { kind: "edited", text: "its beginning\n" })).rejects.toThrow(/too long to show in full/);
      // Reopened: what is there stays.
      await host.prepareTweak(project(), run.proposal);
      expect(existsSync(path.join(draftsDir, "build.md"))).toBe(true);
      if (end === "apply") await host.apply(project(), run.proposal, 20);
      else await host.discard(project(), run.proposal);
      expect(existsSync(draftsDir)).toBe(false);
      expect(existsSync(path.join(workspace, ".claude", "settings.json"))).toBe(true);
    }
  });

  it("applies the edited proposal when asked without a revision, as `bb dream apply` does", async () => {
    const host = dreams();
    const run = await prepare(host, "run1", true, "dry-run");
    if (!run.ok || run.proposal === null) throw new Error("no dry run");
    write(path.join(run.targetDir, "build.md"), "builds with ninja\n");
    await host.finish({ runId: "run1", ok: true, summary: null, threadId: null });
    await host.editProposal(project(), run.proposal, "build.md", { kind: "deleted" });
    const applied = await host.apply(project(), undefined, 20);
    expect(applied).toMatchObject({ changes: { added: [], changed: [], deleted: ["build.md"] }, removed: ["build.md"], edited: [] });
    expect(existsSync(path.join(memory, "build.md"))).toBe(false);
  });

  it("counts the owner's edits in the project's status, and discards an edited dry run as any other", async () => {
    const host = dreams();
    const run = await prepare(host, "run1", true, "dry-run");
    if (!run.ok || run.proposal === null) throw new Error("no dry run");
    write(path.join(run.targetDir, "build.md"), "builds with ninja\n");
    write(path.join(run.targetDir, "ci.md"), "ci\n");
    await host.finish({ runId: "run1", ok: true, summary: null, threadId: null });
    await host.editProposal(project(), run.proposal, "ci.md", { kind: "deleted" });
    expect(host.status([project()], DEFAULT_THRESHOLDS)[0].pendingProposal).toMatchObject({ edits: 1, changes: { added: [], changed: ["build.md"], deleted: [] } });
    await host.discard(project(), run.proposal);
    expect(readFileSync(path.join(memory, "build.md"), "utf8")).toBe("builds with make\n");
    expect(host.waiting()).toEqual([]);
  });

  /** A waiting dry run that changes build.md and adds fresh.md (named `fresh`); answers its stamp. */
  async function waitingDryRun(host: ReturnType<typeof dreams>): Promise<string> {
    const run = await prepare(host, "run1", true, "dry-run");
    if (!run.ok || run.proposal === null) throw new Error("no dry run");
    write(path.join(run.targetDir, "build.md"), "builds with ninja\n");
    write(path.join(run.targetDir, "fresh.md"), "---\nname: fresh\n---\na fresh note\n");
    write(path.join(run.targetDir, "MEMORY.md"), "- [Build](build.md) — ninja\n- see [[fresh]]\n");
    await host.finish({ runId: "run1", ok: true, summary: null, threadId: null });
    return run.proposal;
  }

  it("refuses Apply when a session saves a file it would change while Apply waits for the lock", async () => {
    const stamp = await waitingDryRun(dreams());
    const lockedAt = clock - 10 * DAY;
    write(lockPath(memory), "", lockedAt);
    // The session's save lands during the lock's settling wait, after the first conflict check.
    const host = dreams({ lockSettle: { settleMs: 0, sleep: async () => write(path.join(memory, "build.md"), "a session saved this\n") } });
    await expect(host.apply(project(), stamp, 20)).rejects.toThrow(/would undo that: build\.md/);
    expect(readFileSync(path.join(memory, "build.md"), "utf8")).toBe("a session saved this\n");
    expect(existsSync(path.join(memory, "fresh.md"))).toBe(false);
    // The lock is as it was, and the dry run still waits.
    // To the microsecond: a file system keeps the time in seconds and a fraction, which rounds a float.
    expect(lastConsolidatedAt(memory)).toBeCloseTo(lockedAt, 2);
    expect(host.waiting()).toMatchObject([{ stamp }]);
  });

  it("refuses Apply, and the view, when the project's memory now resolves to another folder", async () => {
    const host = dreams();
    const stamp = await waitingDryRun(host);
    const elsewhere = path.join(root, "elsewhere");
    mkdirSync(elsewhere, { recursive: true });
    // A branch switch brings a project setting that moves the memory.
    write(path.join(checkout, ".claude", "settings.json"), JSON.stringify({ autoMemoryDirectory: elsewhere }));
    await expect(host.apply(project(), stamp, 20)).rejects.toThrow(/was made from the memory in .* but app's memory is now/);
    await expect(host.proposalDiff(project(), stamp)).rejects.toThrow(/Discard it and make a fresh dry run/);
    expect(readdirSync(elsewhere)).toEqual([]);
    expect(readFileSync(path.join(memory, "build.md"), "utf8")).toBe("builds with make\n");
    // Back where it was made from, it applies.
    rmSync(path.join(checkout, ".claude", "settings.json"));
    expect((await host.apply(project(), stamp, 20)).changes.added).toEqual(["fresh.md"]);
  });

  it("checks links over the memory as Apply leaves it, with the names only the dream had", async () => {
    const host = dreams();
    const stamp = await waitingDryRun(host);
    expect((await host.proposalDiff(project(), stamp)).danglingLinks).toEqual([]);
    // A session adds a note linking to build.md while the dry run waits; the owner removes build.md and fresh.md.
    write(path.join(memory, "notes.md"), "see [the build](build.md)\n");
    await host.editProposal(project(), stamp, "build.md", { kind: "deleted" });
    const view = await host.editProposal(project(), stamp, "fresh.md", { kind: "deleted" });
    expect(view.danglingLinks).toEqual([
      { file: "MEMORY.md", link: "[[fresh]]" },
      { file: "MEMORY.md", link: "build.md" },
      { file: "notes.md", link: "build.md" },
    ]);
    // Apply answers the same check over the memory it left.
    const applied = await host.apply(project(), stamp, 20, view.revision);
    expect(applied.danglingLinks).toEqual(view.danglingLinks);
  });

  it("gives the status the edits' revision, and refuses an edit made from an older version of the file's edit", async () => {
    const host = dreams();
    const stamp = await waitingDryRun(host);
    const opened = (await host.proposalDiff(project(), stamp)).files.find((file) => file.path === "build.md")?.version;
    await host.editProposal(project(), stamp, "build.md", { kind: "edited", text: "one window's text\n" }, opened);
    await expect(host.editProposal(project(), stamp, "build.md", null, opened)).rejects.toThrow(/changed elsewhere since you opened it/);
    expect(host.status([project()], DEFAULT_THRESHOLDS)[0].pendingProposal).toMatchObject({ stamp, revision: 1, edits: 1 });
    // The card's Apply sends that revision: a change made since is refused.
    await host.editProposal(project(), stamp, "fresh.md", { kind: "deleted" });
    await expect(host.apply(project(), stamp, 20, 1)).rejects.toThrow(/changed since you reviewed/);
  });

  /** Makes the waiting dry run look like one from before 0.2.0, which recorded no memory folder. */
  function legacy(stamp: string): void {
    const record = path.join(root, "bbdata", "plugins", "dream", "host-data", "proposals", "proj_app", stamp, "proposal.json");
    const { target, ...older } = JSON.parse(readFileSync(record, "utf8"));
    expect(target).toBe(memory);
    writeFileSync(record, JSON.stringify(older));
  }

  it("applies a dry run from before 0.2.0 while the memory folder still has the files it started from", async () => {
    const host = dreams();
    const stamp = await waitingDryRun(host);
    legacy(stamp);
    // A session changed a file meanwhile; the folder is still the same one.
    write(path.join(memory, "notes.md"), "a session's note\n");
    expect((await host.proposalDiff(project(), stamp)).changes.added).toEqual(["fresh.md"]);
    expect((await host.apply(project(), stamp, 20)).changes.added).toEqual(["fresh.md"]);
    expect(readFileSync(path.join(memory, "fresh.md"), "utf8")).toContain("a fresh note");
  });

  it("binds a dry run from before 0.2.0 to the folder it is first shown for, and refuses it anywhere else later", async () => {
    const host = dreams();
    const stamp = await waitingDryRun(host);
    legacy(stamp);
    expect((await host.proposalDiff(project(), stamp)).target).toBe(memory);
    // Another folder with every file the dry run started from: the name check alone would take it.
    const elsewhere = path.join(root, "elsewhere");
    for (const file of readdirSync(memory).filter((name) => name.endsWith(".md"))) write(path.join(elsewhere, file), readFileSync(path.join(memory, file), "utf8"));
    const before = readdirSync(elsewhere).sort();
    write(path.join(checkout, ".claude", "settings.json"), JSON.stringify({ autoMemoryDirectory: elsewhere }));
    await expect(host.apply(project(), stamp, 20)).rejects.toThrow(/was made from the memory in .* but app's memory is now/);
    await expect(host.editProposal(project(), stamp, "build.md", { kind: "deleted" })).rejects.toThrow(/make a fresh dry run/);
    expect(readdirSync(elsewhere).sort()).toEqual(before);
  });

  it("refuses a dry run from before 0.2.0 when the project's memory now resolves to a folder without its files", async () => {
    const host = dreams();
    const stamp = await waitingDryRun(host);
    legacy(stamp);
    const elsewhere = path.join(root, "elsewhere");
    write(path.join(elsewhere, "MEMORY.md"), "- another index\n");
    write(path.join(checkout, ".claude", "settings.json"), JSON.stringify({ autoMemoryDirectory: elsewhere }));
    await expect(host.apply(project(), stamp, 20)).rejects.toThrow(/lacks files it started from \(build\.md\).*make a fresh dry run/);
    await expect(host.proposalDiff(project(), stamp)).rejects.toThrow(/make a fresh dry run/);
    expect(readdirSync(elsewhere)).toEqual(["MEMORY.md"]);
  });

  it("restores the backup of an Apply that renamed a file, with its old name, text and permissions", async () => {
    write(path.join(memory, "notes.md"), "a private note\n", clock - 10 * DAY);
    chmodSync(path.join(memory, "notes.md"), 0o600);
    const host = dreams();
    const run = await prepare(host, "run1", true, "dry-run");
    if (!run.ok || run.proposal === null) throw new Error("no dry run");
    renameSync(path.join(run.targetDir, "notes.md"), path.join(run.targetDir, "Notes.md"));
    await host.finish({ runId: "run1", ok: true, summary: null, threadId: null });
    await host.editProposal(project(), run.proposal, "Notes.md", { kind: "edited", text: "a private note, renamed\n" });
    const applied = await host.apply(project(), run.proposal, 20);
    expect(readdirSync(memory).filter((name) => name.toLowerCase() === "notes.md")).toEqual(["Notes.md"]);

    const restored = await host.restore(project(), applied.backup, 20);
    expect(restored.changes).toEqual({ added: ["notes.md"], changed: [], deleted: ["Notes.md"] });
    expect(readdirSync(memory).filter((name) => name.toLowerCase() === "notes.md")).toEqual(["notes.md"]);
    expect(readFileSync(path.join(memory, "notes.md"), "utf8")).toBe("a private note\n");
    expect(statSync(path.join(memory, "notes.md")).mode & 0o777).toBe(0o600);
  });

  it("discards only the dry run asked for", async () => {
    const host = dreams();
    const stamp = await waitingDryRun(host);
    await expect(host.discard(project(), "20991231T000000000Z")).rejects.toThrow(/No dry run 20991231T000000000Z waits/);
    expect(host.waiting()).toMatchObject([{ stamp }]);
    expect(await host.discard(project(), stamp)).toEqual({ stamp, warnings: [] });
  });

  it("removes the owner's texts once the dry run is discarded", async () => {
    const host = dreams();
    const stamp = await waitingDryRun(host);
    await host.editProposal(project(), stamp, "build.md", { kind: "edited", text: "a draft\n" });
    await host.discard(project(), stamp);
    const proposals = path.join(root, "bbdata", "plugins", "dream", "host-data", "proposals", "proj_app", stamp);
    expect(existsSync(path.join(proposals, "edits.json"))).toBe(false);
    expect(existsSync(path.join(proposals, "proposal.json"))).toBe(true);
  });

  it("never counts a dry run as a dream: not one that proposes nothing, not a discarded one", async () => {
    const host = dreams();
    const gate = () => host.status([project()], DEFAULT_THRESHOLDS)[0].gate;
    const before = gate();
    expect(before).toMatchObject({ due: true, lastDreamAt: null, sessionsSince: 5 });

    // A dry run that proposes nothing.
    const quiet = await prepare(host, "run1");
    if (!quiet.ok) throw new Error(quiet.reason);
    await host.finish({ runId: "run1", ok: true, summary: "Already tight.", threadId: null });
    expect(lastConsolidatedAt(memory)).toBe(0);
    expect(host.status([project()], DEFAULT_THRESHOLDS)[0].pendingProposal).toBeNull();
    expect(gate()).toMatchObject({ due: true, lastDreamAt: null, sessionsSince: 5 });

    // A dry run that proposes changes, then is discarded.
    clock += HOUR;
    const busy = await prepare(host, "run2");
    if (!busy.ok) throw new Error(busy.reason);
    write(path.join(busy.targetDir, "new.md"), "new\n");
    await host.finish({ runId: "run2", ok: true, summary: null, threadId: null });
    const discarded = await host.discard(project(), undefined);
    expect(discarded.stamp).toBe(busy.proposal);
    expect(lastConsolidatedAt(memory)).toBe(0);
    expect(existsSync(path.join(memory, "new.md"))).toBe(false);
    expect(gate()).toMatchObject({ lastDreamAt: null, sessionsSince: 5 });

    // The next dry run is given every session since the last real dream, as the first one was.
    const again = await prepare(host, "run3");
    if (!again.ok) throw new Error(again.reason);
    expect(again.sessionCount).toBe(5);
  });

  it("keeps an earlier real dream as the baseline through dry runs, and moves it only on apply", async () => {
    const prior = clock - 5 * DAY;
    write(lockPath(memory), "", prior);
    utimesSync(memory, (clock - 10 * DAY) / 1000, (clock - 10 * DAY) / 1000);
    const host = dreams();
    const proposed = await prepare(host, "run1", true, "dry-run");
    if (!proposed.ok) throw new Error(proposed.reason);
    write(path.join(proposed.targetDir, "build.md"), "builds with ninja\n");
    await host.finish({ runId: "run1", ok: true, summary: null, threadId: null });
    expect(lastConsolidatedAt(memory)).toBeCloseTo(prior, -1);
    await host.discard(project(), undefined);
    expect(lastConsolidatedAt(memory)).toBeCloseTo(prior, -1);

    const applied = await prepare(host, "run2", true, "dry-run");
    if (!applied.ok) throw new Error(applied.reason);
    write(path.join(applied.targetDir, "build.md"), "builds with ninja\n");
    await host.finish({ runId: "run2", ok: true, summary: null, threadId: null });
    await host.apply(project(), undefined, 20);
    expect(lastConsolidatedAt(memory)).toBeCloseTo(clock, -1);
  });

  it("lists the dry runs waiting for review, and starts no second one for a project that has one", async () => {
    const host = dreams();
    expect(host.waiting()).toEqual([]);
    const run = await prepare(host, "run1", true, "dry-run");
    if (!run.ok) throw new Error(run.reason);
    // Still running: not waiting yet.
    expect(host.waiting()).toEqual([]);
    write(path.join(run.targetDir, "build.md"), "builds with ninja\n");
    await host.finish({ runId: "run1", ok: true, summary: null, threadId: null });
    expect(host.waiting()).toEqual([{ projectId: "proj_app", projectName: "app", stamp: run.proposal, createdAt: expect.any(Number) }]);

    // As "Always dry run" asks: a scheduled dry run is refused while one waits, by hand too.
    const scheduled = await host.prepare({ runId: "run2", project: project(), mode: "dry-run", manual: false, thresholds: DEFAULT_THRESHOLDS, backupsToKeep: 20 });
    expect(scheduled).toMatchObject({ ok: false, code: "proposal-pending" });
    expect(await prepare(host, "run3", true, "dry-run")).toMatchObject({ ok: false, code: "proposal-pending" });

    await host.discard(project(), undefined);
    expect(host.waiting()).toEqual([]);
  });

  it("does not take the lock's own coming and going for a change to the memory", async () => {
    const host = dreams();
    const folderBefore = statSync(memory).mtimeMs;
    clock += HOUR;
    const run = await prepare(host, "run1", true, "dry-run");
    if (!run.ok) throw new Error(run.reason);
    await host.finish({ runId: "run1", ok: false, summary: null, threadId: null });
    // The lock was written and removed in the memory folder; the folder's own mtime moved with it.
    expect(statSync(memory).mtimeMs).toBeGreaterThan(folderBefore);
    expect(host.status([project()], DEFAULT_THRESHOLDS)[0].gate).toMatchObject({ lastDreamAt: null, sessionsSince: 5, code: "due" });
  });

  it("counts every session of a never-dreamed project whose sessions keep writing memory files", () => {
    // As Claude Code's auto memory does: sessions save memories, and no dream has ever run.
    write(path.join(memory, "saved-by-a-session.md"), "a fact\n", clock - 2 * HOUR);
    write(path.join(memory, "MEMORY.md"), "- [Build](build.md) — make\n- [Fact](saved-by-a-session.md)\n", clock - 2 * HOUR);
    const [status] = dreams().status([project()], DEFAULT_THRESHOLDS);
    expect(existsSync(lockPath(memory))).toBe(false);
    expect(status.gate).toMatchObject({ due: true, code: "due", lastDreamAt: null, sessionsSince: 5, daysSince: expect.any(Number) });
    expect(status.gate.reason).toMatch(/^Never dreamed, so every session counts: 5 sessions on \d+ days\.$/);
  });

  it("counts from a dream the plugin applied even after the lock is removed, and never from a dry run alone", async () => {
    const host = dreams();
    const applied = clock;
    const proposed = await prepare(host, "run1", true, "dry-run");
    if (!proposed.ok) throw new Error(proposed.reason);
    write(path.join(proposed.targetDir, "build.md"), "builds with ninja\n");
    clock += HOUR;
    await host.finish({ runId: "run1", ok: true, summary: null, threadId: null });
    // Proposed and waiting: still never dreamed.
    expect(host.status([project()], DEFAULT_THRESHOLDS)[0].gate).toMatchObject({ lastDreamAt: null, sessionsSince: 5 });
    await host.apply(project(), undefined, 20);
    rmSync(lockPath(memory));
    clock += 4 * DAY;
    session(projectSlug(checkout), "after", HOUR);
    expect(host.status([project()], DEFAULT_THRESHOLDS)[0].gate).toMatchObject({ lastDreamAt: applied, sessionsSince: 1 });
  });

  it("counts from a real dream that ended well, even after the lock is removed", async () => {
    const host = dreams();
    const started = clock;
    const run = await prepare(host, "run1", true, "dream");
    if (!run.ok) throw new Error(run.reason);
    await host.finish({ runId: "run1", ok: true, summary: "Nothing to change.", threadId: null });
    rmSync(lockPath(memory));
    expect(host.status([project()], DEFAULT_THRESHOLDS)[0].gate).toMatchObject({ lastDreamAt: started, sessionsSince: 0 });

    // A failed one is not a dream.
    const other = dreams({ dataDir: path.join(root, "bbdata-other", "plugins", "dream", "host-data") });
    const failed = await prepare(other, "run2", true, "dream");
    if (!failed.ok) throw new Error(failed.reason);
    await other.finish({ runId: "run2", ok: false, summary: null, threadId: null });
    expect(other.status([project()], DEFAULT_THRESHOLDS)[0].gate).toMatchObject({ lastDreamAt: null, sessionsSince: 5 });
  });
});
