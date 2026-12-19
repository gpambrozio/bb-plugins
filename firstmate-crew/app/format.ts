/** Words and small pure helpers the board shares. */
import type { BacklogItem, ColumnId, CrewState, FleetCard, ParentNotifications, ThreadStatus, WatchResult, WatchSummary } from "../shared/types";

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

/** A time after a date: read whole, so a separator is never taken out of it (`14:05:09` is not `14:05` and `:09`). */
const TIME = String.raw`\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?![:.]?\d)`;
const ZONE = String.raw`(?:Z|[+-]\d{2}(?::?\d{2})?|\s?UTC)?`;
/**
 * A leading date the first mate writes in front of a note (`2026-12-18: …`, `2026-12-18 14:05 - …`): the
 * date, an optional time and zone, then a colon, a dash with a space after it, or a space. A time after the
 * date is part of it or nothing is taken, so a timestamp alone stays whole; a dash must be followed by a
 * space, so `-5%` keeps its sign.
 */
const LEADING_DATE = new RegExp(
  String.raw`^\d{4}-\d{2}-\d{2}(?:[T ]${TIME}${ZONE}|(?![T ]\d{1,2}:\d{2}))(?:\s*:\s*|\s*[-–—]\s+|\s+)`,
);

/** A note as a card shows it: without a leading date, which the card has no room for. Dates elsewhere stay. */
export function noteText(note: string): string {
  const rest = note.replace(LEADING_DATE, "").trim();
  return rest === "" ? note : rest;
}
