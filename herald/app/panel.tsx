/**
 * The Herald page: every thread waiting on the user, each with the sentence
 * Herald wrote for it. A tap opens the thread; *Read again* on a card says
 * its sentence again. The list keeps itself current — the overlay re-reads it
 * on every nudge from the server and on reconnect — so there is no Refresh.
 * Below it, the newest past sentences of every thread, which the page re-reads
 * on the same nudges.
 */
import {
  experimental_ThreadStatusGlyph as ThreadStatusGlyph,
  experimental_useSidebarThreads,
  experimental_usePluginId,
  useBbNavigate,
  useRealtime,
  useRealtimeConnectionState,
  useRpc,
  useSettings,
  useSidebarThreadRowStatus,
  type ExperimentalBadge,
} from "@get-bb/plugin-sdk/app";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode } from "react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";

import type { RpcContract } from "../shared/contract";
import { ENTRIES_CHANNEL, sentenceText, type AttentionEntry, type RecentHistoryItem } from "../shared/herald";
import type { PushStatus } from "../shared/push";
import { getAnnouncer, isMutedHere, onMuteChange, setMutedHere } from "./announcer";
import { useEntries } from "./entries";
import { useGlobalMuted } from "./global-mute";
import { HERALD_ICONS } from "./icons";
import { openPluginSettings } from "./open-settings";
import { openThread } from "./open-thread";
import { joinRows, type Row, type RowReason } from "./rows";
import { canPlaySpeech, speechPlatform } from "./speech";
import { TipButton } from "./tip-button";

export const PANEL_PATH = "waiting";

const TEST_SENTENCE = "This is Herald. Your agents will be announced like this.";

/** How often relative times and the fresh-entry grace are re-evaluated. */
const TICK_MS = 15_000;

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function relativeTime(at: number, now: number): string {
  const seconds = Math.round((now - at) / 1000);
  if (!Number.isFinite(seconds)) return "";
  if (seconds < 45) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  return days === 1 ? "yesterday" : `${days} days ago`;
}

interface ReasonLook {
  icon: string;
  label: string;
  className: string;
}

export function lookOf(reason: RowReason): ReasonLook {
  switch (reason) {
    case "question":
      return { icon: "MessageQuestion", label: "Question", className: "text-foreground" };
    case "plan":
      return { icon: "ListTodo", label: "Plan to approve", className: "text-foreground" };
    case "permission":
      return { icon: "Lock", label: "Permission", className: "text-warning-text" };
    case "input":
      return { icon: "MessageQuestion", label: "Waiting for input", className: "text-foreground" };
    case "finished":
      return { icon: "Check", label: "Finished", className: "text-success" };
    case "error":
      return { icon: "X", label: "Error", className: "text-destructive" };
    case "attention":
      return { icon: HERALD_ICONS.megaphone, label: "Needs you", className: "text-foreground" };
  }
}

/**
 * The time, for "5 min ago", moved on every `TICK_MS`. A tab that is not
 * showing passes `running: false` to stop the clock, and catches up when it
 * shows again.
 */
export function useNow(running = true): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(timer);
  }, [running]);
  return now;
}

/** The rows the panel and the sidebar badge both count. */
export function useRows(): { rows: Row[] | null; error: string | null } {
  const { entries, error } = useEntries();
  const sidebar = experimental_useSidebarThreads();
  const now = useNow();
  const rows = useMemo(
    () => (entries === null ? null : joinRows(entries, sidebar.status === "ready" ? sidebar.threads : null, now)),
    [entries, sidebar.status, sidebar.threads, now],
  );
  return { rows, error };
}

function useMutedHere(): boolean {
  return useSyncExternalStore(onMuteChange, isMutedHere);
}

/**
 * Says a sentence again, for *Read again* and the banner's play button. An
 * explicit press speaks here even when announcements are off or this device
 * is muted, as *Test voice* does; see `Announcer.speakText`.
 */
export async function readAgain(sentence: string): Promise<void> {
  const announcer = getAnnouncer();
  if (announcer === null) return;
  try {
    const blocked = await announcer.speakText(sentence, { force: true });
    if (blocked !== null) toast.info(blocked);
  } catch (error) {
    toast.error(errorText(error));
  }
}

function Sentence({ entry }: { entry: AttentionEntry | null }): ReactNode {
  if (entry === null) return <p className="text-sm text-muted-foreground">No sentence from Herald for this one.</p>;
  if (entry.summary.status === "ready" || entry.summary.status === "written") {
    return <p className="text-sm italic text-foreground">{entry.summary.text}</p>;
  }
  if (entry.summary.status === "pending") return <p className="text-sm italic text-muted-foreground">Writing the sentence…</p>;
  return (
    <p className="text-xs text-muted-foreground">
      Not announced: this kind of event is switched off, Herald is set to Silent or Questions only for this thread, the
      thread that started this one speaks for it, or the sentence tool chose to say nothing.
    </p>
  );
}

/**
 * The glyph bb's sidebar draws for the thread — unread, waiting for input,
 * running — with a status another plugin set on its row. Nothing while bb's
 * list is still loading.
 */
function StatusGlyph({ threadId, indicator }: { threadId: string; indicator: Row["indicator"] }) {
  const rowStatus = useSidebarThreadRowStatus(threadId);
  if (indicator === null) return null;
  return (
    <span className="inline-flex shrink-0 items-center">
      <ThreadStatusGlyph indicator={indicator} rowStatus={rowStatus} size="compact" />
    </span>
  );
}

/** Opens a thread, at the message its sentence was about when that is known. */
type OnOpen = (threadId: string, messageSeq: number | undefined) => void;

function RowCard({ row, now, onOpen }: { row: Row; now: number; onOpen: OnOpen }) {
  const look = lookOf(row.reason);
  const entry = row.entry;
  // The sentence to read again — spoken, or written down unspoken: none
  // while it is being written, none for a kind that is switched off or a
  // thread Herald has no entry for.
  const sentence = entry === null ? null : sentenceText(entry);
  const open = () => onOpen(row.threadId, entry?.messageSeq);
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      open();
    }
  };
  return (
    <div
      role="link"
      tabIndex={0}
      aria-label={`Open ${row.title}`}
      onClick={open}
      onKeyDown={onKeyDown}
      className="cursor-pointer space-y-2 rounded-lg border border-border bg-card p-3 hover:bg-state-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
    >
      <div className="flex min-w-0 items-center gap-2">
        <StatusGlyph threadId={row.threadId} indicator={row.indicator} />
        <span className={cn("inline-flex shrink-0 items-center gap-1 text-xs font-semibold", look.className)}>
          <Icon name={look.icon} className="size-3.5" aria-hidden />
          {look.label}
        </span>
        <span className="min-w-0 truncate text-sm font-semibold">{row.title}</span>
        <span className="ml-auto shrink-0 text-xs text-muted-foreground">{relativeTime(row.at, now)}</span>
        {canPlaySpeech() ? (
          <TipButton
            variant="ghost"
            size="icon"
            className="size-7 shrink-0"
            label="Read again"
            disabled={sentence === null}
            onClick={(event) => {
              event.stopPropagation();
              if (sentence !== null) void readAgain(sentence);
            }}
            onKeyDown={(event) => event.stopPropagation()}
          >
            <Icon name={HERALD_ICONS.volume} />
          </TipButton>
        ) : null}
      </div>
      {entry?.lastRequest ? <p className="truncate text-xs text-muted-foreground">{entry.lastRequest}</p> : null}
      {entry === null ? null : (
        <div className="space-y-0.5">
          <p className="text-sm">{entry.headline}</p>
          {entry.detail === null ? null : <p className="line-clamp-4 text-xs text-muted-foreground">{entry.detail}</p>}
        </div>
      )}
      <Sentence entry={entry} />
    </div>
  );
}

/**
 * The newest past sentences of every thread, re-read on mount, on every
 * entries nudge (a sentence landing is one) and when the connection comes
 * back. One read at a time; nudges during a read ask for one more afterwards.
 */
function useRecentHistory(): { items: RecentHistoryItem[] | null; error: string | null } {
  const rpc = useRpc<RpcContract>();
  const connection = useRealtimeConnectionState();
  const [state, setState] = useState<{ items: RecentHistoryItem[] | null; error: string | null }>({ items: null, error: null });
  const reading = useRef<{ busy: boolean; again: boolean }>({ busy: false, again: false });

  const refresh = useCallback(() => {
    const flags = reading.current;
    if (flags.busy) {
      flags.again = true;
      return;
    }
    flags.busy = true;
    rpc
      .call("history.recent", {})
      .then(
        ({ items }) => setState({ items, error: null }),
        (cause: unknown) => setState((current) => ({ ...current, error: errorText(cause) })),
      )
      .finally(() => {
        flags.busy = false;
        if (flags.again) {
          flags.again = false;
          refresh();
        }
      });
  }, [rpc]);

  useEffect(refresh, [refresh]);
  useRealtime(ENTRIES_CHANNEL, refresh);

  // Whatever changed while the connection was down never arrives as a signal.
  const previous = useRef(connection);
  useEffect(() => {
    if (previous.current === "reconnecting" && connection === "connected") refresh();
    previous.current = connection;
  }, [connection, refresh]);

  return state;
}

function HistoryCard({ item, now, onOpen }: { item: RecentHistoryItem; now: number; onOpen: OnOpen }) {
  const look = lookOf(item.reason);
  const title = item.threadTitle ?? (item.threadExists ? "A thread" : "A thread that no longer exists");
  const open = item.threadExists ? () => onOpen(item.threadId, item.messageSeq) : undefined;
  const onKeyDown = (event: KeyboardEvent<HTMLLIElement>) => {
    if (open === undefined || event.target !== event.currentTarget) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      open();
    }
  };
  return (
    <li
      role={open === undefined ? undefined : "link"}
      tabIndex={open === undefined ? undefined : 0}
      aria-label={open === undefined ? undefined : `Open ${title}`}
      onClick={open}
      onKeyDown={onKeyDown}
      className={cn(
        "space-y-1 rounded-lg border border-border bg-card p-3",
        open !== undefined && "cursor-pointer hover:bg-state-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
      )}
    >
      <div className="flex min-w-0 items-center gap-2">
        <span className={cn("inline-flex shrink-0 items-center gap-1 text-xs font-semibold", look.className)}>
          <Icon name={look.icon} className="size-3.5" aria-hidden />
          {look.label}
        </span>
        <span className="min-w-0 truncate text-sm font-semibold">{title}</span>
        <span className="ml-auto shrink-0 text-xs text-muted-foreground">{relativeTime(Date.parse(item.createdAt), now)}</span>
        {canPlaySpeech() ? (
          <TipButton
            variant="ghost"
            size="icon"
            className="size-7 shrink-0"
            label="Read again"
            onClick={(event) => {
              event.stopPropagation();
              void readAgain(item.text);
            }}
            onKeyDown={(event) => event.stopPropagation()}
          >
            <Icon name={HERALD_ICONS.volume} />
          </TipButton>
        ) : null}
      </div>
      {item.projectName === null ? null : <p className="truncate text-xs text-muted-foreground">{item.projectName}</p>}
      <p className="text-sm italic text-foreground">{item.text}</p>
    </li>
  );
}

/** Past sentences from every thread in every project, newest first. */
function RecentHistory({ now, onOpen }: { now: number; onOpen: OnOpen }) {
  const { items, error } = useRecentHistory();
  return (
    <section aria-label="Recent sentences" className="space-y-2 pt-4">
      <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Recent sentences</h2>
      {items === null ? (
        <p className="text-sm text-muted-foreground">{error ?? "Loading…"}</p>
      ) : items.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nothing yet: what Herald says about each thread, in every project, is listed here.</p>
      ) : (
        <ol className="space-y-2">
          {items.map((item) => (
            <HistoryCard key={`${item.threadId}:${item.eventId}`} item={item} now={now} onOpen={onOpen} />
          ))}
        </ol>
      )}
    </section>
  );
}

/**
 * Why Herald's push notifications are not going out although the switch is
 * on, or which threads bb has not taken back yet; null when there is nothing
 * to say. Read again when the switch changes, on every entries nudge (an
 * event is when a send can fail) and on reconnect.
 */
function usePushProblem(): string | null {
  const rpc = useRpc<RpcContract>();
  const connection = useRealtimeConnectionState();
  const switchedOn = useSettings().values?.pushSentences === true;
  const [status, setStatus] = useState<PushStatus | null>(null);
  const refresh = useCallback(() => {
    rpc.call("push.status", {}).then(setStatus, () => setStatus(null));
  }, [rpc]);
  useEffect(refresh, [refresh, switchedOn]);
  useRealtime(ENTRIES_CHANNEL, refresh);
  const previous = useRef(connection);
  useEffect(() => {
    if (previous.current === "reconnecting" && connection === "connected") refresh();
    previous.current = connection;
  }, [connection, refresh]);
  return status?.message ?? null;
}

/**
 * Herald muted on every device — from this page, its settings' master switch
 * or `bb herald mute` — with the way back. Hidden while it speaks, and until
 * the server has said.
 */
function GlobalMuteNotice() {
  const rpc = useRpc<RpcContract>();
  const muted = useGlobalMuted();
  const [busy, setBusy] = useState(false);
  if (muted !== true) return null;
  function onUnmute() {
    setBusy(true);
    rpc
      .call("mute.set", { muted: false })
      .catch((caught: unknown) => toast.error(`Could not unmute Herald: ${errorText(caught)}`))
      .finally(() => setBusy(false));
  }
  return (
    <div role="status" className="mx-3 mt-2 flex items-center gap-2 rounded-md border border-warning p-2 text-xs text-warning-text">
      <Icon name={HERALD_ICONS.volumeOff} className="size-4 shrink-0" aria-hidden />
      <p className="min-w-0 flex-1">Herald is muted on every device. Nothing is spoken until it is unmuted, and what comes up meanwhile is not said later.</p>
      <TipButton variant="outline" size="sm" label="Let Herald speak again on every device" disabled={busy} onClick={onUnmute}>
        Unmute
      </TipButton>
    </div>
  );
}

function hintFor(): string | null {
  if (!canPlaySpeech()) return "This device can neither play audio nor speak, so summaries can only be read here.";
  switch (speechPlatform()) {
    case "desktop":
      return null;
    case "browser":
      return "In a browser tab, press Test voice once so the page is allowed to speak.";
    case "mobile":
      return "The mobile app speaks only while it is open on screen, after one press of Test voice, and only when Speak in the mobile app is on in Herald's settings.";
  }
}

export function HeraldPanel() {
  const { rows, error } = useRows();
  const navigate = useBbNavigate();
  const onOpen: OnOpen = (threadId, messageSeq) => openThread(navigate, threadId, messageSeq);
  const pluginId = experimental_usePluginId();
  const muted = useMutedHere();
  const now = useNow();
  const [testing, setTesting] = useState(false);
  const playable = canPlaySpeech();
  const hint = hintFor();
  const pushProblem = usePushProblem();

  async function onTest() {
    const announcer = getAnnouncer();
    if (announcer === null) return;
    setTesting(true);
    try {
      await announcer.speakText(TEST_SENTENCE, { force: true });
    } catch (caught) {
      toast.error(errorText(caught));
    } finally {
      setTesting(false);
    }
  }

  function onSettings() {
    if (!openPluginSettings(window, pluginId)) toast.info("Herald's settings are in Settings → Plugins → Herald.");
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-2 border-b border-border px-3 py-2">
        <Icon name={HERALD_ICONS.megaphone} className="size-4" aria-hidden />
        <h1 className="text-sm font-semibold">Herald</h1>
        {rows !== null && rows.length > 0 ? <Badge variant="secondary">{rows.length}</Badge> : null}
        <div className="flex-1" />
        {playable ? (
          <>
            <TipButton
              variant="ghost"
              size="sm"
              aria-pressed={muted}
              label={muted ? "Unmute on this device" : "Mute on this device"}
              onClick={() => setMutedHere(!muted)}
            >
              <Icon name={muted ? HERALD_ICONS.volumeOff : HERALD_ICONS.volume} />
              <span className="hidden sm:inline">{muted ? "Muted here" : "Mute here"}</span>
            </TipButton>
            <TipButton variant="ghost" size="sm" label="Test voice" disabled={testing} onClick={() => void onTest()}>
              <Icon name="Play" />
              <span className="hidden sm:inline">Test voice</span>
            </TipButton>
          </>
        ) : null}
        <TipButton variant="ghost" size="icon" className="size-8" label="Herald settings" onClick={onSettings}>
          <Icon name="Settings" />
        </TipButton>
      </div>
      <GlobalMuteNotice />
      {hint === null ? null : <p className="px-3 pt-2 text-xs text-muted-foreground">{hint}</p>}
      {pushProblem === null ? null : (
        <p role="status" className="mx-3 mt-2 rounded-md border border-warning p-2 text-xs text-warning-text">
          Herald's push notifications: {pushProblem}
        </p>
      )}
      {error === null ? null : (
        <p className="mx-3 mt-2 rounded-md border border-destructive p-2 text-xs text-destructive">{error}</p>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        <div className="mx-auto w-full max-w-3xl space-y-2">
          {rows === null ? (
            <p className="p-4 text-sm text-muted-foreground">Loading…</p>
          ) : rows.length === 0 ? (
            <div className="space-y-1 p-6 text-center">
              <p className="text-sm font-semibold">Nothing needs you right now</p>
              <p className="text-sm text-muted-foreground">
                When an agent asks a question, waits for an approval, finishes or fails, it shows up here with a one-sentence
                summary.
              </p>
            </div>
          ) : (
            rows.map((row) => <RowCard key={row.threadId} row={row} now={now} onOpen={onOpen} />)
          )}
          <RecentHistory now={now} onOpen={onOpen} />
        </div>
      </div>
    </div>
  );
}

/**
 * The count on the panel's sidebar entry: a hook bb calls in the plugin's
 * scope (`experimental_useBadge`), not a component. `critical` is bb's tone for
 * something waiting on the user; nothing waiting draws no badge.
 */
export function useWaitingBadge(): ExperimentalBadge | null {
  const { rows } = useRows();
  if (rows === null || rows.length === 0) return null;
  const label = rows.length === 1 ? "1 thread waiting for you" : `${rows.length} threads waiting for you`;
  return { count: rows.length, tone: "critical", label };
}
