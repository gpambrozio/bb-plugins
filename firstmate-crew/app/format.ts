/** Words and small pure helpers the board shares. */
import { isHeld } from "../shared/waiting";
import type { BacklogItem, ColumnId, CrewState, CrewSummary, FleetCard, ParentNotifications, ThreadStatus, WatchResult, WatchSummary } from "../shared/types";

export const COLUMN_TITLES: Readonly<Record<ColumnId, string>> = {
  queued: "Queued",
  working: "Working",
  blocked: "Blocked",
  parked: "Parked",
  done: "Done",
  failed: "Failed",
  idle: "Idle",
};

export const STATE_WORDS: Readonly<Record<CrewState, string>> = {
  working: "Working",
  "needs-decision": "Needs a decision",
  blocked: "Blocked",
  paused: "Paused",
  done: "Done",
  failed: "Failed",
  resolved: "Resolved",
};

export const STATUS_WORDS: Readonly<Record<ThreadStatus, string>> = {
  pending: "starting",
  idle: "idle",
  starting: "starting",
  active: "working",
  stopping: "stopping",
  error: "errored",
};

/**
 * What a crewmate's Notify parent setting costs the first mate, or null for `auto`, which tells it
 * everything. The captain may have chosen it, so the board says so and changes nothing.
 */
export function parentNotificationsWarning(value: ParentNotifications): string | null {
  switch (value) {
    case "auto":
      return null;
    case "stuck":
      return "Notify parent is When stuck: the first mate isn't told when this worker finishes a turn.";
    case "off":
      return "Notify parent is Off: the first mate isn't told anything about this worker.";
  }
}

/**
 * Where a card stands, in one line: what its worker last said, or why nobody has said anything. A worker in a
 * new turn has not reported on it yet, so what it said before is named as such. `blocker` is what a task not
 * started yet waits for.
 */
export function nowText(card: FleetCard, blocker?: string | null): string {
  const { crew, report, backlog } = card;
  if (crew === null) return backlog?.section === "in-flight" ? "No worker is running for this item." : `Not started.${blocker ? ` Waits for: ${blocker}` : ""}`;
  const said = report === null ? null : `${STATE_WORDS[report.state]}: ${report.text}`;
  if (card.column === "working") return said === null ? "Working." : `Working. Before that: ${said}`;
  return said ?? `${capitalized(STATUS_WORDS[crew.status])}.`;
}

/** What a card that waits on the captain asks: the hold, else that the decision is theirs. */
export function askText(card: FleetCard): string | null {
  const { backlog } = card;
  if (backlog === null || !isHeld(backlog)) return null;
  return backlog.hold || "This is yours to decide.";
}

/** What the worker itself is waiting for: an answer to its questions, permissions or plans. */
export function askingText(crew: Pick<CrewSummary, "pendingInteractions">): string {
  return crew.pendingInteractions === 1 ? "The worker waits on an answer." : `The worker waits on ${crew.pendingInteractions} answers.`;
}

function capitalized(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Whether the thread is in the middle of a turn, so it can be interrupted. */
export function isRunning(status: ThreadStatus): boolean {
  return status === "active" || status === "starting" || status === "stopping";
}

const WATCH_RESULTS: Readonly<Record<WatchResult, string>> = {
  never: "not run yet",
  silent: "nothing new",
  queued: "waiting for the first mate",
  dropped: "dropped before the first mate could take it",
  delivered: "sent to the first mate",
  failed: "failed",
  invalid: "cannot run",
};

/** "just now", "5m ago", "3h ago", "2d ago". */
export function relativeTime(iso: string, now: number = Date.now()): string {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return "";
  const seconds = Math.max(0, Math.round((now - then) / 1000));
  if (seconds < 45) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 36) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

/** One line on how a watch stands: "off · ran 5m ago · nothing new". */
export function watchStatusText(watch: WatchSummary, now: number = Date.now()): string {
  const parts: string[] = [];
  if (!watch.enabled) parts.push("off");
  if (watch.running) parts.push("running now");
  if (watch.lastRunAt !== null && watch.lastResult !== "invalid") parts.push(`ran ${relativeTime(watch.lastRunAt, now)}`);
  parts.push(WATCH_RESULTS[watch.lastResult]);
  return parts.join(" · ");
}

/** A file's size for a list: "812 B", "4.2 KB", "13 MB". */
export function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`;
}

/** A pull request's address without the host: "owner/repo/pull/12". */
export function shortUrl(url: string): string {
  return url.replace(/^https?:\/\/(www\.)?github\.com\//, "");
}

/** What a card's Answer box sends: the captain's words under the task they are about. The charter quotes it. */
export function answerText(item: Pick<BacklogItem, "id" | "title">, text: string): string {
  return `${item.id} — ${item.title}: ${text}`;
}

/**
 * What a card's Answer box names its words by: the backlog item's id, else the crewmate's task id, else —
 * for a crewmate that matches no backlog item and has no task — its thread id, which the first mate can
 * look up. A card is always one or the other, so there is always an id.
 */
export function cardSubject(card: Pick<FleetCard, "taskId" | "title" | "backlog" | "crew">): { id: string; title: string } {
  const id = card.backlog?.id ?? card.taskId ?? card.crew?.threadId ?? card.title;
  return { id, title: card.title };
}

/** A time after a date: read whole (`14:05:09` is never `14:05` and `:09`), or not at all. */
const TIME = String.raw`\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?![:.]?\d)`;
/** `Z`, `+02:00`, `-1030` or ` UTC`; an offset needs its minutes, so `14:05-15` is not a zone. */
const ZONE = String.raw`(?:Z|[+-]\d{2}:?\d{2}(?!\d)|\s?UTC\b)`;
/**
 * The timestamp at a note's start: a date, then a time and a zone when they are there. Read on its own and
 * taken whole, so nothing after it can make it give back part of itself. A date followed by something
 * shaped like a time that is not one is no timestamp at all.
 */
const LEADING_TIMESTAMP = new RegExp(String.raw`^\d{4}-\d{2}-\d{2}(?:[T ]${TIME}${ZONE}?|(?![T ]\d{1,2}:\d))`);
/** What may follow the timestamp: spaces, a colon or a dash, spaces. */
const SEPARATOR = /^(\s*)([:\-–—]?)(\s*)/;

/**
 * A note as a card shows it: without the date the first mate writes in front of it (`2026-12-18: …`,
 * `2026-12-18 14:05 - …`), which the card has no room for. Only a whole leading timestamp, followed by a
 * separator and something to show, is left off; anything else, a timestamp alone included, is shown as
 * written. Dates elsewhere stay, and a dash must be followed by a space, so `-5%` keeps its sign.
 */
export function noteText(note: string): string {
  const stamp = LEADING_TIMESTAMP.exec(note);
  if (stamp === null) return note;
  const after = note.slice(stamp[0].length);
  const [separator = "", before = "", mark = "", spaces = ""] = SEPARATOR.exec(after) ?? [];
  // A dash with no space after it is a sign (`-5%`), part of the note; spaces must then separate it.
  const isSign = mark !== "" && mark !== ":" && spaces === "" && after.length > separator.length;
  if ((mark === "" || isSign) && before === "") return note;
  const message = (mark === "" || isSign ? after.slice(before.length) : after.slice(separator.length)).trim();
  return message === "" ? note : message;
}
