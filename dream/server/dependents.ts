/**
 * The live threads bb would archive along with one (bb 0.52, `thread-archive.ts`): its children, the
 * threads whose lifecycle it owns (bb's side chats) and its hidden forks, at any depth, through archived
 * threads too. `threads.experimental_listCascade` leaves hidden ones out, so every live thread is read
 * and its links followed, as firstmate-crew does (firstmate-crew/server/bb-ports.ts, `dependents`).
 */
import type { BbPluginApi } from "@get-bb/plugin-sdk";

type Threads = Pick<BbPluginApi["sdk"]["threads"], "list" | "get">;

interface LinkedRow {
  id: string;
  parentThreadId: string | null;
  lifecycleOwnerThreadId: string | null;
  sourceThreadId: string | null;
  visibility: string;
  archivedAt: number | null;
  deletedAt: number | null;
}

const THREAD_PAGE = 200;

/** The threads whose archive takes this one along. */
function linksOf(row: LinkedRow): string[] {
  return [row.parentThreadId, row.lifecycleOwnerThreadId, row.visibility === "hidden" ? row.sourceThreadId : null].filter((link): link is string => link !== null && link !== row.id);
}

/** The ids of the live threads an archive of `root` would take along. Throws when bb cannot say. */
export async function archivedWith(threads: Threads, root: string, isNotFound: (error: unknown) => boolean): Promise<string[]> {
  const live = new Set<string>();
  const links = new Map<string, string[]>();
  const add = (row: LinkedRow) => {
    links.set(row.id, row.deletedAt === null ? linksOf(row) : []);
    if (row.archivedAt === null && row.deletedAt === null) live.add(row.id);
  };
  for (let offset = 0; ; offset += THREAD_PAGE) {
    const page = await threads.list({ archived: false, includeHidden: true, limit: THREAD_PAGE, offset });
    page.forEach(add);
    if (page.length < THREAD_PAGE) break;
  }
  for (;;) {
    const unknown = [...new Set([...links.values()].flat())].filter((id) => id !== root && !links.has(id));
    if (unknown.length === 0) break;
    for (const threadId of unknown) {
      try {
        add(await threads.get({ threadId }));
      } catch (error) {
        if (!isNotFound(error)) throw error;
        links.set(threadId, []);
      }
    }
  }
  const under = new Set([root]);
  for (let before = 0; before < under.size; ) {
    before = under.size;
    for (const [id, targets] of links) if (targets.some((target) => under.has(target))) under.add(id);
  }
  return [...under].filter((id) => id !== root && live.has(id));
}
