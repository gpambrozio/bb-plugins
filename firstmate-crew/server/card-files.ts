/**
 * A card's files: what the work on one task has left in the first mate's home, for the board's Files
 * button.
 *
 * Two sources, both confined to the home:
 *
 * 1. everything under `data/<task id>/`, the folder the charter gives each task (briefs, reports,
 *    checklists, screenshots, review passes), walked recursively within caps;
 * 2. every file path written in the card's own words — its backlog line, its crewmate's status line, a
 *    suggestion — that names an existing file in the home, such as a Done item's `data/<id>/report.md`.
 *
 * What is never listed, at any depth: a hidden name (a leading dot, so `.env` and `.git`), and names
 * that look like keys or credentials (`*.p8`, `*.pem`, `id_rsa`, `prod.env`…). A link is followed
 * only when its target is inside the home and is not itself hidden, and a folder already walked is not
 * walked again. The paths the board gets back are relative to the home, which is the first mate's
 * workspace, so bb opens them there (`app/card-files.tsx`).
 */
import { readdir, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative } from "node:path";

import { NO_FILES, type CardFile, type CardFiles } from "../shared/types";
import { cleanRelative } from "./files";

/** The folder the charter keeps each task's files in, relative to the home. */
export const TASK_FILES_ROOT = "data";

/** The most files one card lists; past it the card says there are more. */
export const MAX_CARD_FILES = 200;

/** How many folder entries one card's walk reads at most, hidden ones included. */
const MAX_ENTRIES = 2000;

/** How deep below `data/<task id>/` the walk goes. */
const MAX_DEPTH = 6;

/** How many paths written in a card's words are looked up. */
export const MAX_TEXT_PATHS = 20;

/** Names that look like keys, certificates or credentials. Hidden names (a leading dot) are refused before these. */
const SECRET_NAMES: readonly RegExp[] = [
  /\.(p8|p12|pfx|pem|key|keystore|jks|mobileprovision|ppk|kdbx|gpg|asc)$/i,
  /^id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/i,
  /(^|\.)env(\.[\w-]+)?$/i,
  /^(credentials|secrets?)(\.[\w-]+)?$/i,
  /^service[-_]?account.*\.json$/i,
];

/** A name the board never lists or opens: hidden, or a likely secret. */
export function isHiddenName(name: string): boolean {
  return name.startsWith(".") || SECRET_NAMES.some((pattern) => pattern.test(name));
}

/** A home-relative path every part of which may be shown. */
export function isShownPath(path: string): boolean {
  return path !== "" && path.split("/").every((part) => part !== "" && !isHiddenName(part));
}

/** A task id that names one folder under `data/`: the backlog's id shape, never `.`, `..` or hidden. */
export function isTaskId(id: string): boolean {
  return /^[\w.-]{1,64}$/.test(id) && !id.startsWith(".");
}

/**
 * The file names the first mate writes to instruct a crewmate (its brief, a relaunch's or a steer's
 * words, a review pass's request), as opposed to what the work produced.
 */
const INSTRUCTION_NAMES: readonly RegExp[] = [/^brief([-_.]|$)/i, /^relaunch([-_.]|$)/i, /^steer[-_]/i, /^pass-\d+-request([-_.]|$)/i];

export function fileKind(name: string): CardFile["kind"] {
  return INSTRUCTION_NAMES.some((pattern) => pattern.test(name)) ? "instruction" : "work";
}

/** Characters that end a path written in prose: spaces, brackets, quotes and list punctuation. */
const PATH_BREAKS = /[\s()[\]{}<>"'`,;|]+/;
/** What a path written in prose may end with that is not part of it: a full stop, a colon, a line number. */
const TRAILING = /(?::\d+(?::\d+)?|[.:!?]+)$/;
/** A token that looks like a file: a folder in it, or an extension of two or more letters and digits (not "e.g"). */
const FILE_LIKE = /\/|\.[A-Za-z][A-Za-z0-9]{1,9}$/;

/** The tokens in some prose that could be file paths, in order, without repeats; at most `MAX_TEXT_PATHS`. */
export function pathsInText(texts: ReadonlyArray<string | null>): string[] {
  const found: string[] = [];
  for (const text of texts) {
    if (text === null) continue;
    for (const raw of text.split(PATH_BREAKS)) {
      const token = raw.replace(/^@/, "").replace(TRAILING, "");
      if (token === "" || token.length > 400 || token.includes("://") || !FILE_LIKE.test(token)) continue;
      if (found.includes(token)) continue;
      found.push(token);
      if (found.length >= MAX_TEXT_PATHS) return found;
    }
  }
  return found;
}

function isInside(root: string, candidate: string): boolean {
  const between = relative(root, candidate);
  return between === "" || (!between.startsWith("..") && !isAbsolute(between));
}

async function realOrNull(path: string): Promise<string | null> {
  try {
    return await realpath(path);
  } catch {
    return null;
  }
}

/**
 * A path written in a card's words, as a path relative to the home, when it names a file the board may
 * show: relative to the home, absolute inside it, or under `~/`. Null for anything else — missing, a
 * folder, outside the home (also through a link), hidden, or a likely secret, by its own name or its
 * target's.
 */
export async function resolveWrittenPath(root: string, written: string): Promise<string | null> {
  let absolute: string;
  let asWritten: string | null = null;
  if (written.startsWith("~/")) absolute = join(homedir(), written.slice(2));
  else if (isAbsolute(written)) absolute = written;
  else {
    try {
      asWritten = cleanRelative(written);
    } catch {
      return null;
    }
    if (asWritten === "") return null;
    absolute = join(root, asWritten);
  }
  const real = await realOrNull(absolute);
  if (real === null || !isInside(root, real)) return null;
  const target = relative(root, real);
  const shown = asWritten ?? target;
  if (!isShownPath(shown) || !isShownPath(target)) return null;
  try {
    return (await stat(real)).isFile() ? shown : null;
  } catch {
    return null;
  }
}

interface Found {
  /** Relative to the home, as walked or written. */
  path: string;
  /** The file's real path, inside the home. */
  real: string;
}

/**
 * Every file under `data/<taskId>/`, depth first in name order, with `more` when a cap cut the walk
 * short. A task with no folder has no files.
 */
export async function walkTaskFolder(root: string, taskId: string): Promise<{ files: Found[]; more: boolean }> {
  const files: Found[] = [];
  if (!isTaskId(taskId)) return { files, more: false };
  const start = `${TASK_FILES_ROOT}/${taskId}`;
  const realStart = await realOrNull(join(root, start));
  // A task folder that is a link to the home itself, or to anything hidden, lists nothing.
  if (realStart === null || !isInside(root, realStart) || !isShownPath(relative(root, realStart))) return { files, more: false };
  if (!(await stat(realStart)).isDirectory()) return { files, more: false };

  const visited = new Set<string>([realStart]);
  const pending: Array<{ real: string; path: string; depth: number }> = [{ real: realStart, path: start, depth: 0 }];
  let entriesLeft = MAX_ENTRIES;
  while (pending.length > 0) {
    const folder = pending.pop();
    if (folder === undefined) break;
    let entries;
    try {
      entries = await readdir(folder.real, { withFileTypes: true });
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR") continue;
      throw error;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    const folders: Array<{ real: string; path: string; depth: number }> = [];
    for (const entry of entries) {
      if (entriesLeft-- <= 0) return { files, more: true };
      if (isHiddenName(entry.name)) continue;
      const path = `${folder.path}/${entry.name}`;
      let real = join(folder.real, entry.name);
      let isFolder = entry.isDirectory();
      let isFile = entry.isFile();
      if (entry.isSymbolicLink()) {
        const target = await realOrNull(real);
        if (target === null || !isInside(root, target) || !isShownPath(relative(root, target))) continue;
        const info = await stat(target).catch(() => null);
        if (info === null) continue;
        real = target;
        isFolder = info.isDirectory();
        isFile = info.isFile();
      }
      if (isFile) {
        files.push({ path, real });
        if (files.length >= MAX_CARD_FILES) return { files, more: true };
      } else if (isFolder && folder.depth < MAX_DEPTH && !visited.has(real)) {
        visited.add(real);
        folders.push({ real, path, depth: folder.depth + 1 });
      }
    }
    // Reversed onto the stack, so the walk visits the folders in name order.
    pending.push(...folders.reverse());
  }
  return { files, more: false };
}

/** What a card is asked about: its task (for `data/<task>/`) and paths written in its words. */
export interface CardFilesQuery {
  taskId: string | null;
  /** Paths as written; the board's own query sends back the home-relative ones the fleet found. */
  paths: readonly string[];
}

async function collect(home: string, query: CardFilesQuery): Promise<{ found: Found[]; more: boolean; written: string[] }> {
  // A home not made yet has no files, rather than an error on every card at every refresh.
  const root = await realOrNull(home);
  if (root === null) return { found: [], more: false, written: [] };
  const walked = query.taskId === null ? { files: [], more: false } : await walkTaskFolder(root, query.taskId);
  const seen = new Set(walked.files.map((file) => file.path));
  const found = [...walked.files];
  const written: string[] = [];
  for (const path of query.paths.slice(0, MAX_TEXT_PATHS)) {
    const shown = await resolveWrittenPath(root, path);
    if (shown === null) continue;
    written.push(shown);
    if (seen.has(shown)) continue;
    seen.add(shown);
    found.push({ path: shown, real: join(root, shown) });
  }
  return { found, more: walked.more, written };
}

/**
 * What the board carries for a card: its task id when it names a folder, the paths written in its words
 * that are files, and how many files it has (0 draws no button). Reads no file's size or time.
 */
export async function summarizeCardFiles(home: string, taskId: string | null, texts: ReadonlyArray<string | null>): Promise<CardFiles> {
  const usableTask = taskId !== null && isTaskId(taskId) ? taskId : null;
  const { found, more, written } = await collect(home, { taskId: usableTask, paths: pathsInText(texts) });
  if (found.length === 0) return NO_FILES;
  return { taskId: usableTask, paths: written, count: found.length, more };
}

/**
 * The card's files as the popover lists them, newest first. A file that went away since it was found is
 * left out.
 */
export async function listCardFiles(home: string, query: CardFilesQuery): Promise<{ files: CardFile[]; more: boolean }> {
  const { found, more } = await collect(home, query);
  const files: CardFile[] = [];
  for (const { path, real } of found) {
    const info = await stat(real).catch(() => null);
    if (info === null || !info.isFile()) continue;
    const name = basename(path);
    files.push({ path, name, folder: dirname(path), size: info.size, modifiedMs: Math.floor(info.mtimeMs), kind: fileKind(name) });
  }
  files.sort((a, b) => b.modifiedMs - a.modifiedMs || a.path.localeCompare(b.path));
  return { files, more };
}
