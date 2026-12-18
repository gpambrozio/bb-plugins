import { describe, expect, it } from "vitest";

import type { PanelTab } from "./ports";
import { carryTabs } from "./tab-carry";

const FROM = "thr_old";
const TO = "thr_new";

const file = (path: string): PanelTab => ({ id: `workspace-file-preview:${path}:env_home`, kind: "workspace-file-preview", environmentId: "env_home", path });

describe("carryTabs", () => {
  it("carries workspace files, bb's own tabs and plugin tabs as they are", () => {
    const tabs: PanelTab[] = [
      { id: "plugin-fixed:bb--core:info", kind: "plugin-fixed", pluginId: "bb--core", tabId: "info" },
      file("README.md"),
      file("data/backlog.md"),
      { id: "plugin-panel:firstmate-crew:firstmate", kind: "plugin-panel", pluginId: "firstmate-crew", actionId: "firstmate", paramsJson: null, title: "FirstMate" },
      { id: "browser:1", kind: "browser", url: "https://example.com", title: null, environmentId: null },
    ];

    expect(carryTabs(tabs, [], FROM, TO)).toEqual({ tabs, leftBehind: [] });
  });

  it("moves a machine file and a plugin tab opened on one to the new thread", () => {
    const hostFile: PanelTab = { id: "host-file-preview:/etc/hosts", kind: "host-file-preview", path: "/etc/hosts", hostId: "host_1", threadId: FROM };
    const opener: PanelTab = {
      id: "plugin-panel:viewer",
      kind: "plugin-panel",
      fileOpenerOwner: { kind: "host-file-preview", hostId: "host_1", threadId: FROM, tab: { path: "/etc/hosts", lineRange: null } },
    };

    const { tabs } = carryTabs([hostFile, opener], [], FROM, TO);

    expect(tabs[0]).toEqual({ ...hostFile, threadId: TO });
    expect(tabs[1]).toEqual({ ...opener, fileOpenerOwner: { ...(opener.fileOpenerOwner as object), threadId: TO } });
  });

  it("keeps a file from the previous thread's own storage pointing there", () => {
    const stored: PanelTab = { id: "thread-storage-file-preview:notes.md", kind: "thread-storage-file-preview", path: "notes.md", threadId: FROM, isPinned: false };
    const opener: PanelTab = {
      id: "plugin-panel:viewer",
      kind: "plugin-panel",
      fileOpenerOwner: { kind: "thread-storage-file-preview", threadId: FROM, tab: { path: "notes.md", lineRange: null } },
    };

    expect(carryTabs([stored, opener], [], FROM, TO).tabs).toEqual([stored, opener]);
  });

  it("leaves the previous thread's own terminals and side chats behind, and says so", () => {
    const own: PanelTab = { id: "terminal:a", kind: "terminal", terminalId: "a", target: { kind: "thread", threadId: FROM } };
    const machine: PanelTab = { id: "terminal:b", kind: "terminal", terminalId: "b", target: { kind: "host_path", hostId: "host_1", cwd: null } };
    const sideChat: PanelTab = { id: "side-chat:1", kind: "side-chat", threadId: "thr_side", sourceMessageText: "hi", sourceSeqEnd: 3, title: "Side" };

    expect(carryTabs([own, machine, sideChat], [], FROM, TO)).toEqual({
      tabs: [machine],
      leftBehind: ["a terminal of the previous first mate", "a side chat about the previous first mate's conversation"],
    });
  });

  it("keeps the tabs the new thread already has, first, and adds only the others", () => {
    const mine = file("README.md");
    const theirs = { ...file("README.md"), lineRange: { startLineNumber: 3, endLineNumber: 3 } };

    expect(carryTabs([theirs, file("a.md")], [mine], FROM, TO).tabs).toEqual([mine, file("a.md")]);
  });
});
