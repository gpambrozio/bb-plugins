/**
 * The files among a thread's stored side-panel tabs, as the window that follows a restart opens them.
 */
import { describe, expect, it } from "vitest";

import { hostFilesIn, hostlessEnvironments, storedFileOpens } from "./stored-files";

const THREAD = "thr_new";

const workspace = (path: string, extra: Record<string, unknown> = {}) => ({
  id: `workspace-file-preview:${path}:env_home`,
  kind: "workspace-file-preview",
  environmentId: "env_home",
  path,
  projectId: null,
  source: { kind: "working-tree" },
  lineRange: null,
  statusLabel: null,
  ...extra,
});

/** A machine file as bb 0.52 stores one opened in a thread with an environment: keyed by the thread, no hostId. */
const threadHostFile = (path: string, threadId = THREAD) => ({
  id: `host-file-preview:${encodeURIComponent(path)}:${encodeURIComponent(`thread:${threadId}:environment:env_home`)}`,
  kind: "host-file-preview",
  environmentId: "env_home",
  path,
  threadId,
  lineRange: null,
});

describe("storedFileOpens", () => {
  it("opens workspace files, this thread's machine files and its own storage files in their order, with their tab ids", () => {
    const host = threadHostFile("/Users/me/notes.md");
    const storage = { id: "storage", kind: "thread-storage-file-preview", environmentId: null, threadId: THREAD, path: "out.md", isPinned: false, lineRange: null };
    const files = storedFileOpens(
      [
        { id: "plugin-fixed:bb--core:info", kind: "plugin-fixed", pluginId: "bb--core", tabId: "info" },
        workspace("data/a/report.html"),
        { id: "plugin-panel:firstmate", kind: "plugin-panel", pluginId: "firstmate-crew", actionId: "firstmate", paramsJson: null, title: "FirstMate" },
        host,
        storage,
        { id: "browser", kind: "browser", environmentId: null, title: null, url: "https://example.com" },
        workspace("data/b/report.html"),
      ],
      THREAD,
      new Map([["env_home", "host_mac"]]),
    );

    expect(files).toEqual([
      { id: workspace("data/a/report.html").id, open: { target: { kind: "workspace", environmentId: "env_home", path: "data/a/report.html" }, location: null } },
      { id: host.id, open: { target: { kind: "host", hostId: "host_mac", path: "/Users/me/notes.md" }, location: null } },
      { id: "storage", open: { target: { kind: "thread-storage", threadId: THREAD, path: "out.md" }, location: null } },
      { id: workspace("data/b/report.html").id, open: { target: { kind: "workspace", environmentId: "env_home", path: "data/b/report.html" }, location: null } },
    ]);
  });

  it("names the environments whose machine a thread's machine files need", () => {
    expect(hostlessEnvironments([threadHostFile("/a"), threadHostFile("/b"), threadHostFile("/c", "thr_old"), workspace("x")], THREAD)).toEqual(["env_home"]);
  });

  it("keeps a revealed line range and a file read at a git revision", () => {
    expect(
      storedFileOpens(
        [workspace("src/app.ts", { lineRange: { startLineNumber: 3, endLineNumber: 9 } }), workspace("src/old.ts", { source: { kind: "ref", ref: "HEAD" } })],
        THREAD,
      ).map((file) => file.open),
    ).toEqual([
      { target: { kind: "workspace", environmentId: "env_home", path: "src/app.ts" }, location: { kind: "range", startLine: 3, endLine: 9 } },
      { target: { kind: "workspace", environmentId: "env_home", path: "src/old.ts", experimental_ref: "HEAD" }, location: null },
    ]);
  });

  it("leaves out what the preview would not reopen here as the same tab", () => {
    expect(
      storedFileOpens(
        [
          workspace("a.md", { environmentId: null }),
          workspace("b.md", { source: { kind: "staged" } }),
          workspace(""),
          { ...workspace("c.md"), id: undefined },
          // Stored with its machine: bb would open it as another tab of this thread.
          { id: "host:named", kind: "host-file-preview", hostId: "host_mac", environmentId: null, threadId: null, path: "/x", lineRange: null },
          // Keyed by another thread, or with no machine known for its environment.
          threadHostFile("/y", "thr_old"),
          threadHostFile("/z"),
          // Another thread's storage: bb opens it only in that thread.
          { id: "storage:old", kind: "thread-storage-file-preview", threadId: "thr_old", path: "y", isPinned: false, lineRange: null },
          null,
          "nonsense",
        ],
        THREAD,
      ),
    ).toEqual([]);
  });
});

describe("hostFilesIn", () => {
  it("names this thread's machine files in the environments given, by tab id and path", () => {
    const notes = threadHostFile("/Users/me/notes.md");
    const other = { ...threadHostFile("/Users/me/other.md"), environmentId: "env_other" };
    const elsewhere = threadHostFile("/Users/me/theirs.md", "thr_other");

    expect(hostFilesIn([workspace("README.md"), notes, other, elsewhere], THREAD, ["env_home"])).toEqual([{ id: notes.id, path: "/Users/me/notes.md" }]);
    expect(hostFilesIn([notes], THREAD, [])).toEqual([]);
  });
});
