/**
 * What the board counts as waiting on the captain. The server files cards by it, the cards word it, and the
 * FirstMate tab counts it (`fleet.waiting`), so the three cannot disagree. Pure.
 *
 * A worker that ended its turn on `blocked:` or `needs-decision:` is not here: it waits on the first mate,
 * which holds the task when the answer has to be the captain's.
 */
import type { BacklogItem, CrewSummary, FleetCard } from "./types";

/** The first mate holds the task for the captain: a hold on its line, or a decision of theirs. Never a landed one. */
export function isHeld(item: Pick<BacklogItem, "section" | "kind" | "hold">): boolean {
  return item.section !== "done" && (item.kind === "captain" || item.hold !== null);
}

/** The worker has a permission, a question or a plan nobody has answered. */
export function isAsking(crew: Pick<CrewSummary, "pendingInteractions">): boolean {
  return crew.pendingInteractions > 0;
}

/** The card waits on the captain: held for them, or its worker is asking. */
export function waitsOnCaptain({ backlog, crew }: Pick<FleetCard, "backlog" | "crew">): boolean {
  return (backlog !== null && isHeld(backlog)) || (crew !== null && isAsking(crew));
}

/** How many cards wait on the captain. A held card whose worker is asking too is one card. */
export function countWaiting(cards: readonly Pick<FleetCard, "backlog" | "crew">[]): number {
  return cards.filter(waitsOnCaptain).length;
}
