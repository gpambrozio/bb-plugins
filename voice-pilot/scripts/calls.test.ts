import { describe, expect, it } from "vitest";

import { callsAsked } from "./calls.ts";

const NONE = { call: false, "no-call": false, "short-call-only": false };

describe("which calls a live run places", () => {
  it("places none unless it is asked to: voice time is spent only on --call", () => {
    expect(callsAsked(NONE)).toBe("none");
    expect(callsAsked({ ...NONE, "no-call": true })).toBe("none");
  });

  it("places both calls on --call, and only the short one with --short-call-only beside it", () => {
    expect(callsAsked({ ...NONE, call: true })).toBe("both");
    expect(callsAsked({ ...NONE, call: true, "short-call-only": true })).toBe("short");
  });

  it("refuses flags that say two things, before anything is started", () => {
    expect(() => callsAsked({ ...NONE, call: true, "no-call": true })).toThrow("--call and --no-call were both given");
    expect(() => callsAsked({ ...NONE, "short-call-only": true })).toThrow("--short-call-only places a call: pass --call with it");
    expect(() => callsAsked({ ...NONE, "short-call-only": true, "no-call": true })).toThrow("--short-call-only places a call");
  });
});
