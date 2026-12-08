import { describe, expect, it } from "vitest";

import { openThreadTarget, type OpenThreadSource } from "./open-thread";

const thread: OpenThreadSource = {
  id: "t1",
  projectId: "p1",
  parentThreadId: null,
  parentNotifications: "all" as never,
  archivedAt: null,
  pinnedAt: 5,
  sectionId: "s1",
  isUnread: true,
  status: "idle" as never,
  environment: { id: "env1", path: "/work/acme" } as never,
};

describe("openThreadTarget on bb 0.51, which resolves the target from its id", () => {
  it("is only the open thread's id", () => {
    expect(openThreadTarget([thread], "t1", true)).toEqual({ id: "t1" });
  });

  it("covers a thread bb's list does not have, such as a hidden or archived one", () => {
    expect(openThreadTarget([], "t2", true)).toEqual({ id: "t2" });
  });

  it("has no target without an open thread", () => {
    expect(openThreadTarget([thread], null, true)).toBeNull();
  });
});

describe("openThreadTarget on bb 0.49 and 0.50, which evaluate the fields they are handed", () => {
  it("makes the open thread's sidebar row a thread action's target", () => {
    expect(openThreadTarget([thread], "t1", false)).toEqual({
      id: "t1",
      projectId: "p1",
      parentThreadId: null,
      parentNotifications: "all",
      archivedAt: null,
      pinnedAt: 5,
      sectionId: "s1",
      isUnread: true,
      status: "idle",
      environment: { id: "env1", path: "/work/acme" },
    });
  });

  it("has no target without an open thread, or for one bb's list does not have", () => {
    expect(openThreadTarget([thread], null, false)).toBeNull();
    expect(openThreadTarget([thread], "t2", false)).toBeNull();
  });

  it("gives a thread with no environment none", () => {
    expect(openThreadTarget([{ ...thread, environment: { id: null, path: null } as never }], "t1", false)).toMatchObject({ environment: null });
  });
});
