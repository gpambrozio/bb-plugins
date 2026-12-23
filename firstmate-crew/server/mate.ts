/**
 * The first mate: launching one, adopting one, releasing it, and carrying the captain's words to it.
 * Restarting it, which starts a new first mate in a new thread, is `restart.ts`.
 *
 * The plugin never dispatches a crewmate. It gives the first mate a home and a charter and starts it
 * there; from then on the first mate owns intake, dispatch and supervision, with bb's own tools.
 *
 * The first mate is found only by the id in the store (`store.ts`). It is seeded with
 * `{ role: "first-mate" }` metadata for display, never for lookup, so a released first mate stays
 * released.
 */
import { mkdir } from "node:fs/promises";

import { CREW_METADATA } from "../shared/types";
import { sendCompactingIfDueLocked, type CompactFirstDeps } from "./compact-first";
import { canonicalPath } from "./files";
import { prepareHome, readOpening } from "./home";
import type { Log } from "./log";
import type { ProjectsPort, SpawnArgs, ThreadInfo, ThreadsPort } from "./ports";
import { serialized } from "./serialize";
import { autoCompactRules, homeConfig, homePath, type FirstmateSettings } from "./settings";
import type { Store } from "./store";
import { TEMPLATES, message } from "./templates";

export const MATE_TITLE = "First mate";
/** The bb project the home is registered as. */
export const PROJECT_NAME = "FirstMate";

export interface MateDeps {
  threads: ThreadsPort;
  projects: ProjectsPort;
  store: Store;
  settings: () => Promise<FirstmateSettings>;
  log: Log;
}

/** What a send to the first mate or a crewmate consults to compact first (`compact-first.ts`). */
export function compactFirstDeps(deps: MateDeps): CompactFirstDeps {
  return {
    threads: deps.threads,
    store: deps.store,
    rules: async () => autoCompactRules(await deps.settings()),
    now: Date.now,
    log: deps.log,
    withMateLock,
  };
}

/**
 * Every change of first mate — a launch, restart, adoption or release — runs under this key. The
 * "already aboard" check reads the store, which is only written once the thread exists, so two
 * launches that overlap (a double press, two windows) would both pass it, and an adoption or release
 * landing mid-launch would be overwritten by it. Every client reaches this one plugin instance, so
 * holding the change here makes the second one wait for the first — and then refuse.
 */
const MATE_LOCK = "mate";

/** Runs `work` under the `mate` lock, so it cannot interleave with a launch, restart or Compact. */
export function withMateLock<T>(work: () => Promise<T>): Promise<T> {
  return serialized(MATE_LOCK, work);
}

const NO_MATE = "No first mate aboard. Launch one in FirstMate settings.";
const ARCHIVED_MATE = "The first mate's thread is archived. Unarchive it, or launch a new first mate in FirstMate settings.";

function aboard(mate: ThreadInfo): Error {
  return new Error(`A first mate is already aboard (${mate.id}). Release it first.`);
}

function reason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Runs one step of a launch or restart, naming the step in the error when it fails. */
export async function step<T>(what: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    throw new Error(`${what}: ${reason(error)}`, { cause: error });
  }
}

/** The stored first mate, or null when none is stored or the stored thread is gone (deleted or archived). */
export async function resolveMate(deps: MateDeps): Promise<ThreadInfo | null> {
  const id = await deps.store.mateThreadId();
  return id === null ? null : deps.threads.get(id);
}

/** The first mate, or a sentence saying there is none, or that it is archived, and what to do. */
export async function requireMate(deps: MateDeps): Promise<ThreadInfo> {
  const mate = await resolveMate(deps);
  if (mate !== null) return mate;
  const id = await deps.store.mateThreadId();
  if (id !== null && (await deps.threads.presence(id))?.archived === true) throw new Error(ARCHIVED_MATE);
  throw new Error(NO_MATE);
}

/**
 * The home every operation on the crew works in: the first mate's own workspace while one is aboard, so
 * a home setting changed since its launch cannot mix another home's backlog, charter, watches or notes
 * with this crew. With no first mate, or one whose workspace is not on this machine, it is the setting,
 * which otherwise names only where the next launch or adoption goes.
 */
export async function activeHome(deps: MateDeps): Promise<string> {
  const mate = await resolveMate(deps);
  if (mate !== null && mate.environmentId !== null) {
    const workspace = await deps.threads.workspacePath(mate.environmentId);
    if (workspace !== null) return workspace;
  }
  return homePath((await deps.settings()).homeDirectory);
}

/** The home, created if missing and prepared (`home.ts`) with the current settings. */
export async function readyHome(settings: FirstmateSettings, home: string = homePath(settings.homeDirectory)): Promise<string> {
  await step(`The home ${home} could not be prepared`, async () => {
    await mkdir(home, { recursive: true });
    await prepareHome(home, homeConfig(settings));
  });
  return home;
}

export interface LaunchOptions {
  /**
   * The first-run guide's launch: the opening is followed by `templates/messages/first-session.md`,
   * which asks the first mate to walk a new captain through their first session.
   */
  firstSession?: boolean;
}

/** A new first mate's first message: the captain's opening, and the first-session guide when asked for. */
async function openingPrompt(home: string, options: LaunchOptions): Promise<string> {
  const opening = await readOpening(home);
  return options.firstSession === true ? `${opening}\n\n${await message(TEMPLATES.firstSession)}` : opening;
}

/**
 * Prepares the home, registers it as the FirstMate project (or finds the project already there), and
 * starts a pinned first mate in it with the captain's opening. Refused when a first mate is already
 * aboard, so a second launch cannot start a second one.
 *
 * A failure before the thread exists leaves no stored id and names the step that failed. bb creates
 * the thread pinned in the same request, so there is no later step to fail between starting the first
 * mate and storing its id.
 */
export function launchMate(
  deps: MateDeps,
  pick: { providerId: string; model: string; reasoningLevel?: string },
  options: LaunchOptions = {},
): Promise<ThreadInfo> {
  return serialized(MATE_LOCK, async () => launchInHome(deps, homePath((await deps.settings()).homeDirectory), pick, options));
}

/**
 * `launchMate` in a home the caller has already chosen, rather than the setting, for the first-run
 * guide (`intro.ts`), which checks its folder and launches in one hold of the `mate` lock. Run it only
 * under that lock.
 */
export async function launchInHome(
  deps: MateDeps,
  home: string,
  pick: { providerId: string; model: string; reasoningLevel?: string },
  options: LaunchOptions = {},
): Promise<ThreadInfo> {
  const current = await resolveMate(deps);
  if (current !== null) throw aboard(current);
  const waiting = await unrecordedMate(deps, home);
  if (waiting !== null) {
    await recordMate(deps, waiting, home);
    return waiting;
  }

  await readyHome(await deps.settings(), home);
  const project = await step(`The ${PROJECT_NAME} project could not be registered at ${home}`, async () => {
    return (await deps.projects.findByPath(home)) ?? (await deps.projects.create(PROJECT_NAME, home));
  });
  const args: SpawnArgs = {
    projectId: project.id,
    title: MATE_TITLE,
    prompt: await openingPrompt(home, options),
    environment: { kind: "path", path: home },
    providerId: pick.providerId,
    model: pick.model,
    ...(pick.reasoningLevel === undefined || pick.reasoningLevel === "" ? {} : { reasoningLevel: pick.reasoningLevel }),
    metadata: { [CREW_METADATA.role]: CREW_METADATA.mateRole },
    pinned: true,
  };
  const mate = await step("The first mate could not be started", () => deps.threads.spawn(args));
  await recordMate(deps, mate, home);
  return mate;
}

/**
 * First mates started but not recorded, because the store write failed: the next launch in the same home
 * records that thread rather than start a second one. In memory, per store (one per plugin load), and
 * read and written only under the `mate` lock; a reload forgets it, and the thread can still be adopted.
 */
const unrecorded = new WeakMap<Store, { id: string; home: string }>();

/** Stores the first mate's id; on failure remembers the running thread for the next launch, and says so. */
async function recordMate(deps: MateDeps, mate: ThreadInfo, home: string): Promise<void> {
  try {
    await deps.store.setMateThreadId(mate.id);
  } catch (error) {
    unrecorded.set(deps.store, { id: mate.id, home });
    throw new Error(
      `The first mate was started (${mate.id}) but could not be recorded: ${reason(error)}. It is still running ` +
        `in ${home}. Try again to adopt this first mate: FirstMate will not start another.`,
      { cause: error },
    );
  }
  unrecorded.delete(deps.store);
}

/**
 * The first mate an earlier launch started but could not record, when it still exists; null when there is
 * none or it is gone (archived or deleted), so the launch starts a new one. A launch into another home is
 * refused while it waits: two first mates would share no records but both answer to the captain.
 */
async function unrecordedMate(deps: MateDeps, home: string): Promise<ThreadInfo | null> {
  const waiting = unrecorded.get(deps.store);
  if (waiting === undefined) return null;
  const thread = await deps.threads.get(waiting.id);
  if (thread === null) {
    unrecorded.delete(deps.store);
    return null;
  }
  if ((await canonicalPath(waiting.home)) !== (await canonicalPath(home))) {
    throw new Error(
      `A first mate started earlier (${waiting.id}) in ${waiting.home} is still waiting to be recorded. Start ` +
        `again with that folder to keep it, or archive it to start afresh.`,
    );
  }
  return thread;
}

/** Whether the thread's workspace is the home, compared through symlinks, on the bb server's machine. */
async function worksInHome(deps: MateDeps, thread: ThreadInfo, home: string): Promise<boolean> {
  if (thread.environmentId === null) return false;
  const workspace = await deps.threads.workspacePath(thread.environmentId);
  if (workspace === null) return false;
  const [a, b] = await Promise.all([canonicalPath(workspace), canonicalPath(home)]);
  return a === b;
}

/**
 * Makes an existing thread the first mate. Only a thread whose workspace is the home can be adopted:
 * the charter is the home's `AGENTS.md`, and the board opens the home's files through the first mate's
 * workspace, so a thread working anywhere else would never see the charter and the board would open
 * the wrong files. The home is prepared (the charter written) once the thread passes, and the thread
 * picks it up on its next session. Adopting the thread that already is the first mate is allowed and
 * changes nothing but the home.
 */
export function adoptMate(deps: MateDeps, threadId: string): Promise<ThreadInfo> {
  return serialized(MATE_LOCK, async () => {
    // Checked here rather than trusted from the panel: a launch may have finished while this waited.
    const current = await resolveMate(deps);
    if (current !== null && current.id !== threadId) throw aboard(current);
    const thread = await deps.threads.get(threadId);
    if (thread === null) throw new Error(`There is no thread ${threadId} to adopt: it does not exist or is archived.`);
    const settings = await deps.settings();
    const home = homePath(settings.homeDirectory);
    if (!(await worksInHome(deps, thread, home))) {
      throw new Error(`Only a thread working in the first mate's home (${home}) can be adopted.`);
    }
    await readyHome(settings);
    await deps.store.setMateThreadId(thread.id);
    // A first mate is recorded now: one a failed launch left waiting is no longer the next launch's.
    unrecorded.delete(deps.store);
    return thread;
  });
}

/**
 * Refuses when the first mate is no longer the thread the caller showed: a restart or another window may
 * have changed it while the request waited for the lock. Run it under the `mate` lock.
 */
export async function requireShownMate(deps: MateDeps, shown: string | undefined): Promise<void> {
  if (shown === undefined) return;
  const current = await deps.store.mateThreadId();
  if (current !== shown) {
    throw new Error("The first mate changed since this was shown (a restart or another window). Look again and retry.");
  }
}

/**
 * Forgets the first mate, and any first mate a failed launch left waiting. The threads and crew are untouched.
 * `shown` is the first mate the captain confirmed for: a release is refused once another one is aboard.
 */
export function releaseMate(deps: MateDeps, shown?: string): Promise<void> {
  return serialized(MATE_LOCK, async () => {
    await requireShownMate(deps, shown);
    await deps.store.setMateThreadId(null);
    unrecorded.delete(deps.store);
  });
}

/**
 * The note a restart adds after the opening (`templates/messages/restart-note.md`). It stays out of
 * `data/opening.md` so that it is said whatever the captain's opening says.
 */
export function restartNote(): Promise<string> {
  return message(TEMPLATES.restartNote);
}

/**
 * Has bb compact the first mate's conversation — the structured `/compact` turn its composer sends — to
 * free context. Refused mid-turn, like restart: a compaction must be a turn of its own, and a send would
 * bury it inside the running one. bb itself accepts an idle or errored thread.
 */
export function compactMate(deps: MateDeps): Promise<void> {
  return serialized(MATE_LOCK, async () => {
    const mate = await resolveMate(deps);
    if (mate === null) throw new Error("No first mate aboard.");
    if (mate.status !== "idle" && mate.status !== "error") throw new Error("Compact refused: the first mate is mid-turn.");
    await deps.threads.compact(mate.id);
  });
}

export type MateCommand = "bearings";

/** The template for each request, with nothing after it and with something. */
const COMMANDS = {
  bearings: [TEMPLATES.bearings, TEMPLATES.bearingsArgs],
} as const;

/**
 * What Bearings sends, from `templates/messages/`: a plain request, which the charter defines,
 * rather than a slash command, which the first mate's own harness would take as its own. `args` is
 * whatever the captain typed after the command.
 */
export function commandText(command: MateCommand, args: string): Promise<string> {
  const extra = args.trim();
  const [plain, withArgs] = COMMANDS[command];
  return extra === "" ? message(plain) : message(withArgs, { args: extra });
}

/**
 * Delivers the captain's words, joining the first mate's turn if it is mid-way through one, and compacting
 * it first when autocompact would compact it now.
 *
 * Under the `mate` lock from choosing the first mate to the send: a restart, which holds it throughout, then
 * cannot retire the thread a message was just accepted for. A message sent during a restart waits for it and
 * goes to the new first mate. Never call it with the lock held.
 */
export function askMate(deps: MateDeps, text: string): Promise<void> {
  return withMateLock(async () => {
    const mate = await requireMate(deps);
    await sendToMateLocked(deps, mate.id, text);
  });
}

/** `askMate`'s send, for a caller that already holds the `mate` lock and has chosen the first mate under it. */
export async function sendToMateLocked(deps: MateDeps, mateId: string, text: string): Promise<void> {
  await sendCompactingIfDueLocked(compactFirstDeps(deps), mateId, "auto", (mode) => deps.threads.send(mateId, text, mode));
}
