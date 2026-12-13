/**
 * Dry runs. A repository's first dream, and any dream started with `--dry-run`, works on a copy:
 * `<proposals>/<stamp>/memory/` starts as the memory folder's files, the dream edits the copy as if it
 * were the memory, and the real folder is never written. `base.json` records the `.md` files as they
 * were when the copy was made, and `proposal.json` what the dream changed and its summary.
 *
 * Before applying, the owner may edit or remove any file the dream changed (`edits.json`, beside the
 * record): the copy itself stays as the dream left it, so going back to the dream's version is only
 * forgetting the edit. What Apply does is always the dream's changes with the owner's edits over them.
 *
 * Applying copies over only what that changes, and refuses when one of those files has changed in the
 * real folder since (a session wrote to it), so a proposal never undoes newer memory. Files that
 * appeared in the real folder meanwhile stay. The check reads each file where it lands on disk, so a
 * name macOS treats as the same file (`Build.md` for `build.md`) counts, and it runs again right
 * before the first write. `proposal.json` records the folder the dry run copied (`target`), so
 * Apply never lands in another one. Once applied or discarded, the edits file is removed.
 */
import { createHash } from "node:crypto";
import { constants, copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import { editorStart } from "../shared/edit-start";
import { MAX_EDIT_TEXT, type FileEdit } from "../shared/types";
import { LOCK_FILE } from "./lock";
import {
  containedPath,
  diffManifests,
  manifest,
  markdownFiles,
  modeAt,
  nameKeyAt,
  removeMemoryFile,
  sameEntry,
  stampTime,
  writeMemoryFile,
  writeMemoryText,
  type Changes,
  type Manifest,
} from "./snapshot";

export interface ProposalRecord {
  stamp: string;
  createdAt: number;
  status: "running" | "ready" | "applied" | "discarded" | "failed";
  changes: Changes | null;
  summary: string | null;
  appliedAt: number | null;
  /** The real memory folder the dry run copied, the only one Apply may write; missing before 0.2.0. */
  target?: string;
}

export interface Proposal extends ProposalRecord {
  dir: string;
  memoryDir: string;
}

function writeJson(file: string, value: unknown): void {
  const temporary = `${file}.tmp-${process.pid}`;
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(temporary, file);
}

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch {
    return null;
  }
}

function proposalOf(dir: string): Proposal | null {
  const record = readJson<ProposalRecord>(path.join(dir, "proposal.json"));
  if (record === null) return null;
  return { ...record, dir, memoryDir: path.join(dir, "memory") };
}

/**
 * Copies the regular files of `from` into `to`, through real folders only: no symlink is copied or
 * followed, so the copy is independent of the memory (a link copied as a link could lead a dry run's
 * write back into the real memory). `.git/` and the lock are left out.
 */
export function copyRegularFiles(from: string, to: string): void {
  mkdirSync(to, { recursive: true });
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    if (entry.name === ".git" || entry.name === LOCK_FILE || entry.name === `${LOCK_FILE}.claim`) continue;
    const source = path.join(from, entry.name);
    const target = path.join(to, entry.name);
    if (entry.isDirectory()) copyRegularFiles(source, target);
    else if (entry.isFile()) copyFileSync(source, target, constants.COPYFILE_EXCL);
  }
}

/**
 * Copies the memory folder (regular files only, without `.git/` and the lock) into a new proposal.
 * `base.json` is taken from the finished copy, not the memory: a session can save while the copy is
 * made, and a file the dream never received must not read as one it deleted. `copy` is for tests.
 */
export function createProposal(memoryDir: string, proposalsDir: string, stamp: string, now = Date.now(), copy = copyRegularFiles): Proposal {
  const dir = path.join(proposalsDir, stamp);
  const copyDir = path.join(dir, "memory");
  mkdirSync(dir, { recursive: true });
  copy(memoryDir, copyDir);
  writeJson(path.join(dir, "base.json"), manifest(copyDir));
  const record: ProposalRecord = { stamp, createdAt: now, status: "running", changes: null, summary: null, appliedAt: null, target: memoryDir };
  writeJson(path.join(dir, "proposal.json"), record);
  return { ...record, dir, memoryDir: copyDir };
}

/** Records how the dream on the copy ended, and what it changed. */
export function finishProposal(proposal: Proposal, ok: boolean, summary: string | null): Proposal {
  const base = readJson<Manifest>(path.join(proposal.dir, "base.json")) ?? {};
  const changes = diffManifests(base, manifest(proposal.memoryDir));
  const record: ProposalRecord = { ...proposal, status: ok ? "ready" : "failed", changes, summary };
  writeJson(path.join(proposal.dir, "proposal.json"), toRecord(record));
  return { ...proposal, ...record };
}

function toRecord(proposal: ProposalRecord): ProposalRecord {
  const { stamp, createdAt, status, changes, summary, appliedAt, target } = proposal;
  return { stamp, createdAt, status, changes, summary, appliedAt, ...(target === undefined ? {} : { target }) };
}

export function listProposals(proposalsDir: string): Proposal[] {
  let names: string[];
  try {
    names = readdirSync(proposalsDir);
  } catch {
    return [];
  }
  return names
    .filter((name) => stampTime(name) !== null)
    .map((name) => proposalOf(path.join(proposalsDir, name)))
    .filter((proposal): proposal is Proposal => proposal !== null)
    .sort((a, b) => b.stamp.localeCompare(a.stamp));
}

/** The newest proposal that waits on the user: ready, neither applied nor discarded. */
export function pendingProposal(proposalsDir: string): Proposal | null {
  return listProposals(proposalsDir).find((proposal) => proposal.status === "ready") ?? null;
}

export function findProposal(proposalsDir: string, stamp: string | undefined): Proposal | null {
  if (stamp === undefined) return pendingProposal(proposalsDir);
  const dir = path.join(proposalsDir, path.basename(stamp));
  return existsSync(dir) ? proposalOf(dir) : null;
}

/** The owner's edits to a waiting dry run: one per file, and a count of saves for Apply to check. */
export interface ProposalEdits {
  revision: number;
  files: Record<string, FileEdit>;
}

const EDITS_FILE = "edits.json";

/** The owner's edits; none when there is no file. A file that cannot be read fails, never reads as none. */
export function readEdits(proposal: Proposal): ProposalEdits {
  const file = path.join(proposal.dir, EDITS_FILE);
  if (!existsSync(file)) return { revision: 0, files: {} };
  const raw = readJson<{ revision?: unknown; files?: Record<string, { kind?: unknown; text?: unknown }> }>(file);
  if (raw === null || typeof raw.revision !== "number" || typeof raw.files !== "object" || raw.files === null) {
    throw new Error(`The edits to the dry run from ${proposal.stamp} cannot be read (${file}).`);
  }
  const files: Record<string, FileEdit> = {};
  for (const [name, entry] of Object.entries(raw.files)) {
    if (entry?.kind === "deleted") files[name] = { kind: "deleted" };
    else if (entry?.kind === "edited" && typeof entry.text === "string") files[name] = { kind: "edited", text: entry.text };
    else throw new Error(`The edits to the dry run from ${proposal.stamp} have an unreadable entry for ${name}.`);
  }
  return { revision: raw.revision, files };
}

function sha256(text: string | Buffer): string {
  return createHash("sha256").update(text).digest("hex");
}

function changedFiles(changes: Changes): string[] {
  return [...changes.added, ...changes.changed, ...changes.deleted];
}

/**
 * What applying would change against `base`: the dream's changes with the owner's edits over them.
 * An edit that leaves a file as it was in `base` (an added file removed, a file edited back) drops it.
 */
export function editedChanges(dream: Changes, base: Manifest, edits: ProposalEdits): Changes {
  const kinds = new Map<string, keyof Changes>();
  for (const kind of ["added", "changed", "deleted"] as const) for (const file of dream[kind]) kinds.set(file, kind);
  for (const [file, edit] of Object.entries(edits.files)) {
    if (!kinds.has(file)) continue;
    kinds.delete(file);
    const before = base[file];
    if (edit.kind === "deleted") {
      if (before !== undefined) kinds.set(file, "deleted");
    } else if (before === undefined) kinds.set(file, "added");
    else if (before !== sha256(edit.text)) kinds.set(file, "changed");
  }
  const of = (kind: keyof Changes) => [...kinds].filter(([, value]) => value === kind).map(([file]) => file).sort();
  return { added: of("added"), changed: of("changed"), deleted: of("deleted") };
}

/** The files the owner edited and removed, of those in the dream's changes. */
export function editedFiles(dream: Changes, edits: ProposalEdits): { edited: string[]; removed: string[] } {
  const inProposal = new Set(changedFiles(dream));
  const files = Object.entries(edits.files).filter(([file]) => inProposal.has(file));
  return {
    edited: files.filter(([, edit]) => edit.kind === "edited").map(([file]) => file).sort(),
    removed: files.filter(([, edit]) => edit.kind === "deleted").map(([file]) => file).sort(),
  };
}

/**
 * One file's edit as a short token, for an editor to say which edit it started from: `setEdit`
 * refuses a change made from another, so two windows cannot overwrite each other unseen.
 */
export function editVersion(edit: FileEdit | undefined): string {
  return edit === undefined ? "none" : sha256(JSON.stringify(edit)).slice(0, 16);
}

function readBase(proposal: Proposal): Manifest {
  const base = readJson<Manifest>(path.join(proposal.dir, "base.json"));
  if (base === null) throw new Error(`The proposal from ${proposal.stamp} has no base.json.`);
  return base;
}

function requireReady(proposal: Proposal, doing: string): void {
  if (proposal.status !== "ready") throw new Error(`The proposal from ${proposal.stamp} is ${proposal.status}, not ready to ${doing}.`);
}

export class ProposalEditConflictError extends Error {
  constructor(readonly file: string) {
    super(`${file} was changed in another window since you opened it. Its current version is shown now; save again to replace it.`);
  }
}

/**
 * Sets, or with `edit` null forgets, the owner's edit to one file of a waiting dry run. Only a file the
 * dream changed can be edited, and an edited text is at most `MAX_EDIT_TEXT` characters. With
 * `version` (the `editVersion` the editor started from), refuses when the file's edit has changed
 * since. An edit that does what the dream does (its text, or deleting a file it deletes) is stored as
 * none. Writes only the proposal's `edits.json`.
 */
export function setEdit(proposal: Proposal, file: string, edit: FileEdit | null, version?: string): ProposalEdits {
  requireReady(proposal, "edit");
  const dreamHashes = manifest(proposal.memoryDir);
  const dream = diffManifests(readBase(proposal), dreamHashes);
  if (!changedFiles(dream).includes(file)) throw new Error(`${file} is not one of the files the dry run from ${proposal.stamp} changes.`);
  if (edit?.kind === "edited" && edit.text.length > MAX_EDIT_TEXT) throw new Error(`An edited memory file may hold at most ${MAX_EDIT_TEXT} characters.`);
  const edits = readEdits(proposal);
  if (version !== undefined && version !== editVersion(edits.files[file])) throw new ProposalEditConflictError(file);
  const files = { ...edits.files };
  // What the dream already does is no edit: its own text, or deleting a file it deletes.
  const asDreamed = edit === null || (edit.kind === "edited" ? dreamHashes[file] === sha256(edit.text) : dream.deleted.includes(file));
  if (asDreamed) delete files[file];
  else files[file] = edit;
  const next: ProposalEdits = { revision: edits.revision + 1, files };
  writeJson(path.join(proposal.dir, EDITS_FILE), next);
  return next;
}

/**
 * Removes the edits file of a proposal no longer waiting. Never throws: the status is written already,
 * and what it records must not read as failed, so a removal that fails answers why, for the caller to
 * report, and `sweepEdits` tries again later.
 */
function clearEdits(proposal: Proposal): string | null {
  try {
    rmSync(path.join(proposal.dir, EDITS_FILE), { force: true });
    return null;
  } catch (error) {
    return `Could not remove your edits to the ${proposal.status} dry run from ${proposal.stamp} (${error instanceof Error ? error.message : String(error)}); Dream tries again on the next apply or discard.`;
  }
}

/**
 * Removes the edits files of proposals that are no longer waiting, finishing a removal that failed
 * when they were applied or discarded, so the owner's texts are kept only while they can still be
 * applied. Never throws; answers a line for each it could not remove.
 */
export function sweepEdits(proposalsDir: string): string[] {
  return listProposals(proposalsDir)
    .filter((proposal) => proposal.status !== "ready" && proposal.status !== "running" && existsSync(path.join(proposal.dir, EDITS_FILE)))
    .map(clearEdits)
    .filter((warning): warning is string => warning !== null);
}

/**
 * A proposal's changes with the owner's edits over them, how many files the edits touch, and their
 * revision, for the project's status. Reads two small files, never the copy. An edits file that cannot
 * be read shows the dream's own changes here, with no revision; the proposal view and Apply refuse it
 * with the reason.
 */
export function proposalOutline(proposal: Proposal): { changes: Changes | null; edits: number; revision?: number } {
  if (proposal.changes === null) return { changes: null, edits: 0 };
  let edits: ProposalEdits;
  try {
    edits = readEdits(proposal);
  } catch {
    return { changes: proposal.changes, edits: 0 };
  }
  const { edited, removed } = editedFiles(proposal.changes, edits);
  if (edited.length + removed.length === 0) return { changes: proposal.changes, edits: 0, revision: edits.revision };
  const base = readJson<Manifest>(path.join(proposal.dir, "base.json")) ?? {};
  return { changes: editedChanges(proposal.changes, base, edits), edits: edited.length + removed.length, revision: edits.revision };
}

export class ProposalConflictError extends Error {
  constructor(readonly files: string[]) {
    super(`These memory files changed since the dry run, so applying it would undo that: ${files.join(", ")}. Discard it and dream again.`);
  }
}

export class ProposalRevisionError extends Error {
  constructor(readonly stamp: string) {
    super(`The edits to the dry run from ${stamp} changed since you reviewed it. Look at it again before applying.`);
  }
}

export class ProposalAliasError extends Error {
  constructor(readonly files: string[]) {
    super(`These files would be one file on the memory's disk, which ignores letter case: ${files.join(", ")}. Delete all but one of them before applying.`);
  }
}

/**
 * Whether deleting `deleted` frees the place `added` lands: the disk resolves both names to one
 * directory entry (`Notes.md` and `notes.md` on macOS), and `added` is not an entry of its own (a
 * hard link, or a second file on a case-sensitive disk).
 */
function freedBy(memoryDir: string, added: string, deleted: string): boolean {
  const target = path.join(memoryDir, ...added.split("/"));
  if (!sameEntry(target, path.join(memoryDir, ...deleted.split("/")))) return false;
  try {
    return !readdirSync(path.dirname(target)).includes(path.basename(target));
  } catch {
    return false;
  }
}

/** The hash of the regular file `file` reaches in the folder; null when nothing is there; "other" for anything else. */
function hashAt(root: string, file: string): string | null {
  const target = path.join(root, ...file.split("/"));
  try {
    if (!lstatSync(target).isFile()) return "other";
    return sha256(readFileSync(target));
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === "ENOENT" || code === "ENOTDIR" ? null : "other";
  }
}

/**
 * The files Apply would change whose memory file is not what the dry run started from, read where each
 * one lands on disk: a file to change or delete must still hold its starting text, and a file to add
 * must not exist, under any spelling the disk takes for it (`Build.md` for `build.md` on macOS), as
 * the disk itself resolves the name. An addition may land on a file this plan deletes first, unchanged,
 * when the disk resolves both names to that one entry: a dream that renamed `notes.md` to `Notes.md`.
 */
export function destinationConflicts(memoryDir: string, base: Manifest, changes: Changes): string[] {
  return changedFiles(changes)
    .filter((file) => {
      const now = hashAt(memoryDir, file);
      if (base[file] !== undefined) return now !== base[file];
      if (now === null) return false;
      const renamed = changes.deleted.find((deleted) => deleted !== file && freedBy(memoryDir, file, deleted));
      return !(renamed !== undefined && now === base[renamed]);
    })
    .sort();
}

/**
 * Files Apply would write that the memory's disk takes for one file (writing both keeps only one),
 * by how that disk compares names (`nameKeyAt`): none on a case-sensitive disk.
 */
function writeAliases(memoryDir: string, changes: Changes): string[] {
  const key = nameKeyAt(memoryDir);
  const byKey = new Map<string, string[]>();
  for (const file of [...changes.added, ...changes.changed]) byKey.set(key(file), [...(byKey.get(key(file)) ?? []), file]);
  return [...byKey.values()].filter((files) => files.length > 1).flat().sort();
}

/**
 * The files the dry run started from that the memory folder no longer has, by exact name. For a
 * proposal from before 0.2.0, which did not record its folder, this is the check that the folder is
 * still the one it copied: a folder a project setting now points at lacks them.
 */
export function missingBaseFiles(proposal: Proposal, memoryDir: string): string[] {
  const present = new Set(markdownFiles(memoryDir));
  return Object.keys(readBase(proposal))
    .filter((file) => !present.has(file))
    .sort();
}

/** What applying writes: the changes, the owner's edits they include, which files those were, and the starting hashes. */
export interface ApplyPlan {
  changes: Changes;
  edits: ProposalEdits;
  edited: string[];
  removed: string[];
  base: Manifest;
}

/**
 * What applying would change in the real folder, the owner's edits included, or a conflict. With
 * `revision`, refuses when the edits are not the ones reviewed. Writes nothing.
 */
export function planApply(proposal: Proposal, memoryDir: string, revision?: number): ApplyPlan {
  requireReady(proposal, "apply");
  const base = readBase(proposal);
  const edits = readEdits(proposal);
  if (revision !== undefined && revision !== edits.revision) throw new ProposalRevisionError(proposal.stamp);
  const dream = diffManifests(base, manifest(proposal.memoryDir));
  const changes = editedChanges(dream, base, edits);
  const aliases = writeAliases(memoryDir, changes);
  if (aliases.length > 0) throw new ProposalAliasError(aliases);
  const conflicts = destinationConflicts(memoryDir, base, changes);
  if (conflicts.length > 0) throw new ProposalConflictError(conflicts);
  return { changes, edits, base, ...editedFiles(dream, edits) };
}

/**
 * What Apply leaves in the memory, as an overlay over the folder: each file it writes with its text
 * (read from the dream's copy when the owner did not edit it), and null for each file it removes.
 */
export function applyOverlay(proposal: Proposal, changes: Changes, edits: ProposalEdits): Record<string, string | null> {
  const overlay: Record<string, string | null> = {};
  for (const file of [...changes.added, ...changes.changed]) {
    const edit = edits.files[file];
    overlay[file] = edit?.kind === "edited" ? edit.text : readFileSync(path.join(proposal.memoryDir, ...file.split("/")), "utf8");
  }
  for (const file of changes.deleted) overlay[file] = null;
  return overlay;
}

/** Texts longer than this are cut for the proposal view; memory files are far smaller. */
export const MAX_DIFF_TEXT = 200_000;

interface ViewText {
  text: string | null;
  truncated: boolean;
}

function readForView(root: string, relative: string): ViewText {
  try {
    // The same containment as apply: no symlink on the way, nothing read from outside the folder.
    const text = readFileSync(containedPath(root, relative), "utf8");
    return text.length > MAX_DIFF_TEXT ? { text: text.slice(0, MAX_DIFF_TEXT), truncated: true } : { text, truncated: false };
  } catch {
    return { text: null, truncated: false };
  }
}

/**
 * What a waiting dry run would do, file by file, for the proposal view: the memory's file now, the
 * dream's version, the owner's edit and what Apply will leave, and whether the memory's file changed
 * since the dry run began where Apply would change it (which makes `planApply` refuse). Every file
 * the dream changed is listed, even one an edit leaves as it is, so the edit can be undone; for such a
 * file (`untouched`) what Apply leaves is the memory's file as it is now. Reads only; writes nothing
 * anywhere.
 */
export function describeProposal(proposal: Proposal, memoryDir: string, edits: ProposalEdits = readEdits(proposal)) {
  const base = readJson<Manifest>(path.join(proposal.dir, "base.json")) ?? {};
  const dream = diffManifests(base, manifest(proposal.memoryDir));
  const changes = editedChanges(dream, base, edits);
  const touched = new Set(changedFiles(changes));
  const conflicts = new Set(destinationConflicts(memoryDir, base, changes));
  const files = (["changed", "added", "deleted"] as const).flatMap((kind) =>
    dream[kind].map((file) => {
      const now = readForView(memoryDir, file);
      const next: ViewText = kind === "deleted" ? { text: null, truncated: false } : readForView(proposal.memoryDir, file);
      const edit = edits.files[file];
      const untouched = !touched.has(file);
      // What Apply leaves: the memory as it is for a file it skips, else the owner's text or the dream's.
      const result: ViewText = untouched ? now : edit === undefined ? next : { text: edit.kind === "edited" ? edit.text : null, truncated: false };
      return {
        path: file,
        kind,
        current: now.text,
        proposed: next.text,
        edit: edit?.kind ?? null,
        version: editVersion(edit),
        result: result.text,
        untouched,
        baseChanged: conflicts.has(file),
        truncated: now.truncated || result.truncated,
        // The editor starts from the first text there is of these (`editorStart`); a cut one cannot be edited.
        editTruncated: editorStart(result, next, now).truncated,
      };
    }),
  );
  return { stamp: proposal.stamp, createdAt: proposal.createdAt, summary: proposal.summary, changes, files, revision: edits.revision };
}

/**
 * Applies a planned proposal to the real folder: deletions first, then each written file, an edited
 * file's text or the dream's copy of it. The caller takes a backup first. Right before the first
 * change, every target is checked again: for containment (no symlink on the way, nothing outside the
 * folder), and that it still holds what the plan expects, so a session's save during the lock's wait or
 * the backup is refused rather than overwritten. Each change re-checks containment as it happens.
 */
export function applyProposal(proposal: Proposal, memoryDir: string, plan: ApplyPlan, now = Date.now()): string | null {
  const { changes, edits } = plan;
  const writes = [...changes.added, ...changes.changed];
  for (const file of changedFiles(changes)) containedPath(memoryDir, file);
  const conflicts = destinationConflicts(memoryDir, plan.base, changes);
  if (conflicts.length > 0) throw new ProposalConflictError(conflicts);
  // A file written under a new spelling keeps the permissions of the one it replaces (a rename).
  const modes = new Map(writes.map((file) => [file, modeAt(memoryDir, file)]));
  for (const file of changes.deleted) removeMemoryFile(memoryDir, file);
  for (const file of writes) {
    const edit = edits.files[file];
    const copy = path.join(proposal.memoryDir, ...file.split("/"));
    if (edit?.kind === "edited") writeMemoryText(memoryDir, file, edit.text, modes.get(file) ?? modeAt(proposal.memoryDir, file));
    else writeMemoryFile(memoryDir, file, copy, modes.get(file));
  }
  const applied = { ...proposal, status: "applied" as const, appliedAt: now };
  writeJson(path.join(proposal.dir, "proposal.json"), toRecord(applied));
  return clearEdits(applied);
}

/** Marks the proposal discarded; answers why its edits could not be removed, if they could not. */
export function discardProposal(proposal: Proposal): string | null {
  const discarded = { ...proposal, status: "discarded" as const };
  writeJson(path.join(proposal.dir, "proposal.json"), toRecord(discarded));
  return clearEdits(discarded);
}
