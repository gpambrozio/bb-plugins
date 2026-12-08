import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { experimental_createHostEntryHarness } from "@get-bb/plugin-sdk/testing/host";
import { afterEach, describe, expect, it } from "vitest";

import entry from "../host";
import { parseRange } from "../shared/git-spec";
import { createRunGit, diff, fetchPull, indexState, newFilePatch, parseNameStatus, parseNumstat, rangeCommits, splitPatch, unquote, type RunGit } from "./git";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function git(root: string, ...args: string[]): string {
  return execFileSync("git", ["-C", root, ...args], { encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@e", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@e" } }).trim();
}

/** A repository with `a.txt` committed on main. */
function repo(): string {
  const root = mkdtempSync(join(tmpdir(), "diff-review-host-"));
  roots.push(root);
  git(root, "init", "-q", "-b", "main");
  writeFileSync(join(root, "a.txt"), "one\ntwo\n");
  git(root, "add", ".");
  git(root, "commit", "-q", "-m", "first");
  return root;
}

const run = createRunGit();

describe("the host's git diffs", () => {
  it("tells staged from unstaged changes, with untracked files on the unstaged side", async () => {
    const root = repo();
    writeFileSync(join(root, "a.txt"), "one\nTWO\n");
    git(root, "add", "a.txt");
    writeFileSync(join(root, "a.txt"), "one\nTWO\nthree\n");
    writeFileSync(join(root, "new.txt"), "fresh\n");

    const staged = await diff(run, root, { kind: "staged" }, false);
    expect(staged.files.map((file) => [file.path, file.changeKind, file.additions, file.deletions, file.untracked])).toEqual([["a.txt", "modified", 1, 1, false]]);
    expect(staged.files[0]!.patch).toContain("+TWO");
    expect(staged.files[0]!.patch).not.toContain("three");

    const unstaged = await diff(run, root, { kind: "unstaged" }, false);
    expect(unstaged.files.map((file) => [file.path, file.changeKind, file.additions, file.untracked])).toEqual([
      ["a.txt", "modified", 1, false],
      ["new.txt", "added", 1, true],
    ]);
    expect(unstaged.files[0]!.patch).toContain("+three");
    expect(unstaged.files[1]!.patch).toBe(newFilePatch("new.txt", "fresh\n"));
  });

  it("lists untracked files from the repository's top level when the workspace is a subfolder of it", async () => {
    const root = repo();
    mkdirSync(join(root, "app"));
    writeFileSync(join(root, "app", "new.txt"), "inside\n");
    writeFileSync(join(root, "top.txt"), "outside\n");
    writeFileSync(join(root, "a.txt"), "one\nTWO\n");

    const unstaged = await diff(run, join(root, "app"), { kind: "unstaged" }, false);
    // Tracked and untracked alike, as `git diff` from the subfolder writes the tracked ones.
    expect(unstaged.files.map((file) => [file.path, file.untracked])).toEqual([
      ["a.txt", false],
      ["app/new.txt", true],
      ["top.txt", true],
    ]);
    expect(unstaged.files[1]!.patch).toBe(newFilePatch("app/new.txt", "inside\n"));
    expect(unstaged.files[2]!.patch).toBe(newFilePatch("top.txt", "outside\n"));
  });

  it("diffs a range from the merge base, and a merged branch from where it forked", async () => {
    const root = repo();
    git(root, "checkout", "-q", "-b", "feature");
    writeFileSync(join(root, "b.txt"), "bee\n");
    git(root, "add", ".");
    git(root, "commit", "-q", "-m", "feature");
    git(root, "checkout", "-q", "main");
    writeFileSync(join(root, "a.txt"), "one\ntwo\nmain\n");
    git(root, "commit", "-q", "-am", "main moves on");

    const range = await diff(run, root, { kind: "range", from: "main", to: "feature", symmetric: true }, false);
    expect(range.files.map((file) => file.path)).toEqual(["b.txt"]);
    expect(range.headSha).toBe(git(root, "rev-parse", "feature"));

    git(root, "merge", "-q", "--no-ff", "-m", "merge", "feature");
    // Merged: `main...feature` still shows what the branch changed.
    const merged = await diff(run, root, { kind: "range", from: "main", to: "feature", symmetric: true }, false);
    expect(merged.files.map((file) => file.path)).toEqual(["b.txt"]);
    // `..` takes the merge base as it is: nothing left.
    expect((await diff(run, root, { kind: "range", from: "main", to: "feature", symmetric: false }, false)).files).toEqual([]);
  });

  it("names the commits a range's diff compares, for AI runs: where it forked, not what `git diff a...b` takes", async () => {
    const root = repo();
    const fork = git(root, "rev-parse", "HEAD");
    git(root, "checkout", "-q", "-b", "feature");
    writeFileSync(join(root, "b.txt"), "bee\n");
    git(root, "add", ".");
    git(root, "commit", "-q", "-m", "feature");
    git(root, "checkout", "-q", "main");
    writeFileSync(join(root, "a.txt"), "one\ntwo\nmain\n");
    git(root, "commit", "-q", "-am", "main moves on");
    git(root, "merge", "-q", "--no-ff", "-m", "merge", "feature");
    const spec = { kind: "range" as const, from: "main", to: "feature", symmetric: true };
    const merged = await diff(run, root, spec, false);
    expect(await rangeCommits(run, root, spec)).toEqual({ baseSha: merged.baseSha, headSha: merged.headSha });
    expect(merged.baseSha).toBe(fork);
    // What the prompt used to say shows nothing once the branch is merged.
    expect(git(root, "diff", "main...feature")).toBe("");
    expect(git(root, "diff", merged.baseSha!, merged.headSha!)).toContain("+bee");
  });

  it("keeps the patch of a file whose name has a space or is not ASCII, and shows an untracked symlink as a link", async () => {
    const root = repo();
    writeFileSync(join(root, "a b.txt"), "x\n");
    writeFileSync(join(root, "é.txt"), "y\n");
    git(root, "add", ".");
    const staged = await diff(run, root, { kind: "staged" }, false);
    expect(staged.files.map((file) => [file.path, file.patch !== null])).toEqual([
      ["a b.txt", true],
      ["é.txt", true],
    ]);
    symlinkSync("/etc/hosts", join(root, "link"));
    const link = (await diff(run, root, { kind: "unstaged" }, false)).files.find((file) => file.path === "link")!;
    expect(link.patch).toContain("new file mode 120000");
    expect(link.patch).toContain("+/etc/hosts");
  });

  it("fingerprints what is staged: it moves on `git add`, not on an unstaged edit", async () => {
    const root = repo();
    const before = await indexState(run, root);
    writeFileSync(join(root, "a.txt"), "one\nTWO\n");
    expect(await indexState(run, root)).toBe(before);
    git(root, "add", "a.txt");
    const staged = await indexState(run, root);
    expect(staged).not.toBe(before);
    // Same line counts, other content, staged again.
    writeFileSync(join(root, "a.txt"), "one\nTOO\n");
    git(root, "add", "a.txt");
    expect(await indexState(run, root)).not.toBe(staged);
  });

  it("leaves out a file whose only changes are whitespace when whitespace is hidden", async () => {
    const root = repo();
    writeFileSync(join(root, "b.txt"), "bee\n");
    git(root, "add", "b.txt");
    git(root, "commit", "-q", "-m", "second");
    writeFileSync(join(root, "a.txt"), "one \ntwo\n");
    writeFileSync(join(root, "b.txt"), "BEE\n");
    const shown = await diff(run, root, { kind: "unstaged" }, false);
    expect(shown.files.map((file) => file.path)).toEqual(["a.txt", "b.txt"]);
    const hidden = await diff(run, root, { kind: "unstaged" }, true);
    expect(hidden.files.map((file) => [file.path, file.patch !== null])).toEqual([["b.txt", true]]);
  });

  it("fetches a pull request into the plugin's own refs, leaving branches and the checkout alone", async () => {
    const upstream = repo();
    git(upstream, "checkout", "-q", "-b", "pr");
    writeFileSync(join(upstream, "c.txt"), "see\n");
    git(upstream, "add", ".");
    git(upstream, "commit", "-q", "-m", "pr");
    git(upstream, "update-ref", "refs/pull/3/head", "pr");
    git(upstream, "checkout", "-q", "main");
    const local = repo();
    writeFileSync(join(local, "a.txt"), "local edit\n");
    const before = git(local, "status", "--porcelain");
    const fetched = await fetchPull(run, local, { url: upstream, owner: "o", repo: "r", number: 3, baseRef: "main" });
    expect(fetched).toEqual({ headSha: git(upstream, "rev-parse", "pr"), baseSha: git(upstream, "rev-parse", "main") });
    expect(git(local, "rev-parse", "refs/diff-review/pull/o/r/3/head")).toBe(fetched.headSha);
    expect(git(local, "branch", "--format=%(refname:short)")).toBe("main");
    expect(git(local, "status", "--porcelain")).toBe(before);
    const pulled = await diff(run, local, { kind: "range", from: fetched.baseSha, to: fetched.headSha, symmetric: true }, false);
    expect(pulled.files.map((file) => file.path)).toEqual(["c.txt"]);
  });

  it("keeps two repositories' pull request #7 apart when they are fetched at once, from worktrees too", async () => {
    // Two upstreams, each with its own #7.
    const upstream = (name: string) => {
      const root = repo();
      git(root, "checkout", "-q", "-b", "pr");
      writeFileSync(join(root, `${name}.txt`), `${name}\n`);
      git(root, "add", ".");
      git(root, "commit", "-q", "-m", name);
      git(root, "update-ref", "refs/pull/7/head", "pr");
      return root;
    };
    const a = upstream("a");
    const b = upstream("b");
    const local = repo();
    const worktree = join(local, "..", `${local.split("/").at(-1)}-wt`);
    roots.push(worktree);
    git(local, "worktree", "add", "-q", worktree);
    // B's fetch is let through while A's has fetched but not yet read its refs.
    let releaseA!: () => void;
    const held = new Promise<void>((resolve) => (releaseA = resolve));
    let fetchedA = false;
    const interleaving: RunGit = async (where, args, options) => {
      const result = await run(where, args, options);
      if (args[0] === "fetch" && args.includes(a) && !fetchedA) {
        fetchedA = true;
        await held;
      }
      return result;
    };
    const first = fetchPull(interleaving, local, { url: a, owner: "ownerA", repo: "repo", number: 7, baseRef: "main" });
    await new Promise((resolve) => setTimeout(resolve, 200));
    const second = fetchPull(interleaving, worktree, { url: b, owner: "ownerB", repo: "repo", number: 7, baseRef: "main" });
    await new Promise((resolve) => setTimeout(resolve, 200));
    releaseA();
    const [gotA, gotB] = await Promise.all([first, second]);
    expect(gotA.headSha).toBe(git(a, "rev-parse", "pr"));
    expect(gotB.headSha).toBe(git(b, "rev-parse", "pr"));
  });

  it("refuses unknown revisions", async () => {
    const root = repo();
    await expect(diff(run, root, { kind: "range", from: "nope", to: "HEAD", symmetric: false }, false)).rejects.toThrow("Unknown revision 'nope'");
  });

  it("runs through the host entry with the daemon's validation, which refuses option-like revisions", async () => {
    const root = repo();
    writeFileSync(join(root, "a.txt"), "one\n");
    git(root, "add", ".");
    const harness = experimental_createHostEntryHarness(entry);
    const result = await harness.experimental_call("diff", { root, spec: { kind: "staged" }, ignoreWhitespace: false });
    expect(result.files.map((file) => [file.path, file.deletions])).toEqual([["a.txt", 1]]);
    await expect(harness.experimental_call("diff", { root, spec: { kind: "range", from: "--output=/tmp/x", to: "HEAD", symmetric: false }, ignoreWhitespace: false })).rejects.toThrow();
    const head = git(root, "rev-parse", "HEAD");
    expect(await harness.experimental_call("rangeCommits", { root, spec: { kind: "range", from: "HEAD", to: "HEAD", symmetric: false } })).toEqual({ baseSha: head, headSha: head });
    await expect(harness.experimental_call("rangeCommits", { root, spec: { kind: "range", from: "--output=/tmp/x", to: "HEAD", symmetric: false } })).rejects.toThrow();
    await harness.experimental_dispose();
  });
});

describe("reading git's output", () => {
  it("reads name-status and numstat with renames, and splits a patch by file", () => {
    expect(parseNameStatus("M\0a.txt\0R100\0old.txt\0new.txt\0")).toEqual([
      { kind: "modified", previousPath: null, path: "a.txt" },
      { kind: "renamed", previousPath: "old.txt", path: "new.txt" },
    ]);
    expect(parseNumstat("1\t2\ta.txt\0-\t-\tbin.png\0" + "0\t0\t\0old.txt\0new.txt\0")).toEqual(
      new Map([
        ["a.txt", { additions: 1, deletions: 2, binary: false }],
        ["bin.png", { additions: 0, deletions: 0, binary: true }],
        ["new.txt", { additions: 0, deletions: 0, binary: false }],
      ]),
    );
    const patch = "diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-a\n+b\ndiff --git a/gone.txt b/gone.txt\ndeleted file mode 100644\n--- a/gone.txt\n+++ /dev/null\n@@ -1 +0,0 @@\n-x\n";
    expect([...splitPatch(patch).keys()]).toEqual(["a.txt", "gone.txt"]);
  });

  it("unquotes git's C-quoted paths, octal bytes included", () => {
    expect(unquote('"b/\\303\\251.txt"')).toBe("b/é.txt");
    expect(unquote('"a\\tb\\"c"')).toBe('a\tb"c');
    expect(unquote("plain")).toBe("plain");
  });

  it("reads a range the way git does", () => {
    expect(parseRange("main...feature")).toEqual({ kind: "range", from: "main", to: "feature", symmetric: true });
    expect(parseRange("v1..")).toEqual({ kind: "range", from: "v1", to: "HEAD", symmetric: false });
    expect(parseRange("main")).toBeNull();
    expect(parseRange("-x..y")).toBeNull();
  });
});
