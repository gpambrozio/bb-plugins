/**
 * The project list's filter for one visit to the Dream page. The page chooses where it starts: the dry
 * runs waiting for the owner when there are any, otherwise every project. It chooses once, when the list
 * can first be shown, so a dry run that finishes later never moves the list under the owner. The one
 * later change of its own is back to every project, when the dry runs it started on are all gone. A
 * filter the owner picks is never changed.
 */
import { useState } from "react";

import type { ProjectFilter } from "../shared/filters";

interface Choice {
  filter: ProjectFilter;
  by: "page" | "owner";
}

export interface FilterInputs {
  /** The list is about to be shown, and the waiting dry runs are known. */
  ready: boolean;
  /** How many listed projects have a dry run waiting, or null while no project is listed. */
  pending: number | null;
}

/** The filter, null until the page has chosen one, and how the owner picks another. */
export function useProjectFilter({ ready, pending }: FilterInputs): [ProjectFilter | null, (filter: ProjectFilter) => void] {
  const [choice, setChoice] = useState<Choice | null>(null);
  // Set while rendering, not in an effect, so no other list is ever drawn first.
  if (choice === null) {
    if (ready && pending !== null) setChoice({ filter: pending > 0 ? "pending" : "all", by: "page" });
  } else if (choice.by === "page" && choice.filter === "pending" && pending === 0) {
    setChoice({ filter: "all", by: "page" });
  }
  return [choice?.filter ?? null, (filter) => setChoice({ filter, by: "owner" })];
}
