/**
 * Opening the Skills tab, on every bb the plugin supports.
 *
 * bb 0.48 opens a tab through the panel controller of the surface asking
 * (`experimental_useAppPanel()` in a component; a command's context carries it
 * as `experimental_panel`, renamed `panel` in bb 0.51). bb 0.45–0.47 have the
 * hook too, but their controller has no `openTab` (`{ openFixedTab }`, plus
 * `experimental_openTab` in 0.47), and open a thread panel action by its id
 * instead (`useBbNavigate().openThreadPanel`, a command's `openPanel`), names
 * gone from the SDK's types since then. Each caller hands over the controller
 * when it can open a tab, and the old opener otherwise.
 */
import {
  experimental_useAppPanel,
  type ExperimentalPanelController,
  type ExperimentalTabReference,
  type JsonValue,
  type PluginCommandContext,
} from "@get-bb/plugin-sdk/app";

/** The Skills tab's id; the composer popup and the command open it by this. */
export const PANEL_ACTION_ID = "skills";

export const SKILLS_TAB = {
  id: PANEL_ACTION_ID,
  context: { kind: "thread" },
  availability: "action",
} as const satisfies ExperimentalTabReference;

/** What the tab opens on: a title of its own, and the skill to show (`params`). */
export interface SkillsTabRequest {
  title?: string;
  params?: JsonValue;
}

/** bb 0.45–0.47's way to open a thread panel action, by its id. */
export type LegacyPanelOpener = (options: { actionId: string } & SkillsTabRequest) => boolean;

/** False when the surface has no side panel to open it in. */
export function openSkillsTab(
  panel: ExperimentalPanelController | null,
  legacy: LegacyPanelOpener | null,
  request: SkillsTabRequest = {},
): boolean {
  if (panel !== null) return panel.openTab({ tab: SKILLS_TAB, ...request });
  if (legacy !== null) return legacy({ actionId: PANEL_ACTION_ID, ...request });
  return false;
}

/** A command's context as each bb hands it over: `panel` from 0.51, `experimental_panel` in 0.48–0.50, `openPanel` before. */
type AnyCommandContext = Partial<Pick<PluginCommandContext, "panel">> & {
  experimental_panel?: ExperimentalPanelController;
  openPanel?: LegacyPanelOpener;
};

/**
 * A controller that can open a tab (bb 0.48 and newer), or null: bb 0.45–0.47's
 * controller has no `openTab`.
 */
export function tabOpener(candidate: unknown): ExperimentalPanelController | null {
  const panel = candidate as Partial<ExperimentalPanelController> | null | undefined;
  return typeof panel?.openTab === "function" ? (panel as ExperimentalPanelController) : null;
}

/** Opens the tab from a palette command, on the surface that ran it. */
export function openSkillsTabFrom(context: PluginCommandContext): boolean {
  const any = context as AnyCommandContext;
  return openSkillsTab(tabOpener(any.panel ?? any.experimental_panel), any.openPanel ?? null);
}

/** The surface's panel controller when it can open a tab, or null on bb 0.45–0.47. */
export function usePanelController(
  useAppPanel: () => unknown = experimental_useAppPanel,
): ExperimentalPanelController | null {
  return tabOpener(useAppPanel());
}
