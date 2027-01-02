/**
 * The board, assembled on the server: the first mate, its child threads, the backlog the first mate
 * keeps, and each crewmate's last status line — joined into cards and filed into columns.
 *
 * Nothing here is cached across calls except the status lines, and those are keyed by the thread's
 * `updatedAt`: a crewmate that has not moved is not asked for its last message again, which is what
 * keeps a poll every few seconds cheap with a large crew.
 */
import {
  CREW_METADATA,
  DEFAULT_HOLD_LABEL,
  holdLabelText,
  NO_FILES,
  type BacklogItem,
  type CharterState,
  type ColumnId,
  type CrewReport,
  type CrewHeader,
  type CrewSummary,
  type Fleet,
  type FleetCard,
  type WatchSummary,
} from "../shared/types";
import { countWaiting, isAsking, isHeld } from "../shared/waiting";
import { summarizeCardFiles } from "./card-files";
import { readCharterState } from "./charter-file";
import { parseCrewReport, reportUrl } from "./crew-report";
import { isHomeReady, readBacklog, readSuggestions } from "./home";
import { errorText, type Log } from "./log";
import { activeHome, resolveMate, type MateDeps } from "./mate";
import type { ThreadInfo, ThreadsPort } from "./ports";
import { withProjectNames, type ProjectList } from "./project-names";

interface CachedReport {
  updatedAt: number;
  report: CrewReport | null;
}

function isBlank(text: string | null): boolean {
  return text === null || text.trim() === "";
}

/** Each crewmate's last status line, read again only when the thread has moved. */
export class ReportCache {
  private readonly reports = new Map<string, CachedReport>();

  constructor(private readonly threads: ThreadsPort) {}

  async report(crew: CrewSummary): Promise<CrewReport | null> {
    const cached = this.reports.get(crew.threadId);
    // A turn in flight has not closed yet, so there is no new status line to read; the previous one
    // stays on the card until it does.
    if (crew.status !== "idle" && crew.status !== "error") return cached?.report ?? null;
    if (cached !== undefined && cached.updatedAt === crew.updatedAt) return cached.report;
    // Since bb 0.49 the latest turn's reply is all bb hands over, and a turn that wrote nothing — crew
    // autocompact's compaction, a turn stopped before its reply — has none. The status line is then the
    // one before it: the one cached, or the thread's last message of its own in its event log.
    let text = await this.threads.lastText(crew.threadId);
    if (isBlank(text)) {
      if (cached !== undefined) {
        this.reports.set(crew.threadId, { updatedAt: crew.updatedAt, report: cached.report });
        return cached.report;
      }
      text = await this.threads.lastAgentMessage(crew.threadId);
    }
    const report = parseCrewReport(text);
    this.reports.set(crew.threadId, { updatedAt: crew.updatedAt, report });
    return report;
  }

  /**
   * Records a turn's closing text the caller already has (`thread.idle` carries it), so the next read
   * needs no fetch. A turn that said nothing keeps the status line before it; with none cached, the next
   * read looks for it.
   */
  remember(threadId: string, updatedAt: number, text: string | null): void {
    if (isBlank(text)) {
      const cached = this.reports.get(threadId);
      if (cached !== undefined) this.reports.set(threadId, { updatedAt, report: cached.report });
      return;
    }
    this.reports.set(threadId, { updatedAt, report: parseCrewReport(text) });
  }

  /** Drops threads no longer in the crew, so the map cannot grow for the life of the server. */
  retain(ids: ReadonlySet<string>): void {
    for (const id of this.reports.keys()) {
      if (!ids.has(id)) this.reports.delete(id);
    }
  }
}

/**
 * Where a crewmate belongs. What bb knows wins while the thread is busy or stuck — an interaction
 * waiting, an error, a turn in flight — and the status line decides once its turn has ended. A live
 * crewmate is never Done, even after `done:` or `resolved:`: the task has landed only once the backlog
 * says so, and until then the first mate still has work to do with it.
 */
export function crewColumn(crew: CrewSummary, report: CrewReport | null): ColumnId {
  if (isAsking(crew)) return "blocked";
  switch (crew.status) {
    case "error":
      return "failed";
    case "active":
    case "starting":
    case "pending":
    case "stopping":
      return "working";
    case "idle":
      break;
  }
  switch (report?.state) {
    case "failed":
      return "failed";
    case "blocked":
    case "needs-decision":
      return "blocked";
    case "paused":
      return "parked";
    default:
      // Finished and waiting on the first mate, stopped without saying why, or said "working" and
      // then stopped.
      return "idle";
  }
}

/** Where a backlog item with no crewmate on it belongs. */
export function backlogColumn(item: BacklogItem): ColumnId {
  if (item.section === "done") return "done";
  if (item.section === "in-flight") return "idle";
  if (isHeld(item)) return "blocked";
  return "queued";
}

export interface CrewMember {
  summary: CrewSummary;
  report: CrewReport | null;
}

/**
 * Crewmates and backlog items joined into cards. A crewmate is matched to its item by its task
 * metadata, or by the thread id the item recorded; whatever is left over on either side is a card of
 * its own. An item in Done is never claimed: its id may be an older task's, and the landed work is
 * not the crewmate's to carry. A card's project is still as the tag or the line has it, until
 * `withProjectNames` looks it up.
 */
export function buildCards(backlog: readonly BacklogItem[], crew: readonly CrewMember[]): FleetCard[] {
  const cards: FleetCard[] = [];
  const claimed = new Set<number>();

  const byUpdate = [...crew].sort((a, b) => b.summary.updatedAt - a.summary.updatedAt);
  for (const { summary, report } of byUpdate) {
    const index = backlog.findIndex(
      (item, position) =>
        !claimed.has(position) &&
        item.section !== "done" &&
        ((summary.task !== null && item.id === summary.task) || item.threadId === summary.threadId),
    );
    const item = index === -1 ? null : (backlog[index] ?? null);
    if (index !== -1) claimed.add(index);
    const taskId = summary.task ?? item?.id ?? null;
    cards.push({
      key: `crew:${summary.threadId}`,
      column: crewColumn(summary, report),
      taskId,
      title: item?.title ?? summary.title ?? taskId ?? "Untitled crewmate",
      project: summary.project ?? item?.project ?? null,
      projectId: null,
      kind: summary.kind ?? item?.kind ?? null,
      backlog: item,
      crew: summary,
      report,
      url: (report === null ? null : reportUrl(report.text)) ?? item?.url ?? null,
      files: NO_FILES,
    });
  }

  backlog.forEach((item, index) => {
    if (claimed.has(index)) return;
    cards.push({
      key: `backlog:${item.section}:${item.id}:${index}`,
      column: backlogColumn(item),
      taskId: item.id,
      title: item.title,
      project: item.project,
      projectId: null,
      kind: item.kind,
      backlog: item,
      crew: null,
      report: null,
      url: item.url,
      files: NO_FILES,
    });
  });
  return cards;
}

/** A metadata value the first mate wrote, as text; anything else — absent, empty, not a string — is null. */
export function metadataText(metadata: Record<string, unknown>, key: string): string | null {
  const value = metadata[key];
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

/**
 * Runs one read the board can do without: a failure is logged with what it was (and where, when
 * `where` is given) and comes back as `fallback`.
 */
async function orFallback<T>(log: Log, what: string, fallback: T, read: () => Promise<T>, where?: string): Promise<T> {
  try {
    return await read();
  } catch (error) {
    log.error(`Could not read ${what}${where === undefined ? "" : ` in ${where}`}: ${errorText(error)}`);
    return fallback;
  }
}

/**
 * What the board needs of one of the first mate's child threads, given its metadata (read for the whole
 * crew at once by `loadFleet`). A thread whose pending interactions cannot be read is still a card, with
 * nothing pending, and the failure is logged: one bad child must not blank the board.
 */
export async function summarizeCrew(
  threads: ThreadsPort,
  thread: ThreadInfo,
  metadata: Record<string, unknown>,
  log: Log,
): Promise<CrewSummary> {
  const pendingInteractions = await orFallback(log, `the pending interactions of ${thread.id}`, 0, () => threads.pendingInteractions(thread.id));
  return {
    threadId: thread.id,
    title: thread.title,
    status: thread.status,
    pendingInteractions,
    parentNotifications: thread.parentNotifications,
    projectId: thread.projectId,
    environmentId: thread.environmentId,
    updatedAt: thread.updatedAt,
    task: metadataText(metadata, CREW_METADATA.task),
    kind: metadataText(metadata, CREW_METADATA.kind),
    project: metadataText(metadata, CREW_METADATA.project),
  };
}

/**
 * The crew's metadata, in one request per refresh rather than one per crewmate. A crewmate with none, or
 * a crew whose metadata cannot be read (logged), gets an empty record: the cards stay on the board.
 */
async function crewMetadata(threads: ThreadsPort, children: ThreadInfo[], log: Log): Promise<Map<string, Record<string, unknown>>> {
  if (children.length === 0) return new Map();
  return orFallback(log, "the metadata of the crew", new Map<string, Record<string, unknown>>(), () =>
    threads.metadataOf(children.map((child) => child.id)),
  );
}

/** The first mate's child threads, as the board needs them. */
async function readCrew(threads: ThreadsPort, mateId: string, log: Log): Promise<CrewSummary[]> {
  const children = await threads.children(mateId);
  const metadata = await crewMetadata(threads, children, log);
  return Promise.all(children.map((child) => summarizeCrew(threads, child, metadata.get(child.id) ?? {}, log)));
}

/** The state the board shows for a charter it could not read: nothing the captain needs to act on. */
const UNTOUCHED_CHARTER: CharterState = { edited: false, outdated: false };

/** What the board is sent of the charter: whether it is edited and outdated, not its text. */
async function charterState(home: string): Promise<CharterState> {
  const { edited, outdated } = await readCharterState(home);
  return { edited, outdated };
}

export type FleetDeps = MateDeps & {
  reports: ReportCache;
  projectList: ProjectList;
  watches: () => Promise<WatchSummary[]>;
  /** Where the reads the board does without are logged: bb's plugin log. */
  log: Log;
};

/**
 * One crewmate's card, for the row under its thread's header: what `loadFleet` would put on the board for
 * it, from the backlog and this one thread, without the rest of the crew or any card's files. Null for a
 * thread that is not a live child of the stored first mate, which is every other thread bb shows, so that
 * answer costs one kv read and one thread read.
 */
export async function loadCrewHeader(deps: Pick<FleetDeps, "threads" | "projects" | "store" | "settings" | "reports" | "log">, threadId: string): Promise<CrewHeader | null> {
  const mateId = await deps.store.mateThreadId();
  if (mateId === null || threadId === mateId) return null;
  const thread = await deps.threads.get(threadId);
  if (thread === null || thread.parentThreadId !== mateId) return null;
  const home = await activeHome(deps);
  const [backlog, metadata] = await Promise.all([
    orFallback(deps.log, "the backlog", [], () => readBacklog(home), home),
    orFallback(deps.log, `the metadata of ${threadId}`, {}, () => deps.threads.metadata(threadId)),
  ]);
  const summary = await summarizeCrew(deps.threads, thread, metadata, deps.log);
  const report = await deps.reports.report(summary).catch((error: unknown) => {
    deps.log.error(`Could not read the status line of ${threadId}: ${errorText(error)}`);
    return null;
  });
  const card = buildCards(backlog, [{ summary, report }]).find((each) => each.crew?.threadId === threadId);
  if (card === undefined) return null;
  return { mateThreadId: mateId, taskId: card.taskId, title: card.title, column: card.column, report: card.report };
}

/**
 * How many cards of the board on this thread wait on the captain (`shared/waiting.ts`), for its FirstMate
 * tab: the board's own cards, from the backlog and the crew, without the status lines, files, suggestions
 * and watches that say nothing about it. 0 on any thread but the first mate's, for one kv read.
 * `onHome` hears which home the count comes from, before its backlog is read.
 */
export async function loadWaiting(
  deps: Pick<FleetDeps, "threads" | "projects" | "store" | "settings" | "log">,
  threadId: string,
  onHome: (home: string) => void = () => {},
): Promise<number> {
  if ((await deps.store.mateThreadId()) !== threadId || (await resolveMate(deps)) === null) return 0;
  const home = await activeHome(deps);
  onHome(home);
  const [backlog, crew] = await Promise.all([
    orFallback(deps.log, "the backlog", [], () => readBacklog(home), home),
    readCrew(deps.threads, threadId, deps.log),
  ]);
  return countWaiting(buildCards(backlog, crew.map((summary) => ({ summary, report: null }))));
}

/**
 * The whole board. A first mate that is gone leaves the backlog on the board with no crew joined to it.
 * The home's files and the watches are read one by one: one that cannot be read is logged with the home
 * and shown as empty, so the rest of the board still loads.
 */
export async function loadFleet(deps: FleetDeps): Promise<Fleet> {
  const home = await activeHome(deps);
  const [storedMateId, mate, homeReady, backlog, suggestions, charter, watches, holdLabel] = await Promise.all([
    deps.store.mateThreadId(),
    resolveMate(deps),
    orFallback(deps.log, "whether the home is ready", false, () => isHomeReady(home), home),
    orFallback(deps.log, "the backlog", [], () => readBacklog(home), home),
    orFallback(deps.log, "the suggestions", [], () => readSuggestions(home), home),
    orFallback(deps.log, "the charter", UNTOUCHED_CHARTER, () => charterState(home), home),
    orFallback(deps.log, "the watches", [], () => deps.watches(), home),
    orFallback(deps.log, "the hold label setting", DEFAULT_HOLD_LABEL, async () => holdLabelText((await deps.settings()).holdLabel)),
  ]);

  const summaries = mate === null ? [] : await readCrew(deps.threads, mate.id, deps.log);
  deps.reports.retain(new Set(summaries.map((summary) => summary.threadId)));
  const crew = await Promise.all(
    summaries.map(async (summary) => {
      const report = await deps.reports.report(summary).catch((error: unknown) => {
        deps.log.error(`Could not read the status line of ${summary.threadId}: ${errorText(error)}`);
        return null;
      });
      return { summary, report };
    }),
  );

  const named = await withProjectNames(buildCards(backlog, crew), deps.projectList);

  // Each card's files, from its task's folder and the paths its words name. One that cannot be read is logged
  // and drawn without a Files button.
  const filesOf = (what: string, taskId: string | null, texts: Array<string | null>) =>
    orFallback(deps.log, `the files of ${what}`, NO_FILES, () => summarizeCardFiles(home, taskId, texts), home);
  const [cards, suggestionCards] = await Promise.all([
    Promise.all(
      named.map(async (card) => ({
        ...card,
        files: await filesOf(card.taskId ?? card.key, card.taskId, [card.backlog?.line ?? null, card.report?.text ?? null]),
      })),
    ),
    Promise.all(
      suggestions.map(async (suggestion) => ({
        ...suggestion,
        files: await filesOf(`the suggestion "${suggestion.label}"`, null, [suggestion.label, suggestion.prompt]),
      })),
    ),
  ]);

  return {
    home,
    homeReady,
    mate: mate === null ? null : { threadId: mate.id, status: mate.status, title: mate.title },
    mateMissing: storedMateId !== null && mate === null,
    cards,
    suggestions: suggestionCards,
    charter,
    watches,
    holdLabel,
  };
}
