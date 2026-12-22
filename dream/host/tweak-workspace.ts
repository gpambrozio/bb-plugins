/**
 * The working directory of a thread the owner opens to tweak a waiting dry run (server/tweak.ts). It is
 * a folder of its own rather than the project's checkout, for what Claude Code ties to a session's
 * folder:
 *
 * - its transcripts land in this folder's own `~/.claude/projects/<slug>`, which belongs to no project,
 *   so the thread's sessions never count toward the project's next dream, whatever becomes of the
 *   thread (a cleared context, a deletion), as a dream's own do not;
 * - `autoMemoryEnabled: false` keeps the session from loading or saving auto memory: one in the checkout
 *   would write the very memory folder the dry run is measured against.
 *
 * The one permission it adds is reading: the project's checkout, which a thread there would have, and
 * what tells where a warning comes from (the memory, the dream's copy, the backups, the sessions), so
 * looking into one before the first message does not stop to ask. It is not a guard: unlike a dream's,
 * the thread has the owner in it, and bb's usual permissions apply.
 */
import { mkdirSync, rmSync } from "node:fs";
import path from "node:path";

import { ruleSpelling, writeAtomic } from "./workspace";

/** Where the agent writes the texts it hands to `bb dream edit-file`; emptied once the dry run is applied or discarded. */
const DRAFTS = "drafts";

/** Makes the folder ready, keeping what is in it: the thread may be reopened. */
export function writeTweakWorkspace(dir: string, readable: readonly string[]): { draftsDir: string } {
  const draftsDir = path.join(dir, DRAFTS);
  mkdirSync(draftsDir, { recursive: true });
  const settings = { autoMemoryEnabled: false, permissions: { allow: readable.map((folder) => `Read(${ruleSpelling(folder)}/**)`) } };
  writeAtomic(path.join(dir, ".claude", "settings.json"), `${JSON.stringify(settings, null, 2)}\n`);
  return { draftsDir };
}

/** Removes the drafts, which hold memory text; answers why it could not, for the log, and never throws. */
export function clearDrafts(dir: string): string | null {
  try {
    rmSync(path.join(dir, DRAFTS), { recursive: true, force: true });
    return null;
  } catch (error) {
    return `Could not remove the drafts in ${path.join(dir, DRAFTS)} (${error instanceof Error ? error.message : String(error)}).`;
  }
}
