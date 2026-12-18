/**
 * The files among a thread's stored side-panel tabs, as bb's file preview opens them.
 *
 * A restart copies the previous first mate's side-panel tabs onto the new thread (`server/tab-carry.ts`),
 * and a window that loads the new thread is meant to show them. bb 0.52 drops a thread's stored tabs when
 * its first read of them comes back while the window is already writing tabs of its own (a slow link, such as
 * bb Connect, is enough): the panel keeps only what the window opened. So the window that follows the first
 * mate to its new thread opens these files itself (`BoardOpener` in `intro.tsx`), through the file preview
 * the SDK offers, which gives the same tabs bb stored.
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

/** The file one stored tab shows, or null for a tab that is not a file the preview can open. */
function target(tab: Record<string, unknown>): ExperimentalLiveFileTarget | null {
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
  if (tab.kind === "host-file-preview") {
    const hostId = text(tab.hostId);
    return hostId === null ? null : { kind: "host", hostId, path };
  }
  if (tab.kind === "thread-storage-file-preview") {
    const threadId = text(tab.threadId);
    return threadId === null ? null : { kind: "thread-storage", threadId, path };
  }
  return null;
}

/** The stored tabs that are files, in their order, as `experimental_openFilePreview` takes them. */
export function storedFileOpens(tabs: readonly unknown[]): ExperimentalFilePreviewOptions[] {
  const opens: ExperimentalFilePreviewOptions[] = [];
  for (const tab of tabs) {
    if (!isRecord(tab)) continue;
    const file = target(tab);
    if (file !== null) opens.push({ target: file, location: location(tab.lineRange) });
  }
  return opens;
}
