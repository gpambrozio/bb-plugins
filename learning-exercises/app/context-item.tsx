/**
 * The thread's learning session or offer in bb's thread context card (bb 0.51, get-bb/bb#8088): one row,
 * "Learning: In progress" with "2/5" answered at its end, that opens the Learning tab through the panel
 * controller.
 *
 * Card only, no banner part. The context row above the composer is where the composer already says the
 * same: the offer has its own banner there, and during a session the question card takes the composer's
 * place. A segment would repeat it beside them. The card is the at-a-glance summary in wide panes.
 *
 * The slot is new in bb 0.51 and experimental, so it is feature-checked: a bb without it loses only this
 * row, not the plugin's app.
 */
import {
  experimental_ThreadContextCardRow as ThreadContextCardRow,
  experimental_useAppPanel,
  type ExperimentalThreadContextCardProps,
  type PluginAppSlots,
} from "@get-bb/plugin-sdk/app";

import type { ThreadView } from "../shared/types";
import { useThreadView } from "./data";
import { LEARNING_FIXED_TAB, STATE_LABELS } from "./tab";

export const CONTEXT_ITEM_ID = "learning";

/** Learning sorts after bb's own groups (theirs start with a digit). */
const CONTEXT_GROUP = "learning-exercises";

export interface ContextSummary {
  label: string;
  /** Questions answered of those asked, at the row's end; absent for an offer. */
  trailing?: string;
  /** The topic and where the session runs, for the tooltip. */
  title: string;
}

/**
 * What the row says for a thread: its open session (the one it hosts, or one started from it that runs in a
 * side thread), else an offer already shown in the thread; null for nothing. An offer not seen yet is left
 * to the composer banner, which claims it first (an offer the caps now hold back is never drawn).
 */
export function contextSummary(view: ThreadView | undefined): ContextSummary | null {
  if (view === undefined) return null;
  const session = view.hosted ?? view.started;
  if (session !== null) {
    // The card is narrow: the state in the label, the count at the end, the rest in the tooltip.
    const where = view.hosted === null ? " · in a side thread" : "";
    return {
      label: `Learning: ${STATE_LABELS[session.state]}`,
      trailing: `${session.answered}/${session.asked}`,
      title: `${plain(session.topic)} · ${session.answered} of ${session.asked} answered${where}`,
    };
  }
  if (view.offer !== null && view.offer.seenAt !== null) return { label: "Learning: exercise offered", title: plain(view.offer.topic) };
  return null;
}

function plain(topic: string): string {
  return topic.replace(/[`"]/g, "");
}

export function LearningContextRow({ threadId }: ExperimentalThreadContextCardProps) {
  const view = useThreadView(threadId);
  const panel = experimental_useAppPanel();
  const summary = contextSummary(view.data);
  if (summary === null) return null;
  return <ThreadContextCardRow icon="Brain" label={summary.label} trailing={summary.trailing} title={summary.title} onClick={() => void panel.openTab({ tab: LEARNING_FIXED_TAB })} />;
}

/** Registers the row where bb has thread context items (0.51 and later); does nothing elsewhere. */
export function registerContextItem(slots: PluginAppSlots): void {
  const partial = slots as Partial<Pick<PluginAppSlots, "experimental_threadContextItem">>;
  if (typeof partial.experimental_threadContextItem !== "function") return;
  partial.experimental_threadContextItem({ id: CONTEXT_ITEM_ID, title: "Learning", group: CONTEXT_GROUP, card: { row: LearningContextRow } });
}
