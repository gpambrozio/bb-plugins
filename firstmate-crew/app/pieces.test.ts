import { describe, expect, it } from "vitest";

import type { FleetCard } from "../shared/types";
import { blockerOf, inTwoColumns, pieceState, shelvesOf, staysInFold, tally, type Shelf } from "./pieces";
import { card, crew, held } from "./testing/fleet";

const ids = (cards: readonly FleetCard[]) => cards.map((each) => each.taskId);
const names = (shelves: readonly Shelf[]) => shelves.map((shelf) => shelf.name);

describe("pieceState", () => {
  it("puts what waits on the captain before what its column says", () => {
    expect(pieceState(held("a"))).toBe("you");
    expect(pieceState(card("a", "blocked", { crew: crew({ pendingInteractions: 1 }) }))).toBe("you");
    expect(pieceState(card("a", "blocked"))).toBe("stuck");
    expect(pieceState(card("a", "failed"))).toBe("stuck");
    expect(pieceState(card("a", "working"))).toBe("work");
    expect(pieceState(card("a", "parked"))).toBe("wait");
    expect(pieceState(card("a", "idle"))).toBe("wait");
    expect(pieceState(card("a", "queued"))).toBe("queued");
  });

  it("counts a card it cannot read as in trouble, so a fold never hides it", () => {
    const broken = { ...card("a", "idle"), backlog: undefined } as unknown as FleetCard;
    expect(pieceState(broken)).toBe("stuck");
    expect(staysInFold(broken)).toBe(true);
  });
});

describe("tally", () => {
  it("counts a held card whose worker is in a turn both as waiting and as running", () => {
    expect(tally([held("a", { column: "working" }), card("b", "working"), card("c", "failed"), card("d", "queued")])).toEqual({ you: 1, run: 2, bad: 1 });
  });
});

describe("shelvesOf", () => {
  it("makes a shelf per project, most waiting first, then the fullest, and puts single tasks together last", () => {
    const cards = [
      card("a1", "working", { project: "api" }),
      card("a2", "queued", { project: "api" }),
      card("a3", "idle", { project: "api" }),
      card("w1", "idle", { project: "web" }),
      held("w2", { project: "web" }),
      held("solo", { project: "docs" }),
      held("decide", { project: null }),
    ];
    const shelves = shelvesOf(cards, "all");
    expect(names(shelves)).toEqual(["web", "api", "One task each"]);
    expect(shelves.map((shelf) => shelf.mixed)).toEqual([false, false, true]);
    expect(ids(shelves[2]!.cards)).toEqual(["solo", "decide"]);
  });

  it("orders a shelf: waiting, trouble, at work, stopped, not started, and equals as the server sent them", () => {
    const cards = [card("q", "queued"), card("i", "idle"), card("w1", "working"), card("f", "failed"), card("w2", "working"), held("y")];
    expect(ids(shelvesOf(cards, "all")[0]!.cards)).toEqual(["y", "f", "w1", "w2", "i", "q"]);
  });

  it("takes a worker's tag and a backlog line that spell a project differently as one project", () => {
    const shelves = shelvesOf([card("a", "idle", { project: "Acme Web" }), card("b", "idle", { project: "acme-web" })], "all");
    expect(names(shelves)).toEqual(["Acme Web"]);
  });

  it("goes by bb's project, not by its name, and by the name for a project bb does not have", () => {
    const at = (id: string, projectId: string | null, project = "web") => card(id, "idle", { project, projectId });
    const shelves = shelvesOf([at("a", "proj_1"), at("b", "proj_2"), at("c", "proj_1"), at("d", "proj_2"), at("e", null), at("f", null), at("g", "proj_3"), at("h", "proj_4", "docs")], "all");
    expect(shelves.map(({ key, name, cards }) => [key, name, ids(cards)])).toEqual([
      ["project:proj-1", "web", ["a", "c"]],
      ["project:proj-2", "web", ["b", "d"]],
      ["project:web", "web", ["e", "f"]],
      ["one-each", "One task each", ["g", "h"]],
    ]);
  });

  it("keeps a card on its project's shelf when a filter leaves only it", () => {
    const shelves = shelvesOf([held("a"), card("b", "idle"), card("c", "working", { project: "api" })], "you");
    expect(names(shelves)).toEqual(["web"]);
    expect(ids(shelves[0]!.cards)).toEqual(["a"]);
  });

  it("calls the shelf Projects when every project has one task, and No project where two have none", () => {
    expect(names(shelvesOf([card("a", "idle"), card("b", "idle", { project: "api" })], "all"))).toEqual(["Projects"]);
    expect(names(shelvesOf([card("a", "idle", { project: null }), card("b", "idle", { project: null })], "all"))).toEqual(["No project"]);
  });
});

describe("inTwoColumns", () => {
  const shelf = (name: string, size: number): Shelf => ({ key: name, nameKey: name, name, mixed: false, cards: Array.from({ length: size }, (_, index) => card(`${name}${index}`, "idle")) });

  it("splits in order, as level as the card counts allow", () => {
    const split = (...sizes: number[]) => inTwoColumns(sizes.map((size, index) => shelf(String(index), size))).map((part) => part.map((each) => each.cards.length));
    expect(split(4, 2, 1)).toEqual([[4], [2, 1]]);
    expect(split(1, 1, 1, 6)).toEqual([[1, 1, 1], [6]]);
    expect(split(2, 2)).toEqual([[2], [2]]);
    expect(split(3)).toEqual([[3], []]);
  });
});

describe("blockerOf", () => {
  it("finds the card a task waits for, and nothing for a blocker in words", () => {
    const first = card("first", "working");
    const second = card("second", "queued", { item: { blockedBy: "first" } });
    const third = card("third", "queued", { item: { blockedBy: "a patched minimatch" } });
    expect(blockerOf(second, [first, second, third])).toBe(first);
    expect(blockerOf(third, [first, second, third])).toBeNull();
    expect(blockerOf(first, [first, second, third])).toBeNull();
  });
});
