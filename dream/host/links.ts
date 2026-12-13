/**
 * Links between memory files that a dream left pointing at nothing.
 *
 * Claude Code's memories link two ways: a Markdown link to a file (`[Title](file.md)`, as `MEMORY.md`
 * does) and a `[[name]]` link to another memory, by its front matter `name:` or its file name. The
 * memory format allows a `[[name]]` with no memory yet (it marks one worth writing), so a `[[name]]`
 * only counts as dangling when it names a memory that existed before the dream and is gone after: one
 * the dream deleted or renamed. A Markdown link to a `.md` file always names a file, so one whose file
 * is missing counts whenever it is found. Links inside code (fenced blocks, inline spans) are examples,
 * not links, and are left out.
 */
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";

import { markdownFiles, nameKeyAt, sameEntry } from "./snapshot";

export interface DanglingLink {
  /** The memory file holding the link, relative to the memory folder. */
  file: string;
  /** The link as written: `[[name]]` or the Markdown link's target. */
  link: string;
}

/** Files larger than this are not scanned; memory files are far smaller. */
const MAX_SCAN_BYTES = 1024 * 1024;

function readText(file: string): string | null {
  try {
    const text = readFileSync(file, "utf8");
    return text.length > MAX_SCAN_BYTES ? null : text;
  } catch {
    return null;
  }
}

/** The text without fenced code blocks and inline code spans, whose links are examples. */
function withoutCode(text: string): string {
  return text.replace(/^(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^\1[^\n]*$|(?![\s\S]))/gm, "").replace(/`[^`\n]*`/g, "");
}

function frontMatterName(text: string): string | null {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!match) return null;
  const name = /^name:\s*(.+?)\s*$/m.exec(match[1]);
  return name ? name[1].replace(/^["']|["']$/g, "") : null;
}

/** The memory files a scan reads: a folder's, or a folder's with some files replaced or removed. */
export interface MemoryFiles {
  /** The `.md` files, relative to the folder, sorted. */
  list(): string[];
  read(file: string): string | null;
  exists(file: string): boolean;
}

export function folderFiles(dir: string): MemoryFiles {
  return {
    list: () => markdownFiles(dir),
    read: (file) => readText(path.join(dir, ...file.split("/"))),
    exists: (file) => existsSync(path.join(dir, ...file.split("/"))),
  };
}

/**
 * Which of several names of one file (hard links) the disk's own lookup of `part` goes through, as
 * `realpath` spells it (`straße.md` for `strasse.md`, beside a `street.md` link); undefined when that
 * is none of them.
 */
function resolvedName(folder: string, part: string, names: readonly string[]): string | undefined {
  try {
    const name = path.basename(realpathSync.native(path.join(folder, part)));
    return names.includes(name) ? name : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The folder entry `file` reaches, spelled as the folder lists it (`straße.md` for `strasse.md` on
 * macOS), or `file` itself when it reaches none. An entry spelled as asked, or the same by `key`, wins
 * over another name of the same file (a hard link); when several names share the file and none is
 * spelled so, the one the disk's lookup goes through (`resolvedName`), else `file`.
 */
function entryOf(dir: string, file: string, key: (name: string) => string): string {
  let folder = dir;
  const parts: string[] = [];
  for (const part of file.split("/")) {
    let names: string[];
    try {
      names = readdirSync(folder);
    } catch {
      return file;
    }
    const sameFile = names.includes(part) ? [part] : names.filter((other) => sameEntry(path.join(folder, other), path.join(folder, part)));
    const spelled = sameFile.filter((other) => key(other) === key(part));
    const name = sameFile.length === 1 ? sameFile[0] : spelled.length === 1 ? spelled[0] : resolvedName(folder, part, sameFile);
    if (name === undefined) return file;
    parts.push(name);
    folder = path.join(folder, name);
  }
  return parts.join("/");
}

/**
 * `dir`'s files with `overlay` over them: a text replaces the file (or adds it), null removes it. What
 * a dry run's proposal leaves once the owner's edits are applied, without writing it anywhere.
 */
export function overlayFiles(dir: string, overlay: Readonly<Record<string, string | null>>): MemoryFiles {
  const folder = folderFiles(dir);
  // A link names a file as the disk resolves it: on macOS `PRIVATE.md` is `private.md`, so an
  // overlaid file answers under every spelling the disk would take for it.
  const key = nameKeyAt(dir);
  // Removals first, so a written file wins its key: a rename that only changes case (`notes.md` to
  // `Notes.md`) leaves the new spelling's text, not the old one's removal.
  const files = Object.keys(overlay).sort((a, b) => Number(overlay[a] !== null) - Number(overlay[b] !== null));
  const byKey = new Map(files.map((file) => [key(file), file]));
  const overlaid = (file: string) => byKey.get(key(file));
  // A link target spelled in a way the comparison misses (`strasse.md` for `straße.md`) is matched by
  // the entry it reaches. Only for a target that exists and is no overlaid name: listed files are read
  // by their own spelling, so a scan does not list the folder once per note.
  const target = (file: string) => overlaid(file) ?? (folder.exists(file) ? overlaid(entryOf(dir, file, key)) : undefined);
  return {
    list: () => {
      const files = new Set(folder.list());
      for (const [file, text] of Object.entries(overlay)) {
        if (text === null) files.delete(file);
        else files.add(file);
      }
      return [...files].sort();
    },
    read: (file) => {
      const name = overlaid(file);
      return name !== undefined ? overlay[name] : folder.read(file);
    },
    exists: (file) => {
      const name = target(file);
      return name !== undefined ? overlay[name] !== null : folder.exists(file);
    },
  };
}

function filesOf(source: string | MemoryFiles): MemoryFiles {
  return typeof source === "string" ? folderFiles(source) : source;
}

/** Every name a `[[name]]` link may use for the folder's memories: front matter names and file names. */
export function memoryNames(source: string | MemoryFiles): string[] {
  const files = filesOf(source);
  const names = new Set<string>();
  for (const file of files.list()) {
    const stem = file.slice(0, -".md".length);
    names.add(stem);
    names.add(path.posix.basename(stem));
    const text = files.read(file);
    const name = text === null ? null : frontMatterName(text);
    if (name) names.add(name);
  }
  return [...names].sort();
}

function wikiTarget(raw: string): string {
  // `[[name|label]]` and `[[name#section]]` name the memory before the `|` or `#`.
  return raw.split(/[|#]/)[0].trim().replace(/\.md$/, "");
}

/** A Markdown link's target as a path in the folder, or null for a URL, an anchor or a non-`.md` file. */
function markdownTarget(raw: string, from: string): string | null {
  let target = raw.trim();
  if (target.startsWith("<") && target.endsWith(">")) target = target.slice(1, -1);
  if (target === "" || target.startsWith("#") || /^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith("/")) return null;
  target = target.split(/[?#]/)[0];
  try {
    target = decodeURIComponent(target);
  } catch {
    // Left as written.
  }
  if (!target.toLowerCase().endsWith(".md")) return null;
  const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(from), target));
  return resolved.startsWith("../") || resolved === ".." ? null : resolved;
}

/**
 * The links in the memory files that point at nothing: Markdown links to a missing `.md` file, and
 * `[[name]]` links to a memory named in `namesBefore` that the files no longer have.
 */
export function danglingLinks(source: string | MemoryFiles, namesBefore: readonly string[]): DanglingLink[] {
  const memory = filesOf(source);
  const files = memory.list();
  const present = new Set(files);
  const namesAfter = new Set(memoryNames(memory));
  const before = new Set(namesBefore);
  const found: DanglingLink[] = [];
  for (const file of files) {
    const text = memory.read(file);
    if (text === null) continue;
    const prose = withoutCode(text);
    const seen = new Set<string>();
    const add = (link: string) => {
      if (seen.has(link)) return;
      seen.add(link);
      found.push({ file, link });
    };
    for (const match of prose.matchAll(/\[\[([^\]\n]+)\]\]/g)) {
      const name = wikiTarget(match[1]);
      if (name !== "" && before.has(name) && !namesAfter.has(name)) add(`[[${match[1]}]]`);
    }
    for (const match of prose.matchAll(/\]\(\s*(<[^>\n]*>|[^)\s]+)(?:\s+(?:"[^"\n]*"|'[^'\n]*'))?\s*\)/g)) {
      const target = markdownTarget(match[1], file);
      if (target !== null && !present.has(target) && !memory.exists(target)) add(match[1]);
    }
  }
  return found;
}
