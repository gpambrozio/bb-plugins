/**
 * The debug logs of the last sessions, kept in the plugin's own SQLite (`bb.storage.database()`, on the bb
 * server's machine) so they outlive a reload of the plugin, a restart of bb and an update. A session's log
 * can outgrow kv's 256 KB, so it is a row per entry here, not a value.
 *
 * - **The last `DEBUG_KEEP_SESSIONS`.** Each new session drops the oldest past that, entries and all.
 * - **Bounded.** `DebugLog` holds each session to its caps (entries and characters) and drops the same
 *   entries here as in memory, so a stored session is what the view showed.
 * - **Written as it goes, never fatal.** A write that fails (the plugin is stopping and bb closed the file)
 *   stops storing that session, says so once in the plugin log, and leaves the session running.
 *
 * `DEBUG_MIGRATIONS` is append-only: bb records each statement's index as applied, so a shipped statement
 * is never edited or reordered, only followed by new ones.
 */
import type Database from "better-sqlite3";

import { DEBUG_KEEP_SESSIONS } from "../shared/debug";
import { DEBUG_KINDS, DEBUG_PAGE_ENTRIES, type DebugEntry, type DebugKind, type DebugPage } from "./debug-log";

export { DEBUG_KEEP_SESSIONS };

export const DEBUG_MIGRATIONS: string[] = [
  `CREATE TABLE debug_sessions (
     id TEXT PRIMARY KEY,
     started_at INTEGER NOT NULL,
     last_at INTEGER NOT NULL,
     ended_at INTEGER,
     place TEXT,
     dropped INTEGER NOT NULL DEFAULT 0
   )`,
  `CREATE TABLE debug_entries (
     session_id TEXT NOT NULL,
     seq INTEGER NOT NULL,
     at INTEGER NOT NULL,
     kind TEXT NOT NULL,
     title TEXT NOT NULL,
     text TEXT,
     PRIMARY KEY (session_id, seq)
   )`,
];

/** A kept session, as the view's selector lists it. */
export interface DebugSessionInfo {
  id: string;
  startedAt: number;
  /** The last entry's time. */
  lastAt: number;
  /** When it ended; null while it runs, or when bb stopped before it could say. */
  endedAt: number | null;
  /** The machine of the window that tapped Talk, or the kind of client; null when not known. */
  place: string | null;
  entries: number;
}

/** What a session's log writes as it goes; `DebugStore` is the stored one. */
export interface DebugSink {
  begin(sessionId: string, startedAt: number, place: string | null): void;
  append(sessionId: string, entry: DebugEntry): void;
  /** The cap dropped `seq`; `dropped` is how many it has dropped in all. */
  drop(sessionId: string, seq: number, dropped: number): void;
  end(sessionId: string, at: number): void;
}

interface SessionRow {
  id: string;
  started_at: number;
  last_at: number;
  ended_at: number | null;
  place: string | null;
  dropped: number;
  entries: number;
}

interface EntryRow {
  seq: number;
  at: number;
  kind: string;
  title: string;
  text: string | null;
}

const KINDS = new Set<string>(DEBUG_KINDS);

export class DebugStore implements DebugSink {
  /** Sessions whose writes failed: nothing more is stored for them. */
  private readonly broken = new Set<string>();

  constructor(
    private readonly db: Database.Database,
    private readonly warn: (message: string) => void,
    private readonly keep = DEBUG_KEEP_SESSIONS,
  ) {}

  begin(sessionId: string, startedAt: number, place: string | null): void {
    this.write(sessionId, () => {
      this.db.transaction(() => {
        this.db.prepare("INSERT OR REPLACE INTO debug_sessions (id, started_at, last_at, place) VALUES (?, ?, ?, ?)").run(sessionId, startedAt, startedAt, place);
        const old = this.db.prepare("SELECT id FROM debug_sessions ORDER BY started_at DESC, rowid DESC LIMIT -1 OFFSET ?").all(this.keep) as { id: string }[];
        for (const { id } of old) {
          this.db.prepare("DELETE FROM debug_entries WHERE session_id = ?").run(id);
          this.db.prepare("DELETE FROM debug_sessions WHERE id = ?").run(id);
        }
        // Entries of no kept session (written late by an older copy of the plugin): gone too.
        this.db.prepare("DELETE FROM debug_entries WHERE session_id NOT IN (SELECT id FROM debug_sessions)").run();
      })();
      // bb creates the file with incremental auto-vacuum: hand back the pages the dropped sessions held.
      this.db.pragma("incremental_vacuum");
    });
  }

  append(sessionId: string, entry: DebugEntry): void {
    this.write(sessionId, () => {
      // Only while the session is kept: a reply read or a hook run that finishes after newer sessions dropped
      // this one once left its text here for good (astra review pass 3, finding 23).
      this.db
        .prepare(
          "INSERT OR REPLACE INTO debug_entries (session_id, seq, at, kind, title, text) SELECT ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM debug_sessions WHERE id = ?)",
        )
        .run(sessionId, entry.seq, entry.at, entry.kind, entry.title, entry.text ?? null, sessionId);
      this.db.prepare("UPDATE debug_sessions SET last_at = MAX(last_at, ?) WHERE id = ?").run(entry.at, sessionId);
    });
  }

  drop(sessionId: string, seq: number, dropped: number): void {
    this.write(sessionId, () => {
      this.db.prepare("DELETE FROM debug_entries WHERE session_id = ? AND seq = ?").run(sessionId, seq);
      this.db.prepare("UPDATE debug_sessions SET dropped = ? WHERE id = ?").run(dropped, sessionId);
    });
  }

  end(sessionId: string, at: number): void {
    this.write(sessionId, () => {
      this.db.prepare("UPDATE debug_sessions SET ended_at = ?, last_at = MAX(last_at, ?) WHERE id = ?").run(at, at, sessionId);
    });
  }

  /** The kept sessions, newest first. */
  sessions(): DebugSessionInfo[] {
    const rows = this.db
      .prepare(
        `SELECT s.id, s.started_at, s.last_at, s.ended_at, s.place, s.dropped,
                (SELECT COUNT(*) FROM debug_entries e WHERE e.session_id = s.id) AS entries
           FROM debug_sessions s ORDER BY s.started_at DESC, s.rowid DESC`,
      )
      .all() as SessionRow[];
    return rows.map((row) => ({ id: row.id, startedAt: row.started_at, lastAt: row.last_at, endedAt: row.ended_at, place: row.place, entries: row.entries }));
  }

  /** A kept session's entries after `afterSeq`, in the shape of a live log's page; null when it is not kept. */
  page(sessionId: string, afterSeq: number): DebugPage | null {
    const session = this.db.prepare("SELECT started_at, dropped FROM debug_sessions WHERE id = ?").get(sessionId) as Pick<SessionRow, "started_at" | "dropped"> | undefined;
    if (session === undefined) return null;
    const rows = this.db
      .prepare("SELECT seq, at, kind, title, text FROM debug_entries WHERE session_id = ? AND seq > ? ORDER BY seq LIMIT ?")
      .all(sessionId, afterSeq, DEBUG_PAGE_ENTRIES + 1) as EntryRow[];
    const entries = rows.slice(0, DEBUG_PAGE_ENTRIES).map(toEntry);
    const floors = this.db
      .prepare(
        "SELECT MIN(CASE WHEN kind = 'briefing' THEN seq END) AS briefing, MIN(CASE WHEN kind <> 'briefing' THEN seq END) AS other, MAX(seq) AS last FROM debug_entries WHERE session_id = ?",
      )
      .get(sessionId) as { briefing: number | null; other: number | null; last: number | null };
    const next = (floors.last ?? 0) + 1;
    const kept = { briefing: floors.briefing ?? next, other: floors.other ?? next };
    return { sessionId, startedAt: session.started_at, entries, more: rows.length > DEBUG_PAGE_ENTRIES, dropped: session.dropped, keptFrom: kept, live: false };
  }

  private write(sessionId: string, run: () => void): void {
    if (this.broken.has(sessionId)) return;
    try {
      run();
    } catch (error) {
      this.broken.add(sessionId);
      this.warn(`The debug log of voice session ${sessionId} is no longer saved: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

function toEntry(row: EntryRow): DebugEntry {
  const entry: DebugEntry = { seq: row.seq, at: row.at, kind: (KINDS.has(row.kind) ? row.kind : "session") as DebugKind, title: row.title };
  if (row.text !== null) entry.text = row.text;
  return entry;
}

/** The store as the sessions read it: written as it goes, and read back for the view. */
export type DebugArchive = DebugSink & Pick<DebugStore, "sessions" | "page">;
