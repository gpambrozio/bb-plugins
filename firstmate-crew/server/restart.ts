/**
 * Restart: a new first mate in a new thread, with the crew moved over to it.
 *
 * A restart used to clear the first mate's context on the same thread. That left the thread's own
 * settings in place, and Code Mode in particular is decided once, on a thread's first message (the
 * code-mode plugin's invariant), so a cleared first mate could never come back in Code Mode. A new thread
 * gets everything a new thread gets — current Claude Code, Code Mode by the captain's rules for new
 * threads, and any agent — and bb lets a plugin give a thread a new parent (`threads.update`), so the crew
 * stay the first mate's children.
 *
 * In order, under the `mate` lock:
 *
 * 1. Refused unless the first mate is idle or failed, as before: a turn cut off halfway through a dispatch
 *    can leave a crewmate the records never heard of.
 * 2. The home is prepared again (the charter carries the current settings), and the crew are listed.
 * 3. The new first mate is started, pinned, in the same home and project, with the opening and the restart
 *    note, on the agent asked for or else the previous first mate's own.
 * 4. Its id is stored, so the board, the watches and `crew spawn` go to it from now on. A failed write
 *    archives the new thread again and leaves everything as it was.
 * 5. At once and together: every live child of the previous thread (hidden ones too) is moved to the new
 *    one, and the previous thread's side-panel tabs are copied onto it (`tab-carry.ts`). The hand-over is
 *    then recorded, so every window showing the previous thread can follow (`app/succession.ts`).
 * 6. The previous thread is archived — only when nothing would go with it: bb's archive takes a thread's
 *    children and the threads whose lifecycle it owns. Otherwise it is kept and the restart says why.
 * 7. A crewmate that ended a turn between the start of the restart and its move may have been reported to
 *    the previous thread; the new first mate is told which ones, to look at them itself.
 *
 * What did not go to plan after step 4 is reported as warnings: the new first mate is aboard either way.
 */
import { CREW_METADATA } from "../shared/types";
import { readOpening } from "./home";
import { activeHome, MATE_TITLE, readyHome, resolveMate, restartNote, step, withMateLock, type MateDeps } from "./mate";
import type { AgentPick, ThreadInfo } from "./ports";
import type { Succession } from "./store";
import { carryTabs } from "./tab-carry";
import { TEMPLATES, message } from "./templates";

export interface RestartOptions {
  /** The agent for the new first mate: "Restart with another agent". Absent, the previous first mate's own. */
  agent?: AgentPick;
  /** The clock, in epoch milliseconds: bb's event times are the same machine's. */
  now?: () => number;
  /** Called once the hand-over is recorded, so every window can follow the first mate to its new thread. */
  onSuccession?: (succession: Succession) => void;
}

export interface RestartOutcome {
  threadId: string;
  previousThreadId: string;
  /** How many crewmates were moved to the new first mate. */
  moved: number;
  /** What did not go to plan, for the captain; the new first mate is aboard either way. */
  warnings: string[];
}

function reason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** One crewmate's move: when it was done, by the clock, or why it failed. */
type Move = { id: string; ok: true; at: number } | { id: string; ok: false; error: string };

/**
 * The agent the first mate runs on, for "Restart with another agent" to start from; null when there is no
 * first mate or bb does not say.
 */
export async function mateAgent(deps: MateDeps): Promise<AgentPick | null> {
  const mate = await resolveMate(deps);
  if (mate === null) return null;
  return step("The first mate's agent could not be read", () => deps.threads.agent(mate.id));
}

export function restartMate(deps: MateDeps, options: RestartOptions = {}): Promise<RestartOutcome> {
  const now = options.now ?? Date.now;
  return withMateLock(async () => {
    const previous = await resolveMate(deps);
    if (previous === null) throw new Error("No first mate aboard.");
    if (previous.status !== "idle" && previous.status !== "error") throw new Error("Restart refused: the first mate is mid-turn.");
    // The first mate's own home, not the setting: it may name another home since the launch.
    const home = await readyHome(await deps.settings(), await activeHome(deps));
    const agent = options.agent ?? (await step("The first mate's agent could not be read", () => deps.threads.agent(previous.id)));
    if (agent === null) throw new Error("The first mate's agent could not be read. Use Restart with another agent to pick one.");
    const prompt = `${await readOpening(home)}\n\n${await restartNote()}`;
    // Listed before the new thread exists, so nothing stands between its start and the moves.
    const crew = await step("The crew could not be listed", () => deps.threads.childIds(previous.id));

    const startedAt = now();
    const mate = await step("The new first mate could not be started", () =>
      deps.threads.spawn({
        projectId: previous.projectId,
        title: MATE_TITLE,
        prompt,
        environment: { kind: "path", path: home },
        providerId: agent.providerId,
        model: agent.model,
        ...(agent.reasoningLevel === undefined || agent.reasoningLevel === "" ? {} : { reasoningLevel: agent.reasoningLevel }),
        metadata: { [CREW_METADATA.role]: CREW_METADATA.mateRole },
        pinned: true,
      }),
    );
    await recordNewMate(deps, mate);

    const warnings: string[] = [];
    const [moves] = await Promise.all([moveCrew(deps, crew, mate.id, now), copyTabs(deps, previous.id, mate.id, warnings)]);
    const succession = { from: previous.id, to: mate.id, at: now() };
    try {
      await deps.store.setSuccession(succession);
      options.onSuccession?.(succession);
    } catch (error) {
      deps.log.error(`The restart's hand-over could not be recorded: ${reason(error)}`);
      warnings.push("Open windows could not be told to follow the first mate to its new thread.");
    }

    const failed = moves.filter((move): move is Extract<Move, { ok: false }> => !move.ok);
    for (const move of failed) deps.log.error(`Crewmate ${move.id} could not be moved to the new first mate: ${move.error}`);
    await retirePrevious(deps, previous, warnings);
    await reportMissed(deps, mate.id, moves, startedAt, warnings);
    if (failed.length > 0) {
      warnings.unshift(
        `${plural(failed.length, "crewmate", "crewmates")} could not be moved and still report to the previous first mate: ${failed.map((move) => move.id).join(", ")}.`,
      );
    }
    return { threadId: mate.id, previousThreadId: previous.id, moved: moves.length - failed.length, warnings };
  });
}

/**
 * Stores the new first mate's id. On failure its thread is archived again — it has no crew yet — and the
 * restart fails with the previous first mate still recorded and untouched.
 */
async function recordNewMate(deps: MateDeps, mate: ThreadInfo): Promise<void> {
  try {
    await deps.store.setMateThreadId(mate.id);
  } catch (error) {
    try {
      await deps.threads.archive(mate.id);
    } catch (cleanup) {
      deps.log.error(`The new first mate ${mate.id} could not be archived after its id was not stored: ${reason(cleanup)}`);
    }
    throw new Error(`The new first mate could not be recorded: ${reason(error)}. Nothing changed; the first mate is the one you had.`, {
      cause: error,
    });
  }
}

/** Moves every crewmate to the new first mate, all at once, noting when each move was done. */
function moveCrew(deps: MateDeps, crew: readonly string[], to: string, now: () => number): Promise<Move[]> {
  return Promise.all(
    crew.map(async (id): Promise<Move> => {
      try {
        await deps.threads.setParent(id, to);
        return { id, ok: true, at: now() };
      } catch (error) {
        return { id, ok: false, error: reason(error) };
      }
    }),
  );
}

/** Copies the previous thread's side-panel tabs onto the new one. A failure only costs the tabs. */
async function copyTabs(deps: MateDeps, from: string, to: string, warnings: string[]): Promise<void> {
  try {
    const [previous, current] = await Promise.all([deps.threads.panelTabs(from), deps.threads.panelTabs(to)]);
    if (previous.tabs.length === 0) return;
    const { tabs, leftBehind } = carryTabs(previous.tabs, current.tabs, from, to);
    if (tabs.length > current.tabs.length) await deps.threads.setPanelTabs(to, current.revision, tabs);
    if (leftBehind.length > 0) warnings.push(`Left with the previous first mate's thread: ${leftBehind.join(", ")}.`);
  } catch (error) {
    deps.log.error(`The side-panel tabs could not be copied from ${from} to ${to}: ${reason(error)}`);
    warnings.push("The previous first mate's side-panel tabs could not be opened on the new one.");
  }
}

/**
 * Archives the previous first mate's thread, unless something is still under it: bb's archive would take
 * it along. Stopped first, in case a crewmate's report reached it during the moves and started a turn.
 */
async function retirePrevious(deps: MateDeps, previous: ThreadInfo, warnings: string[]): Promise<void> {
  let staying: string[];
  try {
    const [children, takes] = await Promise.all([deps.threads.childIds(previous.id), deps.threads.archiveTakes(previous.id)]);
    staying = [...new Set([...children, ...takes])];
  } catch (error) {
    deps.log.error(`Could not check what archiving ${previous.id} would take with it: ${reason(error)}`);
    warnings.push("The previous first mate's thread was kept: FirstMate could not check what archiving it would take with it.");
    return;
  }
  if (staying.length > 0) {
    warnings.push(
      `The previous first mate's thread was kept, because archiving it would also archive ${plural(staying.length, "thread", "threads")} still under it: ${staying.join(", ")}.`,
    );
    return;
  }
  try {
    await deps.threads.stop(previous.id);
  } catch (error) {
    deps.log.warn(`The previous first mate ${previous.id} could not be stopped before its archive: ${reason(error)}`);
  }
  try {
    await deps.threads.archive(previous.id);
  } catch (error) {
    deps.log.error(`The previous first mate ${previous.id} could not be archived: ${reason(error)}`);
    warnings.push(`The previous first mate's thread could not be archived: ${reason(error)}`);
  }
}

/**
 * Tells the new first mate which crewmates ended a turn after the restart began and before their move was
 * done: bb reports a turn's end to the parent it has then, so those reports may have gone to the previous
 * thread. A report after the move went to the new first mate itself; one that came either way only costs a
 * second look.
 */
async function reportMissed(deps: MateDeps, to: string, moves: readonly Move[], startedAt: number, warnings: string[]): Promise<void> {
  const moved = moves.filter((move): move is Extract<Move, { ok: true }> => move.ok);
  try {
    const ends = await Promise.all(moved.map((move) => deps.threads.lastTurnEnd(move.id)));
    const missed = moved.filter((move, index) => {
      const end = ends[index];
      return end != null && end.at >= startedAt && end.at <= move.at;
    });
    if (missed.length === 0) return;
    const threads = await Promise.all(missed.map((move) => deps.threads.get(move.id)));
    const crew = missed.map((move, index) => `- ${threads[index]?.title ?? "A crewmate"} (thread: ${move.id})`).join("\n");
    await deps.threads.send(to, await message(TEMPLATES.restartMissed, { crew }), "auto");
  } catch (error) {
    deps.log.error(`Could not tell the new first mate which crewmates finished during the restart: ${reason(error)}`);
    warnings.push("Crewmates that finished during the restart may not have been reported to the new first mate; ask it for its bearings.");
  }
}
