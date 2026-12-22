/**
 * The working directory of a thread the owner opens to tweak a waiting dry run (server/tweak.ts):
 * `<cache root>/tweaks/<project id>/<stamp>/`, one per dry run, so a thread of an earlier dry run never
 * shares its drafts with a later one. It is a folder of its own rather than the project's checkout, for
 * what Claude Code ties to a session's folder:
 *
 * - its transcripts land in this folder's own `~/.claude/projects/<slug>`, which belongs to no project,
 *   so the thread's sessions never count toward the project's next dream, whatever becomes of the
 *   thread (a cleared context, a deletion), as a dream's own do not;
 * - `autoMemoryEnabled: false` keeps the session from loading or saving auto memory: one in the checkout
 *   would write the very memory folder the dry run is measured against;
 * - its PreToolUse hook (guard/guard.mjs, `--tweak`) allows reading what the dry run and its warnings are
 *   about, writing in `drafts/` and the `bb dream` proposal commands, and asks the owner about anything
 *   else, whatever their own settings allow.
 *
 * Every folder below the cache root is checked on each use, never followed: a link there could lead a
 * write, or the clean-up, into the memory itself.
 */
import { randomBytes } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync, type Stats } from "node:fs";
import path from "node:path";

import { MAX_EDIT_TEXT } from "../shared/types";
import { stampTime } from "./snapshot";
import { guardCommand, ruleSpelling, type WorkspaceOptions } from "./workspace";

/** Where the agent writes the texts it hands to `bb dream edit-file`; removed once the dry run is applied or discarded. */
const DRAFTS = "drafts";
/** The hook's policy. Written first, so its presence says that Dream made the folder. */
const POLICY = "policy.json";

function entry(target: string): Stats | null {
  try {
    return lstatSync(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/**
 * The folder `parts` below `root`, every step a real folder of this user's: a link, a file or someone
 * else's folder is refused. A missing step is made when `create` says so; null otherwise.
 */
function ownFolder(root: string, parts: readonly string[], create: boolean): string | null {
  if (create) mkdirSync(root, { recursive: true });
  else if (entry(root) === null) return null;
  let current = realpathSync(root);
  for (const part of parts) {
    current = path.join(current, part);
    let stats = entry(current);
    if (stats === null) {
      if (!create) return null;
      mkdirSync(current, { mode: 0o700 });
      stats = lstatSync(current);
    }
    if (!stats.isDirectory()) throw new Error(`${current} is not a plain folder, so Dream does not use it`);
    if (process.getuid !== undefined && stats.uid !== process.getuid()) throw new Error(`${current} belongs to another user, so Dream does not use it`);
  }
  return current;
}

/** Writes `file` through a new file of its own, so nothing already there under another name is followed. */
function writePrivate(file: string, value: unknown): void {
  const temporary = `${file}.tmp-${randomBytes(6).toString("hex")}`;
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { flag: "wx", mode: 0o600 });
  renameSync(temporary, file);
}

function overlaps(one: string, other: string): boolean {
  const inside = (parent: string, child: string) => {
    const relative = path.relative(parent, child);
    return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
  };
  return inside(one, other) || inside(other, one);
}

export interface TweakWorkspaceOptions extends Pick<WorkspaceOptions, "guardPath" | "nodePath" | "electron"> {
  /** The cache folder that holds `tweaks/`. */
  root: string;
  /** The project's folder name in it. */
  project: string;
  stamp: string;
  /** The memory the dry run was made from; the workspace may have nothing to do with it. */
  memoryDir: string;
  /** What the agent may read without asking, as real paths. */
  readable: readonly string[];
}

/** Makes the folder ready, keeping what is in it: the thread may be reopened. Throws rather than follow a link. */
export function writeTweakWorkspace(options: TweakWorkspaceOptions): { workspace: string; draftsDir: string } {
  const workspace = ownFolder(options.root, ["tweaks", options.project, options.stamp], true) as string;
  if (overlaps(workspace, options.memoryDir)) throw new Error(`${workspace} is in the project's memory folder, so Dream does not use it`);
  const policy = path.join(workspace, POLICY);
  if (entry(policy)?.isFile() !== true && readdirSync(workspace).length > 0) throw new Error(`${workspace} holds files Dream did not make, so it does not use it`);
  const draftsDir = path.join(workspace, DRAFTS);
  const readable = [workspace, ...options.readable];
  writePrivate(policy, { stamp: options.stamp, readable, draftsDir });
  ownFolder(workspace, [DRAFTS], true);
  const settings = path.join(ownFolder(workspace, [".claude"], true) as string, "settings.json");
  writePrivate(settings, {
    autoMemoryEnabled: false,
    disableAllHooks: false,
    permissions: { allow: options.readable.map((folder) => `Read(${ruleSpelling(folder)}/**)`) },
    hooks: { PreToolUse: [{ matcher: "*", hooks: [{ type: "command", command: guardCommand(options, policy, "--tweak"), timeout: 30, onFailure: "block" }] }] },
  });
  return { workspace, draftsDir };
}

/**
 * The text of a draft of the dry run `stamp`, a UTF-8 file in its own drafts folder. Refuses a path
 * outside it, and a link at any step, so nothing else can become the text of a memory file.
 */
export function readDraft(root: string, project: string, stamp: string, file: string): string {
  const drafts = ownFolder(root, ["tweaks", project, stamp, DRAFTS], false);
  const relative = drafts === null ? "" : path.relative(drafts, path.resolve(drafts, file));
  if (drafts === null || relative === "" || relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error(`${file} is not in this dry run's drafts folder${drafts === null ? "" : ` ${drafts}`}`);
  }
  const parts = relative.split(path.sep);
  const folder = ownFolder(drafts, parts.slice(0, -1), false);
  if (folder === null) throw new Error(`There is no draft ${file}`);
  const target = path.join(folder, parts[parts.length - 1]);
  const stats = entry(target);
  if (stats === null) throw new Error(`There is no draft ${file}`);
  if (!stats.isFile() || stats.nlink > 1) throw new Error(`${file} is not a plain file`);
  const handle = openSync(target, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    // UTF-8 takes at most three bytes for each of the characters the limit counts.
    if (!fstatSync(handle).isFile() || fstatSync(handle).size > 3 * MAX_EDIT_TEXT) throw new Error(`An edited memory file may hold at most ${MAX_EDIT_TEXT} characters`);
    try {
      return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(readFileSync(handle));
    } catch {
      throw new Error(`${file} is not UTF-8 text`);
    }
  } finally {
    closeSync(handle);
  }
}

/**
 * Removes the drafts of the project's dry runs, which hold memory text; answers why some are left, for
 * the log, and never throws. A folder that is not as Dream made it is left alone.
 */
export function clearDrafts(root: string, project: string): string[] {
  const problems: string[] = [];
  const attempt = (work: () => void) => {
    try {
      work();
    } catch (error) {
      problems.push(`Could not remove a dry run's drafts (${error instanceof Error ? error.message : String(error)}).`);
    }
  };
  attempt(() => {
    const parent = ownFolder(root, ["tweaks", project], false);
    if (parent === null) return;
    for (const stamp of readdirSync(parent).filter((name) => stampTime(name) !== null)) {
      attempt(() => {
        const workspace = ownFolder(parent, [stamp], false);
        if (workspace === null || entry(path.join(workspace, POLICY))?.isFile() !== true) return;
        const drafts = ownFolder(workspace, [DRAFTS], false);
        // Removes a link inside it as a link, never what it leads to.
        if (drafts !== null) rmSync(drafts, { recursive: true, force: true });
      });
    }
  });
  return problems;
}
