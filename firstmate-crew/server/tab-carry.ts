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
 * - a file opened from a machine, or a plugin tab opened on such a file, is the new thread's. bb 0.52 keys a
 *   machine file opened in a thread with an environment by that thread (`host-file-preview:<path>:thread:<id>:
 *   environment:<env>`, with no `hostId`), and a plugin's tab on a file by its parameters, which name the
 *   thread, so the id is rewritten too: the new thread then has the same tab its window makes when it opens
 *   the file;
 * - a file in the previous thread's own storage, and a plugin tab opened on one, are left behind: bb 0.52
 *   opens a thread's storage files only in that thread, so the new thread could not show them;
 * - a terminal started for the previous thread, and a side chat about its conversation, belong to that
 *   thread and are left behind.
 */
import type { PanelTab } from "./ports";

/** Why each left-behind tab kind stays with the previous thread, for the restart's warning. */
export const LEFT_BEHIND = {
  terminal: "a terminal of the previous first mate",
  "side-chat": "a side chat about the previous first mate's conversation",
  "thread-storage-file-preview": "a file in the previous first mate's own storage",
  "plugin-panel": "a plugin's view of a file in the previous first mate's own storage",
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

/** A file in the previous thread's own storage: one that names it, or none (the thread it is shown in). */
function inOwnStorage(record: Record<string, unknown>, from: string): boolean {
  return record.kind === "thread-storage-file-preview" && (record.threadId === from || record.threadId === null || record.threadId === undefined);
}

/**
 * The id bb 0.52 gives a machine file opened in a thread with an environment, which names no machine
 * (`plugin-frontend`'s `ql`/`Yl`): `host-file-preview`, the path and `thread:<id>:environment:<env>`, each
 * percent-encoded, joined by colons.
 */
export function threadHostFileId(path: string, threadId: string, environmentId: string): string {
  return ["host-file-preview", encodeURIComponent(path), encodeURIComponent(`thread:${threadId}:environment:${environmentId}`)].join(":");
}

/** A machine file opened in the previous thread, moved to the new one, under the id bb would give it there. */
function movedHostFile(tab: PanelTab, from: string, to: string): PanelTab {
  const carried = moved(tab, from, to) as PanelTab;
  const named = typeof tab.hostId === "string" && tab.hostId !== "";
  if (named || tab.threadId !== from || typeof tab.path !== "string" || typeof tab.environmentId !== "string") return carried;
  return { ...carried, id: threadHostFileId(tab.path, to, tab.environmentId) };
}

/**
 * The id bb 0.52 gives a plugin's tab (`plugin-frontend`'s `au`): `plugin-panel`, then
 * `<pluginId>:<actionId>:<paramsJson>` and `none` (it names no environment), each percent-encoded.
 */
export function pluginPanelId(pluginId: string, actionId: string, paramsJson: string | null): string {
  return ["plugin-panel", encodeURIComponent(`${pluginId}:${actionId}:${paramsJson ?? ""}`), encodeURIComponent("none")].join(":");
}

/**
 * A plugin's tab opened on a file of the previous thread, moved to the new one. bb 0.52 opens a file with a
 * plugin's file opener as a plugin tab whose `paramsJson` is `{ path, source }`, `source` naming the thread
 * the file was opened in, and whose id is made from `paramsJson`; it hands the opener `source`. So the
 * thread is moved in the source too and the id made again, as the new thread's own window would make it, and
 * opening the same file there finds this tab rather than adding another. Parameters it does not recognise
 * are left as they are.
 */
function movedFileOpener(tab: PanelTab, owner: Record<string, unknown>, from: string, to: string): PanelTab {
  const carried = { ...tab, fileOpenerOwner: moved(owner, from, to) } as PanelTab;
  if (typeof tab.paramsJson !== "string" || typeof tab.pluginId !== "string" || typeof tab.actionId !== "string") return carried;
  let params: unknown;
  try {
    params = JSON.parse(tab.paramsJson);
  } catch {
    return carried;
  }
  if (!isRecord(params) || !isRecord(params.source) || params.source.threadId !== from) return carried;
  // JSON keeps the keys' order, so the parameters read back as bb wrote them, with only the thread changed.
  const paramsJson = JSON.stringify({ ...params, source: moved(params.source, from, to) });
  return { ...carried, paramsJson, id: pluginPanelId(tab.pluginId, tab.actionId, paramsJson) };
}

/** One tab as the new thread should have it, or the kind it is left behind as. */
function carry(tab: PanelTab, from: string, to: string): PanelTab | { leftBehind: keyof typeof LEFT_BEHIND | string } {
  if (isOwnTerminal(tab, from) || tab.kind === "side-chat" || inOwnStorage(tab, from)) return { leftBehind: tab.kind };
  if (tab.kind === "host-file-preview") return movedHostFile(tab, from, to);
  if (tab.kind === "plugin-panel" && isRecord(tab.fileOpenerOwner)) {
    if (inOwnStorage(tab.fileOpenerOwner, from)) return { leftBehind: tab.kind };
    return movedFileOpener(tab, tab.fileOpenerOwner, from, to);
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
    if ("leftBehind" in carried) {
      leftBehind.push(LEFT_BEHIND[carried.leftBehind as keyof typeof LEFT_BEHIND] ?? carried.leftBehind);
      continue;
    }
    if (have.has(carried.id)) continue;
    have.add(carried.id);
    tabs.push(carried);
  }
  return { tabs, leftBehind };
}
