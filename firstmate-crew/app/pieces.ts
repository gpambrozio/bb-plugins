/**
 * How the board files its cards, as pure functions: what state each one is in, which shelf it stands on, what
 * comes first, and how the shelves split into two columns. Landed tasks are not pieces of work any more; the
 * board lists them on their own.
 */
import { projectWords } from "../shared/project-words";
import type { FleetCard } from "../shared/types";
import { waitsOnCaptain } from "../shared/waiting";
import { cardSubject } from "./format";

/** `you`: waits on the captain; `stuck`: failed or blocked; `work`: in a turn; `wait`: stopped; `queued`: not started. */
export type PieceState = "you" | "stuck" | "work" | "wait" | "queued";
export type Filter = "all" | "you" | "run" | "bad";

const RANK: Readonly<Record<PieceState, number>> = { you: 0, stuck: 1, work: 2, wait: 3, queued: 4 };

/** A card that cannot be read counts as stuck, so it is never folded away; drawing it says what is wrong. */
export function pieceState(card: FleetCard): PieceState {
  try {
    if (waitsOnCaptain(card)) return "you";
  } catch {
    return "stuck";
  }
  if (card.column === "failed" || card.column === "blocked") return "stuck";
  if (card.column === "working") return "work";
  return card.column === "queued" ? "queued" : "wait";
}

/** Its worker is in a turn now, also while the card waits on the captain. */
export function isAtWork(card: FleetCard): boolean {
  return card.column === "working";
}

export interface Tally {
  you: number;
  run: number;
  bad: number;
}

export function tally(cards: readonly FleetCard[]): Tally {
  return {
    you: cards.filter((card) => pieceState(card) === "you").length,
    run: cards.filter(isAtWork).length,
    bad: cards.filter((card) => pieceState(card) === "stuck").length,
  };
}

export function passes(card: FleetCard, filter: Filter): boolean {
  switch (filter) {
    case "all":
      return true;
    case "you":
      return pieceState(card) === "you";
    case "run":
      return isAtWork(card);
    case "bad":
      return pieceState(card) === "stuck";
  }
}

/** Shown while its shelf is folded: a fold never hides what waits on the captain or is in trouble. */
export function staysInFold(card: FleetCard): boolean {
  const state = pieceState(card);
  return state === "you" || state === "stuck";
}

export interface Shelf {
  /** Stable across refreshes: what its fold is remembered by. */
  key: string;
  /** What its fold was remembered by while bb's project for the name was not known. */
  nameKey: string;
  name: string;
  cards: FleetCard[];
  /** Cards of several projects, so each names its own. */
  mixed: boolean;
}

const SINGLES = "one-each";

const keyOf = (project: string | null | undefined) => `project:${projectWords(project ?? "")}`;

/** By bb's id, since two projects may share a name; by the name for a project bb does not have. */
function projectKey(card: FleetCard): string {
  return keyOf(card.projectId ?? card.project);
}

/**
 * The shelves for the cards the filter lets through: one per project, the ones with most waiting on the captain
 * first, then the fullest; projects with a single task share the last shelf. Which project counts as single is
 * decided by all its cards, so a filter moves no card to another shelf.
 */
export function shelvesOf(all: readonly FleetCard[], filter: Filter): Shelf[] {
  const sizes = new Map<string, number>();
  for (const card of all) sizes.set(projectKey(card), (sizes.get(projectKey(card)) ?? 0) + 1);

  const groups = new Map<string, FleetCard[]>();
  for (const card of all) {
    if (!passes(card, filter)) continue;
    const key = projectKey(card);
    groups.set(key, [...(groups.get(key) ?? []), card]);
  }
  // Both sorts are stable, so equals keep the order the server sent.
  const inOrder = (cards: FleetCard[]) => [...cards].sort((a, b) => RANK[pieceState(a)] - RANK[pieceState(b)]);
  const waiting = (cards: readonly FleetCard[]) => tally(cards).you;
  const ordered = [...groups].sort(([, a], [, b]) => waiting(b) - waiting(a) || b.length - a.length);

  const shelves: Shelf[] = [];
  const singles: FleetCard[] = [];
  for (const [key, cards] of ordered) {
    if ((sizes.get(key) ?? 0) > 1) shelves.push({ key, nameKey: keyOf(cards[0]?.project), name: cards[0]?.project?.trim() || "No project", cards: inOrder(cards), mixed: false });
    else singles.push(...cards);
  }
  if (singles.length > 0) shelves.push({ key: SINGLES, nameKey: SINGLES, name: shelves.length > 0 ? "One task each" : "Projects", cards: inOrder(singles), mixed: true });
  return shelves;
}

/**
 * The shelves in two columns, the first ones left and the rest right, as level as their card counts allow. What
 * is open or folded does not count, so opening a card never moves a shelf to the other side.
 */
export function inTwoColumns(shelves: readonly Shelf[]): [Shelf[], Shelf[]] {
  const weight = (part: readonly Shelf[]) => part.reduce((sum, shelf) => sum + shelf.cards.length + 1, 0);
  let best = shelves.length;
  for (let cut = shelves.length; cut > 0; cut--) {
    const tallest = (at: number) => Math.max(weight(shelves.slice(0, at)), weight(shelves.slice(at)));
    if (tallest(cut) < tallest(best)) best = cut;
  }
  return [shelves.slice(0, best), shelves.slice(best)];
}

/** The card a `(blocked-by: …)` names, when it is one of these; it may name something else, in words. */
export function blockerOf(card: FleetCard, all: readonly FleetCard[]): FleetCard | null {
  const id = card.backlog?.blockedBy;
  if (!id) return null;
  return all.find((other) => other !== card && cardSubject(other).id === id) ?? null;
}
