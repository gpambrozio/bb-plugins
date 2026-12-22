import { describe, expect, it } from "vitest";

import { spokenForm } from "./spoken-form";

// Astra review pass 5, finding 2: the read-back comparison dropped the punctuation at each word's ends, so what was
// heard was not what a yes opened. A web address the voice wrote is said with every character that matters as a
// word, and letter case with it.
describe("the spoken form of a web address", () => {
  it("says every character, and its letter case", () => {
    expect(spokenForm("https://example.com/.well-known/release")).toEqual({ spoken: "https colon slash slash example dot com slash dot well dash known slash release" });
    expect(spokenForm("https://example.com/README_v2?useState=1&x=$y")).toEqual({
      spoken: "https colon slash slash example dot com slash all caps readme underscore v2 question mark use capital state equals 1 ampersand x equals dollar y",
    });
    expect(spokenForm("http://example.org/docs")).not.toEqual(spokenForm("https://www.example.org/docs"));
  });

  it("has none when it could be heard as something else, or has a character with no name", () => {
    expect(spokenForm("https://example.com/dot")).toMatchObject({ ambiguous: expect.stringContaining('"dot"') });
    expect(spokenForm("https://example.com/open/paren")).toMatchObject({ ambiguous: expect.stringContaining('"open paren"') });
    expect(spokenForm("https://example.com/a→b")).toMatchObject({ ambiguous: expect.stringContaining("no name") });
  });

  // Astra review pass 6, finding 32: an uppercase letter after an uncased one (東京App) never split, and the case
  // formatter called itself on the same text until the stack ran out.
  it("says a word of mixed scripts, its case split where it turns", () => {
    expect(spokenForm("https://example.jp/projects/東京App")).toEqual({ spoken: "https colon slash slash example dot jp slash projects slash 東京 capital app" });
  });
});
