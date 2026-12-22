import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { acquireLock, CLAIM_STALE_MS, lastConsolidatedAt, lockPath, lockState, markConsolidated, rollbackLock, takeClaim, LOCK_STALE_MS } from "./lock";
import { MAX_EDIT_TEXT } from "../shared/types";
import {
  applyProposal,
  createProposal,
  describeProposal,
  discardProposal,
  finishProposal,
  pendingProposal,
  planApply,
  proposalOutline,
  copyRegularFiles,
  ProposalConflictError,
  ProposalEditConflictError,
  ProposalRevisionError,
  readEdits,
  setEdit,
  sweepEdits,
} from "./proposals";
import { decide } from "../guard/guard.mjs";
import {
  backup,
  changeMemory,
  containedPath,
  FolderCaseError,
  diffManifests,
  listBackups,
  manifest,
  markdownFiles,
  NameCollisionError,
  newestChange,
  pruneBackups,
  restoreBackup,
  STAGE_PREFIX,
  stampOf,
  stampTime,
  UnsafePathError,
} from "./snapshot";
import { checkoutFolders, checkoutSlugs, listSessions, parseWorktreeFolder, sessionTitle, TITLE_WINDOW_BYTES } from "./transcripts";

let root: string;
let memory: string;

function write(file: string, content: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content);
}

/** Whether the temporary folder's disk takes `A.md` and `a.md` for one file, as macOS's does by default. */
function caseInsensitive(): boolean {
  const probe = mkdtempSync(path.join(tmpdir(), "dream-case-"));
  try {
    writeFileSync(path.join(probe, "a.md"), "");
    return existsSync(path.join(probe, "A.md"));
  } finally {
    rmSync(probe, { recursive: true, force: true });
  }
}

function setMtime(file: string, ms: number): void {
  utimesSync(file, ms / 1000, ms / 1000);
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "dream-files-")));
  memory = path.join(root, "memory");
  write(path.join(memory, "MEMORY.md"), "- [Build](build.md) — make\n");
  write(path.join(memory, "build.md"), "builds with make\n");
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("the consolidate lock", () => {
  const alive = () => true;
  const dead = () => false;
  const quick = { settleMs: 0, sleep: async () => undefined };

  it("is free with no lock, and taking it writes the PID and answers 0", async () => {
    expect(lockState(memory, alive)).toEqual({ lastConsolidatedAt: 0, held: false, pid: null });
    expect(await acquireLock(memory, 4242, { isAlive: alive, ...quick })).toBe(0);
    expect(readFileSync(lockPath(memory), "utf8")).toBe("4242");
    expect(lockState(memory, alive)).toMatchObject({ held: true, pid: 4242 });
    expect(existsSync(`${lockPath(memory)}.claim`)).toBe(false);
  });

  it("refuses while a live holder has it under an hour old", async () => {
    expect(await acquireLock(memory, 1, { isAlive: alive, ...quick })).toBe(0);
    expect(await acquireLock(memory, 2, { isAlive: alive, ...quick })).toBeNull();
  });

  it("is stale after an hour, or when its holder died, and can be taken", async () => {
    await acquireLock(memory, 1, { isAlive: alive, ...quick });
    const old = Date.now() - LOCK_STALE_MS - 1000;
    setMtime(lockPath(memory), old);
    expect(lockState(memory, alive).held).toBe(false);
    expect(await acquireLock(memory, 2, { isAlive: alive, ...quick })).toBeCloseTo(old, -2);
    expect(await acquireLock(memory, 3, { isAlive: dead, ...quick })).not.toBeNull();
  });

  it("lets only one of two processes that both saw a stale lock take it", async () => {
    // Process A holds the claim while it checks and writes; process B, arriving then, is refused.
    const releaseA = takeClaim(memory);
    expect(releaseA).not.toBeNull();
    expect(await acquireLock(memory, 2, { isAlive: alive, ...quick })).toBeNull();
    releaseA?.();
    expect(await acquireLock(memory, 1, { isAlive: alive, ...quick })).toBe(0);
  });

  it("gives up when another writer replaced its PID while it settled, as a racing native dream does", async () => {
    const result = await acquireLock(memory, 1, {
      isAlive: alive,
      settleMs: 5,
      sleep: async () => writeFileSync(lockPath(memory), "999"),
    });
    expect(result).toBeNull();
    expect(readFileSync(lockPath(memory), "utf8")).toBe("999");
  });

  it("breaks a claim left by a crashed holder", async () => {
    writeFileSync(`${lockPath(memory)}.claim`, "");
    setMtime(`${lockPath(memory)}.claim`, Date.now() - CLAIM_STALE_MS - 1000);
    expect(await acquireLock(memory, 1, { isAlive: alive, ...quick })).toBe(0);
  });

  it("rolls the mtime back on failure, and removes a lock that did not exist", async () => {
    const prior = Date.UTC(2026, 10, 10, 3, 0, 0);
    await acquireLock(memory, 7, { isAlive: alive, ...quick });
    expect(markConsolidated(memory, prior, 7)).toBe(true);
    expect(lastConsolidatedAt(memory)).toBeCloseTo(prior, -1);
    const before = await acquireLock(memory, 7, { isAlive: dead, ...quick });
    expect(before).toBeCloseTo(prior, -1);
    expect(lastConsolidatedAt(memory)).toBeGreaterThan(prior);
    expect(rollbackLock(memory, before as number, 7)).toBe(true);
    expect(lastConsolidatedAt(memory)).toBeCloseTo(prior, -1);
    expect(readFileSync(lockPath(memory), "utf8")).toBe("");

    rmSync(lockPath(memory));
    expect(await acquireLock(memory, 7, { isAlive: alive, ...quick })).toBe(0);
    rollbackLock(memory, 0, 7);
    expect(existsSync(lockPath(memory))).toBe(false);
  });

  it("never rolls back or marks a lock another process has taken since", async () => {
    await acquireLock(memory, 7, { isAlive: alive, ...quick });
    writeFileSync(lockPath(memory), "8");
    const mtime = lastConsolidatedAt(memory);
    expect(rollbackLock(memory, 0, 7)).toBe(false);
    expect(markConsolidated(memory, 1, 7)).toBe(false);
    expect(readFileSync(lockPath(memory), "utf8")).toBe("8");
    expect(lastConsolidatedAt(memory)).toBe(mtime);
  });
});

describe("backups", () => {
  it("names backups by time and reads the name back", () => {
    const ms = Date.UTC(2026, 10, 17, 1, 5, 0, 12);
    expect(stampOf(ms)).toBe("20261117T010500012Z");
    expect(stampTime(stampOf(ms))).toBe(ms);
    expect(stampTime("nope")).toBeNull();
  });

  it("keeps the newest backups and deletes the rest", async () => {
    const backups = path.join(root, "backups");
    for (let index = 0; index < 5; index++) await backup(memory, backups, stampOf(Date.UTC(2026, 10, 10 + index)));
    expect(listBackups(backups)).toHaveLength(5);
    expect(pruneBackups(backups, 3)).toEqual([stampOf(Date.UTC(2026, 10, 11)), stampOf(Date.UTC(2026, 10, 10))]);
    expect(listBackups(backups).map((entry) => entry.stamp)).toEqual([12, 11, 10].map((day) => stampOf(Date.UTC(2026, 10, 2 + day))));
  });

  it("restores the .md files of a backup and leaves other files alone", async () => {
    const backups = path.join(root, "backups");
    write(path.join(memory, "notes.txt"), "not memory");
    write(path.join(memory, ".git", "HEAD"), "ref");
    await acquireLock(memory, 1, { isAlive: () => true, settleMs: 0 });
    const archive = await backup(memory, backups, stampOf(Date.now()));
    const before = manifest(memory);

    write(path.join(memory, "build.md"), "builds with ninja\n");
    write(path.join(memory, "new.md"), "new\n");
    rmSync(path.join(memory, "MEMORY.md"));
    rmSync(path.join(memory, "notes.txt"));

    const { changes } = await restoreBackup(archive, memory);
    expect(changes).toEqual({ added: ["MEMORY.md"], changed: ["build.md"], deleted: ["new.md"] });
    expect(manifest(memory)).toEqual(before);
    expect(existsSync(path.join(memory, "notes.txt"))).toBe(false);
    expect(readFileSync(path.join(memory, ".git", "HEAD"), "utf8")).toBe("ref");
  });

  it("says what changed between two manifests", () => {
    expect(diffManifests({ a: "1", b: "2", c: "3" }, { a: "1", b: "9", d: "4" })).toEqual({ added: ["d"], changed: ["b"], deleted: ["c"] });
  });

  it("reports the newest change of the folder and its .md files", () => {
    const ms = Date.UTC(2026, 10, 1);
    setMtime(path.join(memory, "MEMORY.md"), ms);
    setMtime(path.join(memory, "build.md"), ms + 1000);
    setMtime(memory, ms);
    expect(newestChange(memory)).toBe(ms + 1000);
    expect(newestChange(path.join(root, "missing"))).toBeNull();
  });
});

describe("dry-run proposals", () => {
  const proposals = () => path.join(root, "proposals");

  it("works on a copy and applies only what the dream changed", () => {
    write(path.join(memory, ".consolidate-lock"), "1");
    const proposal = createProposal(memory, proposals(), "20261117T010500000Z");
    expect(existsSync(path.join(proposal.memoryDir, ".consolidate-lock"))).toBe(false);
    write(path.join(proposal.memoryDir, "build.md"), "builds with ninja\n");
    write(path.join(proposal.memoryDir, "ci.md"), "ci runs nightly\n");
    const ready = finishProposal(proposal, true, "Updated build, added ci.");
    expect(ready.changes).toEqual({ added: ["ci.md"], changed: ["build.md"], deleted: [] });
    expect(pendingProposal(proposals())?.stamp).toBe("20261117T010500000Z");
    expect(readFileSync(path.join(memory, "build.md"), "utf8")).toBe("builds with make\n");

    // A session adds a memory meanwhile; applying keeps it.
    write(path.join(memory, "fresh.md"), "fresh\n");
    const plan = planApply(ready, memory);
    applyProposal(ready, memory, plan);
    expect(readFileSync(path.join(memory, "build.md"), "utf8")).toBe("builds with ninja\n");
    expect(readFileSync(path.join(memory, "ci.md"), "utf8")).toBe("ci runs nightly\n");
    expect(existsSync(path.join(memory, "fresh.md"))).toBe(true);
    expect(pendingProposal(proposals())).toBeNull();
  });

  it("refuses to apply over a file that changed since the dry run", () => {
    const proposal = createProposal(memory, proposals(), "20261117T010500000Z");
    rmSync(path.join(proposal.memoryDir, "build.md"));
    const ready = finishProposal(proposal, true, null);
    write(path.join(memory, "build.md"), "a session edited this\n");
    expect(() => planApply(ready, memory)).toThrow(ProposalConflictError);
    expect(readFileSync(path.join(memory, "build.md"), "utf8")).toBe("a session edited this\n");
  });

  it("stops waiting once discarded, and a failed dry run never waits", () => {
    const first = finishProposal(createProposal(memory, proposals(), "20261117T010500000Z"), false, null);
    expect(first.status).toBe("failed");
    expect(pendingProposal(proposals())).toBeNull();
    const second = finishProposal(createProposal(memory, proposals(), "20261118T010500000Z"), true, null);
    discardProposal(second);
    expect(pendingProposal(proposals())).toBeNull();
    expect(() => planApply({ ...second, status: "discarded" }, memory)).toThrow(/discarded/);
  });
});

describe("the proposal view", () => {
  it("lists each file the dream would add, change or delete, with both texts, and writes nothing", () => {
    const proposals = path.join(root, "proposals");
    write(path.join(memory, "stale.md"), "old note\n");
    const proposal = createProposal(memory, proposals, "20261117T010500000Z");
    write(path.join(proposal.memoryDir, "build.md"), "builds with ninja\n");
    write(path.join(proposal.memoryDir, "MEMORY.md"), "- [Build](build.md) — ninja\n");
    write(path.join(proposal.memoryDir, "ci.md"), "ci nightly\n");
    rmSync(path.join(proposal.memoryDir, "stale.md"));
    const ready = finishProposal(proposal, true, "Consolidated.");
    const before = manifest(memory);

    const view = describeProposal(ready, memory);
    const plain = { version: "none", untouched: false, baseChanged: false, truncated: false, editTruncated: false };
    expect(view).toMatchObject({ stamp: "20261117T010500000Z", summary: "Consolidated.", changes: { added: ["ci.md"], changed: ["MEMORY.md", "build.md"], deleted: ["stale.md"] } });
    expect(view.files).toEqual([
      { path: "MEMORY.md", kind: "changed", current: "- [Build](build.md) — make\n", proposed: "- [Build](build.md) — ninja\n", edit: null, result: "- [Build](build.md) — ninja\n", ...plain },
      { path: "build.md", kind: "changed", current: "builds with make\n", proposed: "builds with ninja\n", edit: null, result: "builds with ninja\n", ...plain },
      { path: "ci.md", kind: "added", current: null, proposed: "ci nightly\n", edit: null, result: "ci nightly\n", ...plain },
      { path: "stale.md", kind: "deleted", current: "old note\n", proposed: null, edit: null, result: null, ...plain },
    ]);
    expect(view.revision).toBe(0);
    expect(manifest(memory)).toEqual(before);
    expect(pendingProposal(proposals)?.stamp).toBe("20261117T010500000Z");
  });

  it("says which files changed in the memory since the dry run, and reads nothing through a link", () => {
    const proposal = createProposal(memory, path.join(root, "proposals"), "20261117T010500000Z");
    write(path.join(proposal.memoryDir, "build.md"), "builds with ninja\n");
    write(path.join(proposal.memoryDir, "MEMORY.md"), "- index\n");
    const ready = finishProposal(proposal, true, null);
    write(path.join(memory, "build.md"), "a session edited this\n");
    write(path.join(root, "outside.md"), "secret\n");
    rmSync(path.join(memory, "MEMORY.md"));
    symlinkSync(path.join(root, "outside.md"), path.join(memory, "MEMORY.md"));
    const view = describeProposal(ready, memory);
    expect(view.files.find((file) => file.path === "build.md")).toMatchObject({ baseChanged: true, current: "a session edited this\n" });
    expect(view.files.find((file) => file.path === "MEMORY.md")).toMatchObject({ baseChanged: true, current: null });
  });
});

describe("the owner's edits to a dry run", () => {
  const proposals = () => path.join(root, "proposals");

  /** A dry run that changes build.md, adds ci.md and deletes MEMORY.md's sibling stale.md. */
  function waiting() {
    write(path.join(memory, "stale.md"), "old note\n");
    const proposal = createProposal(memory, proposals(), "20261117T010500000Z");
    write(path.join(proposal.memoryDir, "build.md"), "builds with ninja\n");
    write(path.join(proposal.memoryDir, "ci.md"), "ci runs nightly\n");
    rmSync(path.join(proposal.memoryDir, "stale.md"));
    return finishProposal(proposal, true, null);
  }

  it("applies the edited text, leaves a removed added file out, removes a removed changed file, and keeps a deleted file the owner edited", () => {
    const ready = waiting();
    setEdit(ready, "build.md", { kind: "edited", text: "builds with ninja, in release mode\n" });
    setEdit(ready, "ci.md", { kind: "deleted" });
    setEdit(ready, "stale.md", { kind: "edited", text: "old note, still true\n" });
    const copy = manifest(ready.memoryDir);

    const plan = planApply(ready, memory);
    expect(plan.changes).toEqual({ added: [], changed: ["build.md", "stale.md"], deleted: [] });
    expect(plan).toMatchObject({ edited: ["build.md", "stale.md"], removed: ["ci.md"] });
    applyProposal(ready, memory, plan);
    expect(readFileSync(path.join(memory, "build.md"), "utf8")).toBe("builds with ninja, in release mode\n");
    expect(existsSync(path.join(memory, "ci.md"))).toBe(false);
    expect(readFileSync(path.join(memory, "stale.md"), "utf8")).toBe("old note, still true\n");
    // The dream's copy is never written: its version is still there to go back to.
    expect(manifest(ready.memoryDir)).toEqual(copy);
  });

  it("removes a file the dream changed when the owner removes it", () => {
    const ready = waiting();
    setEdit(ready, "build.md", { kind: "deleted" });
    const plan = planApply(ready, memory);
    expect(plan.changes).toEqual({ added: ["ci.md"], changed: [], deleted: ["build.md", "stale.md"] });
    applyProposal(ready, memory, plan);
    expect(existsSync(path.join(memory, "build.md"))).toBe(false);
  });

  it("goes back to the dream's version when an edit is forgotten, or edited back to the dream's text", () => {
    const ready = waiting();
    setEdit(ready, "build.md", { kind: "edited", text: "mine\n" });
    expect(setEdit(ready, "build.md", null)).toEqual({ revision: 2, files: {} });
    expect(setEdit(ready, "build.md", { kind: "edited", text: "builds with ninja\n" }).files).toEqual({});
    // A file the dream deletes, kept by the owner, then deleted again: as the dream had it.
    setEdit(ready, "stale.md", { kind: "edited", text: "kept\n" });
    expect(setEdit(ready, "stale.md", { kind: "deleted" }).files).toEqual({});
    expect(planApply(ready, memory).changes).toEqual({ added: ["ci.md"], changed: ["build.md"], deleted: ["stale.md"] });
  });

  it("drops a file an edit leaves as it was, so a session's change to it no longer blocks Apply", () => {
    const ready = waiting();
    write(path.join(memory, "build.md"), "a session edited this\n");
    expect(() => planApply(ready, memory)).toThrow(ProposalConflictError);
    setEdit(ready, "build.md", { kind: "edited", text: "builds with make\n" });
    expect(planApply(ready, memory).changes).toEqual({ added: ["ci.md"], changed: [], deleted: ["stale.md"] });
    // Apply skips the file, so the view shows it as it is now, the session's text, and says so.
    const view = describeProposal(ready, memory);
    expect(view.files.find((file) => file.path === "build.md")).toMatchObject({ edit: "edited", untouched: true, result: "a session edited this\n", baseChanged: false });
  });

  it("shows each file's edit and what Apply will leave, and counts what Apply would change", () => {
    const ready = waiting();
    setEdit(ready, "build.md", { kind: "edited", text: "mine\n" });
    setEdit(ready, "ci.md", { kind: "deleted" });
    const view = describeProposal(ready, memory);
    expect(view.changes).toEqual({ added: [], changed: ["build.md"], deleted: ["stale.md"] });
    expect(view.revision).toBe(2);
    expect(view.files.map((file) => [file.path, file.edit, file.result])).toEqual([
      ["build.md", "edited", "mine\n"],
      ["ci.md", "deleted", null],
      ["stale.md", null, null],
    ]);
    expect(proposalOutline(ready)).toEqual({ changes: { added: [], changed: ["build.md"], deleted: ["stale.md"] }, edits: 2, revision: 2 });
  });

  it("refuses to apply edits other than the ones reviewed", () => {
    const ready = waiting();
    setEdit(ready, "build.md", { kind: "edited", text: "mine\n" });
    expect(planApply(ready, memory, 1).edited).toEqual(["build.md"]);
    setEdit(ready, "build.md", { kind: "edited", text: "changed in another window\n" });
    expect(() => planApply(ready, memory, 1)).toThrow(ProposalRevisionError);
  });

  it("edits only files in the proposal, of a waiting dry run, within the size limit", () => {
    const ready = waiting();
    expect(() => setEdit(ready, "MEMORY.md", { kind: "edited", text: "x\n" })).toThrow(/not one of the files/);
    expect(() => setEdit(ready, "../outside.md", { kind: "deleted" })).toThrow(/not one of the files/);
    expect(() => setEdit(ready, "build.md", { kind: "edited", text: "x".repeat(MAX_EDIT_TEXT + 1) })).toThrow(/at most/);
    discardProposal(ready);
    expect(() => setEdit({ ...ready, status: "discarded" }, "build.md", { kind: "deleted" })).toThrow(/discarded/);
  });

  it("refuses an edits file it cannot read rather than applying without it", () => {
    const ready = waiting();
    writeFileSync(path.join(ready.dir, "edits.json"), "{ not json");
    expect(() => readEdits(ready)).toThrow(/cannot be read/);
    expect(() => planApply(ready, memory)).toThrow(/cannot be read/);
  });

  it("writes an edited file through no link out of the memory", () => {
    const ready = waiting();
    setEdit(ready, "ci.md", { kind: "edited", text: "mine\n" });
    const outside = path.join(root, "outside.md");
    write(outside, "secret\n");
    const plan = planApply(ready, memory);
    // A link where the file would land: the plan refuses it, and Apply checks the path itself.
    symlinkSync(outside, path.join(memory, "ci.md"));
    expect(() => planApply(ready, memory)).toThrow(ProposalConflictError);
    expect(() => applyProposal(ready, memory, plan)).toThrow(UnsafePathError);
    expect(readFileSync(outside, "utf8")).toBe("secret\n");
  });

  it("checks again right before writing, so a session's save after the plan is refused, not overwritten", () => {
    const ready = waiting();
    const plan = planApply(ready, memory);
    // A session saves while Apply waits for the lock or takes the backup.
    write(path.join(memory, "build.md"), "a session saved this meanwhile\n");
    expect(() => applyProposal(ready, memory, plan)).toThrow(ProposalConflictError);
    expect(readFileSync(path.join(memory, "build.md"), "utf8")).toBe("a session saved this meanwhile\n");
    expect(existsSync(path.join(memory, "ci.md"))).toBe(false);
    expect(existsSync(path.join(memory, "stale.md"))).toBe(true);
    expect(pendingProposal(proposals())?.stamp).toBe(ready.stamp);
  });

  it.runIf(caseInsensitive())("refuses to add a file the disk already has under another letter case", () => {
    const ready = waiting();
    setEdit(ready, "ci.md", { kind: "edited", text: "ci runs hourly\n" });
    write(path.join(memory, "CI.md"), "a session's note\n");
    expect(() => planApply(ready, memory)).toThrow(ProposalConflictError);
    expect(describeProposal(ready, memory).files.find((file) => file.path === "ci.md")).toMatchObject({ baseChanged: true });
    expect(readFileSync(path.join(memory, "CI.md"), "utf8")).toBe("a session's note\n");
  });

  it.runIf(!caseInsensitive())("writes two files whose names differ only in letter case on a disk that tells them apart", () => {
    const proposal = createProposal(memory, proposals(), "20261117T010500000Z");
    write(path.join(proposal.memoryDir, "notes.md"), "one\n");
    write(path.join(proposal.memoryDir, "Notes.md"), "two\n");
    const ready = finishProposal(proposal, true, null);
    applyProposal(ready, memory, planApply(ready, memory));
    expect(readFileSync(path.join(memory, "notes.md"), "utf8")).toBe("one\n");
    expect(readFileSync(path.join(memory, "Notes.md"), "utf8")).toBe("two\n");
  });

  it.runIf(!caseInsensitive())("refuses a rename's new spelling when a session made a file of its own there", () => {
    write(path.join(memory, "notes.md"), "a note\n");
    const proposal = createProposal(memory, proposals(), "20261117T010500000Z");
    renameSync(path.join(proposal.memoryDir, "notes.md"), path.join(proposal.memoryDir, "Notes.md"));
    const ready = finishProposal(proposal, true, null);
    setEdit(ready, "Notes.md", { kind: "edited", text: "a note, renamed\n" });
    // A second file with the old text: on this disk deleting notes.md does not free Notes.md.
    write(path.join(memory, "Notes.md"), "a note\n");
    expect(() => planApply(ready, memory)).toThrow(ProposalConflictError);
    expect(readFileSync(path.join(memory, "Notes.md"), "utf8")).toBe("a note\n");
  });

  it.runIf(caseInsensitive())("refuses a dream's rename of a folder's letter case before changing memory, with no conflict shown", () => {
    write(path.join(memory, "work", "notes.md"), "a note\n");
    const proposal = createProposal(memory, proposals(), "20261117T010500000Z");
    renameSync(path.join(proposal.memoryDir, "work"), path.join(proposal.memoryDir, "Work"));
    const ready = finishProposal(proposal, true, null);
    setEdit(ready, "Work/notes.md", { kind: "edited", text: "a note, edited\n" });
    const before = manifest(memory);
    expect(describeProposal(ready, memory).files.find((file) => file.path === "Work/notes.md")).toMatchObject({ baseChanged: false });
    expect(() => planApply(ready, memory)).toThrow(FolderCaseError);
    expect(manifest(memory)).toEqual(before);
    // What it says to do works: following "rename the folder" would leave Apply refused.
    expect(() => planApply(ready, memory)).toThrow(/discard it and make a fresh dry run/);
    expect(() => planApply(ready, memory)).not.toThrow(/rename the folder/i);
  });

  it.runIf(caseInsensitive())("refuses to restore files into a folder now spelled with other letter case", async () => {
    write(path.join(memory, "Work", "notes.md"), "a note\n");
    await backup(memory, path.join(root, "backups"), "20261117T010000000Z");
    renameSync(path.join(memory, "Work"), path.join(memory, "work"));
    write(path.join(memory, "work", "notes.md"), "a note, changed\n");
    const before = manifest(memory);
    await expect(restoreBackup(path.join(root, "backups", "20261117T010000000Z.tar.gz"), memory)).rejects.toThrow(FolderCaseError);
    expect(manifest(memory)).toEqual(before);
  });

  it("applies a rename that changes only the letter case without losing the file", () => {
    write(path.join(memory, "notes.md"), "a note\n");
    const proposal = createProposal(memory, proposals(), "20261117T010500000Z");
    renameSync(path.join(proposal.memoryDir, "notes.md"), path.join(proposal.memoryDir, "Notes.md"));
    const ready = finishProposal(proposal, true, null);
    const plan = planApply(ready, memory);
    expect(plan.changes).toEqual({ added: ["Notes.md"], changed: [], deleted: ["notes.md"] });
    applyProposal(ready, memory, plan);
    expect(readdirSync(memory).filter((name) => name.toLowerCase() === "notes.md")).toEqual(["Notes.md"]);
    expect(readFileSync(path.join(memory, "Notes.md"), "utf8")).toBe("a note\n");
  });

  it("keeps a renamed file's permissions, edited or not", () => {
    write(path.join(memory, "notes.md"), "a private note\n");
    chmodSync(path.join(memory, "notes.md"), 0o600);
    const proposal = createProposal(memory, proposals(), "20261117T010500000Z");
    renameSync(path.join(proposal.memoryDir, "notes.md"), path.join(proposal.memoryDir, "Notes.md"));
    const ready = finishProposal(proposal, true, null);
    setEdit(ready, "Notes.md", { kind: "edited", text: "a private note, renamed\n" });
    applyProposal(ready, memory, planApply(ready, memory));
    expect(statSync(path.join(memory, "Notes.md")).mode & 0o777).toBe(0o600);
  });

  it("leaves the memory as it was when a write fails part-way, and applies on a retry", () => {
    write(path.join(memory, "synced", "keep.md"), "kept in sync\n");
    const ready = waiting();
    write(path.join(ready.memoryDir, "synced", "keep.md"), "kept in sync, nightly\n");
    const before = manifest(memory);
    // The folder the last write lands in cannot be written: Apply has deleted stale.md and written
    // ci.md and build.md by then.
    chmodSync(path.join(memory, "synced"), 0o500);
    try {
      expect(() => applyProposal(ready, memory, planApply(ready, memory))).toThrow(/EACCES|permission denied/i);
      expect(manifest(memory)).toEqual(before);
      expect(readdirSync(memory).filter((name) => name.startsWith(STAGE_PREFIX))).toEqual([]);
    } finally {
      chmodSync(path.join(memory, "synced"), 0o700);
    }
    applyProposal(ready, memory, planApply(ready, memory));
    expect(existsSync(path.join(memory, "stale.md"))).toBe(false);
    expect(readFileSync(path.join(memory, "synced", "keep.md"), "utf8")).toBe("kept in sync, nightly\n");
  });

  it("puts a dry run's memory back when it cannot be marked applied, so the same revision applies again", () => {
    const ready = waiting();
    setEdit(ready, "build.md", { kind: "edited", text: "builds with ninja, my way\n" });
    const before = manifest(memory);
    chmodSync(ready.dir, 0o500);
    try {
      expect(() => applyProposal(ready, memory, planApply(ready, memory, 1))).toThrow(/EACCES|permission denied/i);
      expect(manifest(memory)).toEqual(before);
      expect(pendingProposal(proposals())?.stamp).toBe(ready.stamp);
      expect(readEdits(ready).revision).toBe(1);
    } finally {
      chmodSync(ready.dir, 0o700);
    }
    applyProposal(ready, memory, planApply(ready, memory, 1));
    expect(readFileSync(path.join(memory, "build.md"), "utf8")).toBe("builds with ninja, my way\n");
    expect(pendingProposal(proposals())).toBeNull();
  });

  it("restores a private file over a more open one of its name with no more access than the backup's", async () => {
    chmodSync(path.join(memory, "build.md"), 0o600);
    await backup(memory, path.join(root, "backups"), "20261117T010000000Z");
    rmSync(path.join(memory, "build.md"));
    write(path.join(memory, "build.md"), "a placeholder\n");
    chmodSync(path.join(memory, "build.md"), 0o644);
    await restoreBackup(path.join(root, "backups", "20261117T010000000Z.tar.gz"), memory);
    expect(readFileSync(path.join(memory, "build.md"), "utf8")).toBe("builds with make\n");
    expect(statSync(path.join(memory, "build.md")).mode & 0o777).toBe(0o600);
  });

  it("restores a file the owner deleted with the permissions it had", async () => {
    chmodSync(path.join(memory, "build.md"), 0o600);
    await backup(memory, path.join(root, "backups"), "20261117T010000000Z");
    rmSync(path.join(memory, "build.md"));
    await restoreBackup(path.join(root, "backups", "20261117T010000000Z.tar.gz"), memory);
    expect(statSync(path.join(memory, "build.md")).mode & 0o777).toBe(0o600);
  });

  it("starts the dry run from the copy it made, so a note saved while copying is never taken for deleted", () => {
    const proposal = createProposal(memory, proposals(), "20261117T010500000Z", Date.now(), (from, to) => {
      copyRegularFiles(from, to);
      // A session saves a new note after the copy has listed the folder.
      write(path.join(memory, "late.md"), "saved while copying\n");
    });
    const ready = finishProposal(proposal, true, null);
    expect(ready.changes).toEqual({ added: [], changed: [], deleted: [] });
    expect(() => planApply(ready, memory)).not.toThrow();
    applyProposal(ready, memory, planApply(ready, memory));
    expect(readFileSync(path.join(memory, "late.md"), "utf8")).toBe("saved while copying\n");
  });

  it("goes on when the edits of a finished dry run cannot be removed, and says so", () => {
    const first = waiting();
    setEdit(first, "build.md", { kind: "edited", text: "mine\n" });
    discardProposal(first);
    write(path.join(first.dir, "edits.json"), JSON.stringify({ revision: 1, files: {} }));
    chmodSync(first.dir, 0o500);
    try {
      expect(sweepEdits(proposals())).toEqual([expect.stringMatching(/Could not remove your edits to the discarded dry run from 20261117T010500000Z/)]);
      const second = createProposal(memory, proposals(), "20261118T010500000Z");
      write(path.join(second.memoryDir, "build.md"), "builds with bazel\n");
      const ready = finishProposal(second, true, null);
      expect(applyProposal(ready, memory, planApply(ready, memory))).toEqual([]);
      expect(readFileSync(path.join(memory, "build.md"), "utf8")).toBe("builds with bazel\n");
    } finally {
      chmodSync(first.dir, 0o700);
    }
  });

  it("keeps a memory file's permissions, and gives a new one no more than its folder allows", () => {
    const ready = waiting();
    chmodSync(path.join(memory, "build.md"), 0o600);
    chmodSync(memory, 0o700);
    setEdit(ready, "build.md", { kind: "edited", text: "private note\n" });
    applyProposal(ready, memory, planApply(ready, memory));
    expect(statSync(path.join(memory, "build.md")).mode & 0o777).toBe(0o600);
    expect(statSync(path.join(memory, "ci.md")).mode & 0o777).toBe(0o600);
  });

  it("refuses an edit made from an older version of the file's edit", () => {
    const ready = waiting();
    const opened = describeProposal(ready, memory).files.find((file) => file.path === "build.md")?.version;
    expect(opened).toBe("none");
    setEdit(ready, "build.md", { kind: "edited", text: "saved in one window\n" }, opened);
    // A second window opened the file before that save: its save, and its undo, are refused.
    expect(() => setEdit(ready, "build.md", { kind: "edited", text: "an older draft\n" }, opened)).toThrow(ProposalEditConflictError);
    expect(() => setEdit(ready, "build.md", null, opened)).toThrow(ProposalEditConflictError);
    expect(readEdits(ready).files["build.md"]).toEqual({ kind: "edited", text: "saved in one window\n" });
    const now = describeProposal(ready, memory).files.find((file) => file.path === "build.md")?.version;
    expect(setEdit(ready, "build.md", { kind: "edited", text: "the newer draft\n" }, now).files["build.md"]).toEqual({ kind: "edited", text: "the newer draft\n" });
  });

  it("says when the text an edit would start from is cut, as after removing a long added file", () => {
    const ready = waiting();
    write(path.join(ready.memoryDir, "long.md"), "x".repeat(MAX_EDIT_TEXT + 10));
    const long = finishProposal(ready, true, null);
    expect(describeProposal(long, memory).files.find((file) => file.path === "long.md")).toMatchObject({ truncated: true, editTruncated: true });
    setEdit(long, "long.md", { kind: "deleted" });
    // Nothing is shown cut (the file will not exist), but the editor would start from the cut text.
    expect(describeProposal(long, memory).files.find((file) => file.path === "long.md")).toMatchObject({ result: null, truncated: false, editTruncated: true });
  });

  it("removes the owner's texts once the dry run is applied or discarded, and finishes a removal that failed", () => {
    const ready = waiting();
    setEdit(ready, "build.md", { kind: "edited", text: "mine\n" });
    applyProposal(ready, memory, planApply(ready, memory));
    expect(existsSync(path.join(ready.dir, "edits.json"))).toBe(false);

    const second = createProposal(memory, proposals(), "20261118T010500000Z");
    write(path.join(second.memoryDir, "build.md"), "builds with bazel\n");
    const waitingSecond = finishProposal(second, true, null);
    setEdit(waitingSecond, "build.md", { kind: "edited", text: "a draft never applied\n" });
    discardProposal(waitingSecond);
    expect(existsSync(path.join(waitingSecond.dir, "edits.json"))).toBe(false);

    // A removal that did not happen then is finished by the next sweep; a waiting dry run's edits stay.
    write(path.join(waitingSecond.dir, "edits.json"), JSON.stringify({ revision: 1, files: {} }));
    const third = createProposal(memory, proposals(), "20261119T010500000Z");
    write(path.join(third.memoryDir, "build.md"), "builds with cmake\n");
    const waitingThird = finishProposal(third, true, null);
    setEdit(waitingThird, "build.md", { kind: "deleted" });
    sweepEdits(proposals());
    expect(existsSync(path.join(waitingSecond.dir, "edits.json"))).toBe(false);
    expect(existsSync(path.join(waitingThird.dir, "edits.json"))).toBe(true);
  });

  it("records the memory folder it was made from", () => {
    const ready = waiting();
    expect(ready.target).toBe(memory);
    expect(pendingProposal(proposals())?.target).toBe(memory);
  });
});

describe("symlinks and protected folders", () => {
  const proposals = () => path.join(root, "proposals");

  it("never lets a dry run write the real memory through a dangling link", () => {
    symlinkSync(path.join(memory, "not-created.md"), path.join(memory, "dangling.md"));
    const proposal = createProposal(memory, proposals(), "20261117T010500000Z");
    // The copy holds regular files only: the link is not copied, so nothing in it leads back.
    expect(existsSync(path.join(proposal.memoryDir, "dangling.md"))).toBe(false);
    expect(() => lstatSync(path.join(proposal.memoryDir, "dangling.md"))).toThrow();
    // And the guard refuses a dangling link wherever it is, instead of following it.
    const copyLink = path.join(proposal.memoryDir, "link.md");
    symlinkSync(path.join(memory, "also-not-created.md"), copyLink);
    expect(decide({ tool_name: "Write", tool_input: { file_path: copyLink }, cwd: "/" }, { memoryDir: realpathSync(proposal.memoryDir) }).decision).toBe("deny");
    expect(existsSync(path.join(memory, "not-created.md"))).toBe(false);
    expect(existsSync(path.join(memory, "also-not-created.md"))).toBe(false);
  });

  it("refuses to apply through a folder that became a link out of the memory", () => {
    const proposal = createProposal(memory, proposals(), "20261117T010500000Z");
    write(path.join(proposal.memoryDir, "topic", "new.md"), "new\n");
    const ready = finishProposal(proposal, true, null);
    const outside = path.join(root, "outside");
    mkdirSync(outside);
    symlinkSync(outside, path.join(memory, "topic"));
    const plan = planApply(ready, memory);
    expect(() => applyProposal(ready, memory, plan)).toThrow(UnsafePathError);
    expect(existsSync(path.join(outside, "new.md"))).toBe(false);
  });

  it("refuses to restore through a link out of the memory", async () => {
    const backups = path.join(root, "backups");
    write(path.join(memory, "topic", "kept.md"), "kept\n");
    const archive = await backup(memory, backups, stampOf(Date.now()));
    rmSync(path.join(memory, "topic"), { recursive: true });
    const outside = path.join(root, "outside");
    mkdirSync(outside);
    write(path.join(outside, "kept.md"), "someone else's file\n");
    symlinkSync(outside, path.join(memory, "topic"));
    await expect(restoreBackup(archive, memory)).rejects.toThrow(UnsafePathError);
    expect(readFileSync(path.join(outside, "kept.md"), "utf8")).toBe("someone else's file\n");
  });

  it("treats protected folders without regard to case, in the guard and in the file walk alike", () => {
    write(path.join(memory, "agents", "a.md"), "protected\n");
    write(path.join(memory, "Topic", "AGENTS", "b.md"), "protected too\n");
    for (const spelling of ["AGENTS", "Agents", "agents"]) {
      expect(decide({ tool_name: "Write", tool_input: { file_path: path.join(memory, spelling, "a.md") }, cwd: "/" }, { memoryDir: memory }).decision).toBe("deny");
    }
    expect(markdownFiles(memory)).toEqual(["MEMORY.md", "build.md"]);
    expect(() => containedPath(memory, "AGENTS/a.md")).toThrow(UnsafePathError);
    expect(() => containedPath(memory, ".GIT/x.md")).toThrow(UnsafePathError);
  });
});

describe("transcript folders", () => {
  it("reads the thread id and repository from a bb worktree folder", () => {
    expect(parseWorktreeFolder("-Users-me--bb-plugins-environment-git-worktree-host-data-worktrees-thr-298qbrpuqf-1-bb-plugins")).toEqual({
      name: "-Users-me--bb-plugins-environment-git-worktree-host-data-worktrees-thr-298qbrpuqf-1-bb-plugins",
      threadId: "thr_298qbrpuqf",
      repoSlug: "bb-plugins",
    });
    expect(parseWorktreeFolder("-data-bb-plugins-environment-git-worktree-host-data-worktrees-thr-abc-12-my-app")?.repoSlug).toBe("my-app");
    expect(parseWorktreeFolder("-Users-me-repositories-bb-plugins")).toBeNull();
  });

  it("finds a checkout's own folder and its Claude Code worktrees", () => {
    const slugs = checkoutSlugs("/Users/me/repos/app", "/Volumes/data/repos/app");
    expect(slugs).toEqual(["-Users-me-repos-app", "-Volumes-data-repos-app"]);
    const folders = ["-Users-me-repos-app", "-Users-me-repos-app--claude-worktrees-fix", "-Users-me-repos-app2", "-Volumes-data-repos-app", "-Users-me-repos-application"];
    expect(checkoutFolders(folders, slugs)).toEqual(["-Users-me-repos-app", "-Users-me-repos-app--claude-worktrees-fix", "-Volumes-data-repos-app"]);
  });

  it("lists top-level sessions only, and reads a session's title without its contents", async () => {
    const projects = path.join(root, "projects");
    const folder = "-x-app";
    const lines = [
      JSON.stringify({ type: "user", message: { content: "a long prompt" } }),
      JSON.stringify({ type: "ai-title", aiTitle: "Fix the build" }),
      JSON.stringify({ type: "custom-title", sessionId: "s1", customTitle: "Build fix, by hand" }),
      '{"type":"ai-title","aiTitle":"cut sho',
    ];
    write(path.join(projects, folder, "s1.jsonl"), `${lines.join("\n")}\n`);
    write(path.join(projects, folder, "s2.jsonl"), `${JSON.stringify({ type: "ai-title", aiTitle: "Only AI" })}\n`);
    write(path.join(projects, folder, "s1", "subagents", "agent.jsonl"), "{}\n");
    const sessions = listSessions(projects, folder);
    expect(sessions.map((session) => session.sessionId).sort()).toEqual(["s1", "s2"]);
    expect(sessions[0].size).toBe(statSync(sessions[0].path).size);
    expect(await sessionTitle(path.join(projects, folder, "s1.jsonl"))).toBe("Build fix, by hand");
    expect(await sessionTitle(path.join(projects, folder, "s2.jsonl"))).toBe("Only AI");
    expect(listSessions(projects, "missing")).toEqual([]);
  });

  it("finds a title at either end of a large transcript without reading the middle", async () => {
    const file = path.join(root, "big.jsonl");
    const filler = `${JSON.stringify({ type: "assistant", text: "x".repeat(1000) })}\n`;
    const middle = filler.repeat(Math.ceil((3 * TITLE_WINDOW_BYTES) / filler.length));
    const early = `${JSON.stringify({ type: "ai-title", aiTitle: "Early title" })}\n`;
    const hidden = `${JSON.stringify({ type: "custom-title", customTitle: "In the middle" })}\n`;
    const late = `${JSON.stringify({ type: "ai-title", aiTitle: "Late title" })}\n`;
    write(file, early + middle + hidden + middle + late);
    expect(await sessionTitle(file)).toBe("Late title");
  });
});

describe("names the memory's disk takes for one file", () => {
  it.runIf(caseInsensitive())("are refused before memory changes, even when lowercasing tells them apart", () => {
    write(path.join(memory, "stale.md"), "old note\n");
    const before = manifest(memory);
    const writes = [
      { file: "strasse.md", content: "the owner's edit\n" },
      { file: "straße.md", content: "the dream's other note\n" },
      { file: "build.md", content: "builds with ninja\n" },
    ];
    expect(() => changeMemory(memory, writes, ["stale.md"])).toThrow(NameCollisionError);
    expect(() => changeMemory(memory, writes, ["stale.md"])).toThrow(/strasse\.md, straße\.md/);
    expect(manifest(memory)).toEqual(before);
    expect(readdirSync(memory).filter((name) => name.startsWith(STAGE_PREFIX))).toEqual([]);
  });

  it.runIf(caseInsensitive())("in a backup refuse the restore before memory changes", { timeout: 60_000 }, async () => {
    write(path.join(memory, "Notes.md"), "mine\n");
    const before = manifest(memory);
    // A backup taken on a disk that tells Notes.md and notes.md apart (bsdtar's -s names the entries).
    const source = path.join(root, "source");
    write(path.join(source, "Notes.md"), "one\n");
    write(path.join(source, "other", "notes.md"), "two\n");
    write(path.join(source, "build.md"), "builds with make\n");
    const archive = path.join(root, "two-notes.tar.gz");
    execFileSync("tar", ["-czf", archive, "-C", source, "-s", ",^other/,,", "Notes.md", "other/notes.md", "build.md"]);
    expect(execFileSync("tar", ["-tzf", archive], { encoding: "utf8" }).split("\n").filter(Boolean).sort()).toEqual(["Notes.md", "build.md", "notes.md"]);

    await expect(restoreBackup(archive, memory)).rejects.toThrow(/holds 3 files, but only 2 could be unpacked/);
    expect(manifest(memory)).toEqual(before);
    expect(readdirSync(memory).filter((name) => name.startsWith(STAGE_PREFIX))).toEqual([]);
  });
});
