/**
 * What a memory folder holds, as a manifest of its `.md` files, and the backups taken before every
 * change: `<backups>/<stamp>.tar.gz`, made with the system `tar` (bsdtar on macOS, GNU tar on Linux,
 * both read `-czf`, `-xzf` and `--exclude`).
 *
 * A dream changes only `.md` files outside `.git/` and `agents/` (at any depth, without case), and
 * the walk follows no symlink, so a manifest lists regular files reached through real folders only.
 * That is what a manifest lists and
 * what a restore puts back: it removes the `.md` files the backup does not have and writes the ones
 * it does. Anything else in the folder (a `.git/`, notes in other formats) is never touched. Every
 * restore takes a backup of what it replaces first, so it can be undone the same way.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";

/** As the guard: `.git` and `agents` at any depth, without case (macOS volumes ignore it). */
export function isProtectedName(name: string): boolean {
  return [".git", "agents"].includes(name.normalize("NFC").toLowerCase());
}
const TAR_TIMEOUT_MS = 120_000;

/** `relative path` → sha256 of each `.md` file a dream may change. */
export type Manifest = Record<string, string>;

export interface Changes {
  added: string[];
  changed: string[];
  deleted: string[];
}

export function markdownFiles(dir: string): string[] {
  const files: string[] = [];
  const walk = (folder: string, prefix: string) => {
    let entries;
    try {
      entries = readdirSync(folder, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const relative = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
      if (entry.isDirectory()) {
        if (!isProtectedName(entry.name) && !entry.name.startsWith(STAGE_PREFIX)) walk(path.join(folder, entry.name), relative);
      } else if (entry.isFile() && entry.name.endsWith(".md")) {
        files.push(relative);
      }
    }
  };
  walk(dir, "");
  return files.sort();
}

export function manifest(dir: string): Manifest {
  const result: Manifest = {};
  for (const file of markdownFiles(dir)) {
    result[file] = createHash("sha256").update(readFileSync(path.join(dir, ...file.split("/")))).digest("hex");
  }
  return result;
}

export function diffManifests(before: Manifest, after: Manifest): Changes {
  const added = Object.keys(after).filter((file) => !(file in before));
  const deleted = Object.keys(before).filter((file) => !(file in after));
  const changed = Object.keys(after).filter((file) => file in before && before[file] !== after[file]);
  return { added: added.sort(), changed: changed.sort(), deleted: deleted.sort() };
}

export function changeCount(changes: Changes): number {
  return changes.added.length + changes.changed.length + changes.deleted.length;
}

/**
 * When someone last wrote memory: the newest mtime of the folder's `.md` files, or null when it has
 * none. The folder's own mtime is left out on purpose: taking and rolling back the lock creates and
 * removes a file in it, so the plugin's own lock would otherwise read as a change to the memory and make
 * it look busy for the quiet period. It is never a baseline for counting sessions (shared/gate.ts).
 */
export function newestChange(dir: string): number | null {
  let newest: number | null = null;
  for (const file of markdownFiles(dir)) {
    try {
      newest = Math.max(newest ?? 0, statSync(path.join(dir, ...file.split("/"))).mtimeMs);
    } catch {
      // Removed while reading.
    }
  }
  return newest;
}

/** A time as a backup or proposal name: `20261117T010500123Z`, which sorts by time. */
export function stampOf(ms: number): string {
  return new Date(ms).toISOString().replace(/[-:.]/g, "");
}

export function stampTime(stamp: string): number | null {
  const match = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(\d{3})Z$/.exec(stamp);
  if (!match) return null;
  const [, y, mo, d, h, mi, s, ms] = match;
  return Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s), Number(ms));
}

/** Runs a command; answers its output. */
function run(file: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout: TAR_TIMEOUT_MS, killSignal: "SIGKILL", maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) reject(new Error(`${file} ${args[0]} failed: ${String(stderr).trim() || error.message}`));
      else resolve(String(stdout));
    });
  });
}

/** Archives the memory folder, `.git/` and the lock left out, into `<backupsDir>/<stamp>.tar.gz`. */
export async function backup(memoryDir: string, backupsDir: string, stamp: string): Promise<string> {
  mkdirSync(backupsDir, { recursive: true });
  const target = path.join(backupsDir, `${stamp}.tar.gz`);
  const partial = `${target}.partial`;
  await run("tar", ["-czf", partial, "--exclude=.git", "--exclude=.consolidate-lock", `--exclude=${STAGE_PREFIX}*`, "-C", memoryDir, "."]);
  renameSync(partial, target);
  return target;
}

export interface BackupEntry {
  stamp: string;
  file: string;
  size: number;
}

export function listBackups(backupsDir: string): BackupEntry[] {
  let names: string[];
  try {
    names = readdirSync(backupsDir);
  } catch {
    return [];
  }
  return names
    .filter((name) => name.endsWith(".tar.gz") && stampTime(name.slice(0, -".tar.gz".length)) !== null)
    .map((name) => {
      const file = path.join(backupsDir, name);
      return { stamp: name.slice(0, -".tar.gz".length), file, size: statSync(file).size };
    })
    .sort((a, b) => b.stamp.localeCompare(a.stamp));
}

/** Keeps the `keep` newest backups and deletes the rest; answers what it deleted. */
export function pruneBackups(backupsDir: string, keep: number): string[] {
  const removed: string[] = [];
  for (const entry of listBackups(backupsDir).slice(Math.max(1, keep))) {
    unlinkSync(entry.file);
    removed.push(entry.stamp);
  }
  return removed;
}

export class UnsafePathError extends Error {}

/**
 * The absolute path of `relative` inside the memory folder, after checking that writing or deleting
 * it cannot leave the folder: no `..`, no protected folder, every existing folder on the way a real
 * directory (not a symlink), and the file itself, if it exists, a regular file. Throws
 * `UnsafePathError` otherwise. Apply and restore never pass through the dream's guard, so they check
 * here, right before each change.
 */
export function containedPath(root: string, relative: string): string {
  const parts = relative.split("/");
  if (parts.some((part) => part === "" || part === "." || part === "..")) throw new UnsafePathError(`${relative} is not a plain relative path`);
  if (parts.slice(0, -1).some(isProtectedName)) throw new UnsafePathError(`${relative} is in a protected folder`);
  let rootStats;
  try {
    rootStats = lstatSync(root);
  } catch {
    throw new UnsafePathError(`the memory folder ${root} does not exist`);
  }
  if (!rootStats.isDirectory()) throw new UnsafePathError(`the memory folder ${root} is not a directory`);
  let current = root;
  for (let index = 0; index < parts.length; index++) {
    current = path.join(current, parts[index]);
    let stats;
    try {
      stats = lstatSync(current);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return path.join(root, ...parts);
      throw new UnsafePathError(`${current} cannot be inspected`);
    }
    const last = index === parts.length - 1;
    if (stats.isSymbolicLink()) throw new UnsafePathError(`${current} is a symlink`);
    if (!last && !stats.isDirectory()) throw new UnsafePathError(`${current} is not a directory`);
    if (last && !stats.isFile()) throw new UnsafePathError(`${current} is not a regular file`);
  }
  return path.join(root, ...parts);
}

/** The bits the process's umask takes away from a new file; the strictest when it cannot be read. */
function umask(): number {
  try {
    return process.umask();
  } catch {
    return 0o077;
  }
}

/**
 * The permissions a written memory file gets: the replaced file's own, so a private memory stays
 * private, and with `atMost` (a restore) no more than `preferred` either, so a backed-up private note
 * stays private over a more open file of its name. A new file takes `preferred` (the file it stands for: the dream's copy, the backup's, or a
 * file of another spelling it replaces), else `rw-rw-rw-`, less the umask, and never more than
 * `rw-r--r--` or than its folder lets others in (a `rwx------` folder gives `rw-------`).
 */
function fileMode(target: string, folder: string, preferred: number | undefined, atMost: boolean): number {
  try {
    const own = statSync(target).mode & 0o7777;
    return atMost && preferred !== undefined ? own & (preferred | ~0o777) : own;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return (preferred ?? 0o666) & 0o777 & ~umask() & statSync(folder).mode & 0o644;
  }
}

/** The permissions of the file `relative` reaches in the folder now, under any spelling the disk accepts. */
export function modeAt(root: string, relative: string): number | undefined {
  try {
    const stats = lstatSync(path.join(root, ...relative.split("/")));
    return stats.isFile() ? stats.mode & 0o7777 : undefined;
  } catch {
    return undefined;
  }
}

/** Whether two paths are one directory entry's names on their disk (`Build.md` and `build.md` on macOS). */
export function sameEntry(a: string, b: string): boolean {
  try {
    const first = lstatSync(a);
    const second = lstatSync(b);
    return first.dev === second.dev && first.ino === second.ino;
  } catch {
    return false;
  }
}

function swapCase(name: string): string {
  return [...name].map((char) => (char === char.toLowerCase() ? char.toUpperCase() : char.toLowerCase())).join("");
}

/** Whether `entry` is found under its name with the case swapped; null for a name with no letter. */
function foundSwapped(entry: string): boolean | null {
  const name = path.basename(entry);
  const swapped = swapCase(name);
  return swapped === name ? null : sameEntry(entry, path.join(path.dirname(entry), swapped));
}

function sameDevice(a: string, b: string): boolean {
  try {
    return lstatSync(a).dev === lstatSync(b).dev;
  } catch {
    return false;
  }
}

/**
 * Whether the disk holding `dir` takes names that differ only in letter case for one file, found by
 * asking it: an entry of `dir` is looked up with the case of its name swapped, or, in a folder with no
 * such entry, `dir` itself and the folders above it, as long as they are on the same disk (a mount
 * point's name belongs to the disk above it). With nothing to ask, the cautious answer: it does.
 */
export function caseInsensitiveAt(dir: string): boolean {
  try {
    for (const name of readdirSync(dir)) {
      const found = foundSwapped(path.join(dir, name));
      if (found !== null) return found;
    }
  } catch {
    // An unreadable folder: ask the folders above it.
  }
  let current = path.resolve(dir);
  for (;;) {
    const parent = path.dirname(current);
    if (parent === current || !sameDevice(current, parent)) return true;
    const found = foundSwapped(current);
    if (found !== null) return found;
    current = parent;
  }
}

/**
 * How the disk holding `dir` compares names: as written on a case-sensitive disk, and on one that is
 * not (macOS's by default), ignoring case and Unicode normalization, as APFS does.
 */
export function nameKeyAt(dir: string): (name: string) => string {
  return caseInsensitiveAt(dir) ? (name) => name.normalize("NFC").toLowerCase() : (name) => name;
}


/**
 * Whether every part of `relative` is listed in its folder under exactly that spelling: on a disk that
 * ignores case, `Work/notes.md` reaches `work/notes.md` but is not listed so.
 */
export function listedExactly(root: string, relative: string): boolean {
  let folder = root;
  for (const part of relative.split("/")) {
    try {
      if (!readdirSync(folder).includes(part)) return false;
    } catch {
      return false;
    }
    folder = path.join(folder, part);
  }
  return true;
}

/**
 * The folders of planned writes that exist under another spelling (`work/` for `Work/notes.md`): a
 * file written there would land in the old folder, and Dream does not rename folders.
 */
export function respelledFolders(root: string, files: readonly string[]): string[] {
  const found = new Set<string>();
  for (const file of files) {
    const parts = file.split("/").slice(0, -1);
    for (let index = 1; index <= parts.length; index++) {
      const folder = parts.slice(0, index).join("/");
      if (!exists(path.join(root, ...parts.slice(0, index)))) break;
      if (!listedExactly(root, folder)) {
        found.add(folder);
        break;
      }
    }
  }
  return [...found].sort();
}

/** `next`: what the owner can do about it, which depends on what was refused. */
export class FolderCaseError extends Error {
  constructor(
    readonly folders: string[],
    next = "Nothing was changed.",
  ) {
    super(`These folders exist in the memory under another letter case, and Dream does not rename folders: ${folders.join(", ")}. ${next}`);
  }
}

/**
 * Folders Dream stages changes in. They are made inside the memory folder, so on its disk, where names
 * are compared as that disk compares them; a memory scan never reads them.
 */
export const STAGE_PREFIX = ".dream-stage-";

export class NameCollisionError extends Error {
  constructor(readonly files: string[]) {
    super(`These files would be one file on the memory's disk: ${files.join(", ")}. Nothing was changed.`);
  }
}

/**
 * One file to write: its final content, and the permissions it takes if it is new, or with `atMost` the
 * most it may have even over an existing file (see `fileMode`).
 */
export interface PlannedWrite {
  file: string;
  content: string | Buffer;
  mode?: number;
  atMost?: boolean;
}

function exists(target: string): boolean {
  try {
    lstatSync(target);
    return true;
  } catch {
    return false;
  }
}

/** The nearest folder of `target` that exists, for the permissions a new file there may have. */
function nearestFolder(root: string, target: string): string {
  let folder = path.dirname(target);
  while (folder.length > root.length && !exists(folder)) folder = path.dirname(folder);
  return folder;
}

/** Makes a private staging folder inside the memory folder. */
function makeStage(root: string): string {
  const stage = path.join(root, `${STAGE_PREFIX}${process.pid}-${Date.now()}`);
  mkdirSync(stage, { mode: 0o700 });
  return stage;
}

/** Removes a staging folder; answers why it could not, for the log. */
function removeStage(stage: string): string | null {
  try {
    rmSync(stage, { recursive: true, force: true });
    return null;
  } catch (error) {
    return `Could not remove the staging folder ${stage} (${error instanceof Error ? error.message : String(error)}).`;
  }
}

/**
 * Writes each planned file, under its own name, into `<stage>/files/`, created exclusively: the disk
 * itself says whether two planned names are one file (`strasse.md` and `straße.md`, `Notes.md` and
 * `notes.md` on macOS), and `NameCollisionError` says so before memory changes. Each staged file has
 * its final content and permissions. Answers the staged paths, in order.
 */
function stageWrites(root: string, stage: string, writes: readonly PlannedWrite[]): string[] {
  const staged: string[] = [];
  for (const planned of writes) {
    const target = path.join(stage, "files", ...planned.file.split("/"));
    mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
    try {
      writeFileSync(target, planned.content, { flag: "wx", mode: 0o600 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const other = writes.find((_, index) => index < staged.length && sameEntry(staged[index], target));
      throw new NameCollisionError([other?.file, planned.file].filter((file): file is string => file !== undefined).sort());
    }
    const live = path.join(root, ...planned.file.split("/"));
    chmodSync(target, fileMode(live, nearestFolder(root, live), planned.mode, planned.atMost === true));
    staged.push(target);
  }
  return staged;
}

/** Runs undo steps newest first; answers the messages of those that failed. */
function undoAll(undo: ReadonlyArray<() => void>): string[] {
  const failures: string[] = [];
  for (const step of [...undo].reverse()) {
    try {
      step();
    } catch (undoError) {
      failures.push(undoError instanceof Error ? undoError.message : String(undoError));
    }
  }
  return failures;
}

/** `error`, or, when putting the memory back failed too, an error that says so and keeps the stage. */
function afterUndo(error: unknown, failures: readonly string[], stage: string): unknown {
  if (failures.length === 0) return error;
  return new KeptStageError(
    `${error instanceof Error ? error.message : String(error)}; putting the memory back failed too (${failures.join("; ")}), and the files set aside are kept in ${stage}.`,
  );
}

/**
 * Moves staged files into the memory folder and `deletes` out of it so that a failure part-way leaves it
 * as it was: a live file is never removed but set aside in the stage, and every step is undone in
 * reverse when a later one fails. Deletions come first, so a rename that only changes case lands.
 * Containment is checked as each change happens. Answers the undo steps, for a caller that must still
 * record the change; the files set aside stay in the stage until it is removed.
 */
function commitStaged(root: string, stage: string, writes: readonly PlannedWrite[], staged: readonly string[], deletes: readonly string[]): Array<() => void> {
  const aside = path.join(stage, "aside");
  mkdirSync(aside, { mode: 0o700 });
  const undo: Array<() => void> = [];
  let count = 0;
  const setAside = (target: string) => {
    const kept = path.join(aside, String(count++));
    renameSync(target, kept);
    undo.push(() => renameSync(kept, target));
  };
  try {
    for (const file of deletes) {
      const target = containedPath(root, file);
      if (exists(target)) setAside(target);
    }
    writes.forEach((planned, index) => {
      let folder = root;
      for (const part of planned.file.split("/").slice(0, -1)) {
        folder = path.join(folder, part);
        if (exists(folder)) continue;
        mkdirSync(folder);
        const made = folder;
        undo.push(() => rmdirSync(made));
      }
      const target = containedPath(root, planned.file);
      if (exists(target)) setAside(target);
      renameSync(staged[index], target);
      undo.push(() => renameSync(target, staged[index]));
    });
  } catch (error) {
    throw afterUndo(error, undoAll(undo), stage);
  }
  return undo;
}

class KeptStageError extends Error {}

/**
 * Writes and deletes memory files all or nothing: `writes` are staged first (`stageWrites`, which
 * refuses names the disk takes for one file), `verify` runs (a last conflict check), then the change is
 * committed (`commitStaged`), and `finish` records it (Apply's status). A failure anywhere, `finish`
 * included, puts everything back, so what records the change never disagrees with the memory. Answers
 * warnings for the log.
 */
export function changeMemory(
  root: string,
  writes: readonly PlannedWrite[],
  deletes: readonly string[],
  steps: { verify?: () => void; finish?: () => void } = {},
): string[] {
  for (const file of [...writes.map((planned) => planned.file), ...deletes]) containedPath(root, file);
  const stage = makeStage(root);
  const warnings: string[] = [];
  let keep = false;
  try {
    const folders = respelledFolders(root, writes.map((planned) => planned.file));
    if (folders.length > 0) throw new FolderCaseError(folders);
    const staged = stageWrites(root, stage, writes);
    steps.verify?.();
    const undo = commitStaged(root, stage, writes, staged, deletes);
    try {
      steps.finish?.();
    } catch (error) {
      throw afterUndo(error, undoAll(undo), stage);
    }
  } catch (error) {
    keep = error instanceof KeptStageError;
    throw error;
  } finally {
    const warning = keep ? null : removeStage(stage);
    if (warning !== null) warnings.push(warning);
  }
  return warnings;
}

/**
 * Makes the memory folder's `.md` files those of `fromDir`, leaving every other file alone, all or
 * nothing (`changeMemory`). A file written under a new spelling keeps the old one's permissions.
 * Answers what changed, and warnings for the log.
 */
export function syncMarkdown(fromDir: string, memoryDir: string): { changes: Changes; warnings: string[] } {
  const changes = diffManifests(manifest(memoryDir), manifest(fromDir));
  const writes = [...changes.added, ...changes.changed].map((file) => {
    const source = path.join(fromDir, ...file.split("/"));
    // A restore puts back no more access than the backup's file had.
    return { file, content: readFileSync(source), mode: statSync(source).mode, atMost: true };
  });
  return { changes, warnings: changeMemory(memoryDir, writes, changes.deleted) };
}

/** How many files an archive holds: `tar -tv` lines of a regular file (`-`) or a hard link (`h`). */
async function archivedFileCount(archive: string): Promise<number> {
  const listing = await run("tar", ["-tvzf", archive]);
  return listing.split("\n").filter((line) => line.startsWith("-") || line.startsWith("h")).length;
}

/** How many regular files a folder holds, at any depth, following no symlink. */
function fileCount(dir: string): number {
  let count = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) count += fileCount(path.join(dir, entry.name));
    else if (entry.isFile()) count++;
  }
  return count;
}

/**
 * Puts the backup's `.md` files back, all or nothing (`syncMarkdown`). The archive is unpacked inside
 * the memory folder, so on its disk, and refused before anything changes when fewer files arrive than it
 * holds: two of its names that disk takes for one file (a backup made on a case-sensitive disk). The
 * caller takes a backup of the current state first.
 */
export async function restoreBackup(archive: string, memoryDir: string): Promise<{ changes: Changes; warnings: string[] }> {
  mkdirSync(memoryDir, { recursive: true });
  const scratch = makeStage(memoryDir);
  let result: { changes: Changes; warnings: string[] } | null = null;
  try {
    await run("tar", ["-xzf", archive, "-C", scratch]);
    const archived = await archivedFileCount(archive);
    const arrived = fileCount(scratch);
    if (arrived < archived) {
      throw new Error(`The backup holds ${archived} files, but only ${arrived} could be unpacked next to the memory: its disk takes some of their names for one file. Nothing was restored.`);
    }
    result = syncMarkdown(scratch, memoryDir);
    return result;
  } finally {
    // Left behind, the folder is skipped by every scan and backup; the error that got here matters more.
    const warning = removeStage(scratch);
    if (warning !== null) result?.warnings.push(warning);
  }
}
