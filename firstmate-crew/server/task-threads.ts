/**
 * The threads that worked on a task, for the details of a landed card: those started for it, by the task tag
 * `crew spawn` gives them, and the one its backlog line names. Archived ones are found too, whichever first mate
 * they worked for. It reads every thread the plugin ever started, so it runs when a card is opened, never on the
 * board's refresh.
 */
import { CREW_METADATA, type TaskThread, type TaskThreads } from "../shared/types";
import { metadataText } from "./fleet";
import type { ThreadInfo, ThreadsPort } from "./ports";

function toTaskThread(thread: ThreadInfo): TaskThread {
  return { threadId: thread.id, title: thread.title, archived: thread.archivedAt !== null, at: thread.archivedAt ?? thread.updatedAt };
}

export async function taskThreads(
  threads: Pick<ThreadsPort, "ownThreads" | "find" | "metadataOf">,
  { taskId, threadId }: { taskId: string; threadId: string | null },
): Promise<TaskThreads> {
  const own = await threads.ownThreads();
  const metadata = own.length === 0 ? new Map<string, Record<string, unknown>>() : await threads.metadataOf(own.map((thread) => thread.id));
  const found = own.filter((thread) => thread.id === threadId || metadataText(metadata.get(thread.id) ?? {}, CREW_METADATA.task) === taskId);
  let gone = false;
  if (threadId !== null && !found.some((thread) => thread.id === threadId)) {
    // A thread the plugin did not start, such as one adopted by hand, or one bb no longer has.
    const named = await threads.find(threadId);
    if (named === null) gone = true;
    else found.push(named);
  }
  return { threads: found.map(toTaskThread).sort((a, b) => b.at - a.at), gone };
}
