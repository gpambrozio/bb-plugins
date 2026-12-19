import { describe, expect, it } from "vitest";

import { noteText } from "./format";

describe("noteText", () => {
  it("drops a leading date followed by a colon, a dash or a space", () => {
    expect(noteText("2026-12-18: merged main in")).toBe("merged main in");
    expect(noteText("2026-12-18 - merged main in")).toBe("merged main in");
    expect(noteText("2026-12-18 — merged main in")).toBe("merged main in");
    expect(noteText("2026-12-18 merged main in")).toBe("merged main in");
  });

  it("drops a time after the date too", () => {
    expect(noteText("2026-12-18 14:05: CI green")).toBe("CI green");
    expect(noteText("2026-12-18T14:05:09 - CI green")).toBe("CI green");
    expect(noteText("2026-12-18 9:30 CI green")).toBe("CI green");
  });

  it("keeps dates that are not at the start, and notes with no date", () => {
    expect(noteText("retry after 2026-12-20")).toBe("retry after 2026-12-20");
    expect(noteText("waiting on review")).toBe("waiting on review");
    expect(noteText("2026-12-18: due 2026-12-20")).toBe("due 2026-12-20");
  });

  it("takes a whole timestamp, zone included, or none of it", () => {
    expect(noteText("2026-12-18 14:05:09")).toBe("2026-12-18 14:05:09");
    expect(noteText("2026-12-18T14:05:09Z: merged")).toBe("merged");
    expect(noteText("2026-12-18T14:05:09.123+02:00 merged")).toBe("merged");
    expect(noteText("2026-12-18 14:05 UTC - merged")).toBe("merged");
    expect(noteText("2026-12-18T14:05")).toBe("2026-12-18T14:05");
  });

  it("keeps the sign of a value right after the date", () => {
    expect(noteText("2026-12-18 -5% CPU")).toBe("-5% CPU");
    expect(noteText("2026-12-18 - -5% CPU")).toBe("-5% CPU");
  });

  it("keeps a date that runs into other text, and a note that is only a date", () => {
    expect(noteText("2026-12-18x")).toBe("2026-12-18x");
    expect(noteText("2026-12-18")).toBe("2026-12-18");
    expect(noteText("2026-12-18: ")).toBe("2026-12-18: ");
  });
});
