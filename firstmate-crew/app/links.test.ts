import { describe, expect, it } from "vitest";

import { linkOf, linksIn } from "./links";

describe("linksIn", () => {
  it("finds the pull requests, artifacts and other addresses of a line, each once, in that order", () => {
    const links = linksIn(
      "fix-login - Fix login https://github.com/you/web/pull/42 (merged 2026-12-31) (note: design at https://claude.ai/artifact/AbC123, tried on https://staging.example.com/login/.) " +
        "(note: after https://github.com/you/web/pull/40; https://github.com/you/web/pull/42 again)",
      "https://github.com/you/web/pull/42",
    );
    expect(links.map((link) => [link.kind, link.label, link.href])).toEqual([
      ["pull", "you/web#42", "https://github.com/you/web/pull/42"],
      ["pull", "you/web#40", "https://github.com/you/web/pull/40"],
      ["artifact", "Artifact", "https://claude.ai/artifact/AbC123"],
      ["web", "staging.example.com/login", "https://staging.example.com/login/"],
    ]);
  });

  it("leaves off the bracket and the marks a sentence puts after an address, and keeps a bracket of its own", () => {
    expect(linksIn("(see https://example.com/a), [b](https://example.com/b), **https://example.com/c** and https://example.com/d_(e)").map((link) => link.href)).toEqual([
      "https://example.com/a",
      "https://example.com/b",
      "https://example.com/c",
      "https://example.com/d_(e)",
    ]);
  });

  it("numbers artifacts when there are several", () => {
    expect(linksIn("https://claude.ai/artifact/a https://claude.ai/code/artifact/b").map((link) => link.label)).toEqual(["Artifact 1", "Artifact 2"]);
  });

  it("finds nothing in no text, and takes nothing that is not a web address", () => {
    expect(linksIn(null, undefined, "data/fix-login/report.md javascript:alert(1) ftp://example.com")).toEqual([]);
  });
});

describe("linkOf", () => {
  it("names a comment or a page of a pull request, and an issue", () => {
    expect(linkOf("https://github.com/you/web/pull/42#pullrequestreview-65").label).toBe("you/web#42 (comment)");
    expect(linkOf("https://github.com/you/web/pull/42/files").label).toBe("you/web#42 (files)");
    expect(linkOf("https://github.com/you/web/issues/7")).toMatchObject({ kind: "web", label: "you/web#7" });
  });
});
