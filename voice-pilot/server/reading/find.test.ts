import { describe, expect, it } from "vitest";

import { threadRow } from "../testing/fakes";
import { FIND_MAX, findThreads } from "./find";
import { newHandles } from "./handles";

const rows = [
  threadRow({ id: "thr_pay", title: "Payments refactor", projectId: "proj_api", projectName: "api", state: "working", updatedAt: 1 }),
  threadRow({ id: "thr_hook", title: "Webhook retries for payment events", projectId: "proj_api", projectName: "api", updatedAt: 2 }),
  threadRow({ id: "thr_docs", title: "Docs for the release", state: "waiting", updatedAt: 3 }),
  threadRow({ id: "thr_child", title: "Fix the flaky test", parentId: "thr_docs", state: "failed", updatedAt: 4 }),
  threadRow({ id: "thr_login", title: "Login page", updatedAt: 5 }),
];

describe("findThreads", () => {
  it("finding by topic returns the best matches with title, project and state, or says there is none", () => {
    const handles = newHandles();
    expect(findThreads(rows, [], "the payments one", handles).split("\n")).toEqual([
      "2 threads match, best first. If it is not clear which one the user means, ask which.",
      'T1: "Webhook retries for payment events", in the project "api", is idle.',
      'T2: "Payments refactor", in the project "api", is working.',
    ]);
    expect(handles.threadId("T2")).toBe("thr_pay");
    expect(findThreads(rows, [], "kubernetes", newHandles())).toBe("No thread matches that.");
  });

  it("C-3: one match is the match", () => {
    expect(findThreads(rows, [], "login", newHandles())).toBe('1 thread matches.\nT1: "Login page", in the project "web", is idle.');
  });

  it("puts a title with every word first, then what bb's search found, then titles with some of the words", () => {
    const text = findThreads(rows, ["thr_login", "thr_pay"], "payments refactor", newHandles());
    expect(text.split("\n").slice(1)).toEqual([
      'T1: "Payments refactor", in the project "api", is working.',
      'T2: "Login page", in the project "web", is idle.',
      'T3: "Webhook retries for payment events", in the project "api", is idle.',
    ]);
  });

  it("finds by what a thread said when no title matches, and says a sub-thread is one", () => {
    expect(findThreads(rows, ["thr_child"], "timeouts", newHandles())).toBe('1 thread matches.\nT1: "Fix the flaky test", in the project "web", a sub-thread, has failed.');
  });

  it("C-10: a thread bb's search found that is archived or hidden is not among the threads, so it is not found", () => {
    expect(findThreads(rows, ["thr_archived"], "timeouts", newHandles())).toBe("No thread matches that.");
  });

  it("matches whatever the case and the accents, and a word by its stem", () => {
    const accented = [threadRow({ id: "thr_cafe", title: "Café MENU import" })];
    expect(findThreads(accented, [], "cafe menus", newHandles())).toContain('T1: "Café MENU import"');
  });

  it("matches a word by its stem: a plural or a short ending, either way round", () => {
    const stems = [
      threadRow({ id: "thr_pay", title: "Payments refactor" }),
      threadRow({ id: "thr_hook", title: "Webhook retries for payment events" }),
      threadRow({ id: "thr_test", title: "Fix the flaky test" }),
    ];
    expect(findThreads(stems, [], "payment", newHandles())).toContain('"Payments refactor"');
    expect(findThreads(stems, [], "payments", newHandles())).toContain('"Webhook retries for payment events"');
    expect(findThreads(stems, [], "the tests one", newHandles())).toBe('1 thread matches.\nT1: "Fix the flaky test", in the project "web", is idle.');
    expect(findThreads(stems, [], "refactored", newHandles())).toContain('"Payments refactor"');
    // An ending of three letters or more is another word, and so is a word that begins with one of three.
    expect(findThreads(stems, [], "testing", newHandles())).toBe("No thread matches that.");
    expect(findThreads(stems, [], "fixes", newHandles())).toBe("No thread matches that.");
  });

  describe("a title word that only begins the word asked for", () => {
    const alike = [
      threadRow({ id: "thr_docs", title: "Docs for the release" }),
      threadRow({ id: "thr_add", title: "Add retry to the uploader" }),
      threadRow({ id: "thr_fix", title: "Fix the login page" }),
      threadRow({ id: "thr_and", title: "Login page and signup" }),
      threadRow({ id: "thr_hook", title: "Webhook retries for payment events" }),
      threadRow({ id: "thr_said", title: "Tidy the changelog" }),
    ];

    // for → format, the → theme, add → address, fix → fixtures, and → android, for → fork.
    it.each(["the format one", "the theme thread", "the address one", "fixtures", "the android one", "the fork"])("is no match for %j", (query) => {
      expect(findThreads(alike, [], query, newHandles())).toBe("No thread matches that.");
    });

    it.each(["the format one", "the theme thread", "the address one", "fixtures", "the android one", "the fork"])("is not put ahead of what bb's search found for %j", (query) => {
      expect(findThreads(alike, ["thr_said"], query, newHandles())).toBe('1 thread matches.\nT1: "Tidy the changelog", in the project "web", is idle.');
    });
  });

  it("does not match on the small words alone, unless they are all there is", () => {
    expect(findThreads(rows, [], "the one about kubernetes", newHandles())).toBe("No thread matches that.");
    expect(findThreads(rows, [], "the", newHandles())).toContain('"Docs for the release"');
    expect(findThreads(rows, [], "  ", newHandles())).toBe("No thread matches that.");
  });

  it("gives the best few of many and says how many there are, with handles only for those", () => {
    const many = Array.from({ length: 12 }, (_, index) => threadRow({ id: `thr_${index}`, title: `Payments ${index}`, updatedAt: index }));
    const handles = newHandles();
    const lines = findThreads(many, [], "payments", handles).split("\n");
    expect(lines[0]).toBe(`The best ${FIND_MAX} of 12 threads that match, best first. If it is not clear which one the user means, ask which.`);
    expect(lines).toHaveLength(FIND_MAX + 1);
    expect(lines[1]).toContain('"Payments 11"');
    expect(handles.threadId(`T${FIND_MAX + 1}`)).toBeNull();
  });

  it("gives handles, never ids", () => {
    expect(findThreads(rows, ["thr_child"], "payments", newHandles())).not.toMatch(/thr_|proj_/);
  });

  it("tells as many of the best as fit a budget, says how many of how many, and gives a handle only to those", () => {
    const many = Array.from({ length: 7 }, (_, index) => threadRow({ id: `thr_p${index + 1}`, title: `Payments, part ${index + 1}`, updatedAt: 10 - index }));
    const whole = findThreads(many, [], "payments", newHandles()).split("\n");
    expect(whole[0]).toBe("The best 5 of 7 threads that match, best first. If it is not clear which one the user means, ask which.");
    expect(whole).toHaveLength(6);

    // Room for the first line and three threads, with what a handle may take, and not for a fourth.
    const handles = newHandles();
    const budget = whole.slice(0, 4).join("\n").length + 40;
    const text = findThreads(many, [], "payments", handles, budget);
    expect(text.length).toBeLessThanOrEqual(budget);
    expect(text.split("\n")).toEqual(["The best 3 of 7 threads that match, best first. If it is not clear which one the user means, ask which.", ...whole.slice(1, 4)]);
    expect(handles.threadId("T3")).toBe("thr_p3");
    expect(handles.threadId("T4")).toBeNull();

    // No budget is exceeded, however small.
    for (const small of [0, 1, 50, 120, 200]) expect(findThreads(many, [], "payments", newHandles(), small).length).toBeLessThanOrEqual(small);
  });
});
