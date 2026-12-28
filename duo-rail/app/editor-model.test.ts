import type { ExperimentalSettingsSection } from "@get-bb/plugin-sdk/app";
import { describe, expect, expectTypeOf, it } from "vitest";

import { layoutProblem, MAX_BUTTONS, NEW_THREAD_ICON, SETTINGS_SECTIONS, type MenuItem, type RailButton, type SettingsSection } from "../shared/layout";
import {
  ICON_CHOICES,
  iconLabel,
  iconOptions,
  isKnownIcon,
  matchIcons,
  ACTION_CHOICES,
  canRun,
  isAvailable,
  offeredChoices,
  SETTINGS_SECTION_LABELS,
  canAddButton,
  commandWords,
  describeAction,
  MENU_ITEM_CHOICES,
  moveAt,
  newAction,
  newButton,
  newMenuItem,
  removeAt,
  replaceAt,
  suggestedLabel,
  uniqueId,
  withAction,
  withKind,
  type Names,
} from "./editor-model";

const names: Names = {
  thread: (id) => (id === "t1" ? "Fix the upload test" : undefined),
  project: (id) => (id === "p1" ? "Acme Web" : undefined),
  threadAction: (key) => (key === "bb--core/pin" ? "Pin" : undefined),
  sidebarPage: (id) => (id === "terminals/terminals" ? "Terminals" : undefined),
};

const valid = (buttons: RailButton[]) => layoutProblem(JSON.stringify({ version: 1, folded: { buttons }, unfolded: { buttons: [] } }));

describe("the action picker", () => {
  it("offers every action with an SDK route, and a menu only for a button", () => {
    expect(ACTION_CHOICES.map((choice) => choice.kind)).toEqual([
      "back",
      "forward",
      "newThread",
      "recentThreads",
      "openThread",
      "openProject",
      "openSidebarPage",
      "settings",
      "threadAction",
      "archiveThread",
      "bbCommand",
      "openUrl",
      "reload",
      "menu",
    ]);
    expect(MENU_ITEM_CHOICES.map((choice) => choice.kind)).not.toContain("menu");
  });

  it("starts each action as a valid one when there is something to pick", () => {
    const offers = { firstThreadId: "t1", firstProjectId: "p1", firstThreadActionKey: "bb--core/pin", firstSidebarPageId: "terminals/terminals" };
    const buttons = ACTION_CHOICES.filter((choice) => choice.kind !== "bbCommand").reduce<RailButton[]>((list, choice) => [...list, newButton(list, choice.kind, offers)], []);
    for (const button of buttons) expect(valid([button])).toBeNull();
  });

  it("starts a bb command empty, so its picker lists every command (a prefilled one narrowed the list to itself)", () => {
    expect(newAction("bbCommand")).toEqual({ kind: "bbCommand", args: [] });
  });

  it("starts the ones that name something empty when there is nothing to pick, and saving says so", () => {
    expect(newAction("openThread")).toEqual({ kind: "openThread", threadId: "" });
    expect(valid([newButton([], "openThread")])).not.toBeNull();
  });
});

describe("what this bb can run", () => {
  const before051 = { settings: false, threadRequests: false, devicesSettings: false };
  const on051 = { settings: true, threadRequests: true, devicesSettings: false };
  const on052 = { ...on051, devicesSettings: true };

  it("offers Settings and Archive thread only on a bb that has them (0.51)", () => {
    expect(offeredChoices(ACTION_CHOICES, on051, "back")).toEqual(ACTION_CHOICES);
    expect(offeredChoices(ACTION_CHOICES, before051, "back").map((choice) => choice.kind)).not.toContain("settings");
    expect(offeredChoices(ACTION_CHOICES, before051, "back").map((choice) => choice.kind)).not.toContain("archiveThread");
    expect(offeredChoices(MENU_ITEM_CHOICES, before051, "back").map((choice) => choice.kind)).not.toContain("archiveThread");
  });

  it("keeps offering an entry's own kind on a bb that lacks it, so the picker still says what it does", () => {
    expect(offeredChoices(ACTION_CHOICES, before051, "settings").map((choice) => choice.kind)).toContain("settings");
    expect(isAvailable("settings", before051)).toBe(false);
    expect(isAvailable("archiveThread", { ...on051, threadRequests: false })).toBe(false);
    expect(isAvailable("back", before051)).toBe(true);
  });

  it("can run a Devices settings button only on a bb that shows that section, and the other pages on any with Settings", () => {
    expect(canRun({ kind: "settings", section: "devices" }, on052)).toBe(true);
    expect(canRun({ kind: "settings", section: "devices" }, on051)).toBe(false);
    for (const section of [...SETTINGS_SECTIONS.filter((id) => id !== "devices"), null]) {
      expect(canRun({ kind: "settings", section }, on051)).toBe(true);
      expect(canRun({ kind: "settings", section }, before051)).toBe(false);
    }
    expect(canRun({ kind: "back" }, before051)).toBe(true);
  });

  it("names every one of bb's settings sections, and no other", () => {
    expectTypeOf<SettingsSection>().toEqualTypeOf<ExperimentalSettingsSection>();
    expect(Object.keys(SETTINGS_SECTION_LABELS).sort()).toEqual([...SETTINGS_SECTIONS].sort());
  });
});

describe("the settings and archive actions", () => {
  it("start as bb's General settings, and as Archive thread", () => {
    expect(withKind(newButton([], "back"), "settings", {}, names).label).toBe("General settings");
    expect(newButton([], "settings")).toEqual({ id: "settings", label: "Settings", icon: "Settings", action: { kind: "settings", section: "general" } });
    expect(newButton([], "archiveThread")).toEqual({ id: "archiveThread", label: "Archive thread", icon: "Archive", action: { kind: "archiveThread" } });
  });

  it("name a settings button after its page, bb's section or Duo Rail's own", () => {
    expect(suggestedLabel({ kind: "settings", section: "appearance" }, names)).toBe("Appearance settings");
    expect(suggestedLabel({ kind: "settings", section: null }, names)).toBe("Duo Rail settings");
    const button = newButton([], "settings");
    expect(withAction(button, { kind: "settings", section: "machines" }, names).label).toBe("Machines settings");
  });

  it("say what they do", () => {
    expect(describeAction({ kind: "settings", section: "keyboard" }, names)).toBe("Opens bb's Keyboard settings");
    expect(describeAction({ kind: "settings", section: null }, names)).toBe("Opens Duo Rail's settings");
    expect(describeAction({ kind: "archiveThread" }, names)).toBe("Archives the open thread, as bb's thread menu does");
  });

  it("are refused for a section bb does not have", () => {
    expect(valid([{ id: "s", label: "S", icon: "Settings", action: { kind: "settings", section: "nowhere" as never } }])).not.toBeNull();
    expect(valid([{ id: "s", label: "S", icon: "Settings", action: { kind: "settings", section: null } }])).toBeNull();
  });
});

describe("withKind", () => {
  const button: RailButton = { id: "b", label: "Back", icon: "ArrowLeft", action: { kind: "back" } };

  it("gives a button still named and drawn as its old action the new action's name and symbol", () => {
    expect(withKind(button, "openUrl")).toEqual({ id: "b", label: "Link", icon: "Globe", action: { kind: "openUrl", url: "https://" } });
  });

  it("keeps a name and a symbol the owner chose", () => {
    expect(withKind({ ...button, label: "Previous", icon: "ArrowTurnBackward" }, "forward")).toMatchObject({ label: "Previous", icon: "ArrowTurnBackward", action: { kind: "forward" } });
  });

  it("turns a button into a menu with one item", () => {
    const menu = withKind(button, "menu");
    expect(menu.action.kind === "menu" && menu.action.items).toHaveLength(1);
  });

  it("leaves a button alone when the kind is the same", () => {
    expect(withKind(button, "back")).toBe(button);
  });
});

describe("ids", () => {
  it("never repeats one", () => {
    expect(uniqueId("back", [{ id: "back" }, { id: "back-2" }])).toBe("back-3");
    const items: MenuItem[] = [];
    items.push(newMenuItem(items, "forward"));
    items.push(newMenuItem(items, "forward"));
    expect(items.map((item) => item.id)).toEqual(["forward", "forward-2"]);
  });
});

describe("list edits", () => {
  it("moves, removes and replaces without changing the list it was given", () => {
    const list = ["a", "b", "c"] as const;
    expect(moveAt(list, 0, 1)).toEqual(["b", "a", "c"]);
    expect(moveAt(list, 2, -2)).toEqual(["c", "a", "b"]);
    expect(moveAt(list, 0, -1)).toEqual(["a", "b", "c"]);
    expect(removeAt(list, 1)).toEqual(["a", "c"]);
    expect(replaceAt(list, 1, "x")).toEqual(["a", "x", "c"]);
    expect(list).toEqual(["a", "b", "c"]);
  });

  it("stops adding at the most buttons the strip holds", () => {
    const full = Array.from({ length: MAX_BUTTONS }, (_, n) => ({ id: `b${n}`, label: "B", icon: "Zap", action: { kind: "back" as const } }));
    expect(canAddButton(full)).toBe(false);
    expect(canAddButton(full.slice(1))).toBe(true);
  });
});

describe("describeAction", () => {
  it.each<[Parameters<typeof describeAction>[0], string]>([
    [{ kind: "newThread", projectId: null }, "Opens bb's New thread screen"],
    [{ kind: "newThread", projectId: "p1" }, "New thread in Acme Web"],
    [{ kind: "openThread", threadId: "t1" }, "Opens Fix the upload test"],
    [{ kind: "openThread", threadId: "gone" }, "Opens a thread that is no longer listed"],
    [{ kind: "threadAction", key: "bb--core/pin" }, "Pin, on the open thread"],
    [{ kind: "bbCommand", args: ["herald", "say", "hi there"] }, "Runs bb herald say 'hi there'"],
    [{ kind: "recentThreads", count: 5 }, "The 5 most recent threads"],
    [{ kind: "openSidebarPage", pageId: "terminals/terminals" }, "Opens Terminals"],
    [{ kind: "openSidebarPage", pageId: "gone/gone" }, "Opens a page that is no longer in the sidebar"],
    [{ kind: "openSidebarPage", pageId: "" }, "Opens a sidebar page (pick one)"],
    [{ kind: "menu", items: [{ id: "f", label: "Forward", icon: "ArrowRight", action: { kind: "forward" } }] }, "A menu: Forward"],
  ])("describes %j", (action, text) => {
    expect(describeAction(action, names)).toBe(text);
  });
});

describe("names that follow the pick", () => {
  const command = (args: string[]): RailButton => ({ id: "c", label: "bb command", icon: "Terminal", action: { kind: "bbCommand", args } });

  it("names a command button after the command's words, not its arguments", () => {
    expect(commandWords(["automation", "list", "--project", "p1"])).toBe("automation list");
    expect(commandWords(["herald", "say", "hi there"])).toBe("herald say");
    expect(withAction(command([]), { kind: "bbCommand", args: ["agent-graph"] }, names).label).toBe("agent-graph");
  });

  it("keeps following while the name is still the automatic one", () => {
    const first = withAction(command([]), { kind: "bbCommand", args: ["herald"] }, names);
    expect(withAction(first, { kind: "bbCommand", args: ["herald", "mute"] }, names).label).toBe("herald mute");
    // Cleared, it goes back to the kind's name.
    expect(withAction(first, { kind: "bbCommand", args: [] }, names).label).toBe("bb command");
  });

  it("keeps a name the owner typed", () => {
    const named = { ...command(["herald"]), label: "Hush" };
    expect(withAction(named, { kind: "bbCommand", args: ["herald", "mute"] }, names).label).toBe("Hush");
  });

  it.each<[string, RailButton["action"], string]>([
    ["a thread", { kind: "openThread", threadId: "t1" }, "Fix the upload test"],
    ["a project", { kind: "openProject", projectId: "p1" }, "Acme Web"],
    ["a new thread's project", { kind: "newThread", projectId: "p1" }, "New thread in Acme Web"],
    ["a thread-menu action", { kind: "threadAction", key: "bb--core/pin" }, "Pin"],
    ["an address", { kind: "openUrl", url: "https://docs.example.com/start" }, "docs.example.com"],
    ["a sidebar page", { kind: "openSidebarPage", pageId: "terminals/terminals" }, "Terminals"],
  ])("names a button after %s", (_, action, label) => {
    const start = withKind<RailButton>({ id: "b", label: "Back", icon: "ArrowLeft", action: { kind: "back" } }, action.kind, {}, names);
    expect(withAction(start, action, names).label).toBe(label);
  });

  it("names a new sidebar-page button after the page it starts with", () => {
    const page = withKind<RailButton>({ id: "b", label: "Back", icon: "ArrowLeft", action: { kind: "back" } }, "openSidebarPage", { firstSidebarPageId: "terminals/terminals" }, names);
    expect(page).toMatchObject({ label: "Terminals", icon: "PanelLeft", action: { kind: "openSidebarPage", pageId: "terminals/terminals" } });
    // Its name was the page's, so it follows a change of kind.
    expect(withKind<RailButton>(page, "back", {}, names).label).toBe("Back");
    // With no page to offer yet, it starts unpicked, under the kind's name.
    expect(newMenuItem([], "openSidebarPage")).toMatchObject({ label: "Sidebar page", action: { kind: "openSidebarPage", pageId: "" } });
  });

  it("names a button after the action its new kind starts with", () => {
    const pin = withKind<RailButton>({ id: "b", label: "Back", icon: "ArrowLeft", action: { kind: "back" } }, "threadAction", { firstThreadActionKey: "bb--core/pin" }, names);
    expect(pin.label).toBe("Pin");
  });

  it("fits a long name in the 40 characters a name may have", () => {
    const long = { thread: () => "A".repeat(60), project: () => undefined, threadAction: () => undefined, sidebarPage: () => undefined };
    const label = withAction<RailButton>({ id: "t", label: "Thread", icon: "MessageSquare", action: { kind: "openThread", threadId: "" } }, { kind: "openThread", threadId: "t1" }, long).label;
    expect(label).toHaveLength(40);
    expect(label.endsWith("…")).toBe(true);
    expect(suggestedLabel({ kind: "back" }, names)).toBeNull();
  });
});

describe("the symbol picker's list", () => {
  it("offers bb's New thread glyph first, then every bb icon", () => {
    expect(ICON_CHOICES[0]).toBe(NEW_THREAD_ICON);
    expect(ICON_CHOICES.length).toBeGreaterThan(180);
    expect(iconLabel(NEW_THREAD_ICON)).toBe("New thread");
    expect(iconLabel("Star")).toBe("Star");
  });

  it("keeps a saved symbol bb lacks, right after New thread, so it shows and stays selected", () => {
    expect(isKnownIcon("Rocket")).toBe(false);
    const options = iconOptions("Rocket");
    expect(options.slice(0, 2)).toEqual([NEW_THREAD_ICON, "Rocket"]);
    expect(options.length).toBe(ICON_CHOICES.length + 1);
    expect(iconOptions("Star")).toBe(ICON_CHOICES);
  });

  it("filters by name, ignoring case and surrounding spaces, keeping the order", () => {
    expect(matchIcons(ICON_CHOICES, "")).toBe(ICON_CHOICES);
    expect(matchIcons(ICON_CHOICES, "  ")).toBe(ICON_CHOICES);
    const git = matchIcons(ICON_CHOICES, " GITPULL ");
    expect(git).toEqual(["GitPullRequest", "GitPullRequestArrow", "GitPullRequestClosed", "GitPullRequestDraft"]);
    expect(matchIcons(ICON_CHOICES, "thread")[0]).toBe(NEW_THREAD_ICON);
    expect(matchIcons(ICON_CHOICES, "zzz")).toEqual([]);
    expect(matchIcons(iconOptions("Rocket"), "rock")).toEqual(["Rocket"]);
  });
});
