/**
 * The files among a thread's stored side-panel tabs, as the window that follows a restart opens them.
 */
import { describe, expect, it } from "vitest";

import { storedFileOpens } from "./stored-files";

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

describe("storedFileOpens", () => {
  it("opens workspace, machine and thread-storage files in their order, and nothing else", () => {
    const opens = storedFileOpens([
      { id: "plugin-fixed:bb--core:info", kind: "plugin-fixed", pluginId: "bb--core", tabId: "info" },
      workspace("data/a/report.html"),
      { id: "plugin-panel:firstmate", kind: "plugin-panel", pluginId: "firstmate-crew", actionId: "firstmate", paramsJson: null, title: "FirstMate" },
      { id: "host", kind: "host-file-preview", environmentId: null, hostId: "host_mac", path: "/tmp/notes.md", threadId: "thr_new", lineRange: null },
      { id: "storage", kind: "thread-storage-file-preview", environmentId: null, threadId: "thr_old", path: "out.md", isPinned: false, lineRange: null },
      { id: "browser", kind: "browser", environmentId: null, title: null, url: "https://example.com" },
      workspace("data/b/report.html"),
    ]);

    expect(opens).toEqual([
      { target: { kind: "workspace", environmentId: "env_home", path: "data/a/report.html" }, location: null },
      { target: { kind: "host", hostId: "host_mac", path: "/tmp/notes.md" }, location: null },
      { target: { kind: "thread-storage", threadId: "thr_old", path: "out.md" }, location: null },
      { target: { kind: "workspace", environmentId: "env_home", path: "data/b/report.html" }, location: null },
    ]);
  });

  it("keeps a revealed line range and a file read at a git revision", () => {
    expect(
      storedFileOpens([
        workspace("src/app.ts", { lineRange: { startLineNumber: 3, endLineNumber: 9 } }),
        workspace("src/old.ts", { source: { kind: "ref", ref: "HEAD" } }),
      ]),
    ).toEqual([
      { target: { kind: "workspace", environmentId: "env_home", path: "src/app.ts" }, location: { kind: "range", startLine: 3, endLine: 9 } },
      { target: { kind: "workspace", environmentId: "env_home", path: "src/old.ts", experimental_ref: "HEAD" }, location: null },
    ]);
  });

  it("leaves out a file it cannot name: no environment, machine or thread, an unknown source, no path", () => {
    expect(
      storedFileOpens([
        workspace("a.md", { environmentId: null }),
        workspace("b.md", { source: { kind: "staged" } }),
        workspace(""),
        { kind: "host-file-preview", hostId: null, path: "/x" },
        { kind: "thread-storage-file-preview", threadId: null, path: "y" },
        null,
        "nonsense",
      ]),
    ).toEqual([]);
  });
});
