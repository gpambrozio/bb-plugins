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
 * appeared in the real folder meanwhile stay.
 */
import { createHash } from "node:crypto";
import { constants, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

import { MAX_EDIT_TEXT, type FileEdit } from "../shared/types";
import { LOCK_FILE } from "./lock";
import { containedPath, diffManifests, manifest, removeMemoryFile, stampTime, writeMemoryFile, writeMemoryText, type Changes, type Manifest } from "./snapshot";

export interface ProposalRecord {
  stamp: string;
  createdAt: number;
  status: "running" | "ready" | "applied" | "discarded" | "failed";
  changes: Changes | null;
  summary: string | null;
  appliedAt: number | null;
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

/** Copies the memory folder (regular files only, without `.git/` and the lock) into a new proposal. */
export function createProposal(memoryDir: string, proposalsDir: string, stamp: string, now = Date.now()): Proposal {
  const dir = path.join(proposalsDir, stamp);
  const copy = path.join(dir, "memory");
  mkdirSync(dir, { recursive: true });
  copyRegularFiles(memoryDir, copy);
  writeJson(path.join(dir, "base.json"), manifest(memoryDir));
  const record: ProposalRecord = { stamp, createdAt: now, status: "running", changes: null, summary: null, appliedAt: null };
  writeJson(path.join(dir, "proposal.json"), record);
  return { ...record, dir, memoryDir: copy };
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
  const { stamp, createdAt, status, changes, summary, appliedAt } = proposal;
  return { stamp, createdAt, status, changes, summary, appliedAt };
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

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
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

/** The owner's edits as texts over the dream's copy, for scanning what Apply would leave. */
export function editOverlay(edits: ProposalEdits): Record<string, string | null> {
  return Object.fromEntries(Object.entries(edits.files).map(([file, edit]) => [file, edit.kind === "edited" ? edit.text : null]));
}

function readBase(proposal: Proposal): Manifest {
  const base = readJson<Manifest>(path.join(proposal.dir, "base.json"));
  if (base === null) throw new Error(`The proposal from ${proposal.stamp} has no base.json.`);
  return base;
}

function requireReady(proposal: Proposal, doing: string): void {
  if (proposal.status !== "ready") throw new Error(`The proposal from ${proposal.stamp} is ${proposal.status}, not ready to ${doing}.`);
}

/**
 * Sets, or with `edit` null forgets, the owner's edit to one file of a waiting dry run. Only a file the
 * dream changed can be edited, and an edited text is at most `MAX_EDIT_TEXT` characters. An edit that
 * does what the dream does (its text, or deleting a file it deletes) is stored as none. Writes only the
 * proposal's `edits.json`.
 */
export function setEdit(proposal: Proposal, file: string, edit: FileEdit | null): ProposalEdits {
  requireReady(proposal, "edit");
  const dreamHashes = manifest(proposal.memoryDir);
  const dream = diffManifests(readBase(proposal), dreamHashes);
  if (!changedFiles(dream).includes(file)) throw new Error(`${file} is not one of the files the dry run from ${proposal.stamp} changes.`);
  if (edit?.kind === "edited" && edit.text.length > MAX_EDIT_TEXT) throw new Error(`An edited memory file may hold at most ${MAX_EDIT_TEXT} characters.`);
  const edits = readEdits(proposal);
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
 * A proposal's changes with the owner's edits over them, and how many files the edits touch, for the
 * project's status. Reads two small files, never the copy. An edits file that cannot be read shows
 * the dream's own changes here; the proposal view and Apply refuse it with the reason.
 */
export function proposalOutline(proposal: Proposal): { changes: Changes | null; edits: number } {
  if (proposal.changes === null) return { changes: null, edits: 0 };
  let edits: ProposalEdits;
  try {
    edits = readEdits(proposal);
  } catch {
    return { changes: proposal.changes, edits: 0 };
  }
  const { edited, removed } = editedFiles(proposal.changes, edits);
  if (edited.length + removed.length === 0) return { changes: proposal.changes, edits: 0 };
  const base = readJson<Manifest>(path.join(proposal.dir, "base.json")) ?? {};
  return { changes: editedChanges(proposal.changes, base, edits), edits: edited.length + removed.length };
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

/** What applying writes: the changes, the owner's edits they include, and which files those were. */
export interface ApplyPlan {
  changes: Changes;
  edits: ProposalEdits;
  edited: string[];
  removed: string[];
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
  const current = manifest(memoryDir);
  const conflicts = changedFiles(changes).filter((file) => current[file] !== base[file]);
  if (conflicts.length > 0) throw new ProposalConflictError(conflicts);
  return { changes, edits, ...editedFiles(dream, edits) };
}

/** Texts longer than this are cut for the proposal view; memory files are far smaller. */
export const MAX_DIFF_TEXT = 200_000;

function readForView(root: string, relative: string): { text: string | null; truncated: boolean } {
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
 * the dream changed is listed, even one an edit leaves as it is, so the edit can be undone. Reads
 * only; writes nothing anywhere.
 */
export function describeProposal(proposal: Proposal, memoryDir: string, edits: ProposalEdits = readEdits(proposal)) {
  const base = readJson<Manifest>(path.join(proposal.dir, "base.json")) ?? {};
  const dream = diffManifests(base, manifest(proposal.memoryDir));
  const changes = editedChanges(dream, base, edits);
  const touched = new Set(changedFiles(changes));
  const current = manifest(memoryDir);
  const files = (["changed", "added", "deleted"] as const).flatMap((kind) =>
    dream[kind].map((file) => {
      const now = readForView(memoryDir, file);
      const next = kind === "deleted" ? { text: null, truncated: false } : readForView(proposal.memoryDir, file);
      const edit = edits.files[file] ?? null;
      const result = edit === null ? next.text : edit.kind === "edited" ? edit.text : null;
      return {
        path: file,
        kind,
        current: now.text,
        proposed: next.text,
        edit: edit?.kind ?? null,
        result,
        baseChanged: touched.has(file) && current[file] !== base[file],
        truncated: now.truncated || (edit === null && next.truncated),
      };
    }),
  );
  return { stamp: proposal.stamp, createdAt: proposal.createdAt, summary: proposal.summary, changes, files, revision: edits.revision };
}

/**
 * Applies a planned proposal to the real folder: an edited file's text, or the dream's copy of it. The
 * caller takes a backup first. Every target is checked for containment (no symlink on the way,
 * nothing outside the folder) before anything changes, and again as it changes.
 */
export function applyProposal(proposal: Proposal, memoryDir: string, plan: ApplyPlan, now = Date.now()): void {
  const { changes, edits } = plan;
  for (const file of changedFiles(changes)) containedPath(memoryDir, file);
  for (const file of [...changes.added, ...changes.changed]) {
    const edit = edits.files[file];
    if (edit?.kind === "edited") writeMemoryText(memoryDir, file, edit.text);
    else writeMemoryFile(memoryDir, file, path.join(proposal.memoryDir, ...file.split("/")));
  }
  for (const file of changes.deleted) removeMemoryFile(memoryDir, file);
  writeJson(path.join(proposal.dir, "proposal.json"), toRecord({ ...proposal, status: "applied", appliedAt: now }));
}

export function discardProposal(proposal: Proposal): void {
  writeJson(path.join(proposal.dir, "proposal.json"), toRecord({ ...proposal, status: "discarded" }));
}
