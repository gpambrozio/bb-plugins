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

  it("matches whatever the case and the accents, and a word by its beginning", () => {
    const accented = [threadRow({ id: "thr_cafe", title: "Café MENU import" })];
    expect(findThreads(accented, [], "cafe menus", newHandles())).toContain('T1: "Café MENU import"');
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
});
