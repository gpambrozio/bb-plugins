/**
 * The Review tab as bb addresses it: an action tab in each thread's side panel. The header button,
 * the palette commands and the Reviews page open it through bb's panel controller with this
 * reference, and `params: { target }` to start on a view.
 */
import type {
  ExperimentalPanelController,
  ExperimentalTabPresentation,
  ExperimentalTabReference,
  ExperimentalThreadTabProps,
} from "@get-bb/plugin-sdk/app";

import type { TargetRequest } from "../shared/types";
import { openLabel, useReviewCounts } from "./reviews";

export const REVIEW_TAB = { id: "review", context: { kind: "thread" }, availability: "action" } as const satisfies ExperimentalTabReference;

/**
 * The open tab's status in bb's tab strip: the open comment threads of the thread's workspace, in the
 * context card's words, and none while there are none. From bb 0.52.1, which runs this hook for every
 * open Review tab, also while another tab shows or the panel is closed, so it reads the counts only;
 * an older bb ignores it and shows the plain title.
 */
export function useReviewTabPresentation({ environment }: Pick<ExperimentalThreadTabProps, "environment">): ExperimentalTabPresentation {
  const { data } = useReviewCounts(environment?.id ?? "none");
  return { status: environment === null || data === undefined || data.open === 0 ? null : openLabel(data.open) };
}

/** Opens (or focuses) the Review tab of the panel's thread, on `target` when given; false without a panel. */
export function openReviewTab(panel: ExperimentalPanelController | undefined, target?: TargetRequest): boolean {
  if (panel === undefined) return false;
  return panel.openTab({ tab: REVIEW_TAB, ...(target === undefined ? {} : { params: { target } }) });
}

/**
 * The panel controller a command or thread action's context carries. bb 0.51 renamed it from
 * `experimental_panel` to `panel` (get-bb/bb#7853) and still passes the old name too; bb 0.48–0.50
 * pass only the old one.
 */
export function contextPanel(context: { panel?: ExperimentalPanelController }): ExperimentalPanelController | undefined {
  // Read by key: bb's build warns at any `.`-access of the old name, a fallback like this one included.
  return context.panel ?? (context as Record<string, ExperimentalPanelController | undefined>)[LEGACY_PANEL];
}

const LEGACY_PANEL = "experimental_panel";
