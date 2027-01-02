// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

import { readView, VIEW_KEY, writeView } from "./board-view";

afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe("the board's view", () => {
  it("is kept: the open card and the folds", () => {
    writeView(window.localStorage, { open: "fix-login", folded: { "project:web": true } });
    expect(readView(window.localStorage)).toEqual({ open: "fix-login", folded: { "project:web": true } });
  });

  it("starts fresh from nothing, and from what it cannot read", () => {
    const fresh = { open: null, folded: {} };
    expect(readView(window.localStorage)).toEqual(fresh);
    expect(readView(null)).toEqual(fresh);
    for (const stored of ["{not json", "7", "null", '{"open":3,"folded":"x"}']) {
      window.localStorage.setItem(VIEW_KEY, stored);
      expect(readView(window.localStorage), stored).toEqual(fresh);
    }
    window.localStorage.setItem(VIEW_KEY, '{"open":"a","folded":{"x":true,"y":"no"}}');
    expect(readView(window.localStorage)).toEqual({ open: "a", folded: { x: true } });
  });

  it("drops what the board of seven columns had stored", () => {
    window.localStorage.setItem("firstmate.order", "[]");
    window.localStorage.setItem("firstmate.folds", "[]");
    writeView(window.localStorage, { open: null, folded: {} });
    expect(Object.keys(window.localStorage)).toEqual([VIEW_KEY]);
  });

  it("survives a storage that refuses", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    expect(() => writeView(window.localStorage, { open: null, folded: {} })).not.toThrow();
  });
});
