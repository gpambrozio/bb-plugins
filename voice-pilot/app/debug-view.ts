/**
 * The debug view's state, apart from React so it is tested plainly: the entries read so far, how they read
 * as text, the side-panel tab they show in, and a request to open it (one per window, like the controller).
 */
import type { ExperimentalPanelController, ExperimentalTabReference } from "@get-bb/plugin-sdk/app";

import type { DebugEntry, DebugKind, DebugPage } from "../server/debug-log";
import type { DebugSessionInfo } from "../server/debug-store";

export interface DebugState {
  sessionId: string | null;
  startedAt: number | null;
  entries: DebugEntry[];
  dropped: number;
  /** The session still runs, so its log can grow. */
  live: boolean;
}

export const EMPTY_DEBUG: DebugState = { sessionId: null, startedAt: null, entries: [], dropped: 0, live: false };

/** A kept session as the header's selector lists it. */
export type DebugSessionItem = DebugSessionInfo & { live: boolean };

/** The seq to read after: the last entry's, or 0 for a session not read yet. */
export function nextSeq(state: DebugState): number {
  return state.entries.at(-1)?.seq ?? 0;
}

/**
 * A page read after `nextSeq(state)`, merged in. A page of another session (listening started again) means
 * the page was read after the wrong seq: `reread` says to read that session from the start.
 */
export function mergePage(state: DebugState, page: DebugPage): { state: DebugState; reread: boolean } {
  if (page.sessionId !== state.sessionId) {
    const fromStart = nextSeq(state) === 0;
    const fresh: DebugState = { sessionId: page.sessionId, startedAt: page.startedAt, entries: fromStart ? page.entries : [], dropped: page.dropped, live: page.live };
    return { state: fresh, reread: !fromStart && page.sessionId !== null };
  }
  if (page.entries.length === 0 && page.dropped === state.dropped && page.live === state.live) return { state, reread: false };
  const last = nextSeq(state);
  const added = page.entries.filter((entry) => entry.seq > last);
  // What the server's cap dropped goes here too, so an open view stays within the caps (astra review, finding 15).
  const kept = [...state.entries, ...added].filter((entry) => entry.seq >= (entry.kind === "briefing" ? page.keptFrom.briefing : page.keptFrom.other));
  return { state: { ...state, entries: kept, dropped: page.dropped, live: page.live }, reread: false };
}

/** How long a session ran (or has run so far): "40 s", "12 min", "1 h 5 min". */
export function sessionLength(session: Pick<DebugSessionItem, "startedAt" | "lastAt" | "endedAt">): string {
  const seconds = Math.max(0, Math.round((Math.max(session.lastAt, session.endedAt ?? 0) - session.startedAt) / 1000));
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const rest = minutes % 60;
  return `${Math.floor(minutes / 60)} h${rest === 0 ? "" : ` ${rest} min`}`;
}

/** The local date and time a session started: "Nov 29, 14:02". */
export function sessionStart(at: number): string {
  const date = new Date(at);
  const month = date.toLocaleString("en-US", { month: "short" });
  const two = (n: number) => String(n).padStart(2, "0");
  return `${month} ${date.getDate()}, ${two(date.getHours())}:${two(date.getMinutes())}`;
}

/** A selector row: when it started, how long it ran, and where; the running session says so. */
export function sessionLabel(session: DebugSessionItem): string {
  const where = session.place === null ? "" : ` · ${session.place}`;
  return `${session.live ? "Live · " : ""}${sessionStart(session.startedAt)} · ${sessionLength(session)}${where}`;
}

/**
 * The session the view shows: the one the reader picked while it is still kept, else the latest (null before
 * any session). Following the latest is what moves the view to a new session when listening starts again.
 */
export function shownSession(sessions: readonly DebugSessionItem[], picked: string | null): string | null {
  if (picked !== null && sessions.some((session) => session.id === picked)) return picked;
  return sessions[0]?.id ?? null;
}

export const KIND_LABELS: Record<DebugKind, string> = {
  session: "Session",
  briefing: "Briefing",
  context: "Context",
  heard: "Heard",
  said: "Said",
  "tool-call": "Tool call",
  "tool-result": "Tool answer",
  "to-thread": "To a thread",
  "question": "Question",
  link: "Link",
  announce: "Announce",
  interrupted: "Interrupted",
  turn: "Turn",
  hook: "Hook",
  error: "Error",
};

/** The chip's colour classes, from bb's semantic tokens. */
export function kindTone(kind: DebugKind): string {
  switch (kind) {
    case "error":
      return "border-destructive text-destructive";
    case "interrupted":
      return "border-warning text-warning-text";
    case "heard":
    case "to-thread":
    case "link":
      return "border-success text-success";
    case "said":
    case "question":
    case "announce":
      return "border-border text-foreground";
    default:
      return "border-border text-muted-foreground";
  }
}

/** The local time of day to the millisecond. */
export function clockTime(at: number): string {
  const date = new Date(at);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())}.${String(date.getMilliseconds()).padStart(3, "0")}`;
}

/** Seconds since listening started, to a tenth. */
export function sinceStart(at: number, startedAt: number | null): string {
  if (startedAt === null) return "";
  return `+${((at - startedAt) / 1000).toFixed(1)} s`;
}

/** Entries the "turns" switch hides: the speech, audio and response markers. */
export function visible(entries: readonly DebugEntry[], showTurns: boolean): DebugEntry[] {
  return showTurns ? [...entries] : entries.filter((entry) => entry.kind !== "turn");
}

/** A long text starts folded. */
export function isLong(text: string): boolean {
  return text.length > 600 || text.split("\n").length > 12;
}

/** The whole log as plain text, for the Copy button. */
export function asText(state: DebugState): string {
  const head =
    state.sessionId === null
      ? "Voice Pilot debug log: no session yet."
      : `Voice Pilot debug log, session ${state.sessionId}${state.startedAt === null ? "" : `, started ${sessionStart(state.startedAt)}`}`;
  const dropped = state.dropped > 0 ? `\n(${state.dropped} older entries were dropped at the cap.)` : "";
  const lines = state.entries.map((entry) => {
    const when = `${clockTime(entry.at)} ${sinceStart(entry.at, state.startedAt)}`.trim();
    const body = entry.text === undefined ? "" : `\n${entry.text.replace(/^/gmu, "    ")}`;
    return `[${when}] ${KIND_LABELS[entry.kind]}: ${entry.title}${body}`;
  });
  return [head + dropped, ...lines].join("\n");
}

/** The debug tab as bb addresses it: an action tab in a thread's side panel, beside the chat. */
export const DEBUG_TAB = { id: "debug", context: { kind: "thread" }, availability: "action" } as const satisfies ExperimentalTabReference;

/** Opens (or focuses) the debug tab in `panel`; false when that surface has no thread side panel. */
export function openDebugTab(panel: Pick<ExperimentalPanelController, "openTab">): boolean {
  return panel.openTab({ tab: DEBUG_TAB });
}

/** How long a request to open the tab waits for its thread to show. */
export const DEBUG_OPEN_WAIT_MS = 10_000;

export interface DebugOpenWanted {
  /** The thread whose side panel should show the tab; null for none, which the overlay sends to the Voice page. */
  threadId: string | null;
  at: number;
}

/**
 * A request to open the debug tab where no panel controller of a thread is at hand: the pill (an app overlay,
 * outside every thread view) and the palette or the header menu when the focused surface declines. A
 * component inside the thread view (`DebugOpener`, in the thread's composer) opens it, and the overlay turns
 * a request with no thread into a navigation to the Voice page, which shows the log too. One per window.
 */
class DebugOpenRequest {
  private current: DebugOpenWanted | null = null;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly now: () => number = Date.now) {}

  get wanted(): DebugOpenWanted | null {
    return this.current;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  ask(threadId: string | null): void {
    this.current = { threadId, at: this.now() };
    this.changed();
  }

  /** Whether the tab should open in `threadId`'s panel now. */
  isFor(threadId: string | null): boolean {
    const wanted = this.current;
    return wanted !== null && threadId !== null && wanted.threadId === threadId && this.now() - wanted.at <= DEBUG_OPEN_WAIT_MS;
  }

  done(): void {
    if (this.current === null) return;
    this.current = null;
    this.changed();
  }

  private changed(): void {
    for (const listener of this.listeners) listener();
  }
}

export function makeDebugOpenRequest(now?: () => number): DebugOpenRequest {
  return new DebugOpenRequest(now);
}

export const debugOpen = makeDebugOpenRequest();

/**
 * Opens the debug tab from a palette command or a menu: in the focused surface's panel when it takes the tab,
 * else in `threadId`'s once it shows, else on the Voice page.
 */
export function openDebugLog(panel: Pick<ExperimentalPanelController, "openTab">, threadId: string | null, request = debugOpen): void {
  if (openDebugTab(panel)) return;
  request.ask(threadId);
}
