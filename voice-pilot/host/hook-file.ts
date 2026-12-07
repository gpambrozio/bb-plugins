/**
 * The settings' hook editor, on the machine whose hook it is: loads the hook file that runs there and saves it
 * back. Only files in `~/.config/voice-pilot/` with one of `HOOK_NAMES` are read or written, never a path
 * from a caller. It writes only when the file on disk still has the hash it was loaded with, and only a file it
 * may write (opened for writing, never created); otherwise it reports a conflict or the refusal and writes nothing.
 *
 * A save never touches the old script until the new one is whole: it writes the new text to a file of its own
 * beside the real file (a link's target, so a link stays a link), with the old file's mode, reads it back to
 * check every byte landed, and only then renames it over the real file. Truncating in place first once meant a
 * full disk or a short write left an empty or partial hook, reported as saved (astra review 2, pass 1, finding 15).
 *
 * Saves to one file run one at a time, and each reads and compares through one open descriptor of the file that
 * is already there, and renames only while the path still names that same file: two windows saving the same
 * loaded text once both passed the check and one edit was lost, and a path looked up twice could be replaced in
 * between (review pass 3). Right before the rename it checks the file's bytes, size and times once more: another
 * editor saving in place keeps the same file, and its edit was once renamed away unseen (astra review 2, pass 2,
 * finding 25). Another process can still write in the instant between that check and the rename; nothing short of
 * a lock every editor honours closes it.
 *
 * A rename makes a new file, so it would cut a hard link (a hook linked from a dotfiles checkout stops following
 * it) and drop an access control list. A file with either is not saved, and the editor says why (finding 26).
 */
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { open, readFile, realpath, rename, stat, unlink, type FileHandle } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";

import { HOOK_DIR, HOOK_EDIT_MAX, type HookFileRead, type HookName, type HookWrite, type HookWriteResult } from "../shared/hooks";
import { hookStatus } from "./run-hook";

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function fileOf(name: HookName, home: string): string {
  return join(home, ...HOOK_DIR.split("/"), name);
}

/** The bytes of `file`, or null when there is no such file. */
async function bytesOf(file: string): Promise<Buffer | null> {
  try {
    return await readFile(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/** The hook file that runs here (the first of `HOOK_NAMES`), as text with its hash. */
export async function readHookFile(home: string = homedir()): Promise<HookFileRead> {
  const status = await hookStatus(home);
  if (!status.present || status.path === undefined) return { kind: "missing" };
  const name = status.path.split("/").at(-1) as HookName;
  let bytes: Buffer | null;
  try {
    if ((await stat(status.path)).size > HOOK_EDIT_MAX) return { kind: "unsupported", name, reason: `It is larger than ${HOOK_EDIT_MAX / 1024} KB.` };
    bytes = await bytesOf(status.path);
  } catch (error) {
    return { kind: "unsupported", name, reason: `It could not be read: ${reasonOf(error)}` };
  }
  if (bytes === null) return { kind: "missing" };
  const content = bytes.toString("utf8");
  if (!Buffer.from(content, "utf8").equals(bytes)) return { kind: "unsupported", name, reason: "It is not UTF-8 text." };
  return { kind: "text", name, path: status.path, content, sha256: sha256(bytes), executable: status.executable };
}

/** The save under way to each file, so the next waits for it. */
const saving = new Map<string, Promise<unknown>>();

/** How a save writes bytes to a file: `FileHandle.write`, replaced in tests to fail part way. */
export type WriteBytes = (handle: FileHandle, bytes: Uint8Array, offset: number) => Promise<number>;
const writeBytes: WriteBytes = async (handle, bytes, offset) => (await handle.write(bytes, offset, bytes.length - offset, offset)).bytesWritten;

/** Whether `path` has an access control list, by `ls`: macOS lists its entries with `-e`, Linux marks it `+`. */
export type HasAcl = (path: string) => Promise<boolean>;
const hasAcl: HasAcl = (path) =>
  new Promise((resolve, reject) => {
    const darwin = process.platform === "darwin";
    execFile("ls", darwin ? ["-lde", "--", path] : ["-ld", "--", path], { timeout: 5_000 }, (error, stdout) => {
      if (error !== null) reject(new Error(`Its permissions could not be checked: ${reasonOf(error)}`));
      else resolve(darwin ? /\n\s*\d+: /u.test(stdout) : /^\S{10}\+/u.test(stdout));
    });
  });

/** What a save does to the disk, replaced in tests. */
export interface SaveIo {
  write: WriteBytes;
  hasAcl: HasAcl;
}

/** Saves `content` to hook file `name` when it still has `expectedSha256`; keeps its mode. */
export function writeHookFile(input: HookWrite, home: string = homedir(), io: Partial<SaveIo> = {}): Promise<HookWriteResult> {
  const write = io.write ?? writeBytes;
  const acl = io.hasAcl ?? hasAcl;
  // The limit the editor loads by is bytes on disk, not characters: a save past it would report success and then
  // not load again (astra review pass 3, finding 24). Nothing is touched; the draft stays open.
  const bytes = Buffer.byteLength(input.content, "utf8");
  if (bytes > HOOK_EDIT_MAX) {
    return Promise.resolve({ outcome: "failed", reason: `It would be ${Math.ceil(bytes / 1024)} KB, and the editor takes at most ${HOOK_EDIT_MAX / 1024} KB. Nothing was saved.` });
  }
  const file = fileOf(input.name, home);
  const before = saving.get(file) ?? Promise.resolve();
  const run = before.then(() => writeNow(input, file, write, acl));
  const settled = run.catch(() => undefined);
  saving.set(file, settled);
  void settled.then(() => {
    if (saving.get(file) === settled) saving.delete(file);
  });
  return run;
}

async function writeNow(input: HookWrite, file: string, write: WriteBytes, acl: HasAcl): Promise<HookWriteResult> {
  let handle: FileHandle;
  try {
    // "r+" opens the file that is there, following a link to it, and never makes one; a file this user may not
    // write is refused here, as it would be in place.
    handle = await open(file, "r+");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { outcome: "conflict", currentSha256: null };
    return { outcome: "failed", reason: reasonOf(error) };
  }
  let temp: string | null = null;
  try {
    const currentSha256 = sha256(await handle.readFile());
    if (currentSha256 !== input.expectedSha256) return { outcome: "conflict", currentSha256 };
    const held = await handle.stat();
    const mode = held.mode & 0o7777;
    const bytes = Buffer.from(input.content, "utf8");
    const real = await realpath(file);
    if (held.nlink > 1) {
      return { outcome: "failed", reason: "It has other hard links (from a dotfiles folder, say), and saving here would cut them. Edit it where it is kept. Nothing was saved." };
    }
    if (await acl(real)) {
      return { outcome: "failed", reason: "It has an access control list, which saving here would drop. Edit it in another editor. Nothing was saved." };
    }
    temp = join(dirname(real), `.${basename(real)}.voice-pilot-${randomUUID().slice(0, 8)}.tmp`);
    const out = await open(temp, "wx", 0o600);
    try {
      for (let offset = 0; offset < bytes.length; ) {
        const written = await write(out, bytes, offset);
        if (written <= 0) throw new Error(`Only ${offset} of ${bytes.length} bytes could be written.`);
        offset += written;
      }
      await out.sync();
      await out.chmod(mode);
    } finally {
      await out.close().catch(() => undefined);
    }
    const landed = await readFile(temp);
    if (!landed.equals(bytes)) throw new Error(`The new script did not land whole (${landed.length} of ${bytes.length} bytes).`);
    // Renamed over the real file only while the path still names the file whose hash was checked, and that file
    // is still as it was then: an editor saving in place keeps the file and changes its bytes and times.
    const now = await stat(real).catch(() => null);
    const nowSha = now === null ? null : sha256(await readFile(real));
    if (now === null || now.ino !== held.ino || now.dev !== held.dev || now.size !== held.size || now.mtimeMs !== held.mtimeMs || now.ctimeMs !== held.ctimeMs || nowSha !== currentSha256) {
      return { outcome: "conflict", currentSha256: nowSha };
    }
    await rename(temp, real);
    temp = null;
    return { outcome: "written", sha256: sha256(bytes), executable: (mode & 0o111) !== 0 };
  } catch (error) {
    return { outcome: "failed", reason: `${reasonOf(error).slice(0, 260)} The script was left as it was.` };
  } finally {
    await handle.close().catch(() => undefined);
    if (temp !== null) await unlink(temp).catch(() => undefined);
  }
}

/** An error in a line: its code and message, never a stack. */
function reasonOf(error: unknown): string {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  const message = error instanceof Error ? error.message : String(error);
  return (code !== undefined && !message.includes(code) ? `${code}: ${message}` : message).slice(0, 280);
}
