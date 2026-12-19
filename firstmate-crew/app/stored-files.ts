/**
 * The files among a thread's stored side-panel tabs, as bb's file preview opens them.
 *
 * A restart copies the previous first mate's side-panel tabs onto the new thread (`server/tab-carry.ts`),
 * and a window that loads the new thread is meant to show them. bb 0.52 drops a thread's stored tabs when
 * its first read of them comes back while the window is already writing tabs of its own (a slow link, such as
 * bb Connect, is enough): the panel keeps only what the window opened. So the window that follows the first
 * mate to its new thread opens these files itself (`BoardOpener` in `intro.tsx`), through the file preview
 * the SDK offers, which gives the same tabs bb stored.
 *
 * Each file keeps its stored tab's id: bb 0.52's panel uses it as the tab's key, so a file is missing exactly
 * when no tab has its id, whatever other file shares its path (the same `README.md` in two worktrees).
 *
 * Only what the preview reopens as the same tab is offered: a workspace file; a file of the thread's machine
 * keyed by this thread (no `hostId`: bb 0.52 opens a machine file in a thread with an environment that way,
 * from the environment's machine, which `hosts` supplies); and a file in this thread's own storage. A machine
 * file stored with its `hostId` would open as another tab, and another thread's storage not at all.
 */
import type { ExperimentalFileLocation, ExperimentalFilePreviewOptions, ExperimentalLiveFileTarget } from "@get-bb/plugin-sdk/app";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

function location(lineRange: unknown): ExperimentalFileLocation | null {
  if (!isRecord(lineRange)) return null;
  const start = lineRange.startLineNumber;
  const end = lineRange.endLineNumber;
  if (typeof start !== "number" || typeof end !== "number") return null;
  return { kind: "range", startLine: start, endLine: end };
}

/** One stored file: its tab's id, as the panel keys it, and how the preview opens it. */
export interface StoredFile {
  id: string;
  open: ExperimentalFilePreviewOptions;
}

/** Whether a stored tab is a machine file keyed by this thread, which names no machine. */
function threadHostFile(tab: Record<string, unknown>, threadId: string): boolean {
  return tab.kind === "host-file-preview" && text(tab.hostId) === null && tab.threadId === threadId && text(tab.environmentId) !== null;
}

/** The environments whose machine `storedFileOpens` needs: those of machine files keyed by this thread. */
export function hostlessEnvironments(tabs: readonly unknown[], threadId: string): string[] {
  const ids = new Set<string>();
  for (const tab of tabs) if (isRecord(tab) && threadHostFile(tab, threadId)) ids.add(tab.environmentId as string);
  return [...ids];
}

/** The file one stored tab shows, or null for a tab the preview cannot open here as the same tab. */
function target(tab: Record<string, unknown>, threadId: string, hosts: ReadonlyMap<string, string>): ExperimentalLiveFileTarget | null {
  const path = text(tab.path);
  if (path === null) return null;
  if (tab.kind === "workspace-file-preview") {
    const environmentId = text(tab.environmentId);
    const source = isRecord(tab.source) ? tab.source : null;
    if (environmentId === null || source === null) return null;
    if (source.kind === "working-tree") return { kind: "workspace", environmentId, path };
    const ref = text(source.ref);
    return ref === null ? null : { kind: "workspace", environmentId, path, experimental_ref: ref };
  }
  if (threadHostFile(tab, threadId)) {
    const hostId = hosts.get(tab.environmentId as string);
    return hostId === undefined ? null : { kind: "host", hostId, path };
  }
  if (tab.kind === "thread-storage-file-preview" && (tab.threadId === threadId || tab.threadId === null || tab.threadId === undefined)) {
    return { kind: "thread-storage", threadId, path };
  }
  return null;
}

/**
 * The machine files keyed by this thread whose environment is among `environmentIds`: those that cannot be
 * opened when the lookup of that environment's machine failed. Each has its stored tab's id and its path.
 */
export function hostFilesIn(tabs: readonly unknown[], threadId: string, environmentIds: readonly string[]): { id: string; path: string }[] {
  const files: { id: string; path: string }[] = [];
  for (const tab of tabs) {
    if (!isRecord(tab) || !threadHostFile(tab, threadId) || !environmentIds.includes(tab.environmentId as string)) continue;
    const id = text(tab.id);
    const path = text(tab.path);
    if (id !== null && path !== null) files.push({ id, path });
  }
  return files;
}

/**
 * The stored tabs of `threadId` that are files the preview can open there as the same tab, in their order.
 * `hosts` maps environments to their machine (`hostlessEnvironments`).
 */
export function storedFileOpens(tabs: readonly unknown[], threadId: string, hosts: ReadonlyMap<string, string> = new Map()): StoredFile[] {
  const files: StoredFile[] = [];
  for (const tab of tabs) {
    if (!isRecord(tab)) continue;
    const id = text(tab.id);
    const file = id === null ? null : target(tab, threadId, hosts);
    if (id !== null && file !== null) files.push({ id, open: { target: file, location: location(tab.lineRange) } });
  }
  return files;
}
