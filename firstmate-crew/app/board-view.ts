/**
 * What this browser remembers of how the captain left the board: the card that is open and the shelves folded or
 * opened by hand, so a thread switch, which unmounts the board, or a reload finds it as it was. A missing,
 * unreadable or malformed entry is the board as it first opens, and storage that is blocked or full costs only the memory.
 */
import { useState } from "react";

import { browserStorage } from "./drafts";

export const VIEW_KEY = "firstmate.board";
/** What the board of seven columns kept: the order of its columns and its folds. */
const OLD_KEYS = ["firstmate.order", "firstmate.folds"];

export interface BoardView {
  /** The open card (`cardSubject`'s id, or `landed:<id>`), or null. One at a time. */
  open: string | null;
  /** Shelves folded (true) or opened (false) by hand, by key; one that is not here is as the board has it. */
  folded: Record<string, boolean>;
}

const FRESH: BoardView = { open: null, folded: {} };

export function readView(storage: Storage | null): BoardView {
  try {
    const stored: unknown = JSON.parse(storage?.getItem(VIEW_KEY) ?? "null");
    if (typeof stored !== "object" || stored === null) return FRESH;
    const { open, folded } = stored as { open?: unknown; folded?: unknown };
    const entries = typeof folded === "object" && folded !== null ? Object.entries(folded) : [];
    return {
      open: typeof open === "string" ? open : null,
      folded: Object.fromEntries(entries.filter((entry): entry is [string, boolean] => typeof entry[1] === "boolean")),
    };
  } catch {
    return FRESH;
  }
}

export function writeView(storage: Storage | null, view: BoardView): void {
  try {
    storage?.setItem(VIEW_KEY, JSON.stringify(view));
    for (const key of OLD_KEYS) storage?.removeItem(key);
  } catch {
    // Full or blocked: the board keeps its view for as long as it is mounted.
  }
}

/** The view as component state, written back on every change. */
export function useBoardView(): [BoardView, (change: Partial<BoardView>) => void] {
  const [view, setView] = useState(() => readView(browserStorage()));
  return [
    view,
    (change) => {
      const next = { ...view, ...change };
      writeView(browserStorage(), next);
      setView(next);
    },
  ];
}
