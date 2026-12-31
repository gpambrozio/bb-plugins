// Plain stand-ins for the outside world, for tests of everything above the ports.
import type { BbReads, ThreadRow } from "../reading/bb-reads";

/** A whole thread row from the fields a test cares about: an idle, read root thread in the project "web". */
export function threadRow(fields: Partial<ThreadRow> & Pick<ThreadRow, "id">): ThreadRow {
  return {
    title: `Thread ${fields.id}`,
    projectId: "proj_web",
    projectName: "web",
    root: fields.parentId === undefined || fields.parentId === null,
    parentId: null,
    state: "idle",
    pinned: false,
    unread: false,
    updatedAt: 0,
    ...fields,
  };
}

/** bb as a test sets it up: the visible threads, their latest replies and what a search finds. */
export class FakeBbReads implements BbReads {
  rows: ThreadRow[] = [];
  /** Set to make `threads()` throw, as when bb cannot be read. */
  unreadable: Error | null = null;
  /** The ids of the threads whose `latestReply` throws, as when bb cannot read one thread's log. */
  readonly replyUnreadable = new Set<string>();
  /** Every query `search` was asked, oldest first. */
  readonly searches: string[] = [];
  private readonly replies = new Map<string, { text: string; at: number }>();
  private found: string[] = [];

  /** Adds a thread and returns its row. */
  thread(fields: Partial<ThreadRow> & Pick<ThreadRow, "id">): ThreadRow {
    const row = threadRow(fields);
    this.rows.push(row);
    return row;
  }

  /** Sets a thread's latest reply. */
  reply(threadId: string, text: string, at = 0): void {
    this.replies.set(threadId, { text, at });
  }

  /** Sets the thread ids every search answers, best first. */
  finds(threadIds: string[]): void {
    this.found = threadIds;
  }

  async threads(): Promise<ThreadRow[]> {
    if (this.unreadable !== null) throw this.unreadable;
    return [...this.rows];
  }

  async latestReply(threadId: string): Promise<{ text: string; at: number } | null> {
    if (this.replyUnreadable.has(threadId)) throw new Error(`The reply of ${threadId} cannot be read.`);
    return this.replies.get(threadId) ?? null;
  }

  async search(query: string): Promise<string[]> {
    this.searches.push(query);
    return [...this.found];
  }
}
