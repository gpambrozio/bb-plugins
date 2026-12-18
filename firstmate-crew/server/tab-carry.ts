/**
 * The side-panel tabs a restart carries from the previous first mate's thread to the new one's.
 *
 * bb keeps each thread's side-panel tabs on the server (`threads.tabs`), as descriptors: a file of the
 * workspace, a file on a machine, a plugin's tab, a browser page, a terminal, a side chat. A restart reads
 * the previous thread's and writes them onto the new thread before any window opens it, so the new thread's
 * panel opens with the same files (bb 0.52, checked live). Which tab is selected and whether the panel is
 * open are each window's own, not part of the list.
 *
 * Most descriptors name no thread and carry over as they are: the new first mate works in the same home,
 * so bb gives it the same environment. Those that name the previous thread are handled one by one:
 *
 * - a file opened from a machine, or a plugin tab opened on such a file, is the new thread's;
 * - a file in the previous thread's own storage stays a file there, which bb keeps after the archive;
 * - a terminal started for the previous thread, and a side chat about its conversation, belong to that
 *   thread and are left behind.
 */
import type { PanelTab } from "./ports";

/** Why each left-behind tab kind stays with the previous thread, for the restart's warning. */
export const LEFT_BEHIND = {
  terminal: "a terminal of the previous first mate",
  "side-chat": "a side chat about the previous first mate's conversation",
} as const;

export interface CarriedTabs {
  /** The tabs for the new thread: the ones it already has, then the carried ones it does not. */
  tabs: PanelTab[];
  /** The tabs left behind, described for the captain. */
  leftBehind: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A thread-scoped terminal of the previous thread: it ends with that thread. */
function isOwnTerminal(tab: PanelTab, from: string): boolean {
  const target = tab.target;
  return tab.kind === "terminal" && isRecord(target) && target.kind === "thread" && target.threadId === from;
}

/** The descriptor with `threadId` moved to the new thread where it named the previous one. */
function moved(record: Record<string, unknown>, from: string, to: string): Record<string, unknown> {
  return record.threadId === from ? { ...record, threadId: to } : record;
}

/** One tab as the new thread should have it, or null when it stays with the previous thread. */
function carry(tab: PanelTab, from: string, to: string): PanelTab | null {
  if (isOwnTerminal(tab, from) || tab.kind === "side-chat") return null;
  if (tab.kind === "host-file-preview") return moved(tab, from, to) as PanelTab;
  if (tab.kind === "plugin-panel" && isRecord(tab.fileOpenerOwner) && tab.fileOpenerOwner.kind !== "thread-storage-file-preview") {
    return { ...tab, fileOpenerOwner: moved(tab.fileOpenerOwner, from, to) };
  }
  return tab;
}

/**
 * The previous thread's tabs carried onto the new thread. A tab the new thread already has (by its id)
 * stays as the new thread has it.
 */
export function carryTabs(previous: readonly PanelTab[], current: readonly PanelTab[], from: string, to: string): CarriedTabs {
  const tabs = [...current];
  const have = new Set(current.map((tab) => tab.id));
  const leftBehind: string[] = [];
  for (const tab of previous) {
    const carried = carry(tab, from, to);
    if (carried === null) {
      leftBehind.push(LEFT_BEHIND[tab.kind as keyof typeof LEFT_BEHIND] ?? tab.kind);
      continue;
    }
    if (have.has(carried.id)) continue;
    have.add(carried.id);
    tabs.push(carried);
  }
  return { tabs, leftBehind };
}
