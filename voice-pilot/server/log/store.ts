// The session log, kept in the plugin's own database on the bb server's machine: everything a session heard,
// said, looked up and got wrong, in order and timed (D-1), for the last five sessions (D-2), with nothing
// credential-shaped in it (D-3). It is read through the plugin's RPCs only, and never published.
//
// A session writes as it goes. A write that fails (bb closes the file when the plugin stops) is said once in
// the plugin's own log and never ends a session.
import type Database from "better-sqlite3";

import { END_REASONS, type EndReason, LOG_KINDS, type LogKind } from "../../shared/protocol";
import { scrubText } from "./scrub";

/** D-2: how many sessions are kept. A new one drops the oldest past that, entries and all. */
export const KEEP_SESSIONS = 5;
/** The most entries kept of one session; past that the oldest go. */
export const ENTRIES_MAX = 1_000;
/** The most characters kept of one entry's text; the rest is cut, and the text says by how much. */
export const TEXT_MAX = 4_000;
/** A text longer than this is not read through for credentials, so none of it is kept. */
export const TEXT_READ_MAX = 50_000;

/**
 * bb records each statement it applied by its place in this list and by its hash, so a statement is never
 * edited or moved, only followed by new ones. The first two are the earlier version's, character for character:
 * a database that version made has them recorded as applied, and bb would otherwise count this version's first
 * two as done. The last two drop that version's tables, which hold its logs and their transcripts.
 */
export const MIGRATIONS: string[] = [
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
  `CREATE TABLE log_sessions (
     id TEXT PRIMARY KEY,
     started_at INTEGER NOT NULL,
     ended_at INTEGER,
     reason TEXT
   )`,
  `CREATE TABLE log_entries (
     session_id TEXT NOT NULL,
     seq INTEGER NOT NULL,
     at INTEGER NOT NULL,
     kind TEXT NOT NULL,
     title TEXT NOT NULL,
     text TEXT,
     PRIMARY KEY (session_id, seq)
   )`,
  "DROP TABLE IF EXISTS debug_entries",
  "DROP TABLE IF EXISTS debug_sessions",
];

export interface LoggedSession {
  id: string;
  startedAt: number;
  /** Null while the session runs, and for one bb stopped before it could say. */
  endedAt: number | null;
  reason: EndReason | null;
}

export interface LoggedEntry {
  seq: number;
  at: number;
  kind: LogKind;
  title: string;
  text: string | null;
}

export interface LogStore {
  /** A session begins: it is kept from now on, and all but the newest five are dropped (D-2). */
  open(session: { id: string; startedAt: number }): void;
  /** Adds an entry to a session that is still kept. Its text is scrubbed before it is stored (D-3). */
  append(sessionId: string, e: { at: number; kind: LogKind; title: string; text: string | null }): void;
  close(sessionId: string, at: number, reason: EndReason): void;
  /** The kept sessions, newest first. */
  sessions(): LoggedSession[];
  /** A kept session's entries, oldest first; none for a session that is not kept. */
  entries(sessionId: string): LoggedEntry[];
}

interface SessionRow {
  id: string;
  started_at: number;
  ended_at: number | null;
  reason: string | null;
}

interface EntryRow {
  seq: number;
  at: number;
  kind: string;
  title: string;
  text: string | null;
}

/**
 * What is kept of a text, in the session log and in bb's own log of the plugin: scrubbed, and cut when it is long.
 * It never throws. A text that cannot be read through is not kept at all: brackets nested thousands deep are
 * followed as deep as they go, and past some depth the runtime gives up (a RangeError), which would otherwise
 * end the logging of the whole session.
 */
export function kept(text: string): string {
  if (text.length > TEXT_READ_MAX) return `(${text.length} characters: too long to keep)`;
  let clean: string;
  try {
    clean = scrubText(text);
  } catch {
    return `(${text.length} characters: could not be read through for credentials, so not kept)`;
  }
  return clean.length > TEXT_MAX ? `${clean.slice(0, TEXT_MAX)}… (${clean.length - TEXT_MAX} more characters cut)` : clean;
}

/** `warn` is told, once for each session, that the session's log could not be written. */
export function logStore(db: Database.Database, warn: (message: string) => void): LogStore {
  /** Sessions whose writes failed: nothing more is stored for them. */
  const broken = new Set<string>();

  function write(sessionId: string, work: () => void): void {
    if (broken.has(sessionId)) return;
    try {
      work();
    } catch (error) {
      broken.add(sessionId);
      warn(`The session log could not be written: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  return {
    open(session) {
      write(session.id, () => {
        db.transaction(() => {
          db.prepare("INSERT OR REPLACE INTO log_sessions (id, started_at) VALUES (?, ?)").run(session.id, session.startedAt);
          // By the order they began in, which is the order of their rows, and not by their times: a clock that
          // was set back would otherwise make the session just opened the oldest, and drop it.
          const older = "SELECT id FROM log_sessions ORDER BY rowid DESC LIMIT -1 OFFSET ?";
          db.prepare(`DELETE FROM log_sessions WHERE id IN (${older})`).run(KEEP_SESSIONS);
          db.prepare("DELETE FROM log_entries WHERE session_id NOT IN (SELECT id FROM log_sessions)").run();
        })();
        // bb makes the file with incremental auto-vacuum: this hands back the pages the dropped sessions held.
        db.pragma("incremental_vacuum");
      });
    },

    append(sessionId, e) {
      write(sessionId, () => {
        const text = e.text === null ? null : kept(e.text);
        db.transaction(() => {
          // Only while the session is kept: a lookup that answers after newer sessions dropped this one would
          // otherwise leave its text here for good.
          db.prepare(
            `INSERT INTO log_entries (session_id, seq, at, kind, title, text)
             SELECT ?, COALESCE((SELECT MAX(seq) FROM log_entries WHERE session_id = ?), 0) + 1, ?, ?, ?, ?
             WHERE EXISTS (SELECT 1 FROM log_sessions WHERE id = ?)`,
          ).run(sessionId, sessionId, e.at, e.kind, e.title, text, sessionId);
          const newest = "SELECT MAX(seq) FROM log_entries WHERE session_id = ?";
          db.prepare(`DELETE FROM log_entries WHERE session_id = ? AND seq <= (${newest}) - ?`).run(sessionId, sessionId, ENTRIES_MAX);
        })();
      });
    },

    close(sessionId, at, reason) {
      write(sessionId, () => {
        db.prepare("UPDATE log_sessions SET ended_at = ?, reason = ? WHERE id = ?").run(at, reason, sessionId);
      });
    },

    sessions() {
      const rows = db.prepare("SELECT id, started_at, ended_at, reason FROM log_sessions ORDER BY rowid DESC").all() as SessionRow[];
      // A reason this version does not know (a later version's) is not one it could show.
      const known = (told: string | null): EndReason | null => END_REASONS.find((reason) => reason === told) ?? null;
      return rows.map((row) => ({ id: row.id, startedAt: row.started_at, endedAt: row.ended_at, reason: known(row.reason) }));
    },

    entries(sessionId) {
      const rows = db.prepare("SELECT seq, at, kind, title, text FROM log_entries WHERE session_id = ? ORDER BY seq").all(sessionId) as EntryRow[];
      // A kind this version does not know is shown as a plain entry of the session's.
      const known = (told: string): LogKind => LOG_KINDS.find((kind) => kind === told) ?? "session";
      return rows.map((row) => ({ seq: row.seq, at: row.at, kind: known(row.kind), title: row.title, text: row.text }));
    },
  };
}
