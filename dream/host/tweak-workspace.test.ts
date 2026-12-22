/** The tweak thread's folder: never through a link, never anything Dream did not make. Made-up files only. */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { readDraft, retireTweaks, writeTweakWorkspace } from "./tweak-workspace";

const STAMP = "20261117T010500000Z";
let base: string;
let root: string;
let memory: string;
let workspace: string;

beforeEach(() => {
  base = realpathSync(mkdtempSync(path.join(tmpdir(), "dream-tweak-")));
  root = path.join(base, "cache", "bb-dream");
  memory = path.join(base, "memory");
  workspace = path.join(root, "tweaks", "proj_app", STAMP);
  mkdirSync(path.join(memory, "drafts"), { recursive: true });
  writeFileSync(path.join(memory, "drafts", "unrelated.md"), "keep me\n");
});

afterEach(() => rmSync(base, { recursive: true, force: true }));

const prepare = () => writeTweakWorkspace({ root, project: "proj_app", stamp: STAMP, memoryDir: memory, readable: [memory], guardPath: "/guard.mjs", nodePath: "/node", electron: false });
const untouched = () => {
  expect(readFileSync(path.join(memory, "drafts", "unrelated.md"), "utf8")).toBe("keep me\n");
  expect(readdirSync(memory)).toEqual(["drafts"]);
};

/** Puts a link to the memory where `target` is, or would be. */
function link(target: string): void {
  mkdirSync(path.dirname(target), { recursive: true });
  if (existsSync(target)) renameSync(target, path.join(base, "moved"));
  symlinkSync(memory, target);
}

describe("a tweak thread's folder", () => {
  it.each(["tweaks", "tweaks/proj_app", `tweaks/proj_app/${STAMP}`])("is not made through a link at %s", (level) => {
    link(path.join(root, level));
    expect(prepare).toThrow(/not a plain folder/);
    untouched();
  });

  it.each([".claude", "drafts"])("is not used once its %s is a link", (name) => {
    prepare();
    link(path.join(workspace, name));
    expect(prepare).toThrow(/not a plain folder/);
    expect(existsSync(path.join(memory, "settings.json"))).toBe(false);
    untouched();
  });

  it("is refused in the memory folder itself, and where files Dream did not make are", () => {
    root = memory;
    expect(prepare).toThrow(/in the project's memory folder/);
    // Not even an empty folder is made there.
    untouched();
    root = path.join(base, "cache", "bb-dream");
    mkdirSync(workspace, { recursive: true });
    writeFileSync(path.join(workspace, "mine.txt"), "mine\n");
    expect(prepare).toThrow(/files Dream did not make/);
    expect(readdirSync(workspace)).toEqual(["mine.txt"]);
  });

  it("does not write through a file left under its settings' name", () => {
    prepare();
    const settings = path.join(workspace, ".claude", "settings.json");
    const sentinel = path.join(memory, "drafts", "unrelated.md");
    rmSync(settings);
    symlinkSync(sentinel, settings);
    prepare();
    untouched();
    expect(JSON.parse(readFileSync(settings, "utf8"))).toMatchObject({ autoMemoryEnabled: false });
  });
});

describe("cleaning up drafts", () => {
  it("removes every dry run's drafts and keeps the rest, following no link in them", () => {
    prepare();
    writeFileSync(path.join(workspace, "drafts", "build.md"), "a draft\n");
    symlinkSync(path.join(memory, "drafts"), path.join(workspace, "drafts", "link"));
    expect(retireTweaks(root, "proj_app", [STAMP])).toEqual([]);
    expect(readdirSync(workspace).sort()).toEqual([".claude", "policy.json"]);
    untouched();
    expect(retireTweaks(root, "proj_never_opened", [STAMP])).toEqual([]);
  });

  it.each(["tweaks", "tweaks/proj_app", `tweaks/proj_app/${STAMP}`, `tweaks/proj_app/${STAMP}/drafts`])("leaves everything alone, and says so, once %s leads elsewhere", (level) => {
    prepare();
    // What the clean-up would find there if it followed the link.
    const copy = path.join(memory, "..", "memory");
    link(path.join(root, level));
    expect(retireTweaks(root, "proj_app", [STAMP]).join(" ")).toMatch(/Could not remove .*not a plain folder/);
    expect(readFileSync(path.join(copy, "drafts", "unrelated.md"), "utf8")).toBe("keep me\n");
  });

  it.each([
    ["no policy", null],
    ["an empty one", {}],
    ["another dry run's", { stamp: "20261118T010500000Z" }],
    ["another project's", { project: "proj_web" }],
    ["one copied from another folder", { workspace: "/elsewhere" }],
  ])("leaves a folder with %s, says so, and does not adopt it", (_what, change) => {
    mkdirSync(path.join(workspace, "drafts"), { recursive: true });
    writeFileSync(path.join(workspace, "drafts", "mine.md"), "mine\n");
    if (change !== null) writeFileSync(path.join(workspace, "policy.json"), JSON.stringify(Object.keys(change).length === 0 ? {} : { project: "proj_app", stamp: STAMP, workspace, draftsDir: null, ...change }));
    expect(retireTweaks(root, "proj_app", [STAMP])).toEqual([expect.stringContaining("not as Dream made it")]);
    expect(prepare).toThrow(/files Dream did not make/);
    expect(existsSync(path.join(workspace, "drafts", "mine.md"))).toBe(true);
  });

  it("looks only at dry runs known to be done, and withdraws the leave to write before removing drafts", () => {
    const { draftsDir } = prepare();
    writeFileSync(path.join(draftsDir, "build.md"), "a draft\n");
    expect(retireTweaks(root, "proj_app", ["20261118T010500000Z"])).toEqual([]);
    expect(existsSync(path.join(draftsDir, "build.md"))).toBe(true);
    retireTweaks(root, "proj_app", [STAMP]);
    expect(JSON.parse(readFileSync(path.join(workspace, "policy.json"), "utf8"))).toMatchObject({ draftsDir: null });
    // What a write already on its way left is removed the next time.
    mkdirSync(draftsDir);
    writeFileSync(path.join(draftsDir, "late.md"), "late\n");
    expect(retireTweaks(root, "proj_app", [STAMP])).toEqual([]);
    expect(existsSync(draftsDir)).toBe(false);
  });

  it("refuses a draft once its folder leads elsewhere", () => {
    const { draftsDir } = prepare();
    writeFileSync(path.join(draftsDir, "a.md"), "a\n");
    expect(readDraft(root, "proj_app", STAMP, path.join(draftsDir, "a.md"))).toBe("a\n");
    link(draftsDir);
    expect(() => readDraft(root, "proj_app", STAMP, path.join(draftsDir, "unrelated.md"))).toThrow(/not a plain folder/);
  });
});
