import type { ExperimentalPanelController, PluginCommandContext } from "@get-bb/plugin-sdk/app";
import { describe, expect, it, vi } from "vitest";

import { openSkillsTab, openSkillsTabFrom, SKILLS_TAB, tabOpener, usePanelController } from "./open-tab";

/**
 * `experimental_useAppPanel()`'s answer on older bb: `{ openFixedTab }` in 0.45
 * and 0.46 (apps/app/src/lib/plugin-sdk-hooks.ts at desktop-v0.45.0), plus
 * `experimental_openTab` in 0.47 (packages/plugin-sdk/src/app-contract.ts at
 * desktop-v0.47.0). Neither has `openTab`.
 */
const OLD_CONTROLLERS = {
  "0.45–0.46": { openFixedTab: vi.fn(() => true) },
  "0.47": { openFixedTab: vi.fn(() => true), experimental_openTab: vi.fn(() => true) },
};

function panelAnswering(accepted: boolean) {
  return { openTab: vi.fn(() => accepted) } as unknown as ExperimentalPanelController & {
    openTab: ReturnType<typeof vi.fn>;
  };
}

describe("openSkillsTab", () => {
  it("opens through the panel controller when bb has one", () => {
    const panel = panelAnswering(true);
    const legacy = vi.fn(() => true);
    expect(openSkillsTab(panel, legacy, { title: "Skills: deploy", params: { skill: { kind: "reported", name: "deploy" } } })).toBe(
      true,
    );
    expect(panel.openTab).toHaveBeenCalledWith({
      tab: SKILLS_TAB,
      title: "Skills: deploy",
      params: { skill: { kind: "reported", name: "deploy" } },
    });
    expect(legacy).not.toHaveBeenCalled();
  });

  it("reports a panel that declined", () => {
    expect(openSkillsTab(panelAnswering(false), null)).toBe(false);
  });

  // bb 0.45–0.47 have no panel controller.
  it("opens the thread panel action by its id where bb has no controller", () => {
    const legacy = vi.fn(() => true);
    expect(openSkillsTab(null, legacy, { title: "Skills: deploy" })).toBe(true);
    expect(legacy).toHaveBeenCalledWith({ actionId: "skills", title: "Skills: deploy" });
  });

  it("reports a surface with neither", () => {
    expect(openSkillsTab(null, null)).toBe(false);
  });
});

describe("openSkillsTabFrom a palette command", () => {
  const asContext = (fields: object) => ({ threadId: "thr_example", projectId: null, ...fields }) as unknown as PluginCommandContext;

  it("uses the context's panel on bb 0.51", () => {
    const panel = panelAnswering(true);
    expect(openSkillsTabFrom(asContext({ panel, experimental_panel: panelAnswering(true), openPanel: vi.fn() }))).toBe(true);
    expect(panel.openTab).toHaveBeenCalledWith({ tab: SKILLS_TAB });
  });

  it("uses experimental_panel on bb 0.48–0.50", () => {
    const panel = panelAnswering(true);
    const openPanel = vi.fn(() => true);
    expect(openSkillsTabFrom(asContext({ experimental_panel: panel, openPanel }))).toBe(true);
    expect(panel.openTab).toHaveBeenCalledWith({ tab: SKILLS_TAB });
    expect(openPanel).not.toHaveBeenCalled();
  });

  it("uses openPanel on bb 0.45–0.47", () => {
    const openPanel = vi.fn(() => true);
    expect(openSkillsTabFrom(asContext({ openPanel }))).toBe(true);
    expect(openPanel).toHaveBeenCalledWith({ actionId: "skills" });
  });
});

describe("usePanelController", () => {
  it("is the surface's controller where bb has one", () => {
    const panel = panelAnswering(true);
    expect(usePanelController(() => panel)).toBe(panel);
  });

  // bb 0.45–0.47 have the hook, but its controller cannot open an action tab.
  it("is null for bb 0.45–0.47's controllers, which have no openTab", () => {
    expect(usePanelController(() => OLD_CONTROLLERS["0.45–0.46"])).toBeNull();
    expect(usePanelController(() => OLD_CONTROLLERS["0.47"])).toBeNull();
  });

  it("hands the old opener the title and params where the controller cannot open a tab", () => {
    for (const old of Object.values(OLD_CONTROLLERS)) {
      const legacy = vi.fn(() => true);
      const request = { title: "Skills: deploy", params: { skill: { kind: "discovered", id: "personal:/skills:deploy" } } };
      // What the composer popup does with the hook's answer and navigation's opener.
      expect(openSkillsTab(usePanelController(() => old), legacy, request)).toBe(true);
      expect(legacy).toHaveBeenCalledWith({ actionId: "skills", ...request });
      expect(old.openFixedTab).not.toHaveBeenCalled();
    }
  });
});

describe("tabOpener", () => {
  it("passes a controller that can open a tab, and nothing else", () => {
    const panel = panelAnswering(true);
    expect(tabOpener(panel)).toBe(panel);
    expect(tabOpener(OLD_CONTROLLERS["0.47"])).toBeNull();
    expect(tabOpener(undefined)).toBeNull();
    expect(tabOpener(null)).toBeNull();
  });

  it("falls back to openPanel when a command's context carries an old controller", () => {
    const openPanel = vi.fn(() => true);
    const context = { threadId: "thr_example", projectId: null, experimental_panel: OLD_CONTROLLERS["0.47"], openPanel };
    expect(openSkillsTabFrom(context as unknown as PluginCommandContext)).toBe(true);
    expect(openPanel).toHaveBeenCalledWith({ actionId: "skills" });
  });
});
