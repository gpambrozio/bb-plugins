// The Voice page: the window's session as the card shows it, with the same controls (SE-2), and under it the log
// of the newest session the server keeps (D-1, D-2), oldest entry first.
//
// The log is read on mount, whenever the server says a session changed, and when the connection comes back. An
// app that was just updated can be handed what an older server wrote, so every field of the log is read as
// possibly missing: an entry is shown as far as it can be read, and never takes the page down.
import { useEffect, useRef, useState } from "react";
import { type PluginNavPanelProps, type PluginRpcClient, useRealtime, useRpc } from "@get-bb/plugin-sdk/app";

import { cn } from "@/lib/utils";

import type { rpcContract } from "../shared/contract";
import { type EndReason, type LogKind, SESSION_CHANNEL, endingSentence } from "../shared/protocol";
import { type Card, CardRow } from "./card";
import { controls, useCard, useReconnects } from "./overlay";

type RpcContract = typeof rpcContract;

/** What the page shows of a window that has no card: Talk is here whatever the window holds (SE-1). */
const NO_SESSION: Card = { kind: "over", title: "No voice session in this window." };

type Log =
  | { kind: "loading" }
  | { kind: "unread" }
  /** The server keeps no session. */
  | { kind: "none" }
  | { kind: "session"; startedAt: unknown; reason: unknown; entries: unknown[] };

const KIND_WORDS: Record<LogKind, string> = {
  heard: "Heard",
  ignored: "Ignored",
  said: "Said",
  lookup: "Looked up",
  session: "Session",
  error: "Error",
};

/** The newest session the server keeps, and its entries. A session's id goes back to the server and nowhere else. */
async function readNewest(rpc: PluginRpcClient<RpcContract>): Promise<Log> {
  const sessions: unknown = await rpc.call("log.sessions", {});
  const newest: unknown = Array.isArray(sessions) ? sessions[0] : undefined;
  const { id, startedAt, reason } = (newest ?? {}) as Record<string, unknown>;
  if (typeof id !== "string") return { kind: "none" };
  const entries: unknown = await rpc.call("log.entries", { sessionId: id });
  return { kind: "session", startedAt, reason, entries: Array.isArray(entries) ? entries : [] };
}

function useNewestLog(): Log {
  const rpc = useRpc<RpcContract>();
  const reconnects = useReconnects();
  /** Counts the times the server said a session changed. */
  const [changes, setChanges] = useState(0);
  const [log, setLog] = useState<Log>({ kind: "loading" });
  /** Reads are numbered, and one that answers late never replaces what a later one brought. */
  const asked = useRef(0);
  const shown = useRef(0);

  useRealtime(SESSION_CHANNEL, (payload) => {
    if ((payload as { kind?: unknown } | null)?.kind === "view") setChanges((count) => count + 1);
  });

  useEffect(() => {
    asked.current += 1;
    const read = asked.current;
    readNewest(rpc).then(
      (next) => {
        if (read < shown.current) return;
        shown.current = read;
        setLog(next);
      },
      (error: unknown) => {
        console.warn("[voice-pilot] the session log could not be read", error);
        // A log that was read stays on the page: the next change reads it again.
        if (read > shown.current) setLog((before) => (before.kind === "session" ? before : { kind: "unread" }));
      },
    );
  }, [rpc, reconnects, changes]);

  return log;
}

/** A time the server sent, if it is one. */
function dateOf(at: unknown): Date | null {
  if (typeof at !== "number") return null;
  const date = new Date(at);
  return Number.isNaN(date.getTime()) ? null : date;
}

function textOf(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

function kindWord(kind: unknown): string | null {
  if (typeof kind !== "string") return null;
  return Object.hasOwn(KIND_WORDS, kind) ? KIND_WORDS[kind as LogKind] : textOf(kind);
}

function Entry({ entry }: { entry: unknown }) {
  const { at, kind, title, text } = (entry ?? {}) as Record<string, unknown>;
  const date = dateOf(at);
  const word = kindWord(kind);
  const heading = textOf(title);
  const body = textOf(text);
  return (
    <li className="flex flex-col gap-1 border-b border-border py-2 last:border-b-0">
      <div className="flex flex-wrap items-baseline gap-x-2 text-xs text-muted-foreground">
        {date === null ? null : (
          <time dateTime={date.toISOString()}>{date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}</time>
        )}
        {word === null ? null : (
          <span data-testid="kind" className={cn(kind === "error" && "text-destructive")}>
            {word}
          </span>
        )}
      </div>
      {heading === null ? null : (
        <div data-testid="title" className="text-sm font-medium text-foreground">
          {heading}
        </div>
      )}
      {body === null ? null : <div className="whitespace-pre-wrap break-words text-sm text-muted-foreground">{body}</div>}
    </li>
  );
}

/** A place in the list that holds still as the log grows: the entry's own number, or where it stands. */
function entryKey(entry: unknown, index: number): string {
  const seq = (entry as { seq?: unknown } | null)?.seq;
  return typeof seq === "number" ? `seq-${seq}` : `at-${index}`;
}

function SessionLog() {
  const log = useNewestLog();
  if (log.kind === "loading") return <p className="text-sm text-muted-foreground">Reading the session log…</p>;
  if (log.kind === "unread") return <p className="text-sm text-muted-foreground">The session log could not be read.</p>;
  if (log.kind === "none") return <p className="text-sm text-muted-foreground">No voice session has been logged yet.</p>;
  const started = dateOf(log.startedAt);
  const reason = textOf(log.reason);
  return (
    <>
      <p data-testid="session" className="text-xs text-muted-foreground">
        {started === null ? null : (
          <>
            Started <time dateTime={started.toISOString()}>{started.toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}</time>.{" "}
          </>
        )}
        {reason === null ? null : endingSentence(reason as EndReason)}
      </p>
      {log.entries.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nothing is in this session's log yet.</p>
      ) : (
        <ol aria-label="Session log, oldest first" className="flex flex-col">
          {log.entries.map((entry, index) => (
            <Entry key={entryKey(entry, index)} entry={entry} />
          ))}
        </ol>
      )}
    </>
  );
}

export function VoicePage(_props: PluginNavPanelProps) {
  const card = useCard() ?? NO_SESSION;
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex w-full max-w-2xl flex-col gap-6 p-6">
        <section aria-label="Voice session" className="flex flex-col gap-3">
          <h1 className="text-lg font-semibold text-foreground">Voice Pilot</h1>
          {/* No live region: the state changes with every sentence, and would be read out each time. */}
          <p data-testid="state" className="text-sm text-foreground">
            {card.title}
          </p>
          <CardRow card={card} controls={controls} />
        </section>
        <section aria-label="Session log" className="flex flex-col gap-2">
          <h2 className="text-sm font-semibold text-foreground">Session log</h2>
          <SessionLog />
        </section>
      </div>
    </div>
  );
}
