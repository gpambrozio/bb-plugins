import { describe, expect, it } from "vitest";

import type { BacklogItem, CrewSummary } from "./types";
import { countWaiting, isHeld } from "./waiting";

type Held = Pick<BacklogItem, "section" | "kind" | "hold">;
const item = (fields: Partial<Held> = {}) => ({ section: "queued", kind: "ship", hold: null, ...fields }) as BacklogItem;
const crew = (pendingInteractions: number) => ({ pendingInteractions }) as CrewSummary;

describe("what waits on the captain", () => {
  it("is a held task or a decision of theirs, in flight or queued, never a landed one", () => {
    expect(isHeld(item())).toBe(false);
    expect(isHeld(item({ hold: "merge web#42?" }))).toBe(true);
    expect(isHeld(item({ section: "in-flight", hold: "merge web#42?" }))).toBe(true);
    expect(isHeld(item({ kind: "captain" }))).toBe(true);
    expect(isHeld(item({ section: "done", kind: "captain", hold: "merge web#42?" }))).toBe(false);
  });

  it("counts cards, so a held task whose worker is asking too is one", () => {
    expect(countWaiting([])).toBe(0);
    expect(
      countWaiting([
        { backlog: item({ hold: "merge?" }), crew: crew(2) },
        { backlog: item({ hold: "merge?" }), crew: null },
        { backlog: null, crew: crew(1) },
        { backlog: item(), crew: crew(0) },
      ]),
    ).toBe(3);
  });
});
