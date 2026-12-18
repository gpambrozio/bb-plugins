// @vitest-environment jsdom
/**
 * The first-run guide in the app: the offer's toast and its three answers, the board opened in the first
 * mate's thread once it is on screen, and the pure helpers.
 */
import { act, cleanup, waitFor } from "@testing-library/react";
import { renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BoardOpener, INTRO_TOAST_ID, INTRO_TOAST_TITLE, IntroOverlay, looksLikeHome, showFirstMate } from "./intro";
import { createIntroStore, introStore } from "./intro-store";
import { findLocalHostId } from "./local-host";

vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn(), dismiss: vi.fn() }) }));

const toastMock = toast as unknown as ReturnType<typeof vi.fn> & { dismiss: ReturnType<typeof vi.fn> };

/** The options of the newest offer shown. */
function lastOffer() {
  const calls = toastMock.mock.calls.filter(([title]) => title === INTRO_TOAST_TITLE);
  const options = calls.at(-1)?.[1] as
    | { id: string; action: { label: string; onClick: () => void }; cancel: { label: string; onClick: () => void } }
    | undefined;
  if (options === undefined) throw new Error("no offer was shown");
  return options;
}

beforeEach(() => {
  introStore.close();
  introStore.showBoardFor(null);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("the offer's toast", () => {
  it("shows while the server offers the guide, and Start opens the setup", async () => {
    renderSlot({ component: IntroOverlay }, {}, { rpc: { "intro.status": () => ({ offer: true, homeDirectory: "~/FirstMate" }) } });
    await waitFor(() => expect(toastMock).toHaveBeenCalledWith(INTRO_TOAST_TITLE, expect.anything()));
    const offer = lastOffer();
    expect(offer.id).toBe(INTRO_TOAST_ID);
    expect([offer.action.label, offer.cancel.label]).toEqual(["Start", "Later"]);

    act(() => offer.action.onClick());
    expect(introStore.get().open).toBe(true);
    // The dialog is up: the toast steps aside.
    await waitFor(() => expect(toastMock.dismiss).toHaveBeenCalledWith(INTRO_TOAST_ID));
  });

  it("shows nothing when the server does not offer it", async () => {
    const view = renderSlot({ component: IntroOverlay }, {}, { rpc: { "intro.status": () => ({ offer: false, homeDirectory: "/h" }) } });
    await waitFor(() => expect(view.rpcCalls.some((call) => call.method === "intro.status")).toBe(true));
    expect(toastMock.mock.calls.filter(([title]) => title === INTRO_TOAST_TITLE)).toEqual([]);
  });

  it("Later puts it away in this window only, without telling the server", async () => {
    const store = createIntroStore();
    store.snooze();
    expect(store.get()).toEqual({ open: false, snoozed: true, boardFor: null, reopenFiles: false });
    const view = renderSlot({ component: IntroOverlay }, {}, { rpc: { "intro.status": () => ({ offer: true, homeDirectory: "~/FirstMate" }) } });
    await waitFor(() => expect(toastMock).toHaveBeenCalledWith(INTRO_TOAST_TITLE, expect.anything()));
    act(() => lastOffer().cancel.onClick());
    expect(introStore.get().snoozed).toBe(true);
    await waitFor(() => expect(toastMock.dismiss).toHaveBeenCalledWith(INTRO_TOAST_ID));
    expect(view.rpcCalls.map((call) => call.method)).not.toContain("intro.dismiss");
  });
});

describe("the guide's end", () => {
  it("opens the first mate's thread in place of the current view, never as a split beside it", () => {
    introStore.open();
    const toThread = vi.fn();
    showFirstMate({ toThread }, "thr_mate");
    // A split would keep the view the guide started from as a pane of its own: an empty New thread screen.
    expect(toThread.mock.calls).toEqual([["thr_mate"]]);
    expect(introStore.get()).toMatchObject({ open: false, boardFor: "thr_mate" });
  });
});

describe("the board opener", () => {
  it("opens the FirstMate tab in the first mate's thread once its composer shows, and only there", async () => {
    const openTab = vi.fn(() => true);
    introStore.showBoardFor("thr_mate");

    const elsewhere = renderSlot(
      { component: BoardOpener },
      {},
      { composer: { scope: { kind: "thread", threadId: "thr_other", projectId: "proj_1", environmentId: null } }, experimental_panel: { openTab } },
    );
    expect(openTab).not.toHaveBeenCalled();
    elsewhere.lifecycle.unmount();

    renderSlot(
      { component: BoardOpener },
      {},
      { composer: { scope: { kind: "thread", threadId: "thr_mate", projectId: "proj_home", environmentId: "env_home" } }, experimental_panel: { openTab } },
    );
    await waitFor(() =>
      expect(openTab).toHaveBeenCalledWith({ tab: { id: "firstmate", context: { kind: "thread" }, availability: "action" } }),
    );
    expect(introStore.get().boardFor).toBeNull();
  });

  const MATE_SCOPE = { composer: { scope: { kind: "thread", threadId: "thr_mate", projectId: "proj_home", environmentId: "env_home" } } } as const;
  const BOARD = { tab: { id: "firstmate", context: { kind: "thread" }, availability: "action" } };
  const fileTab = (path: string, environmentId = "env_home") => ({
    id: `workspace-file-preview:${path}:${environmentId}`,
    kind: "workspace-file-preview",
    environmentId,
    path,
    projectId: null,
    source: { kind: "working-tree" },
    lineRange: null,
    statusLabel: null,
  });
  // bb 0.52 keys a stored tab's panel tab by the stored tab's id.
  const shownFile = (path: string, environmentId = "env_home") => ({
    key: fileTab(path, environmentId).id,
    title: path,
    status: null,
    closable: true,
    detail: { kind: "file", path },
  });

  it("after a restart, opens the stored files the panel does not show, then selects FirstMate again", async () => {
    const openTab = vi.fn(() => true);
    const tabsGet = vi.fn(async () => ({ revision: 1, tabs: [fileTab("data/a/report.html"), fileTab("data/b/report.html")] }));
    introStore.showBoardFor("thr_mate", { reopenFiles: true });

    const view = renderSlot({ component: BoardOpener }, {}, {
      ...MATE_SCOPE,
      experimental_panel: { openTab, getTabs: () => ({ open: true, selectedKey: null, tabs: [shownFile("data/a/report.html")] }) as never },
      sdk: { threads: { tabs: { get: tabsGet } } } as never,
      openFilePreview: () => true,
    });

    await waitFor(() => expect(introStore.get().boardFor).toBeNull());
    expect(tabsGet).toHaveBeenCalledWith({ threadId: "thr_mate" });
    expect(view.navigateCalls).toEqual([
      {
        method: "experimental_openFilePreview",
        options: { target: { kind: "workspace", environmentId: "env_home", path: "data/b/report.html" }, location: null },
      },
    ]);
    expect(openTab.mock.calls).toEqual([[BOARD], [BOARD]]);
    expect(introStore.get().reopenFiles).toBe(false);
  });

  it("opens nothing more when the panel already shows every stored file", async () => {
    const openTab = vi.fn(() => true);
    introStore.showBoardFor("thr_mate", { reopenFiles: true });

    const view = renderSlot({ component: BoardOpener }, {}, {
      ...MATE_SCOPE,
      experimental_panel: { openTab, getTabs: () => ({ open: true, selectedKey: null, tabs: [shownFile("data/a/report.html")] }) as never },
      sdk: { threads: { tabs: { get: async () => ({ revision: 1, tabs: [fileTab("data/a/report.html")] }) } } } as never,
    });

    await waitFor(() => expect(introStore.get().boardFor).toBeNull());
    expect(view.navigateCalls).toEqual([]);
    expect(openTab).toHaveBeenCalledTimes(1);
  });

  it("tells apart files with the same path in different worktrees, by their tab ids", async () => {
    const openTab = vi.fn(() => true);
    introStore.showBoardFor("thr_mate", { reopenFiles: true });

    const view = renderSlot({ component: BoardOpener }, {}, {
      ...MATE_SCOPE,
      experimental_panel: { openTab, getTabs: () => ({ open: true, selectedKey: null, tabs: [shownFile("README.md", "env_a")] }) as never },
      sdk: { threads: { tabs: { get: async () => ({ revision: 1, tabs: [fileTab("README.md", "env_a"), fileTab("README.md", "env_b")] }) } } } as never,
      openFilePreview: () => true,
    });

    await waitFor(() => expect(introStore.get().boardFor).toBeNull());
    expect(view.navigateCalls).toEqual([
      { method: "experimental_openFilePreview", options: { target: { kind: "workspace", environmentId: "env_b", path: "README.md" }, location: null } },
    ]);
  });

  it("opens a machine file keyed by the thread from its environment's machine", async () => {
    const openTab = vi.fn(() => true);
    const environmentsGet = vi.fn(async () => ({ id: "env_home", hostId: "host_mac" }));
    const hostFile = {
      id: `host-file-preview:${encodeURIComponent("/Users/me/notes.md")}:${encodeURIComponent("thread:thr_mate:environment:env_home")}`,
      kind: "host-file-preview",
      environmentId: "env_home",
      path: "/Users/me/notes.md",
      threadId: "thr_mate",
      lineRange: null,
    };
    introStore.showBoardFor("thr_mate", { reopenFiles: true });

    const view = renderSlot({ component: BoardOpener }, {}, {
      ...MATE_SCOPE,
      experimental_panel: { openTab, getTabs: () => ({ open: true, selectedKey: null, tabs: [] }) as never },
      sdk: { threads: { tabs: { get: async () => ({ revision: 1, tabs: [hostFile] }) } }, environments: { get: environmentsGet } } as never,
      openFilePreview: () => true,
    });

    await waitFor(() => expect(introStore.get().boardFor).toBeNull());
    expect(environmentsGet).toHaveBeenCalledWith({ environmentId: "env_home" });
    expect(view.navigateCalls).toEqual([
      { method: "experimental_openFilePreview", options: { target: { kind: "host", hostId: "host_mac", path: "/Users/me/notes.md" }, location: null } },
    ]);
  });

  it("opens the files that need no machine lookup when one lookup fails, and names only the files it cost", async () => {
    const openTab = vi.fn(() => true);
    const hostFile = {
      id: `host-file-preview:${encodeURIComponent("/Users/me/notes.md")}:${encodeURIComponent("thread:thr_mate:environment:env_home")}`,
      kind: "host-file-preview",
      environmentId: "env_home",
      path: "/Users/me/notes.md",
      threadId: "thr_mate",
      lineRange: null,
    };
    introStore.showBoardFor("thr_mate", { reopenFiles: true });

    const view = renderSlot({ component: BoardOpener }, {}, {
      ...MATE_SCOPE,
      experimental_panel: { openTab, getTabs: () => ({ open: true, selectedKey: null, tabs: [] }) as never },
      sdk: {
        threads: { tabs: { get: async () => ({ revision: 1, tabs: [fileTab("README.md"), hostFile] }) } },
        environments: {
          get: async () => {
            throw new Error("HTTP 502");
          },
        },
      } as never,
      openFilePreview: () => true,
    });

    await waitFor(() => expect(introStore.get().boardFor).toBeNull());
    expect(view.navigateCalls).toEqual([
      { method: "experimental_openFilePreview", options: { target: { kind: "workspace", environmentId: "env_home", path: "README.md" }, location: null } },
    ]);
    expect((toast as unknown as { warning: ReturnType<typeof vi.fn> }).warning).toHaveBeenCalledWith(
      "Some files open beside the previous first mate could not be opened here.",
      { description: "/Users/me/notes.md" },
    );
  });

  it("names the files bb would not open", async () => {
    const openTab = vi.fn(() => true);
    introStore.showBoardFor("thr_mate", { reopenFiles: true });

    renderSlot({ component: BoardOpener }, {}, {
      ...MATE_SCOPE,
      experimental_panel: { openTab, getTabs: () => ({ open: true, selectedKey: null, tabs: [] }) as never },
      sdk: { threads: { tabs: { get: async () => ({ revision: 1, tabs: [fileTab("gone.md")] }) } } } as never,
      openFilePreview: () => false,
    });

    await waitFor(() => expect(introStore.get().boardFor).toBeNull());
    expect((toast as unknown as { warning: ReturnType<typeof vi.fn> }).warning).toHaveBeenCalledWith(
      "Some files open beside the previous first mate could not be opened here.",
      { description: "gone.md" },
    );
  });

  it("does not read the stored tabs when it only opens the board", async () => {
    const openTab = vi.fn(() => true);
    const tabsGet = vi.fn(async () => ({ revision: 1, tabs: [fileTab("data/a/report.html")] }));
    introStore.showBoardFor("thr_mate");

    const view = renderSlot({ component: BoardOpener }, {}, {
      ...MATE_SCOPE,
      experimental_panel: { openTab },
      sdk: { threads: { tabs: { get: tabsGet } } } as never,
    });

    await waitFor(() => expect(introStore.get().boardFor).toBeNull());
    expect(tabsGet).not.toHaveBeenCalled();
    expect(view.navigateCalls).toEqual([]);
  });

  it("still opens the board, and says so, when the stored tabs cannot be read", async () => {
    const openTab = vi.fn(() => true);
    introStore.showBoardFor("thr_mate", { reopenFiles: true });

    const view = renderSlot({ component: BoardOpener }, {}, {
      ...MATE_SCOPE,
      experimental_panel: { openTab, getTabs: () => ({ open: true, selectedKey: null, tabs: [] }) as never },
      sdk: {
        threads: {
          tabs: {
            get: async () => {
              throw new Error("HTTP 502");
            },
          },
        },
      } as never,
    });

    await waitFor(() => expect(introStore.get().boardFor).toBeNull());
    expect(openTab).toHaveBeenCalledWith(BOARD);
    expect(view.navigateCalls).toEqual([]);
    expect((toast as unknown as { warning: ReturnType<typeof vi.fn> }).warning).toHaveBeenCalledWith(
      "The files open beside the previous first mate could not be opened here.",
      { description: "HTTP 502" },
    );
  });
});

describe("looksLikeHome", () => {
  it("takes an absolute path or one under ~, nothing else", () => {
    expect(looksLikeHome("~/FirstMate")).toBe(true);
    expect(looksLikeHome(" /Users/me/fm ")).toBe(true);
    expect(looksLikeHome("~")).toBe(true);
    expect(looksLikeHome("FirstMate")).toBe(false);
    expect(looksLikeHome("~me/fm")).toBe(false);
    expect(looksLikeHome("")).toBe(false);
  });
});

describe("findLocalHostId", () => {
  it("picks the connected host daemon serving this window's bb, and none when nothing answers", async () => {
    const answers: Record<number, unknown> = {
      1: { hostId: "host_other", connected: true, serverUrl: "http://other:1" },
      2: { hostId: "host_ours", connected: true, serverUrl: "http://127.0.0.1:38886/" },
      3: { hostId: "host_off", connected: false, serverUrl: "http://127.0.0.1:38886" },
    };
    const fetchStatus = async (port: number) => answers[port];
    expect(await findLocalHostId([1, 2, 3], "http://127.0.0.1:38886", fetchStatus)).toBe("host_ours");
    expect(await findLocalHostId([3], "http://127.0.0.1:38886", fetchStatus)).toBeNull();
    expect(await findLocalHostId([9], null, () => Promise.reject(new Error("refused")))).toBeNull();
  });
});
