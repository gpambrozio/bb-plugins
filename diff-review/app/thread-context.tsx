/**
 * The Review item in a thread's context, the counterpart of the Info tab's row (`app/thread-info.tsx`):
 *
 * - **Card** (the thread context card at a wide pane's upper right): a Review row whenever the
 *   workspace has comment threads, with the open ones counted at its end; it opens the Review tab.
 * - **Banner** (the context row above the composer, in panes with no card: a narrow pane, a phone, a
 *   thread inside a panel): a segment only while some comment threads are open. That row is shared and
 *   sits right above where the user types, so it carries only what asks for action, not a review
 *   whose comments are all closed.
 *
 * bb 0.51 places both from one `experimental_threadContextItem`. bb 0.50 has only the card's slot, and
 * draws the card for early adopters, so the row registers there alone; bb 0.48–0.49 have neither, and
 * keep the Info row only. The slots are experimental, so each is looked up before it is called: a bb
 * without one loses the item, never the plugin's whole app.
 */
import * as pluginApp from "@get-bb/plugin-sdk/app";
import {
  experimental_THREAD_INFO_ROW_GROUPS,
  experimental_useAppPanel,
  type ExperimentalThreadContextCardProps,
  type ExperimentalThreadContextSegmentInput,
  type ExperimentalThreadContextSegmentProps,
  type PluginAppSlots,
} from "@get-bb/plugin-sdk/app";

import { Icon } from "@/components/ui/icon";

import { openLabel, useReviewCounts } from "./reviews";
import { openReviewTab } from "./tab";
import { countsSentence } from "./thread-info";

/**
 * bb's card row. Read off the module, not imported by name: bb 0.48.0 has no such export, and a named
 * import of it fails the whole plugin's build there. It is undefined only where the card's slots are
 * missing too, so nothing draws it.
 */
const ThreadContextCardRow = pluginApp.experimental_ThreadContextCardRow;

const OPEN_HINT = "Open the Review tab";

/** The thread context card's row: "Review", with the open comment threads counted at its end. */
export function ReviewContextCardRow({ environment }: ExperimentalThreadContextCardProps) {
  const panel = experimental_useAppPanel();
  const { data } = useReviewCounts(environment?.id ?? "none");
  if (environment === null || data === undefined || data.total === 0) return null;
  return (
    <ThreadContextCardRow
      icon="FileDiff"
      label="Review"
      trailing={data.open === 0 ? "all closed" : openLabel(data.open)}
      title={`${countsSentence(data)}. ${OPEN_HINT}.`}
      onClick={() => {
        openReviewTab(panel);
      }}
    />
  );
}

/** Whether the context row shows the segment: only while the workspace has open comment threads. */
export function useReviewSegmentVisible({ environment }: ExperimentalThreadContextSegmentInput): boolean {
  const { data } = useReviewCounts(environment?.id ?? "none");
  return environment !== null && data !== undefined && data.open > 0;
}

/**
 * The context row's segment: the Review mark and the open count, a button that opens the Review tab;
 * "review comments" spelled out while it is the row's only segment, as bb's own segments do.
 */
export function ReviewContextSegment({ environment, segments }: ExperimentalThreadContextSegmentProps) {
  const panel = experimental_useAppPanel();
  const { data } = useReviewCounts(environment?.id ?? "none");
  if (environment === null || data === undefined || data.open === 0) return null;
  const label = segments.length === 1 ? `${data.open} open review comment${data.open === 1 ? "" : "s"}` : `Review: ${data.open} open`;
  return (
    <button
      type="button"
      className="flex min-w-0 items-center gap-1.5 rounded-sm text-xs text-muted-foreground hover:text-foreground outline-none focus-visible:ring-1 focus-visible:ring-ring"
      title={`${countsSentence(data)}. ${OPEN_HINT}.`}
      aria-label={`${countsSentence(data)}. ${OPEN_HINT}`}
      onClick={() => {
        openReviewTab(panel);
      }}
    >
      <Icon name="FileDiff" className="size-3.5 shrink-0" aria-hidden />
      <span className="truncate">{label}</span>
    </button>
  );
}

/** Which slot took the Review item: bb 0.51's context item, bb 0.50's card row, or none. */
export type ReviewContextPlacement = "context-item" | "card-row" | "none";

/** Registers the Review item through the newest slot this bb has (see the file's comment). */
export function registerReviewContext(slots: PluginAppSlots): ReviewContextPlacement {
  const partial = slots as Partial<Pick<PluginAppSlots, "experimental_threadContextItem" | "experimental_threadContextCardRow">>;
  const group = experimental_THREAD_INFO_ROW_GROUPS.git;
  if (typeof partial.experimental_threadContextItem === "function") {
    partial.experimental_threadContextItem({
      id: "review",
      title: "Review",
      group,
      banner: { summary: ReviewContextSegment, useVisible: useReviewSegmentVisible },
      card: { row: ReviewContextCardRow },
    });
    return "context-item";
  }
  if (typeof partial.experimental_threadContextCardRow === "function") {
    partial.experimental_threadContextCardRow({ id: "review", group, component: ReviewContextCardRow });
    return "card-row";
  }
  return "none";
}
