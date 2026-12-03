import { describe, expect, it } from "vitest";

import { spokenForm, spokenPath } from "./spoken-form";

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
      spoken: "1. Build the bundle. 2. Copy the generated files to quote dot dot slash dot dot unquote",
    });
    expect(spokenForm("1. Build the bundle.\n2. Copy the generated files to ../", "prose")).toEqual({
      spoken: "1. Build the bundle. 2. Copy the generated files to quote dot dot slash unquote",
    });
    // Markdown's own marks are presentation; what is inside backticks is code.
    expect(spokenForm("## Plan\n- **Edit** `src/app.ts` — then run `npm test`.", "prose")).toEqual({
      spoken: "Plan Edit quote src slash app dot ts unquote — then run npm test.",
    });
    expect(spokenForm("write /w/src", "prose")).toEqual({ spoken: "write quote slash w slash src unquote" });
  });

  it("has none when it could be heard as something else, or has a character with no name", () => {
    expect(spokenForm("echo dot", "code")).toMatchObject({ ambiguous: expect.stringContaining('"dot"') });
    expect(spokenForm("rm -rf open paren", "code")).toMatchObject({ ambiguous: expect.stringContaining('"open paren"') });
    expect(spokenForm("cp a→b c", "code")).toMatchObject({ ambiguous: expect.stringContaining("no name") });
    expect(spokenForm("Copy ./a to the star directory", "prose")).toMatchObject({ ambiguous: expect.stringContaining('"star"') });
    // A plain sentence that names a character is no clash: nothing in it is spelled.
    expect(spokenForm("Add a dot to the end of the sentence.", "prose")).toEqual({ spoken: "Add a dot to the end of the sentence." });
  });

  // Astra review pass 6, finding 2: spelled bare, `src/*.ts` and `src/ *.ts` read the same, and a yes approved the
  // broader one. Spelled code in prose is quoted, so where each token starts and ends is heard; what a listener
  // cannot hear (a code block's lines, a run of spaces in code) has no spoken form.
  it("quotes each spelled token, so where it starts and ends is heard", () => {
    const one = spokenForm("Then `git add src/*.ts` and commit.", "prose");
    const two = spokenForm("Then `git add src/ *.ts` and commit.", "prose");
    expect(one).toEqual({ spoken: "Then git add quote src slash star dot ts unquote and commit." });
    expect(two).toEqual({ spoken: "Then git add quote src slash unquote quote star dot ts unquote and commit." });
    // Code that ends a sentence keeps its own characters, and the sentence its full stop.
    expect(spokenForm("Run `git add src/*.ts.`.", "prose")).toEqual({ spoken: "Run git add quote src slash star dot ts dot unquote." });
    expect(spokenForm("Run `git add src/*.ts`.", "prose")).toEqual({ spoken: "Run git add quote src slash star dot ts unquote." });
    expect(spokenForm("Run:\n```sh\nrm -rf build\nnpm ci\n```", "prose")).toMatchObject({ ambiguous: expect.stringContaining("code block") });
    expect(spokenForm("Run:\n\n    rm -rf build\n    npm ci", "prose")).toMatchObject({ ambiguous: expect.stringContaining("code block") });
    expect(spokenForm("Run `echo 'a  b'` first.", "prose")).toMatchObject({ ambiguous: expect.stringContaining("run of spaces") });
    // Words that read like quoted code cannot pass for it.
    expect(spokenForm("Delete quote slash unquote.", "prose")).toMatchObject({ ambiguous: expect.stringContaining('"quote"') });
  });

  it("says one path quoted, and none with a space in it", () => {
    expect(spokenPath("/w/src")).toBe("quote slash w slash src unquote");
    expect(spokenPath("/w/my src")).toBeNull();
    expect(spokenPath("/w/src\n")).toBeNull();
    expect(spokenPath("/w/a→b")).toBeNull();
  });

  // Astra review pass 6, finding 32: an uppercase letter after an uncased one (東京App) never split, and the case
  // formatter called itself on the same text until the stack ran out.
  it("says a word of mixed scripts, its case split where it turns", () => {
    expect(spokenForm("/projects/東京App", "code")).toEqual({ spoken: "slash projects slash 東京 capital app" });
    expect(spokenForm("東京App", "code")).toEqual({ spoken: "東京 capital app" });
  });
});
