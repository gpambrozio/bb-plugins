import { describe, expect, it } from "vitest";

import { spokenForm } from "./spoken-form";

// Astra review pass 5, finding 2: the read-back comparison dropped the punctuation at each word's ends, so "cp env
// backup" approved `cp .env backup`, and "../" a plan ending in `../..`. What a yes approves is said with every
// character that matters as a word, and letter case with it.
describe("the spoken form of what a yes approves", () => {
  it("says every character of a command, and its letter case", () => {
    expect(spokenForm("cp .env backup", "code")).toEqual({ spoken: "cp dot env backup" });
    expect(spokenForm("cp env backup", "code")).toEqual({ spoken: "cp env backup" });
    expect(spokenForm("rm -rf ../..", "code")).toEqual({ spoken: "rm dash rf dot dot slash dot dot" });
    expect(spokenForm("rm -rf ../", "code")).toEqual({ spoken: "rm dash rf dot dot slash" });
    expect(spokenForm('git commit -m "Fix README in useState"', "code")).toEqual({
      spoken: "git commit dash m double quote capital fix all caps readme in use capital state double quote",
    });
    expect(spokenForm("npm run migrate && echo $HOME > ~/out_1.txt", "code")).toEqual({
      spoken: "npm run migrate ampersand ampersand echo dollar all caps home greater than tilde slash out underscore 1 dot txt",
    });
    expect(spokenForm("/srv/app/staging", "code")).toEqual({ spoken: "slash srv slash app slash staging" });
  });

  it("keeps a plan's words, and spells its paths, flags and file names", () => {
    expect(spokenForm("1. Build the bundle.\n2. Copy the generated files to ../..", "prose")).toEqual({
      spoken: "1. Build the bundle. 2. Copy the generated files to dot dot slash dot dot",
    });
    expect(spokenForm("1. Build the bundle.\n2. Copy the generated files to ../", "prose")).toEqual({
      spoken: "1. Build the bundle. 2. Copy the generated files to dot dot slash",
    });
    // Markdown's own marks are presentation; what is inside backticks is code.
    expect(spokenForm("## Plan\n- **Edit** `src/app.ts` — then run `npm test`.", "prose")).toEqual({
      spoken: "Plan Edit src slash app dot ts — then run npm test.",
    });
    expect(spokenForm("write /w/src", "prose")).toEqual({ spoken: "write slash w slash src" });
  });

  it("has none when it could be heard as something else, or has a character with no name", () => {
    expect(spokenForm("echo dot", "code")).toMatchObject({ ambiguous: expect.stringContaining('"dot"') });
    expect(spokenForm("rm -rf open paren", "code")).toMatchObject({ ambiguous: expect.stringContaining('"open paren"') });
    expect(spokenForm("cp a→b c", "code")).toMatchObject({ ambiguous: expect.stringContaining("no name") });
    expect(spokenForm("Copy ./a to the star directory", "prose")).toMatchObject({ ambiguous: expect.stringContaining('"star"') });
    // A plain sentence that names a character is no clash: nothing in it is spelled.
    expect(spokenForm("Add a dot to the end of the sentence.", "prose")).toEqual({ spoken: "Add a dot to the end of the sentence." });
  });

  // Astra review pass 6, finding 32: an uppercase letter after an uncased one (東京App) never split, and the case
  // formatter called itself on the same text until the stack ran out.
  it("says a word of mixed scripts, its case split where it turns", () => {
    expect(spokenForm("/projects/東京App", "code")).toEqual({ spoken: "slash projects slash 東京 capital app" });
    expect(spokenForm("東京App", "code")).toEqual({ spoken: "東京 capital app" });
  });
});
