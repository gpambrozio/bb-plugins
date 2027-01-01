// @vitest-environment jsdom
/**
 * What the app registers with bb, and that Talk is reachable from each place it is registered in (SE-1). The
 * window is the harness's, with a device that holds nothing real.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import type { PluginCommandContext, PluginThreadActionRegistration } from "@get-bb/plugin-sdk/app";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ENTRY_ICONS } from "./app/entry";
import { VoiceOverlay } from "./app/overlay";
import { VoicePage } from "./app/page";
import { BB_ICON_NAMES } from "./app/testing/bb-icon-names";
import { FakeDevice, settled } from "./app/testing/fake-device";
import type { rpcContract } from "./shared/contract";

vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { dismiss: vi.fn() }) }));

type RpcContract = typeof rpcContract;

const root = import.meta.dirname;

describe("what the app registers", () => {
  let device: FakeDevice;
  let slot: ReturnType<typeof renderSlot>;

  /** A window: the overlay bb mounts once, and beside it whatever a test draws. */
  function mount(beside: () => ReturnType<typeof createElement> | null = () => null): void {
    const Window = () => createElement("div", null, createElement(VoiceOverlay, { device: device.parts }), createElement(beside));
    slot = renderSlot<object, RpcContract>({ component: Window }, {}, {
      rpc: {
        // No Talk is answered here: a window that is starting is enough to tell Talk from End.
        "session.start": () => new Promise(() => undefined),
        "session.cancel": () => ({ ok: true }),
        "session.intent": () => ({ ok: true }),
        "session.alive": () => ({ live: true, muted: false, reason: null }),
        "session.screen": () => ({ ok: true }),
        "session.view": () => null,
        "log.sessions": () => [],
        "log.entries": () => [],
      },
    });
  }

  const asked = (method: string): unknown[] => slot.rpcCalls.filter((call) => call.method === method);

  beforeEach(() => {
    device = new FakeDevice();
  });

  afterEach(cleanup);

  it("Talk is registered in the sidebar page, the thread header and the palette", async () => {
    const app = await loadPluginApp(() => import("./app"));

    // The holder, once in every window, and the page.
    expect(app.appOverlays).toEqual([{ id: "voice", component: VoiceOverlay }]);
    expect(app.navPanels.map(({ id, title, icon, path, component }) => ({ id, title, icon, path, component }))).toEqual([
      { id: "voice", title: "Voice", icon: "Mic", path: "voice", component: VoicePage },
    ]);
    expect(app.threadActions.map(({ id, title, icon, placement }) => ({ id, title, icon, placement }))).toEqual([
      { id: "talk", title: "Talk", icon: "Mic", placement: "header" },
    ]);
    expect(app.commands.map(({ id, title }) => ({ id, title }))).toEqual([{ id: "talk", title: "Voice Pilot: talk or end" }]);
  });

  it("the page's Talk starts a session", async () => {
    mount(() => createElement(VoicePage, { subPath: "" }));
    fireEvent.click(screen.getByRole("button", { name: "Talk" }));
    await act(settled);
    expect(asked("session.start")).toHaveLength(1);
  });

  it('the header\'s button reads "Talk", then "End voice" while this window starts or holds a session, and does that', async () => {
    const app = await loadPluginApp(() => import("./app"));
    const [action] = app.threadActions as Array<PluginThreadActionRegistration<unknown>>;
    if (action?.useData === undefined) throw new Error("The header action reads no state.");
    const { useData } = action;
    // bb calls `useData` once for the app and `item` for the thread whose header is on screen.
    function Header() {
      const data = useData({ threadIds: [], experimental_threads: [] });
      const item = action?.item({ data } as Parameters<typeof action.item>[0]);
      if (item == null) return null;
      return createElement("button", { type: "button", "data-icon": item.icon, onClick: () => void item.run({ requestRename: () => undefined }) }, item.label);
    }
    mount(() => createElement(Header));

    const button = screen.getByRole("button");
    expect([button.textContent, button.getAttribute("data-icon")]).toEqual(["Talk", ENTRY_ICONS.talk]);

    // Inside the tap, before anything is awaited: the sound has started when the handler returns.
    fireEvent.click(button);
    expect(device.sounds.at(-1)?.primed).toBe(true);
    expect([button.textContent, button.getAttribute("data-icon")]).toEqual(["End voice", ENTRY_ICONS.end]);
    await act(settled);
    expect(asked("session.start")).toHaveLength(1);

    fireEvent.click(button);
    expect(device.open()).toBe(false);
    expect(button.textContent).toBe("Talk");
    await act(settled);
    expect(asked("session.cancel")).toHaveLength(1);
    expect(asked("session.start")).toHaveLength(1);
  });

  it("the palette's command talks, and ends when run again", async () => {
    const app = await loadPluginApp(() => import("./app"));
    const [command] = app.commands;
    if (command === undefined) throw new Error("No command was registered.");
    // The command reads nothing of where it was run from.
    const context = { threadId: null, projectId: null } as PluginCommandContext;
    mount();

    act(() => void command.run(context));
    expect(device.sounds.at(-1)?.primed).toBe(true);
    await act(settled);
    expect(asked("session.start")).toHaveLength(1);

    act(() => void command.run(context));
    expect(device.open()).toBe(false);
    await act(settled);
    expect(asked("session.cancel")).toHaveLength(1);
  });
});

describe("icon names", () => {
  const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { bb: { branding: { icon: string } } };
  const sources = [
    "app.tsx",
    ...readdirSync(join(root, "app"))
      .filter((name) => /\.tsx?$/.test(name) && !name.includes(".test."))
      .map((name) => join("app", name)),
  ];
  /** Literal names in `name="…"` props and `icon: "…"` fields; the entry points' own are in `ENTRY_ICONS`. */
  const literal = sources.flatMap((file) => [...readFileSync(join(root, file), "utf8").matchAll(/\b(?:name|icon)(?:=|:\s*)"([A-Za-z0-9/-]+)"/g)].map((match) => match[1] ?? ""));
  const used = [...new Set([manifest.bb.branding.icon, ...Object.values(ENTRY_ICONS), ...literal])];

  it("finds the names it checks", () => {
    expect(used).toEqual(expect.arrayContaining(["Mic", "Square"]));
    // The page's icon is written out in app.tsx, where the scan must find it.
    expect(literal).toContain("Mic");
  });

  it.each(used)("every icon name used exists in bb's set: %s", (name) => {
    expect(BB_ICON_NAMES).toContain(name);
  });

  it("refuses a name bb does not know", () => {
    expect(BB_ICON_NAMES).not.toContain("MicOff");
  });
});
