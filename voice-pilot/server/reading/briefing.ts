// What the voice is told about the threads: the facts for its greeting, the briefing and the list of
// what waits on the user. Plain text for the voice model, with handles for threads and no bb id.
//
// Titles, project names and replies are other people's text. They are never read for meaning here: only
// made plain, cut, and quoted, by the rules in spoken.ts.
import type { ThreadRow } from "./bb-reads";
import type { Handles } from "./handles";
import { cut, excerpt, plain, quoted } from "./spoken";

export const SPOKEN_TITLE_MAX = 80;
const PROJECT_NAME_MAX = 40;
/** A reply in the briefing, and the shorter cut tried before replies are dropped. */
const REPLY_MAX = 200;
const REPLY_SHORT_MAX = 80;
/** G-1: the greeting names this many threads and counts the rest. */
const GREETING_MAX = 5;

export const GREETING_UNREADABLE = "The threads could not be read just now.";

const UNTITLED = "an untitled thread";
const UNNAMED = "an unnamed project";

export function spokenTitle(row: Pick<ThreadRow, "title">): string {
  const title = plain(row.title);
  return title === "" ? UNTITLED : cut(title, SPOKEN_TITLE_MAX);
}

/** The title in quotes, as someone else's words; a thread without one is named, not quoted. */
export function quotedTitle(row: ThreadRow): string {
  const title = spokenTitle(row);
  return title === UNTITLED ? title : quoted(title);
}

/** A project as it is said, in a thread's line and in a read-back alike: its name made plain and cut. */
export function spokenProject(name: string): string {
  const project = plain(name);
  return project === "" ? UNNAMED : cut(project, PROJECT_NAME_MAX);
}

/** The thread as a sentence names it: its title, its project, and whether it is a sub-thread. */
export function spokenThread(row: ThreadRow): string {
  const project = spokenProject(row.projectName);
  const where = project === UNNAMED ? `in ${UNNAMED}` : `in the project ${quoted(project)}`;
  return `${quotedTitle(row)}, ${where}${row.root ? "" : ", a sub-thread"}`;
}

const STATE_WORDS: Record<ThreadRow["state"], string> = {
  waiting: "is waiting on the user",
  failed: "has failed",
  working: "is working",
  starting: "is starting",
  idle: "is idle",
};

export function stateWords(row: ThreadRow): string {
  return row.state === "idle" && row.unread ? "is idle, with something the user has not read" : STATE_WORDS[row.state];
}

function byNewest(a: ThreadRow, b: ThreadRow): number {
  return b.updatedAt - a.updatedAt;
}

function counted(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** G-1: the root threads waiting on the user, then those running, five at most, the rest as a count. */
export function greetingFacts(rows: ThreadRow[]): string {
  const roots = rows.filter((row) => row.root);
  const waitingRows = roots.filter((row) => row.state === "waiting").sort(byNewest);
  const running = roots.filter((row) => row.state === "working" || row.state === "starting").sort(byNewest);
  const all = [...waitingRows, ...running];
  if (all.length === 0) return "Nothing is running and nothing waits on the user.";
  const lines = all.slice(0, GREETING_MAX).map((row) => `${spokenThread(row)}, ${stateWords(row)}.`);
  const moreWaiting = Math.max(0, waitingRows.length - GREETING_MAX);
  const moreRunning = all.length - GREETING_MAX - moreWaiting;
  const more = [...(moreWaiting > 0 ? [`${moreWaiting} more waiting on the user`] : []), ...(moreRunning > 0 ? [`${moreRunning} more running`] : [])];
  if (more.length > 0) lines.push(`and ${more.join(", and ")}.`);
  return lines.join("\n");
}

/** A sub-thread that needs someone: it waits on the user, or it failed. */
function needsSomeone(row: ThreadRow): boolean {
  return row.state === "waiting" || row.state === "failed";
}

/** One line of the briefing: a thread at the top, and the sub-threads under it that need someone. */
interface Entry {
  row: ThreadRow;
  needy: ThreadRow[];
  /** Its place in the order, most urgent first, and the kind it is counted as when left out. */
  urgency: number;
}

const URGENCY_KINDS = ["waiting on the user", "with a sub-thread that needs someone", "failed", "working", "starting", "idle and unread", "idle"];

function urgencyOf(row: ThreadRow, needy: ThreadRow[]): number {
  if (row.state === "waiting") return 0;
  if (needy.length > 0) return 1;
  if (row.state === "failed") return 2;
  if (row.state === "working") return 3;
  if (row.state === "starting") return 4;
  return row.unread ? 5 : 6;
}

/**
 * The briefing's threads, most urgent first: every root thread, and a sub-thread whose parent is not among
 * the rows (a hidden thread's child) when it or one below it needs someone, so that it is not lost (C-10).
 */
function entries(rows: ThreadRow[]): Entry[] {
  const byId = new Map(rows.map((row) => [row.id, row]));
  /** The highest thread above `row` that is among the rows; `row` itself when it has none. */
  const topOf = (row: ThreadRow): ThreadRow => {
    const seen = new Set([row.id]);
    let top = row;
    while (top.parentId !== null) {
      const parent = byId.get(top.parentId);
      if (parent === undefined || seen.has(parent.id)) break;
      seen.add(parent.id);
      top = parent;
    }
    return top;
  };
  const needyUnder = new Map<string, ThreadRow[]>();
  for (const row of rows) {
    const top = topOf(row);
    if (top !== row && needsSomeone(row)) needyUnder.set(top.id, [...(needyUnder.get(top.id) ?? []), row]);
  }
  return rows
    .filter((row) => topOf(row) === row && (row.root || needsSomeone(row) || needyUnder.has(row.id)))
    .map((row) => {
      const needy = (needyUnder.get(row.id) ?? []).sort((a, b) => Number(b.state === "waiting") - Number(a.state === "waiting") || byNewest(a, b));
      return { row, needy, urgency: urgencyOf(row, needy) };
    })
    .sort((a, b) => a.urgency - b.urgency || byNewest(a.row, b.row));
}

/**
 * The ids of the threads the briefing tells, in its order: most urgent first. For whoever gathers the replies
 * and cannot read every thread's.
 */
export function briefingOrder(rows: ThreadRow[]): string[] {
  return entries(rows).map((entry) => entry.row.id);
}

/** An entry's line. `handle` names a thread; `replyMax` 0 leaves the reply out. */
function entryLine(entry: Entry, handle: (id: string) => string, replies: Map<string, string>, replyMax: number): string {
  let line = `${handle(entry.row.id)}: ${spokenThread(entry.row)}, ${stateWords(entry.row)}.`;
  if (entry.needy.length > 0) {
    const subs = entry.needy.map((sub) => `${handle(sub.id)} ${quotedTitle(sub)}, ${sub.state === "waiting" ? "waiting on the user" : "failed"}`);
    line += ` Sub-threads that need someone: ${subs.join("; ")}.`;
  }
  const reply = replies.get(entry.row.id);
  if (replyMax > 0 && reply !== undefined && reply.trim() !== "") line += ` Latest reply: ${quoted(excerpt(reply, replyMax))}`;
  return line;
}

/**
 * What the briefing says was left out: the replies, and the threads it did not tell, counted by kind
 * (`untold[urgency]`). Null when nothing was.
 */
function leftOut(replies: boolean, untold: number[]): string | null {
  const total = untold.reduce((sum, count) => sum + count, 0);
  const parts: string[] = [];
  if (replies) parts.push("The latest replies");
  if (total > 0) {
    const kinds = untold.flatMap((count, urgency) => (count > 0 ? [`${count} ${URGENCY_KINDS[urgency]}`] : []));
    parts.push(`${counted(total, "more thread", "more threads")} (${kinds.join(", ")})`);
  }
  if (parts.length === 0) return null;
  const oneThread = !replies && total === 1;
  return `${parts.join(" and ")} ${oneThread ? "was" : "were"} left out to keep this short.`;
}

/**
 * C-10: the sentence for the threads whose latest reply could not be read, each by its handle and title. With
 * no `handles` they are only counted, for when there is no room to name them.
 */
export function repliesNotRead(rows: ThreadRow[], handles: Handles | null): string {
  const which = handles === null ? counted(rows.length, "thread", "threads") : rows.map((row) => `${handles.thread(row.id)} ${quotedTitle(row)}`).join("; ");
  return `The latest ${rows.length === 1 ? "reply" : "replies"} of ${which} could not be read.`;
}

/** A handle as long as any real one, for measuring a line before a thread is given its handle. */
export const HANDLE_ROOM = "T000000";

/**
 * C-1: every root thread, most urgent first: title, project, state, the latest reply in short and the
 * sub-threads that need someone. `replies` holds the latest reply of the threads that have one, by id, as the
 * text rich.ts makes of it: what is cut here is what is quoted, so markup would be quoted as markup.
 * The text is at most `budget` characters: with many threads the replies are cut shorter, then dropped,
 * then the least urgent threads are counted instead of told, and the last line says what was left out
 * (C-10). Only a thread that is told gets a handle.
 */
export function briefing(rows: ThreadRow[], replies: Map<string, string>, handles: Handles, budget: number): string {
  const all = entries(rows);
  if (all.length === 0) return "There are no threads.";
  const head = `${counted(all.length, "thread", "threads")}, most urgent first.`;
  const told = (shown: Entry[], replyMax: number, note: string | null): string =>
    [head, ...shown.map((entry) => entryLine(entry, (id) => handles.thread(id), replies, replyMax)), ...(note === null ? [] : [note])].join("\n");
  const roomFor = (lines: string[]): boolean => lines.join("\n").length <= budget;

  for (const replyMax of [REPLY_MAX, REPLY_SHORT_MAX]) {
    if (roomFor([head, ...all.map((entry) => entryLine(entry, () => HANDLE_ROOM, replies, replyMax))])) return told(all, replyMax, null);
  }

  // Without replies: as many threads as fit with the note about the rest, the least urgent going first.
  const hadReplies = all.some((entry) => (replies.get(entry.row.id) ?? "").trim() !== "");
  const lines = all.map((entry) => entryLine(entry, () => HANDLE_ROOM, replies, 0));
  const untold = URGENCY_KINDS.map(() => 0);
  let length = [head, ...lines].join("\n").length;
  let shown = all.length;
  for (;;) {
    const note = leftOut(hadReplies, untold);
    // A budget too small for even the note is kept by cutting the text.
    if (shown === 0 || length + (note === null ? 0 : note.length + 1) <= budget) return told(all.slice(0, shown), 0, note).slice(0, budget);
    shown -= 1;
    length -= lines[shown].length + 1;
    untold[all[shown].urgency] += 1;
  }
}

/**
 * C-2: every thread with a question or an approval pending, sub-threads too, most recent first. The text is at
 * most `budget` characters: with more threads than fit, the ones that have waited longest are counted instead
 * of told, and the last line says so (C-10). Only a thread that is told gets a handle.
 */
export function waiting(rows: ThreadRow[], handles: Handles, budget = Number.POSITIVE_INFINITY): string {
  const pending = rows.filter((row) => row.state === "waiting").sort(byNewest);
  if (pending.length === 0) return "Nothing waits on the user.";
  const head = pending.length === 1 ? "1 thread waits on the user." : `${pending.length} threads wait on the user, most recent first.`;
  const line = (row: ThreadRow, handle: string): string => `${handle}: ${spokenThread(row)}.`;
  const lengths = pending.map((row) => line(row, HANDLE_ROOM).length);
  let length = lengths.reduce((sum, each) => sum + each + 1, head.length);
  let shown = pending.length;
  for (;;) {
    const untold = pending.length - shown;
    const note = untold === 0 ? null : `${counted(untold, "more thread waits", "more threads wait")} on the user, left out to keep this short.`;
    // A budget too small for even the note is kept by cutting the text.
    if (shown === 0 || length + (note === null ? 0 : note.length + 1) <= budget) {
      const told = pending.slice(0, shown).map((row) => line(row, handles.thread(row.id)));
      return [head, ...told, ...(note === null ? [] : [note])].join("\n").slice(0, budget);
    }
    shown -= 1;
    length -= lengths[shown] + 1;
  }
}
