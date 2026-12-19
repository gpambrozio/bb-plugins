import { describe, expect, it } from "vitest";

import type { PanelTab } from "./ports";
import { carryTabs, pluginPanelId, threadHostFileId } from "./tab-carry";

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

  it("moves a machine file keyed by the previous thread under the id bb gives it in the new one", () => {
    // How bb 0.52 stores a file of the thread's machine opened in a thread with an environment: no hostId.
    const hostFile: PanelTab = {
      id: threadHostFileId("/Users/me/notes.md", FROM, "env_home"),
      kind: "host-file-preview",
      path: "/Users/me/notes.md",
      hostId: null,
      threadId: FROM,
      environmentId: "env_home",
      lineRange: null,
    };

    const { tabs } = carryTabs([hostFile], [], FROM, TO);

    expect(tabs).toEqual([{ ...hostFile, threadId: TO, id: "host-file-preview:%2FUsers%2Fme%2Fnotes.md:thread%3Athr_new%3Aenvironment%3Aenv_home" }]);
    // Carried twice, or onto a thread that already opened it, it stays one tab.
    expect(carryTabs([hostFile], tabs, FROM, TO).tabs).toEqual(tabs);
  });

  it("leaves files in the previous thread's own storage behind, since bb opens them only there", () => {
    const stored: PanelTab = { id: "thread-storage-file-preview:notes.md", kind: "thread-storage-file-preview", path: "notes.md", threadId: FROM, isPinned: false };
    const opener: PanelTab = {
      id: "plugin-panel:viewer",
      kind: "plugin-panel",
      fileOpenerOwner: { kind: "thread-storage-file-preview", threadId: FROM, tab: { path: "notes.md", lineRange: null } },
    };

    expect(carryTabs([stored, opener], [], FROM, TO)).toEqual({
      tabs: [],
      leftBehind: ["a file in the previous first mate's own storage", "a plugin's view of a file in the previous first mate's own storage"],
    });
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

describe("carryTabs and plugins' file openers", () => {
  /**
   * A plugin's tab on a file, as bb 0.52 opens one in a thread (`thread-and-compose`'s `Md`, `Nd` and `Od`,
   * `plugin-frontend`'s `au`): the owner and `paramsJson.source` name the thread, and the id is made from
   * `paramsJson`.
   */
  function opened(threadId: string, file: "host" | "workspace"): PanelTab {
    const path = file === "host" ? "/Users/me/notes.md" : "docs/plan.md";
    const owner =
      file === "host"
        ? { kind: "host-file-preview", environmentId: "env_home", hostId: null, tab: { path, lineRange: null }, threadId }
        : { kind: "workspace-file-preview", environmentId: "env_home", projectId: null, tab: { path, lineRange: null, source: { kind: "working-tree" } }, threadId };
    const source =
      file === "host"
        ? { kind: "host", environmentId: "env_home", projectId: null, threadId }
        : { kind: "workspace", environmentId: "env_home", projectId: null, threadId };
    const paramsJson = JSON.stringify({ path, source });
    const actionId = "file-opener:markdown";
    return {
      actionId,
      id: ["plugin-panel", encodeURIComponent(`viewer:${actionId}:${paramsJson}`), encodeURIComponent("none")].join(":"),
      kind: "plugin-panel",
      paramsJson,
      pluginId: "viewer",
      title: path.split("/").at(-1)!,
      fileOpenerOwner: owner,
    };
  }

  it("gives a carried file opener the parameters and id the new thread's own window gives it", () => {
    for (const file of ["host", "workspace"] as const) {
      const { tabs } = carryTabs([opened(FROM, file)], [], FROM, TO);
      expect(tabs).toEqual([opened(TO, file)]);
      // Opening the same file in the new thread finds the carried tab rather than adding another.
      expect(carryTabs([opened(FROM, file)], [opened(TO, file)], FROM, TO).tabs).toEqual([opened(TO, file)]);
    }
  });

  it("makes the id as bb does", () => {
    expect(pluginPanelId("firstmate-crew", "firstmate", null)).toBe("plugin-panel:firstmate-crew%3Afirstmate%3A:none");
  });

  it("leaves a plugin's own parameters alone when the tab is no file opener", () => {
    const params = JSON.stringify({ source: { threadId: FROM }, view: "diff" });
    const tab: PanelTab = { id: pluginPanelId("other", "view", params), kind: "plugin-panel", pluginId: "other", actionId: "view", paramsJson: params, title: "View" };

    expect(carryTabs([tab], [], FROM, TO).tabs).toEqual([tab]);
  });

  it("moves only the owner of a file opener whose parameters it does not recognise", () => {
    const tab: PanelTab = { ...opened(FROM, "host"), paramsJson: "not json" };

    expect(carryTabs([tab], [], FROM, TO).tabs).toEqual([{ ...tab, fileOpenerOwner: { ...(tab.fileOpenerOwner as object), threadId: TO } }]);
  });
});
