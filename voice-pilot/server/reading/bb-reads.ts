// What the voice is told about bb comes through this port: the visible threads, a thread's latest reply,
// bb's own search and the projects. It only reads. `sdkReads` is bb itself; tests use `FakeBbReads`.
import type { BbPluginApi } from "@get-bb/plugin-sdk";

export interface ThreadRow {
  id: string;
  /** bb's title or its fallback; empty when the thread has neither. Untrusted text. */
  title: string;
  projectId: string;
  /** Empty when bb lists no project of that id. Untrusted text. */
  projectName: string;
  /** Whether the thread has no parent. */
  root: boolean;
  parentId: string | null;
  /** `waiting`: a question or an approval is pending. `starting`: bb has not got it running yet. */
  state: "working" | "waiting" | "idle" | "failed" | "starting";
  pinned: boolean;
  unread: boolean;
  updatedAt: number;
}

export interface BbReads {
  /**
   * Visible, not archived, not deleted. `complete` is false when bb had more than this read (C-10): whoever tells
   * the list says so. Throws when bb cannot be read.
   */
  threads(): Promise<{ rows: ThreadRow[]; complete: boolean }>;
  /**
   * The thread's latest reply, and when it was given: the end of its turn, or the turn's start while the
   * turn still runs. Null when the thread has no reply.
   */
  latestReply(threadId: string): Promise<{ text: string; at: number } | null>;
  /** The ids of the threads bb's search finds for these words, best first. */
  search(query: string): Promise<string[]>;
  /** The projects a thread can be started in, without the personal one. A name is untrusted text. */
  projects(): Promise<{ id: string; name: string }[]>;
}

type Sdk = BbPluginApi["sdk"];
type ListRow = Awaited<ReturnType<Sdk["threads"]["list"]>>[number];

/** bb's own default page of `threads.list`, which requires a `limit`. */
const THREAD_PAGE = 200;
/** The most pages of threads that are read: ten thousand threads. A bb that ignored `offset` would be read for ever. */
const THREAD_PAGES = 50;
/** The most events bb gives in one page of a thread's log; it refuses a larger `limit`. */
const EVENT_PAGE = 100;
/** How far back `latestReply` looks for a reply the latest turn did not give: completed items, newest first. */
const REPLY_PAGES = 3;
/** How many threads bb's search is asked for. */
const SEARCH_LIMIT = 8;

function stateOf(row: ListRow): ThreadRow["state"] {
  if (row.hasPendingInteraction) return "waiting";
  if (row.status === "error") return "failed";
  if (row.status === "active" || row.status === "stopping") return "working";
  const display = row.runtime.displayStatus;
  if (row.status === "pending" || row.status === "starting" || display === "provisioning" || display === "waiting-for-host") return "starting";
  return "idle";
}

/** PS-4: a hidden thread is never told of. bb is not asked for one; this holds even if it hands one over. */
function isListed(row: ListRow): boolean {
  return row.visibility === "visible" && row.archivedAt === null && row.deletedAt === null;
}

function toThreadRow(row: ListRow, projectNames: Map<string, string>): ThreadRow {
  return {
    id: row.id,
    title: row.title ?? row.titleFallback ?? "",
    projectId: row.projectId,
    projectName: projectNames.get(row.projectId) ?? "",
    root: row.parentThreadId === null,
    parentId: row.parentThreadId,
    state: stateOf(row),
    pinned: row.pinnedAt !== null,
    // bb's own rule: a thread is read when it was read at or after the last thing that asked for attention.
    unread: row.lastReadAt === null || row.lastReadAt < row.latestAttentionAt,
    updatedAt: row.updatedAt,
  };
}

/** A completed item's text when it is a message of the thread's own with words in it, not a subagent's. */
function ownMessage(data: unknown): string | null {
  const item = (data as { item?: { type?: unknown; text?: unknown; parentToolCallId?: unknown } } | null | undefined)?.item;
  if (item?.type !== "agentMessage" || typeof item.text !== "string" || typeof item.parentToolCallId === "string") return null;
  return item.text.trim() === "" ? null : item.text;
}

export function sdkReads(bb: BbPluginApi): BbReads {
  const sdk = bb.sdk;

  /**
   * The thread's own last message in its event log. From bb 0.49 `threads.output` is the latest turn's reply
   * only, so a turn that wrote nothing (a compaction, a turn stopped first) hides the reply before it.
   */
  async function replyBefore(threadId: string): Promise<{ text: string; at: number } | null> {
    let beforeSeq: number | undefined;
    for (let page = 0; page < REPLY_PAGES; page += 1) {
      const rows = await sdk.threads.events.list({
        threadId,
        types: ["item/completed"],
        order: "desc",
        limit: EVENT_PAGE,
        ...(beforeSeq === undefined ? {} : { beforeSeq }),
      });
      for (const row of rows) {
        const text = ownMessage(row.data);
        if (text !== null) return { text, at: row.createdAt };
      }
      const last = rows.at(-1);
      if (last === undefined || rows.length < EVENT_PAGE) return null;
      beforeSeq = last.seq;
    }
    return null;
  }

  return {
    async threads() {
      const projects = await sdk.projects.list({ includePersonal: true });
      const projectNames = new Map(projects.map((project) => [project.id, project.name]));
      // By id: a thread archived during the scan moves the later rows up, so a page can repeat one.
      const rows = new Map<string, ThreadRow>();
      for (let pages = 0; pages < THREAD_PAGES; pages += 1) {
        const page = await sdk.threads.list({ archived: false, limit: THREAD_PAGE, offset: pages * THREAD_PAGE });
        for (const row of page) {
          if (isListed(row)) rows.set(row.id, toThreadRow(row, projectNames));
        }
        if (page.length < THREAD_PAGE) return { rows: [...rows.values()], complete: true };
      }
      return { rows: [...rows.values()], complete: false };
    },

    async latestReply(threadId) {
      const { output } = await sdk.threads.output({ threadId });
      if (output === null || output.trim() === "") return replyBefore(threadId);
      // The reply belongs to the turn started last: its end when it has ended, else its start. bb has no
      // reply without a turn, so the 0 is only for a log that does not say.
      const [turn] = await sdk.threads.events.list({ threadId, types: ["turn/started", "turn/completed"], order: "desc", limit: 1 });
      return { text: output, at: turn?.createdAt ?? 0 };
    },

    async search(query) {
      const words = query.trim();
      // bb refuses a search of fewer than two characters that are not spaces.
      if (words.replace(/\s/g, "").length < 2) return [];
      const found = await sdk.threads.search({ query: words, limitPerGroup: SEARCH_LIMIT });
      return found.active.results.map((result) => result.thread.id);
    },

    async projects() {
      const listed = await sdk.projects.list();
      return listed.filter((project) => project.kind !== "personal").map((project) => ({ id: project.id, name: project.name }));
    },
  };
}
