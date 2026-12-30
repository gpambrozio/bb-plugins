import { describe, expect, it } from "vitest";

import { newHandles } from "./handles";

describe("handles", () => {
  it("names threads T1, T2 … in the order they are first named, and keeps each name for the session", () => {
    const handles = newHandles();
    expect(handles.thread("thr_a")).toBe("T1");
    expect(handles.thread("thr_b")).toBe("T2");
    expect(handles.thread("thr_a")).toBe("T1");
    expect(handles.thread("thr_c")).toBe("T3");
  });

  it("gives a handle's thread back, however the model spells it", () => {
    const handles = newHandles();
    handles.thread("thr_a");
    handles.thread("thr_b");
    expect(handles.threadId("T2")).toBe("thr_b");
    expect(handles.threadId(" t1 ")).toBe("thr_a");
  });

  it("knows no thread for a handle it never gave, and takes no bb id for a handle", () => {
    const handles = newHandles();
    handles.thread("thr_a");
    expect(handles.threadId("T2")).toBeNull();
    expect(handles.threadId("T0")).toBeNull();
    expect(handles.threadId("T01")).toBeNull();
    expect(handles.threadId("thr_a")).toBeNull();
    expect(handles.threadId("")).toBeNull();
    expect(handles.threadId("toString")).toBeNull();
  });

  it("numbers links from one, the same address always the same number", () => {
    const handles = newHandles();
    expect(handles.link("https://example.com/a")).toBe(1);
    expect(handles.link("https://example.com/b")).toBe(2);
    expect(handles.link("https://example.com/a")).toBe(1);
    expect(handles.linkUrl(2)).toBe("https://example.com/b");
    expect(handles.linkUrl(3)).toBeNull();
    expect(handles.linkUrl(0)).toBeNull();
    expect(handles.linkUrl(1.5)).toBeNull();
  });

  it("belongs to one session: another session starts again at T1", () => {
    const first = newHandles();
    first.thread("thr_a");
    const second = newHandles();
    expect(second.thread("thr_b")).toBe("T1");
    expect(second.threadId("T1")).toBe("thr_b");
    expect(first.threadId("T1")).toBe("thr_a");
  });
});
