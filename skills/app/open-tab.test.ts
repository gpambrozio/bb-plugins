import type { ExperimentalPanelController, PluginCommandContext } from "@get-bb/plugin-sdk/app";
import { describe, expect, it, vi } from "vitest";

import { openSkillsTab, openSkillsTabFrom, SKILLS_TAB, usePanelController } from "./open-tab";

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

  // The SDK's shim throws for a member the app runtime lacks.
  it("is null on bb 0.45–0.47", () => {
    const missing = () => {
      throw new Error("@get-bb/plugin-sdk/app: experimental_useAppPanel needs the bb app's plugin runtime.");
    };
    expect(usePanelController(missing)).toBeNull();
  });
});
