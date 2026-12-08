// @vitest-environment jsdom
/**
 * The slots render, list a thread's skills in precedence order, read one and
 * add its command to the thread's message box — never sending anything: no
 * slot here is given a `useSdk()` fake, so a send would throw. A throwing slot
 * shows as a "plugin crashed" chip in bb, so a render here is the cheapest
 * check that none of them throw.
 */
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import {
  type ComposerMention,
  type ExperimentalComposerCommandRegistration,
  type ExperimentalPanelController,
  type JsonValue,
  type PluginAppBuilder,
  type PluginAppSlots,
  type PluginCommandContext,
  type PluginCommandRegistration,
  type PluginComposerScope,
  type PluginProvidersState,
  useComposer,
} from "@get-bb/plugin-sdk/app";
import { type ComponentType, useState } from "react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { RpcContract } from "../shared/contract";
import type { SkillDocument, SkillEntry, SkillList } from "../shared/skills";

import { readerNames } from "./browser";
import { SkillsComposerButton } from "./composer-button";
import { SkillsPopup, toggleSkillsPopup } from "./composer-popup";
import { SKILLS_ICON } from "./icons";
import { SkillsPanel, registerSkillsTab } from "./panel";

beforeEach(() => {
  // jsdom lays nothing out, so it has no scrolling to do.
  Element.prototype.scrollIntoView = () => {};
});

afterEach(cleanup);

/** A thread composer's scope; bb 0.51 adds the thread's project and environment (get-bb/bb#8051). */
function threadScope(threadId: string): PluginComposerScope {
  return { kind: "thread", threadId, projectId: "proj_example", environmentId: "env_example" };
}

function queuedScope(): PluginComposerScope {
  return {
    kind: "queued-message",
    threadId: "thr_example",
    queuedMessageId: "msg_example",
    projectId: "proj_example",
    environmentId: "env_example",
  };
}

function entry(name: string, kind: SkillEntry["source"]["kind"], label: string, extra: Partial<SkillEntry> = {}): SkillEntry {
  return {
    id: `${kind}:/skills:${name}`,
    name,
    description: `Description for ${name}`,
    source: { kind, label, dir: "/skills" },
    path: `/skills/${name}/SKILL.md`,
    userInvocable: true,
    status: "discovered",
    ...extra,
  };
}

const LIST: SkillList = {
  provider: "claude-code",
  scanned: true,
  cwd: "/work/example",
  bbError: null,
  skills: [
    entry("bb-helper", "bb", "bb plugin · example-plugin"),
    entry("deploy", "personal", "Personal"),
    entry("helper-only", "project", "Project", { userInvocable: false }),
    entry("tidy-imports", "project", "Project"),
  ],
  reported: {
    error: null,
    skills: [{ name: "explain", description: "Explains code", argumentHint: "[file]", origin: "builtin" }],
    commands: [{ name: "clear", description: "Starts fresh", argumentHint: "", origin: "builtin" }],
  },
};

function documentFor(skillId: string): SkillDocument {
  const skill = LIST.skills.find((candidate) => candidate.id === skillId);
  if (skill === undefined) throw new Error(`Skill not available: ${skillId}`);
  return {
    name: skill.name,
    description: skill.description,
    path: skill.path,
    body: `# ${skill.name}\n\nDo the thing. ![pixel](https://example.com/p.gif)\n`,
  };
}

const rpc = {
  list: () => LIST,
  read: ({ skillId }: { skillId: string }) => documentFor(skillId),
};

function renderPanel(
  options: {
    list?: () => SkillList;
    composer?: { text?: string; mentions?: readonly ComposerMention[]; scope?: PluginComposerScope };
    params?: JsonValue;
  } = {},
) {
  return renderSlot<{ threadId: string; params: JsonValue }, RpcContract>(
    { component: SkillsPanel },
    { threadId: "thr_example", params: options.params ?? null },
    {
      rpc: { ...rpc, list: options.list ?? rpc.list },
      composer: { scope: threadScope("thr_example"), ...options.composer },
    },
  );
}

describe("registrations", () => {
  it("adds a thread panel, a composer button with its popup in thread and new-thread composers, and commands", async () => {
    const app = await loadPluginApp(() => import("../app"));
    expect(app.tabs.map((tab) => [tab.id, tab.title, tab.context.kind, tab.availability, tab.icon, tab.layout])).toEqual([
      ["skills", "Skills", "thread", "action", SKILLS_ICON, "padded"],
    ]);
    expect(app.tabs[0]?.component).toBe(SkillsPanel);
    expect(app.composerCustomizations).toEqual([
      expect.objectContaining({
        id: "skills",
        scopes: ["thread", "new-thread"],
        actions: [expect.objectContaining({ id: "skills" })],
        experimental_popups: [expect.objectContaining({ id: "skills", label: "Skills" })],
      }),
    ]);
    // The harness captures slots but not commands; the setup runs again
    // against a builder that keeps only those.
    const commands: PluginCommandRegistration[] = [];
    const composerCommands: ExperimentalComposerCommandRegistration[] = [];
    const ignore = new Proxy({}, { get: () => () => {} });
    const definition = (await import("../app")).default;
    definition.setup({
      slots: ignore,
      composer: {
        customize: () => {},
        experimental_registerCommand: (registration: ExperimentalComposerCommandRegistration) =>
          composerCommands.push(registration),
      },
      contentScripts: ignore,
      experimental_icons: ignore,
      experimental_sidebarFooter: ignore,
      commands: { register: (registration: PluginCommandRegistration) => commands.push(registration) },
    } as unknown as PluginAppBuilder);
    expect(composerCommands.map(({ id, title, defaultShortcut }) => ({ id, title, defaultShortcut }))).toEqual([
      { id: "browse", title: "Skills: browse this thread's skills", defaultShortcut: undefined },
    ]);
    // It toggles the popup in whichever composer runs it.
    let open = false;
    const composer = {
      experimental_openPopup: (id: string) => (open = id === "skills"),
      experimental_closePopup: () => {
        const wasOpen = open;
        open = false;
        return wasOpen;
      },
    } as unknown as Parameters<ExperimentalComposerCommandRegistration["run"]>[0]["composer"];
    // The command reads only its composer.
    const composerContext = { composer } as Parameters<ExperimentalComposerCommandRegistration["run"]>[0];
    await composerCommands[0]?.run(composerContext);
    expect(open).toBe(true);
    await composerCommands[0]?.run(composerContext);
    expect(open).toBe(false);
    expect(commands.map((registration) => registration.id)).toEqual(["open"]);
    const [command] = commands;
    // The palette command reads only the thread and the panel.
    const opened: unknown[] = [];
    const panel = {
      openTab: (options: unknown) => {
        opened.push(options);
        return true;
      },
    };
    const context = (threadId: string | null) => ({ threadId, projectId: null, panel }) as unknown as PluginCommandContext;
    expect(command?.isAvailable?.(context(null))).toBe(false);
    await command?.run(context("thr_example"));
    expect(opened).toEqual([{ tab: { id: "skills", context: { kind: "thread" }, availability: "action" } }]);
  });
});

describe("the Skills tab on bb 0.45 and 0.46", () => {
  it("registers through threadPanelAction when bb has no experimental_tab", () => {
    // bb 0.46's slots, as SDK 0.6.37 types them: no `experimental_tab`.
    const legacy: unknown[] = [];
    registerSkillsTab({
      threadPanelAction: (registration: unknown) => legacy.push(registration),
    } as unknown as PluginAppSlots);
    expect(legacy).toEqual([{ id: "skills", title: "Skills", icon: SKILLS_ICON, layout: "padded", component: SkillsPanel }]);
  });
});

describe("the panel", () => {
  it("groups skills by source in precedence order, then the reported ones", async () => {
    renderPanel();
    await screen.findByText("tidy-imports");
    const headings = screen.getAllByRole("heading", { level: 3 }).map((heading) => heading.textContent);
    expect(headings).toEqual(["Project", "Personal", "bb plugin · example-plugin", "Built-in skills", "Built-in commands"]);
  });

  it("filters on name and description", async () => {
    renderPanel();
    fireEvent.change(await screen.findByLabelText("Search skills"), { target: { value: "explains" } });
    expect(screen.queryByText("tidy-imports")).toBeNull();
    expect(screen.getByText("explain")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Search skills"), { target: { value: "nothing like it" } });
    expect(screen.getByText("No skills match that search.")).toBeTruthy();
  });

  it("says where entries come from for a provider whose files are not scanned", async () => {
    renderPanel({ list: () => ({ ...LIST, provider: "pi", scanned: false }) });
    expect(await screen.findByText(/only scanned for Claude Code, Codex and Hermes/)).toBeTruthy();
  });

  it("shows why the list could not be had", async () => {
    renderPanel({
      list: () => {
        throw new Error("This thread has no environment yet.");
      },
    });
    expect(await screen.findByText("This thread has no environment yet.")).toBeTruthy();
  });

  it("shows a reported-list error under its own heading, keeping the rest", async () => {
    renderPanel({ list: () => ({ ...LIST, reported: { error: "provider is not available", skills: [], commands: [] } }) });
    expect(await screen.findByText("provider is not available")).toBeTruthy();
    expect(screen.getByText("tidy-imports")).toBeTruthy();
  });

  it("shows why bb's own skills are missing under their own heading, keeping the rest", async () => {
    renderPanel({ list: () => ({ ...LIST, bbError: "Host mini is offline." }) });
    expect(await screen.findByText("Host mini is offline.")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "bb's own skills" })).toBeTruthy();
    expect(screen.getByText("tidy-imports")).toBeTruthy();
  });

  it("reads a skill, with its path and its body", async () => {
    const { inspection } = renderPanel();
    fireEvent.click(await screen.findByText("tidy-imports"));
    expect(await screen.findByText("/skills/tidy-imports/SKILL.md")).toBeTruthy();
    expect(inspection.rpcCalls.at(-1)).toEqual({ method: "read", input: { threadId: "thr_example", skillId: "project:/skills:tidy-imports" } });
    // The harness renders Markdown as plain text, so whether images load is
    // checked on the parsed source, in markdown.test.ts.
    expect(screen.getByRole("button", { name: "Copy path" })).toBeTruthy();
  });

  it("copies a skill's path through bb's clipboard", async () => {
    const success = vi.spyOn(toast, "success").mockImplementation(() => 0);
    const { inspection } = renderPanel();
    fireEvent.click(await screen.findByText("tidy-imports"));
    fireEvent.click(await screen.findByRole("button", { name: "Copy path" }));
    await waitFor(() => expect(success).toHaveBeenCalledWith("Path copied"));
    expect(inspection.experimental_clipboardWrites).toEqual([{ text: "/skills/tidy-imports/SKILL.md" }]);
    success.mockRestore();
  });

  it("says to select the path when bb could not copy it", async () => {
    const error = vi.spyOn(toast, "error").mockImplementation(() => 0);
    renderSlot<{ threadId: string; params: JsonValue }, RpcContract>(
      { component: SkillsPanel },
      { threadId: "thr_example", params: null },
      { rpc, experimental_copyToClipboard: async () => false },
    );
    fireEvent.click(await screen.findByText("tidy-imports"));
    fireEvent.click(await screen.findByRole("button", { name: "Copy path" }));
    await waitFor(() => expect(error).toHaveBeenCalledWith("Could not copy. Select the path and copy it instead."));
    error.mockRestore();
  });

  it("adds the command to the thread's draft without sending, then goes to the thread", async () => {
    const { inspection } = renderPanel({ composer: { text: "look at auth.ts" } });
    fireEvent.click(await screen.findByText("tidy-imports"));
    fireEvent.click(await screen.findByRole("button", { name: "Add to chat" }));

    expect(inspection.composer.text).toBe("/tidy-imports look at auth.ts");
    // The pill bb's own / menu inserts for a skill from the workspace.
    expect(inspection.composer.draft.mentions).toEqual([
      {
        kind: "command",
        trigger: "/",
        name: "tidy-imports",
        source: "skill",
        origin: "project",
        argumentHint: null,
        label: "tidy-imports",
        from: 0,
        to: 13,
      },
    ]);
    expect(inspection.composer.focusCount).toBe(1);
    expect(inspection.composer.submits).toEqual([]);
    expect(inspection.navigateCalls).toEqual([{ method: "toThread", threadId: "thr_example" }]);
    expect(inspection.sdkCalls).toEqual([]);
    // Back on the list, not on the detail of a skill already added.
    expect(await screen.findByLabelText("Search skills")).toBeTruthy();
  });

  it("keeps the draft's mention pills on the text they sat on", async () => {
    const mention: ComposerMention = {
      kind: "path",
      path: "src/auth.ts",
      source: "workspace",
      entryKind: "file",
      label: "auth.ts",
      from: 8,
      to: 16,
    };
    const { inspection } = renderPanel({ composer: { text: "look at @auth.ts", mentions: [mention] } });
    fireEvent.click(await screen.findByText("tidy-imports"));
    fireEvent.click(await screen.findByRole("button", { name: "Add to chat" }));

    const { text, mentions } = inspection.composer.draft;
    expect(text).toBe("/tidy-imports look at @auth.ts");
    expect(mentions).toEqual([
      expect.objectContaining({ kind: "command", name: "tidy-imports", from: 0, to: 13 }),
      { ...mention, from: 22, to: 30 },
    ]);
    expect(text.slice(22, 30)).toBe("@auth.ts");
  });

  it("has no arguments field and no Invoke", async () => {
    renderPanel();
    fireEvent.click(await screen.findByText("deploy"));
    await screen.findByRole("button", { name: "Add to chat" });
    expect(screen.queryByRole("textbox", { name: /Arguments/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Invoke/ })).toBeNull();
  });

  it("adds a reported entry too, without reading anything, with a trailing space into an empty draft", async () => {
    const { inspection } = renderPanel();
    fireEvent.click(await screen.findByText("explain"));
    expect(screen.getByText("[file]")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Add to chat" }));
    expect(inspection.composer.text).toBe("/explain ");
    expect(inspection.composer.draft.mentions).toEqual([
      {
        kind: "command",
        trigger: "/",
        name: "explain",
        source: "skill",
        origin: "builtin",
        argumentHint: "[file]",
        label: "explain",
        from: 0,
        to: 8,
      },
    ]);
    expect(inspection.rpcCalls.map((call) => call.method)).toEqual(["list"]);
  });

  it("adds a reported command as a command pill", async () => {
    const { inspection } = renderPanel();
    fireEvent.click(await screen.findByText("clear"));
    fireEvent.click(screen.getByRole("button", { name: "Add to chat" }));
    expect(inspection.composer.draft.mentions).toEqual([
      expect.objectContaining({ kind: "command", name: "clear", source: "command", argumentHint: null }),
    ]);
  });

  it("replaces a command pill already at the start of the draft", async () => {
    const leading: ComposerMention = {
      kind: "command",
      trigger: "/",
      name: "explain",
      source: "skill",
      origin: "builtin",
      argumentHint: null,
      label: "explain",
      from: 0,
      to: 8,
    };
    const { inspection } = renderPanel({ composer: { text: "/explain the parser", mentions: [leading] } });
    fireEvent.click(await screen.findByText("deploy"));
    fireEvent.click(await screen.findByRole("button", { name: "Add to chat" }));
    expect(inspection.composer.draft.text).toBe("/deploy the parser");
    expect(inspection.composer.draft.mentions).toEqual([
      expect.objectContaining({ kind: "command", name: "deploy", from: 0, to: 7 }),
    ]);
  });

  it("offers no Add to chat when the composer it would write to is another thread's", async () => {
    renderPanel({ composer: { scope: threadScope("thr_other") } });
    fireEvent.click(await screen.findByText("deploy"));
    await screen.findByText("Description for deploy");
    expect(screen.queryByRole("button", { name: "Add to chat" })).toBeNull();
  });

  it("offers no Add to chat for a model-invoked-only skill", async () => {
    renderPanel();
    fireEvent.click(await screen.findByText("helper-only"));
    expect(await screen.findByText(/model-invoked only/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add to chat" })).toBeNull();
  });
});

/**
 * Stands in for bb's popup host: patches the composer handle every component in
 * this slot shares, so a test sees what the button and the popup ask of it.
 * The harness itself draws no popup.
 */
function popupHost(handle: ReturnType<typeof useComposer>) {
  const host = { open: false, opened: [] as string[], closes: 0 };
  handle.experimental_openPopup = (id: string) => {
    host.opened.push(id);
    host.open = true;
    return true;
  };
  handle.experimental_closePopup = () => {
    host.closes += 1;
    const wasOpen = host.open;
    host.open = false;
    return wasOpen;
  };
  return host;
}

function renderComposer(component: ComponentType, options: { experimental_panel?: Partial<ExperimentalPanelController> } = {}) {
  let host: ReturnType<typeof popupHost> | undefined;
  function WithHost() {
    const composer = useComposer();
    host ??= popupHost(composer);
    const Component = component;
    return <Component />;
  }
  const rendered = renderSlot<object, RpcContract>({ component: WithHost }, {}, {
    rpc,
    composer: { scope: threadScope("thr_example") },
    ...options,
  });
  return { ...rendered, host: () => host! };
}

describe("the composer button", () => {
  it("counts everything the browser lists, once the list answers", async () => {
    renderComposer(SkillsComposerButton);
    expect(await screen.findByRole("button", { name: "Skills: 6" })).toBeTruthy();
  });

  it("draws nothing in a queued message's editor", () => {
    const { container } = renderSlot<object, RpcContract>({ component: SkillsComposerButton }, {}, {
      rpc,
      composer: { scope: queuedScope() },
    });
    expect(container.textContent).toBe("");
  });

  // It sits in the composer's form, where a button with no type sends the message.
  it("is not a submit button", async () => {
    renderComposer(SkillsComposerButton);
    expect((await screen.findByRole("button", { name: "Skills: 6" })).getAttribute("type")).toBe("button");
  });

  it("opens bb's composer popup, and closes it again", async () => {
    const { host } = renderComposer(SkillsComposerButton);
    const button = await screen.findByRole("button", { name: "Skills: 6" });
    fireEvent.click(button);
    expect(host().opened).toEqual(["skills"]);
    expect(host().open).toBe(true);
    fireEvent.click(button);
    expect(host().open).toBe(false);
    expect(host().opened).toEqual(["skills"]);
  });
});

describe("the composer popup", () => {
  it("opens on the list the button already has, and its own scan updates the button's count", async () => {
    let answer = LIST;
    const { inspection } = renderSlot<object, RpcContract>(
      {
        component: function ButtonThenPopup() {
          const [open, setOpen] = useState(false);
          return (
            <>
              <SkillsComposerButton />
              <button type="button" onClick={() => setOpen(true)}>
                open the popup
              </button>
              {open ? <SkillsPopup /> : null}
            </>
          );
        },
      },
      {},
      { rpc: { ...rpc, list: () => answer }, composer: { scope: threadScope("thr_example") } },
    );
    await screen.findByRole("button", { name: "Skills: 6" });
    answer = { ...LIST, skills: LIST.skills.slice(1) };
    fireEvent.click(screen.getByRole("button", { name: "open the popup" }));
    // No "Loading skills…" while the popup's own scan runs.
    expect(screen.queryByText("Loading skills…")).toBeNull();
    expect(screen.getByText("bb-helper")).toBeTruthy();
    expect(await screen.findByRole("button", { name: "Skills: 5" })).toBeTruthy();
    expect(screen.queryByText("bb-helper")).toBeNull();
    expect(inspection.rpcCalls.map((call) => call.method)).toEqual(["list", "list"]);
  });

  it("keeps the newer list when an older scan fails after it", async () => {
    const scans: Array<{ resolve: (list: SkillList) => void; reject: (error: Error) => void }> = [];
    renderSlot<object, RpcContract>(
      {
        component: function ButtonThenPopup() {
          const [open, setOpen] = useState(false);
          return (
            <>
              <SkillsComposerButton />
              <button type="button" onClick={() => setOpen(true)}>
                open the popup
              </button>
              {open ? <SkillsPopup /> : null}
            </>
          );
        },
      },
      {},
      {
        rpc: { ...rpc, list: () => new Promise<SkillList>((resolve, reject) => scans.push({ resolve, reject })) },
        composer: { scope: threadScope("thr_example") },
      },
    );
    await waitFor(() => expect(scans).toHaveLength(1));
    fireEvent.click(screen.getByRole("button", { name: "open the popup" }));
    await waitFor(() => expect(scans).toHaveLength(2));
    scans[1]!.resolve(LIST);
    await screen.findByRole("button", { name: "Skills: 6" });
    await act(async () => {
      scans[0]!.reject(new Error("The older scan failed."));
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(screen.getByRole("button", { name: "Skills: 6" })).toBeTruthy();
    expect(screen.getByText("deploy")).toBeTruthy();
    expect(screen.queryByText("The older scan failed.")).toBeNull();
  });

  it("adds the skill's pill to this composer and closes, leaving the path to the panel", async () => {
    const { inspection, host } = renderComposer(SkillsPopup);
    host().open = true;
    fireEvent.click(await screen.findByText("deploy"));
    await screen.findByText("Description for deploy");
    expect(screen.queryByRole("button", { name: "Copy path" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Add to chat" }));

    expect(inspection.composer.draft.text).toBe("/deploy ");
    expect(inspection.composer.draft.mentions).toEqual([
      {
        kind: "command",
        trigger: "/",
        name: "deploy",
        source: "skill",
        origin: "user",
        argumentHint: null,
        label: "deploy",
        from: 0,
        to: 7,
      },
    ]);
    expect(host().open).toBe(false);
    expect(inspection.composer.focusCount).toBeGreaterThanOrEqual(1);
    expect(inspection.navigateCalls).toEqual([]);
    expect(inspection.sdkCalls).toEqual([]);
    expect(inspection.composer.submits).toEqual([]);
  });

  // bb draws the popup inside the composer's form.
  it("has no submit button anywhere", async () => {
    renderComposer(SkillsPopup);
    fireEvent.click(await screen.findByText("deploy"));
    await screen.findByRole("button", { name: "Add to chat" });
    for (const button of screen.getAllByRole("button")) expect(button.getAttribute("type")).toBe("button");
  });

  // bb closes the popup on Escape from the composer's form, so the focus has to
  // stay inside it when a screen change removes the button that had it.
  it("keeps the focus inside as it changes screens, where Escape reaches the composer", async () => {
    let escapes = 0;
    renderSlot<object, RpcContract>(
      {
        component: function InComposerForm() {
          return (
            <form onKeyDown={(event) => event.key === "Escape" && (escapes += 1)}>
              <SkillsPopup />
            </form>
          );
        },
      },
      {},
      { rpc, composer: { scope: threadScope("thr_example") } },
    );
    const popup = await screen.findByTestId("skills-popup");
    const row = (await screen.findByText("deploy")).closest("button")!;
    row.focus();
    fireEvent.click(row);
    await screen.findByText("Description for deploy");
    expect(popup.contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(escapes).toBe(1);

    const back = screen.getByRole("button", { name: "← All skills" });
    back.focus();
    fireEvent.click(back);
    await screen.findByLabelText("Search skills");
    expect(popup.contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(escapes).toBe(2);
  });

  // Escape reaches the composer's form only from something focused inside it.
  it("can take the focus a press on its text would drop on the page", async () => {
    renderComposer(SkillsPopup);
    await screen.findByText("deploy");
    expect(screen.getByTestId("skills-popup").getAttribute("tabindex")).toBe("-1");
  });

  it("says so when bb will not open it", () => {
    const spy = vi.spyOn(toast, "error").mockImplementation(() => 0);
    const refused: string[] = [];
    toggleSkillsPopup({
      experimental_closePopup: () => false,
      experimental_openPopup: (id) => {
        refused.push(id);
        return false;
      },
    });
    expect(refused).toEqual(["skills"]);
    expect(spy).toHaveBeenCalledWith("The Skills list opens only in a thread's message box or a new thread's.");
    spy.mockRestore();
  });

  // A press the form sees moves the focus to the editor, which closes the popup.
  it("keeps a press on its text from reaching the composer's form", async () => {
    let reached = 0;
    renderSlot<object, RpcContract>(
      {
        component: function InForm() {
          return (
            <div onMouseDown={() => (reached += 1)}>
              <SkillsPopup />
            </div>
          );
        },
      },
      {},
      { rpc, composer: { scope: threadScope("thr_example") } },
    );
    fireEvent.mouseDown(await screen.findByText("Project"));
    fireEvent.mouseDown(screen.getByText("Skills"));
    expect(reached).toBe(0);
  });

  it("opens the panel, closing itself", async () => {
    const { inspection, host } = renderComposer(SkillsPopup, { experimental_panel: { openTab: () => true } });
    host().open = true;
    await screen.findByText("deploy");
    fireEvent.click(screen.getByRole("button", { name: "Open in panel" }));
    expect(inspection.experimental_panelCalls).toEqual([{ method: "openTab", options: { tab: { id: "skills", context: { kind: "thread" }, availability: "action" } } }]);
    expect(host().open).toBe(false);
  });

  it("says so when the surface has no side panel to open", async () => {
    const error = vi.spyOn(toast, "error").mockImplementation(() => 0);
    renderComposer(SkillsPopup, { experimental_panel: { openTab: () => false } });
    await screen.findByText("deploy");
    fireEvent.click(screen.getByRole("button", { name: "Open in panel" }));
    expect(error).toHaveBeenCalledWith("This view has no side panel. Open the thread itself to see the Skills panel.");
    error.mockRestore();
  });

  it("opens the panel on the skill it is showing", async () => {
    const { inspection } = renderComposer(SkillsPopup, { experimental_panel: { openTab: () => true } });
    fireEvent.click(await screen.findByText("deploy"));
    await screen.findByText("Description for deploy");
    fireEvent.click(screen.getByRole("button", { name: "Open in panel" }));
    expect(inspection.experimental_panelCalls).toEqual([
      {
        method: "openTab",
        options: {
          tab: { id: "skills", context: { kind: "thread" }, availability: "action" },
          title: "Skills: deploy",
          params: { skill: { kind: "discovered", id: "personal:/skills:deploy" } },
        },
      },
    ]);
  });

  it("opens the panel on a reported entry it is showing", async () => {
    const { inspection } = renderComposer(SkillsPopup, { experimental_panel: { openTab: () => true } });
    fireEvent.click(await screen.findByText("explain"));
    fireEvent.click(await screen.findByRole("button", { name: "Open in panel" }));
    expect(inspection.experimental_panelCalls).toEqual([
      {
        method: "openTab",
        options: { tab: { id: "skills", context: { kind: "thread" }, availability: "action" }, title: "Skills: explain", params: { skill: { kind: "reported", name: "explain" } } },
      },
    ]);
  });

  it("opens the panel on the list again once it is back on its list", async () => {
    const { inspection } = renderComposer(SkillsPopup, { experimental_panel: { openTab: () => true } });
    fireEvent.click(await screen.findByText("deploy"));
    fireEvent.click(await screen.findByRole("button", { name: "← All skills" }));
    await screen.findByLabelText("Search skills");
    fireEvent.click(screen.getByRole("button", { name: "Open in panel" }));
    expect(inspection.experimental_panelCalls).toEqual([{ method: "openTab", options: { tab: { id: "skills", context: { kind: "thread" }, availability: "action" } } }]);
  });

  it("draws nothing in a queued message's editor", () => {
    const { container } = renderSlot<object, RpcContract>({ component: SkillsPopup }, {}, {
      rpc,
      composer: { scope: queuedScope() },
    });
    expect(container.textContent).toBe("");
  });
});

describe("the panel opened on a skill", () => {
  it("shows that skill's detail straight away", async () => {
    const { inspection } = renderPanel({ params: { skill: { kind: "discovered", id: "personal:/skills:deploy" } } });
    expect(await screen.findByText("/skills/deploy/SKILL.md")).toBeTruthy();
    expect(inspection.rpcCalls.map((call) => call.method)).toContain("read");
    fireEvent.click(screen.getByRole("button", { name: "← All skills" }));
    expect(await screen.findByLabelText("Search skills")).toBeTruthy();
  });

  it("shows a reported entry's detail straight away", async () => {
    renderPanel({ params: { skill: { kind: "reported", name: "explain" } } });
    expect(await screen.findByText("Explains code")).toBeTruthy();
    expect(screen.getByText("[file]")).toBeTruthy();
  });

  it("opens on the list for params it does not recognise", async () => {
    renderPanel({ params: { skill: { kind: "other", path: "/etc/passwd" } } });
    expect(await screen.findByLabelText("Search skills")).toBeTruthy();
  });
});

describe("the new-thread composer", () => {
  const SELECTION = {
    projectId: "proj_a",
    providerId: "claude-code",
    environment: {
      type: "host",
      hostId: "host_mini",
      workspace: { type: "managed-worktree", baseBranch: { kind: "default" } },
    },
  } as const;
  const LIST_B: SkillList = {
    ...LIST,
    cwd: "/work/b",
    skills: [entry("b-only", "project", "Project")],
    reported: { error: null, skills: [], commands: [] },
  };
  const newThread = (projectId: string) => ({
    newThread: { projectId, providerId: "claude-code", hostId: "host_mini", environmentId: null },
  });

  function ButtonThenPopup() {
    const [open, setOpen] = useState(false);
    return (
      <>
        <SkillsComposerButton />
        <button type="button" onClick={() => setOpen(true)}>
          open the popup
        </button>
        {open ? <SkillsPopup /> : null}
      </>
    );
  }

  function renderNewThread(
    options: {
      list?: (input: unknown) => SkillList | Promise<SkillList>;
      projectId?: string | null;
      selection?: Record<string, unknown>;
      component?: ComponentType;
    } = {},
  ) {
    let host: ReturnType<typeof popupHost> | undefined;
    const Component = options.component ?? ButtonThenPopup;
    function WithHost() {
      const composer = useComposer();
      host ??= popupHost(composer);
      return <Component />;
    }
    const rendered = renderSlot<object, RpcContract>({ component: WithHost }, {}, {
      rpc: { ...rpc, list: (options.list ?? rpc.list) as typeof rpc.list },
      composer: {
        scope: { kind: "new-thread", projectId: options.projectId === undefined ? "proj_a" : options.projectId },
        selection: (options.selection ?? SELECTION) as never,
      },
    });
    return { ...rendered, host: () => host! };
  }

  it("lists the selected project's skills for the selected provider and machine", async () => {
    const { inspection } = renderNewThread();
    expect(await screen.findByRole("button", { name: "Skills: 6" })).toBeTruthy();
    expect(inspection.rpcCalls).toEqual([{ method: "list", input: newThread("proj_a") }]);
  });

  it("asks for nothing while bb has not resolved the project", async () => {
    const { inspection } = renderNewThread({ projectId: null });
    fireEvent.click(screen.getByRole("button", { name: "open the popup" }));
    expect(screen.getByRole("button", { name: "Skills" })).toBeTruthy();
    expect(screen.getByText("Loading skills…")).toBeTruthy();
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(inspection.rpcCalls).toEqual([]);
  });

  it("opens bb's composer popup", async () => {
    const { host } = renderNewThread({ component: SkillsComposerButton });
    fireEvent.click(await screen.findByRole("button", { name: "Skills: 6" }));
    expect(host().opened).toEqual(["skills"]);
  });

  it("reads a skill, and adds its pill to the new thread's draft without sending", async () => {
    const { inspection, host } = renderNewThread({ component: SkillsPopup });
    host().open = true;
    fireEvent.click(await screen.findByText("tidy-imports"));
    await screen.findByText("Do the thing.", { exact: false });
    expect(inspection.rpcCalls.at(-1)).toEqual({
      method: "read",
      input: { ...newThread("proj_a"), skillId: "project:/skills:tidy-imports" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add to chat" }));

    expect(inspection.composer.draft.text).toBe("/tidy-imports ");
    expect(inspection.composer.draft.mentions).toEqual([
      expect.objectContaining({ kind: "command", name: "tidy-imports", source: "skill", origin: "project", from: 0, to: 13 }),
    ]);
    expect(host().open).toBe(false);
    expect(inspection.composer.submits).toEqual([]);
    expect(inspection.navigateCalls).toEqual([]);
  });

  it("adds a reported entry with its argument hint", async () => {
    const { inspection } = renderNewThread({ component: SkillsPopup });
    fireEvent.click(await screen.findByText("explain"));
    expect(screen.getByText("[file]")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Add to chat" }));
    expect(inspection.composer.draft.mentions).toEqual([
      expect.objectContaining({ kind: "command", name: "explain", argumentHint: "[file]" }),
    ]);
  });

  // There is no thread yet, so no side panel to open.
  it("offers no Open in panel", async () => {
    renderNewThread({ component: SkillsPopup });
    await screen.findByText("deploy");
    expect(screen.queryByRole("button", { name: "Open in panel" })).toBeNull();
  });

  it("names the environment it would reuse rather than a machine", async () => {
    const { inspection } = renderNewThread({
      selection: { projectId: "proj_a", providerId: "codex", environment: { type: "reuse", environmentId: "env_a" } },
    });
    await screen.findByRole("button", { name: "Skills: 6" });
    expect(inspection.rpcCalls).toEqual([
      { method: "list", input: { newThread: { projectId: "proj_a", providerId: "codex", hostId: null, environmentId: "env_a" } } },
    ]);
  });

  it("shows why there is nothing to list, as the server says it", async () => {
    renderNewThread({
      component: SkillsPopup,
      list: () => {
        throw new Error("A thread outside a project has no checkout to scan. Choose a project to see its skills.");
      },
    });
    expect(await screen.findByText(/Choose a project to see its skills/)).toBeTruthy();
  });

  it("follows a project switch, never showing the old project's skills, however late its scan answers", async () => {
    const scans = new Map<string, Array<(list: SkillList) => void>>();
    const { behavior, inspection } = renderNewThread({
      list: (input) => {
        const projectId = (input as ReturnType<typeof newThread>).newThread.projectId;
        return new Promise<SkillList>((resolve) => scans.set(projectId, [...(scans.get(projectId) ?? []), resolve]));
      },
    });
    fireEvent.click(screen.getByRole("button", { name: "open the popup" }));
    await waitFor(() => expect(scans.get("proj_a")).toHaveLength(2));
    expect(screen.getByText("Loading skills…")).toBeTruthy();

    // The user picks another project while the first one's scans are still out.
    await behavior.setComposerScope({ kind: "new-thread", projectId: "proj_b" });
    await waitFor(() => expect(scans.get("proj_b")).toHaveLength(2));
    expect(screen.getByRole("button", { name: "Skills" })).toBeTruthy();
    expect(screen.getByText("Loading skills…")).toBeTruthy();

    for (const resolve of scans.get("proj_b")!) resolve(LIST_B);
    expect(await screen.findByText("b-only")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Skills: 1" })).toBeTruthy();

    // The old project's scans answer last, and change nothing.
    await act(async () => {
      for (const resolve of scans.get("proj_a")!) resolve(LIST);
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(screen.getByText("b-only")).toBeTruthy();
    expect(screen.queryByText("deploy")).toBeNull();
    expect(screen.getByRole("button", { name: "Skills: 1" })).toBeTruthy();
    expect(inspection.rpcCalls.map((call) => call.input)).toEqual([
      newThread("proj_a"),
      newThread("proj_a"),
      newThread("proj_b"),
      newThread("proj_b"),
    ]);
  });

  it("drops the old project's list, and the skill open in it, the moment the project changes", async () => {
    let answer: SkillList = LIST;
    const pending: Array<() => void> = [];
    const { behavior, inspection } = renderNewThread({
      list: () => {
        const list = answer;
        return list === LIST ? list : new Promise<SkillList>((resolve) => pending.push(() => resolve(list)));
      },
    });
    fireEvent.click(screen.getByRole("button", { name: "open the popup" }));
    fireEvent.click(await screen.findByText("deploy"));
    await screen.findByText("Description for deploy");
    expect(screen.getByRole("button", { name: "Skills: 6" })).toBeTruthy();

    answer = LIST_B;
    await behavior.setComposerScope({ kind: "new-thread", projectId: "proj_b" });
    // Not the old count, not the old skill: B's list is loading.
    expect(screen.getByRole("button", { name: "Skills" })).toBeTruthy();
    expect(screen.queryByText("Description for deploy")).toBeNull();
    expect(screen.getByText("Loading skills…")).toBeTruthy();

    await act(async () => {
      for (const resolve of pending) resolve();
    });
    expect(await screen.findByText("b-only")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Skills: 1" })).toBeTruthy();
    // The skill open in A's list was never asked of B.
    expect(inspection.rpcCalls.filter((call) => call.method === "read").map((call) => call.input)).toEqual([
      { ...newThread("proj_a"), skillId: "personal:/skills:deploy" },
    ]);
  });
});

// bb 0.51 lists a skill several agents read as Shared, with its readers
// (get-bb/bb#7851); the browser labels those rows the same way.
describe("shared skills", () => {
  const shared = entry("superpowers:brainstorming", "plugin", "superpowers", { readers: ["claude-code", "acp-grok"] });
  const sharedList: SkillList = { ...LIST, skills: [...LIST.skills, shared] };
  const roster = {
    status: "ready" as const,
    providers: [
      { id: "claude-code", displayName: "Claude Code" },
      { id: "acp-grok", displayName: "Grok Build" },
    ] as unknown as PluginProvidersState["providers"],
  };

  function renderShared() {
    return renderSlot<{ threadId: string; params: JsonValue }, RpcContract>(
      { component: SkillsPanel },
      { threadId: "thr_example", params: null },
      {
        rpc: {
          list: () => sharedList,
          read: ({ skillId }: { skillId: string }) =>
            skillId === shared.id
              ? { name: shared.name, description: shared.description, path: shared.path, body: "Brainstorm." }
              : documentFor(skillId),
        },
        providers: roster,
      },
    );
  }

  it("labels a skill several agents read as Shared, naming its readers as bb does", async () => {
    renderShared();
    const row = (await screen.findByText("superpowers:brainstorming")).closest("button")!;
    const badge = within(row).getByText("Shared");
    expect(badge.getAttribute("title")).toBe("Read by Claude Code, Grok Build");
    // A skill one agent reads has no label.
    const single = screen.getByText("deploy").closest("button")!;
    expect(within(single).queryByText("Shared")).toBeNull();
  });

  it("names the readers in the skill's detail", async () => {
    renderShared();
    fireEvent.click(await screen.findByText("superpowers:brainstorming"));
    expect(await screen.findByText("Read by Claude Code, Grok Build")).toBeTruthy();
  });

  it("names readers bb does not list by our name for them, or their id", () => {
    expect(readerNames(["codex", "acp-new", "claude-code"], new Map())).toBe("acp-new, Claude Code, Codex");
    expect(readerNames(["acp-grok"], new Map([["acp-grok", "Grok Build"]]))).toBe("Grok Build");
  });
});
