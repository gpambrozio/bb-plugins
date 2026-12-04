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
 * that look like keys or credentials (`*.p8`, `*.pem`, `id_rsa`, `id_ed25519_sk`, `prod.env`, a name with
 * the word "credentials" or "secrets" in it…), files and folders alike. A link is followed
 * only when its target is inside the home and is not itself hidden, and a folder already walked is not
 * walked again. The paths the board gets back are relative to the home, which is the first mate's
 * workspace, so bb opens them there (`app/card-files.tsx`).
 */
import type { Dirent } from "node:fs";
import { opendir, realpath, stat } from "node:fs/promises";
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
  // OpenSSH's key files, security-key (`_sk`) ones included.
  /^id_(rsa|dsa|ecdsa|ed25519)(_sk)?(\.pub)?$/i,
  /(^|\.)env(\.[\w-]+)?$/i,
  // "credential(s)" or "secret(s)" as a word of the name, between any characters that are not letters or
  // digits: `credentials.backup.json`, `prod-credentials`, `Production secrets.json`, `secrets (prod)/`;
  // not `secretary-notes.md` or `credentialing.md`.
  /(^|[^a-z0-9])(credentials?|secrets?)([^a-z0-9]|$)/i,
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

/** A span that ends in a file extension: a file name, whatever spaces or brackets it has. */
const ENDS_LIKE_FILE = /\.[A-Za-z][A-Za-z0-9]{1,9}$/;
/** Text set off in backticks or quotes (an apostrophe inside a word is not a quote). */
const QUOTED = /`([^`\n]+)`|"([^"\n]+)"|“([^”\n]+)”|(?<!\w)'([^'\n]+)'(?!\w)/g;

/**
 * The destinations of the Markdown links in a text (`[report](notes/Final report (v2).md)`, `[x](<a b.md>)`),
 * parentheses balanced and a title dropped, each with where its link ends in the text.
 */
function linkDestinations(text: string): Array<{ value: string; start: number; end: number }> {
  const found: Array<{ value: string; start: number; end: number }> = [];
  let at = text.indexOf("](");
  while (at !== -1) {
    const start = at + 2;
    let end = -1;
    let value = "";
    if (text[start] === "<") {
      const close = text.indexOf(">", start);
      if (close !== -1 && !text.slice(start, close).includes("\n")) {
        value = text.slice(start + 1, close);
        end = text.indexOf(")", close);
      }
    } else {
      let depth = 0;
      for (let index = start; index < text.length; index += 1) {
        const char = text[index];
        if (char === "\n") break;
        if (char === "(") depth += 1;
        else if (char === ")") {
          if (depth === 0) {
            end = index;
            break;
          }
          depth -= 1;
        }
      }
      if (end !== -1) value = text.slice(start, end).replace(/\s+("[^"]*"|'[^']*')$/, "");
    }
    if (end === -1) {
      at = text.indexOf("](", start);
      continue;
    }
    found.push({ value, start: at, end: end + 1 });
    at = text.indexOf("](", end + 1);
  }
  return found;
}

/** A path written in a card's words, and what to try in its place when it names no file. */
export interface PathCandidate {
  path: string;
  /**
   * For a span set off whole (`"Read notes/report.md"`), its prose tokens (`notes/report.md`): tried only
   * when the whole span is no file, so an existing file name with spaces wins over its pieces.
   */
  pieces: string[];
}

/**
 * The spans a text sets off — a Markdown link's destination, text in backticks or quotes — keeping their
 * spaces and parentheses, and the text left for prose without those that end like a file name (whose
 * pieces are tried only as the span's fallback). A quoted sentence that does not end like a file name
 * stays in the prose, which finds the paths in it.
 */
function setOffPaths(text: string): { spans: string[]; prose: string } {
  const spans: string[] = [];
  let prose = text;
  const blank = (start: number, end: number) => {
    prose = prose.slice(0, start) + " ".repeat(end - start) + prose.slice(end);
  };
  for (const link of linkDestinations(text)) {
    spans.push(link.value);
    blank(link.start, link.end);
  }
  for (const match of prose.matchAll(QUOTED)) {
    const value = (match[1] ?? match[2] ?? match[3] ?? match[4] ?? "").trim();
    if (ENDS_LIKE_FILE.test(value)) {
      spans.push(value);
      blank(match.index, match.index + match[0].length);
    } else if (!/\s/.test(value)) spans.push(value);
  }
  return { spans, prose };
}

/** The tokens of some prose that look like files, without the punctuation around them. */
function proseTokens(prose: string): string[] {
  return prose.split(PATH_BREAKS).map((raw) => raw.replace(/^@/, "").replace(TRAILING, ""));
}

function looksLikePath(path: string): boolean {
  return path !== "" && path.length <= 400 && !path.includes("://") && FILE_LIKE.test(path);
}

/**
 * The paths in some texts that could be files, in order, without repeats; at most `MAX_TEXT_PATHS`. What a
 * text sets off (`setOffPaths`) comes first, whole, with its own tokens as its fallback; then the tokens
 * of the prose around it.
 */
export function pathCandidates(texts: ReadonlyArray<string | null>): PathCandidate[] {
  const found: PathCandidate[] = [];
  const seen = new Set<string>();
  /** True once the cap is reached. */
  const add = (candidate: string, pieces: string[]): boolean => {
    const path = candidate.replace(/^@/, "");
    if (!looksLikePath(path) || seen.has(path)) return false;
    seen.add(path);
    found.push({ path, pieces: pieces.filter((piece) => piece !== path && looksLikePath(piece)) });
    return found.length >= MAX_TEXT_PATHS;
  };
  for (const text of texts) {
    if (text === null) continue;
    const { spans, prose } = setOffPaths(text);
    for (const span of spans) {
      const path = span.trim().replace(/:\d+(?::\d+)?$/, "");
      if (add(path, [...new Set(proseTokens(path))])) return found;
    }
    for (const token of proseTokens(prose)) if (add(token, [])) return found;
  }
  return found;
}

/** The paths of `pathCandidates`, whole. */
export function pathsInText(texts: ReadonlyArray<string | null>): string[] {
  return pathCandidates(texts).map((candidate) => candidate.path);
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

/** How the walk opens a folder; a test counts what it reads. */
export type OpenDir = (path: string) => Promise<AsyncIterable<Dirent>>;

/**
 * At most `limit` entries of a folder, streamed so that a huge folder is not read whole, with `cut` when
 * there were more. Null for a folder that went away.
 */
async function readFolder(openDir: OpenDir, path: string, limit: number): Promise<{ entries: Dirent[]; cut: boolean } | null> {
  const entries: Dirent[] = [];
  try {
    // Leaving the loop early closes the folder.
    for await (const entry of await openDir(path)) {
      if (entries.length >= limit) return { entries, cut: true };
      entries.push(entry);
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return null;
    throw error;
  }
  return { entries, cut: false };
}

/**
 * Every file under `data/<taskId>/`, depth first in name order, with `more` when a cap cut the walk
 * short. A task with no folder has no files. No folder is read past the entries the walk has left, so the
 * board's refresh costs no more for a folder of a hundred thousand files than for one of two thousand; a
 * folder cut short lists the files of what was read, in name order.
 */
export async function walkTaskFolder(
  root: string,
  taskId: string,
  openDir: OpenDir = opendir,
): Promise<{ files: Found[]; more: boolean }> {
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
    const read = await readFolder(openDir, folder.real, entriesLeft);
    if (read === null) continue;
    const entries = read.entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    entriesLeft -= entries.length;
    const folders: Array<{ real: string; path: string; depth: number }> = [];
    for (const entry of entries) {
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
    if (read.cut) return { files, more: true };
    // Reversed onto the stack, so the walk visits the folders in name order.
    pending.push(...folders.reverse());
    if (entriesLeft <= 0 && pending.length > 0) return { files, more: true };
  }
  return { files, more: false };
}

/** What a card is asked about: its task (for `data/<task>/`) and paths written in its words. */
export interface CardFilesQuery {
  taskId: string | null;
  /** Paths as written; the board's own query sends back the home-relative ones the fleet found. */
  paths: readonly string[];
}

async function collect(
  home: string,
  taskId: string | null,
  candidates: readonly PathCandidate[],
): Promise<{ found: Found[]; more: boolean; written: string[] }> {
  // A home not made yet has no files, rather than an error on every card at every refresh.
  const root = await realOrNull(home);
  if (root === null) return { found: [], more: false, written: [] };
  const walked = taskId === null ? { files: [], more: false } : await walkTaskFolder(root, taskId);
  const seen = new Set(walked.files.map((file) => file.path));
  const found = [...walked.files];
  const written: string[] = [];
  const keep = (shown: string) => {
    if (!written.includes(shown)) written.push(shown);
    if (seen.has(shown)) return;
    seen.add(shown);
    found.push({ path: shown, real: join(root, shown) });
  };
  // One budget for every written path a card keeps, whole or a fallback piece, so the board's summary and
  // the popover's read (which sends the summary's paths back) find the same files, within the contract.
  const full = () => written.length >= MAX_TEXT_PATHS;
  for (const candidate of candidates.slice(0, MAX_TEXT_PATHS)) {
    if (full()) break;
    const whole = await resolveWrittenPath(root, candidate.path);
    if (whole !== null) {
      keep(whole);
      continue;
    }
    for (const piece of candidate.pieces.slice(0, MAX_TEXT_PATHS)) {
      if (full()) break;
      const shown = await resolveWrittenPath(root, piece);
      if (shown !== null) keep(shown);
    }
  }
  // A card whose words fill the budget may name more files; the summary and the popover both say so.
  return { found, more: walked.more || full(), written };
}

/**
 * What the board carries for a card: its task id when it names a folder, the paths written in its words
 * that are files, and how many files it has (0 draws no button). Reads no file's size or time.
 */
export async function summarizeCardFiles(home: string, taskId: string | null, texts: ReadonlyArray<string | null>): Promise<CardFiles> {
  const usableTask = taskId !== null && isTaskId(taskId) ? taskId : null;
  const { found, more, written } = await collect(home, usableTask, pathCandidates(texts));
  if (found.length === 0) return NO_FILES;
  return { taskId: usableTask, paths: written, count: found.length, more };
}

/**
 * The card's files as the popover lists them, newest first. A file that went away since it was found is
 * left out.
 */
export async function listCardFiles(home: string, query: CardFilesQuery): Promise<{ files: CardFile[]; more: boolean }> {
  const { found, more } = await collect(home, query.taskId, query.paths.map((path) => ({ path, pieces: [] })));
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
