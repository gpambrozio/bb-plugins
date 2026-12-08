// The open thread, as bb's thread-menu actions want it. Pure, over the SDK's sidebar view.
import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";

export type OpenThreadSource = Pick<
  PluginSidebarThread,
  "id" | "projectId" | "parentThreadId" | "parentNotifications" | "archivedAt" | "pinnedAt" | "sectionId" | "isUnread" | "status" | "environment"
>;

/** What `experimental_useThreadActions` is handed: bb 0.51 reads only the id. */
export interface ThreadTarget {
  id: string;
}

/** The target bb 0.49 and 0.50 evaluate their actions for, field by field, as their SDK typed it. */
export interface LegacyThreadTarget extends ThreadTarget, Pick<OpenThreadSource, "projectId" | "parentThreadId" | "parentNotifications" | "archivedAt" | "pinnedAt" | "sectionId" | "isUnread" | "status"> {
  environment: { id: string; path: string | null } | null;
}

/**
 * The thread in view as a thread action's target, or null when no thread is open. bb 0.51 resolves the
 * target from the id, as its own menus do, so any open thread has one (`resolvesIds`). An older bb uses
 * the fields it is handed, which come from the sidebar row, so a thread its list lacks has none there.
 */
export function openThreadTarget(threads: readonly OpenThreadSource[], threadId: string | null, resolvesIds: boolean): ThreadTarget | LegacyThreadTarget | null {
  if (threadId === null) return null;
  if (resolvesIds) return { id: threadId };
  const thread = threads.find((candidate) => candidate.id === threadId);
  if (thread === undefined) return null;
  return {
    id: thread.id,
    projectId: thread.projectId,
    parentThreadId: thread.parentThreadId,
    parentNotifications: thread.parentNotifications,
    archivedAt: thread.archivedAt,
    pinnedAt: thread.pinnedAt,
    sectionId: thread.sectionId,
    isUnread: thread.isUnread,
    status: thread.status,
    environment: thread.environment?.id == null ? null : { id: thread.environment.id, path: thread.environment.path },
  };
}
