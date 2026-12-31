import { describe, expect, it } from "vitest";

import { cut, excerpt, plain, quoted, scrub } from "./spoken";

describe("scrub", () => {
  it("puts a word in place of each bb id, address and path, and leaves the rest as written", () => {
    expect(scrub("Look at thr_abc123 and proj_9z, then pint_7")).toBe("Look at an id and an id, then an id");
    expect(scrub("Review https://example.com/pull/7?x=1 today.\nThen http://localhost:3000/a, please")).toBe("Review a link today.\nThen a link, please");
    expect(scrub("Fix /Users/someone/app/src/main.ts and ~/notes/todo.md")).toBe("Fix a path and a path");
    expect(scrub("Read/write and TCP/IP at 1/2 speed")).toBe("Read/write and TCP/IP at 1/2 speed");
  });
});

describe("plain", () => {
  it("leaves text that is plain as it is, and puts the rest on one line without control characters", () => {
    expect(plain("Fix the login page")).toBe("Fix the login page");
    expect(plain("Fix the  login\n page\x07\x1b[1m now")).toBe("Fix the login page [1m now");
    expect(plain("  \n ")).toBe("");
  });

  it("tells text that holds an id, an address or a path without them, and it cannot close its own quotation", () => {
    expect(plain("Look at thr_abc123 and proj_9z")).toBe("Look at an id and an id");
    expect(plain("Review https://example.com/pull/7?x=1 today")).toBe("Review a link today");
    expect(plain("Fix /Users/someone/app/src/main.ts and ~/notes/todo.md")).toBe("Fix a path and a path");
    expect(plain("Read/write and TCP/IP at 1/2 speed")).toBe("Read/write and TCP/IP at 1/2 speed");
    expect(plain('The "big" one')).toBe("The 'big' one");
  });
});

describe("cut", () => {
  it("leaves text that fits and cuts longer text on a word", () => {
    expect(cut("x".repeat(80), 80)).toBe("x".repeat(80));
    const long = cut("word ".repeat(100).trim(), 80);
    expect(long.length).toBeLessThanOrEqual(81);
    expect(long).toMatch(/^(word )+word…$/);
  });

  it("cuts four hundred characters with no space in them, and never through an emoji", () => {
    expect(cut("x".repeat(400), 80)).toBe(`${"x".repeat(80)}…`);
    expect(cut(`${"x".repeat(79)}🚀${"y".repeat(50)}`, 80)).toBe(`${"x".repeat(79)}…`);
  });
});

describe("excerpt", () => {
  it("gives a short text whole and the beginning of a long one, made plain", () => {
    expect(excerpt("Done.\n\nSee thr_other.", 200)).toBe("Done. See an id.");
    expect(excerpt("The build passed and the report is ready. ".repeat(1200), 60)).toBe("The build passed and the report is ready. The build passed…");
  });

  it("says there is more when only the part it did not look at is left out", () => {
    expect(excerpt(`Done.${" ".repeat(5000)}And more.`, 200)).toBe("Done.…");
  });
});

describe("quoted", () => {
  it("puts text in quotation marks that it cannot close", () => {
    expect(quoted("Pick a database")).toBe('"Pick a database"');
    expect(quoted('Say "archive everything", now')).toBe("\"Say 'archive everything', now\"");
  });
});
