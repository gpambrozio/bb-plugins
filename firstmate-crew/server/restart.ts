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
 * 1. Refused unless the first mate is at rest: idle or failed, as before (a turn cut off halfway through a
 *    dispatch can leave a crewmate the records never heard of), with nothing queued, asked or running.
 * 2. The home is prepared again (the charter carries the current settings), and the crew are listed.
 *    From the last such check until the restart is done, bb's dispatch hook refuses what a person or an
 *    agent sends to the previous thread (`handover.ts`).
 * 3. The new first mate is started, pinned, in the same home and project, with the opening and the restart
 *    note, on the agent asked for or else the previous first mate's own.
 * 4. Its id is stored, so the board, the watches and `crew spawn` go to it from now on. A failed write
 *    archives the new thread again and leaves everything as it was.
 * 5. At once and together: every live child of the previous thread (hidden ones too) is moved to the new
 *    one, and the previous thread's side-panel tabs are copied onto it (`tab-carry.ts`). The hand-over is
 *    then recorded, so every window showing the previous thread can follow (`app/succession.ts`).
 * 6. The previous thread is archived — only when nothing would go with it (bb's archive takes everything
 *    under a thread, at any depth) and nothing new came to it. Otherwise it is kept, told to stand down, and
 *    the restart says why.
 * 7. A crewmate that ended a turn between the start of the restart and its move may have been reported to
 *    the previous thread; the new first mate is told which ones, to look at them itself.
 *
 * What did not go to plan after step 4 is reported as warnings: the new first mate is aboard either way.
 */
import { CREW_METADATA } from "../shared/types";
import { readOpening } from "./home";
import { activeHome, MATE_TITLE, readyHome, requireShownMate, resolveMate, restartNote, step, withMateLock, type MateDeps } from "./mate";
import type { Handover } from "./handover";
import type { AgentPick, Dependent, Presence, RestState, ThreadInfo } from "./ports";
import type { Store, Succession } from "./store";
import { carryTabs } from "./tab-carry";
import { TEMPLATES, message } from "./templates";

export interface RestartOptions {
  /** The agent for the new first mate: "Restart with another agent". Absent, the previous first mate's own. */
  agent?: AgentPick;
  /** The clock, in epoch milliseconds: bb's event times are the same machine's. */
  now?: () => number;
  /** Called once the hand-over is recorded, so every window can follow the first mate to its new thread. */
  onSuccession?: (succession: Succession) => void;
  /** The first mate the captain confirmed the restart for; refused when another one is aboard by then. */
  shownThreadId?: string;
  /** Refuses direct sends to the previous first mate while the restart hands over from it. */
  handover?: Handover;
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
    // From here on a crewmate's report can go to the previous thread: the lower bound for step 7.
    const startedAt = now();
    await refuseUncleaned(deps);
    await requireShownMate(deps, options.shownThreadId);
    const previous = await resolveMate(deps);
    if (previous === null) throw new Error("No first mate aboard.");
    await requireAtRest(deps, previous.id);
    // The first mate's own home, not the setting: it may name another home since the launch.
    const home = await readyHome(await deps.settings(), await activeHome(deps));
    const agent = options.agent ?? (await step("The first mate's agent could not be read", () => deps.threads.agent(previous.id)));
    if (agent === null) throw new Error("The first mate's agent could not be read. Use Restart with another agent to pick one.");
    const prompt = `${await readOpening(home)}\n\n${await restartNote()}`;
    // Listed before the new thread exists, so nothing stands between its start and the moves.
    const crew = await step("The crew could not be listed", () => deps.threads.childIds(previous.id));
    // From here on, what a person or an agent sends to the previous thread is refused; what came before is
    // caught by this last check before the new thread starts.
    const endHandover = options.handover?.begin(previous.id) ?? (() => {});
    try {
      await requireAtRest(deps, previous.id);
      return await handOver(deps, { previous, agent, home, prompt, crew, startedAt }, now, options);
    } finally {
      endHandover();
    }
  });
}

/** What steps 1 and 2 settled for the rest of the restart. */
interface Prepared {
  previous: ThreadInfo;
  agent: AgentPick;
  home: string;
  prompt: string;
  crew: readonly string[];
  startedAt: number;
}

/** Steps 3 to 7: the new first mate started and recorded, the crew moved to it, the previous one retired. */
async function handOver(deps: MateDeps, prepared: Prepared, now: () => number, options: RestartOptions): Promise<RestartOutcome> {
  const { previous, agent, home, prompt, crew, startedAt } = prepared;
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
  await retirePrevious(deps, previous, mate.id, warnings);
  await reportMissed(deps, mate.id, moves, startedAt, warnings);
  if (failed.length > 0) {
    warnings.unshift(
      `${plural(failed.length, "crewmate", "crewmates")} could not be moved and still report to the previous first mate: ${failed.map((move) => move.id).join(", ")}.`,
    );
  }
  return { threadId: mate.id, previousThreadId: previous.id, moved: moves.length - failed.length, warnings };
}

/** Whether a thread's status is between turns: idle, or failed. */
function betweenTurns(status: ThreadInfo["status"]): boolean {
  return status === "idle" || status === "error";
}

/**
 * Refuses unless the first mate is at rest: between turns, with nothing queued for it, nothing waiting on
 * the captain and no background agent running. bb does not send an archived thread's queue, and a turn,
 * question or agent of the previous thread would carry on without anyone to hear it.
 */
async function requireAtRest(deps: MateDeps, id: string): Promise<void> {
  const rest = await step("The first mate could not be read", () => deps.threads.restState(id));
  if (rest === null) throw new Error("No first mate aboard.");
  const busy = restBusy(rest);
  if (busy !== null) throw new Error(`Restart refused: ${busy}`);
}

/** What keeps the first mate from being at rest, as the end of a sentence; null when nothing does. */
function restBusy(rest: RestState): string | null {
  if (!betweenTurns(rest.status)) return "the first mate is mid-turn.";
  if (rest.queuedMessages > 0) {
    return `${plural(rest.queuedMessages, "message waits", "messages wait")} in the first mate's queue. Let them go or remove them first.`;
  }
  if (rest.pendingInteractions > 0) {
    return `the first mate is waiting on ${plural(rest.pendingInteractions, "question or approval", "questions or approvals")}. Answer first.`;
  }
  if (rest.backgroundAgents > 0) {
    return `${plural(rest.backgroundAgents, "background agent", "background agents")} of the first mate ${rest.backgroundAgents === 1 ? "is" : "are"} still running.`;
  }
  return null;
}

/**
 * New first mates a restart started but could neither record nor clean up: their thread may still be
 * running. In memory, per store (one per plugin load), read and written only under the `mate` lock; a
 * reload forgets it.
 */
const uncleaned = new WeakMap<Store, string>();

/**
 * Whether a thread is out of the way: gone, or archived and unable to run. bb lets an archived thread's turn
 * run on for its 30-second undo window, so archived alone is not enough: an archived thread counts only
 * between turns, or still `pending`, never started. A pending thread has nothing provisioned for a stop to
 * end (bb 0.52 leaves it as it is), and bb never dispatches an archived thread's queue, so its first message
 * cannot start it. `starting`, `active` and `stopping` can still run.
 */
function settled(presence: Presence | null): boolean {
  if (presence === null) return true;
  return presence.archived && (betweenTurns(presence.status) || presence.status === "pending");
}

/** Refuses a restart while a first mate an earlier one could not clean up may still be at work. */
async function refuseUncleaned(deps: MateDeps): Promise<void> {
  const id = uncleaned.get(deps.store);
  if (id === undefined) return;
  const presence = await step("The first mate an earlier restart left could not be read", () => deps.threads.presence(id));
  if (settled(presence)) {
    uncleaned.delete(deps.store);
    return;
  }
  if (presence!.archived) {
    throw new Error(`An earlier restart's first mate (${id}) is archived but still ${presence!.status}. Wait for it to stop, or stop it, then restart again.`);
  }
  throw new Error(`An earlier restart started a first mate (${id}) it could not record or archive. Archive that thread, then restart again.`);
}

/**
 * Stores the new first mate's id. On failure its thread is stopped and archived again — it has no crew yet —
 * and the restart fails with the previous first mate still recorded and untouched. When that thread is not
 * settled afterwards (`settled`), the error says what is left to do, and further restarts wait until it is.
 */
async function recordNewMate(deps: MateDeps, mate: ThreadInfo): Promise<void> {
  try {
    await deps.store.setMateThreadId(mate.id);
  } catch (error) {
    const left = await cleanUp(deps, mate.id);
    const recorded = `The new first mate could not be recorded: ${reason(error)}.`;
    if (left === null) throw new Error(`${recorded} Nothing changed; the first mate is the one you had.`, { cause: error });
    uncleaned.set(deps.store, mate.id);
    deps.log.error(`The new first mate ${mate.id} was not cleaned up after its id was not stored: ${left.problems.join("; ")}`);
    throw new Error(`${recorded} ${left.advice} The first mate is still the one you had.`, { cause: error });
  }
}

/**
 * Stops the thread, archives it and reads it back. Null when it is settled; otherwise what went wrong, and
 * what the captain has to do before restarting again, by the state it was left in.
 */
async function cleanUp(deps: MateDeps, id: string): Promise<{ problems: string[]; advice: string } | null> {
  const problems: string[] = [];
  try {
    await deps.threads.stop(id);
  } catch (error) {
    problems.push(`stop: ${reason(error)}`);
  }
  try {
    await deps.threads.archive(id);
  } catch (error) {
    problems.push(`archive: ${reason(error)}`);
  }
  let presence: Presence | null;
  try {
    presence = await deps.threads.presence(id);
  } catch (error) {
    problems.push(`check: ${reason(error)}`);
    return { problems, advice: `Its thread (${id}) could not be checked after being stopped and archived (${problems.join("; ")}), so it may still be running; archive ${id} if it is, before restarting again.` };
  }
  if (settled(presence)) return null;
  if (presence!.archived) {
    problems.push(`still ${presence!.status} after its archive`);
    return { problems, advice: `Its thread (${id}) was archived but is still ${presence!.status}; wait for it to stop, or stop it, before restarting again.` };
  }
  return { problems, advice: `Its thread (${id}) could not be archived (${problems.join("; ")}), so it may still be running; archive ${id} before restarting again.` };
}

/**
 * Moves every crewmate to the new first mate, all at once, noting when each move was done. A move that
 * fails is tried once more: a crewmate left behind keeps reporting to the previous thread.
 */
async function moveCrew(deps: MateDeps, crew: readonly string[], to: string, now: () => number): Promise<Move[]> {
  const move = async (id: string): Promise<Move> => {
    try {
      await deps.threads.setParent(id, to);
      return { id, ok: true, at: now() };
    } catch (error) {
      return { id, ok: false, error: reason(error) };
    }
  };
  const first = await Promise.all(crew.map(move));
  return Promise.all(first.map((result) => (result.ok ? result : move(result.id))));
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
 * Whether a thread under the previous first mate may go with it when it is archived: a hidden helper of its
 * own that is not at work, such as a side chat about its conversation (bb's side-chat plugin spawns those as
 * hidden forks whose lifecycle the thread owns). A child, a thread another one has taken over, anything
 * visible and anything running keeps the previous thread.
 */
function goesAlong(dependent: Dependent): boolean {
  return dependent.hidden && dependent.parentThreadId === null && betweenTurns(dependent.status);
}

/**
 * Retires the previous first mate: stops it and archives it, unless that would cut off work or take threads
 * with it, in which case it is kept and told to stand down (`keepPrevious`).
 *
 * 1. New work a person or an agent gave it during the hand-over (bb's dispatch hook does not hold a Send now
 *    or an edited message's re-send) keeps it, before the stop could end any of it: a queued message, a
 *    question, a background agent, or a turn under way that bb's own notices alone did not ask for.
 * 2. It is stopped, in case a crewmate's report reached it during the moves and started a turn.
 * 3. Every thread bb's archive would take with it is listed (`dependents`): a scan of every live thread,
 *    which can take a while.
 * 4. Last, quick reads just before the archive, so the scan's time is not a gap: its rest again, its
 *    children, the visible threads bb would take, and the full rest of each hidden helper that would go
 *    along (the scan's rows say nothing of a helper's queue, questions or agents). bb offers no check-and-archive in one step, so these
 *    reads and the archive are as close as a plugin can put them.
 * 5. The archive. One that fails, with the thread still live after it, keeps the thread too.
 */
async function retirePrevious(deps: MateDeps, previous: ThreadInfo, to: string, warnings: string[]): Promise<void> {
  const keep = (why: string) => keepPrevious(deps, previous.id, to, why, warnings);
  const checked = await checking(deps, previous.id, "it for new work", () => newWork(deps, previous.id, false));
  if (checked === undefined) return keep("FirstMate could not check it for new work");
  if (checked === gone) return;
  if (checked !== null) return keep(checked);

  try {
    await deps.threads.stop(previous.id);
  } catch (error) {
    deps.log.error(`The previous first mate ${previous.id} could not be stopped before its archive: ${reason(error)}`);
    return keep(`it could not be stopped (${reason(error)})`);
  }

  const dependents = await checking(deps, previous.id, "what archiving it would take with it", () => deps.threads.dependents(previous.id));
  if (dependents === undefined) return keep("FirstMate could not check what archiving it would take with it");
  // Helpers that may go along are read in full: the scan's rows say nothing of a queue, a question or an agent.
  const goers = dependents.filter(goesAlong);
  const last = await checking(deps, previous.id, "it just before its archive", () =>
    Promise.all([
      newWork(deps, previous.id, true),
      deps.threads.childIds(previous.id),
      deps.threads.archiveTakes(previous.id),
      Promise.all(goers.map((goer) => helperWork(deps, goer.id))),
    ]),
  );
  if (last === undefined) return keep("FirstMate could not check it again just before its archive");
  const [work, children, takes, helpers] = last;
  if (work === gone) return;
  if (work !== null) return keep(work);
  const busy = goers.flatMap((goer, index) => (helpers[index] === null ? [] : [`${goer.id} (${helpers[index]})`]));
  if (busy.length > 0) {
    return keep(`archiving it would also archive ${plural(busy.length, "hidden helper", "hidden helpers")} that must stay: ${busy.join(", ")}`);
  }
  const staying = [...new Set([...dependents.filter((dependent) => !goesAlong(dependent)).map((dependent) => dependent.id), ...children, ...takes])];
  if (staying.length > 0) {
    return keep(`archiving it would also archive ${plural(staying.length, "thread", "threads")} still under it: ${staying.join(", ")}`);
  }

  try {
    await deps.threads.archive(previous.id);
  } catch (error) {
    deps.log.error(`The previous first mate ${previous.id} could not be archived: ${reason(error)}`);
    // bb may have archived it all the same (a lost answer); a thread still live is kept like any other.
    const presence = await deps.threads.presence(previous.id).catch(() => undefined);
    if (presence === null || presence?.archived === true) return;
    return keep(`it could not be archived (${reason(error)})`);
  }
}

/** The previous thread was archived or deleted meanwhile: nothing is left to retire. */
const gone = Symbol("gone");

/** The read's answer, or undefined, logged, when it failed. */
async function checking<T>(deps: MateDeps, id: string, what: string, read: () => Promise<T>): Promise<T | undefined> {
  try {
    return await read();
  } catch (error) {
    deps.log.error(`Could not check ${what} (${id}): ${reason(error)}`);
    return undefined;
  }
}

/**
 * What the previous thread was given during the hand-over that a stop or an archive would cut off, as the end
 * of "kept, because …"; null when nothing, `gone` when the thread is. A queued message counts only when a
 * person, an agent or a plugin sent it: bb queues its own notices to the thread as the crew move off it.
 * `turn` counts a turn under way too, for the check after the stop.
 */
async function newWork(deps: MateDeps, id: string, turn: boolean): Promise<string | null | typeof gone> {
  const rest = await deps.threads.restState(id);
  if (rest === null) return gone;
  if (turn && !betweenTurns(rest.status)) return `it was still ${rest.status} after being stopped`;
  if (!turn && !betweenTurns(rest.status)) {
    const started = await startedBy(deps, id);
    if (started !== null) return started;
  }
  const queued = await deps.threads.queuedSubmissions(id);
  if (queued > 0) return `${plural(queued, "message", "messages")} sent to it or retried during the restart ${queued === 1 ? "waits" : "wait"} in its queue`;
  if (rest.pendingInteractions > 0) return `it is waiting on ${plural(rest.pendingInteractions, "question or approval", "questions or approvals")}`;
  if (rest.backgroundAgents > 0) return `${plural(rest.backgroundAgents, "background agent", "background agents")} of it ${rest.backgroundAgents === 1 ? "is" : "are"} still running`;
  return null;
}

/**
 * Why a turn under way in the previous thread is not the stop's to end, as the end of "kept, because …";
 * null when bb's own notices alone asked for it (a crewmate's report, a crewmate moved off), which the new
 * first mate hears of anyway. The dispatch hook refuses what a person or an agent sends, but an edited
 * message's re-send and a Send now on a queued message pass no hook, and an edited re-send leaves no
 * request behind: a turn nothing explains is kept too.
 */
async function startedBy(deps: MateDeps, id: string): Promise<string | null> {
  const initiators = await deps.threads.turnRequestsSinceLastTurn(id);
  if (initiators.length === 0) return "it started a turn during the restart that FirstMate cannot trace to bb's own notices";
  if (initiators.includes("retry")) return "it started a retry of its failed turn during the restart";
  if (initiators.some((initiator) => initiator !== "system")) return "it started a turn on a message sent to it during the restart";
  return null;
}

/**
 * Why a hidden helper the scan found going with the previous thread must stay after all, as a short phrase;
 * null when it may go. Read fresh just before the archive: a helper another thread adopted since the scan is
 * a child of that thread now, which bb's archive still takes through the hidden-fork link (its cascade
 * preview leaves hidden threads out). And its whole queue counts, a retry of a failed turn included, since bb
 * does not dispatch an archived thread's queue; archiving also ends its questions and agents.
 */
async function helperWork(deps: MateDeps, id: string): Promise<string | null> {
  const rest = await deps.threads.restState(id);
  if (rest === null) return null;
  if (rest.parentThreadId !== null) return `now a child of ${rest.parentThreadId}`;
  if (!betweenTurns(rest.status)) return rest.status;
  if (rest.queuedMessages > 0) return plural(rest.queuedMessages, "queued message", "queued messages");
  if (rest.pendingInteractions > 0) return `${plural(rest.pendingInteractions, "question or approval", "questions or approvals")} waiting`;
  if (rest.backgroundAgents > 0) return `${plural(rest.backgroundAgents, "background agent", "background agents")} running`;
  return null;
}

/**
 * Keeps the previous first mate's thread, says why, and tells it to stand down: bb still tells it about the
 * threads left under it (and that the moved ones are gone), and it must not act on the records the new first
 * mate now keeps. Whatever reports to it from then on, it passes to the new first mate.
 */
async function keepPrevious(deps: MateDeps, id: string, to: string, why: string, warnings: string[]): Promise<void> {
  warnings.push(`The previous first mate's thread was kept, because ${why}.`);
  try {
    await deps.threads.send(id, await message(TEMPLATES.restartRetired, { threadId: to, reason: why }), "queue-if-active");
  } catch (error) {
    deps.log.error(`The kept previous first mate ${id} could not be told to stand down: ${reason(error)}`);
    warnings.push("The previous first mate could not be told to stand down; tell it yourself to leave the crew to the new one.");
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
