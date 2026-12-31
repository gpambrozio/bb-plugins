import { describe, expect, it } from "vitest";

import { sessionsAsked } from "./calls.ts";

const NONE = { live: false, call: false, "no-live": false, "short-only": false, echo: false, actions: false, "actions-only": false };

describe("which sessions a live run holds", () => {
  it("holds none unless it is asked to: voice time is spent only on --live", () => {
    expect(sessionsAsked(NONE)).toEqual({ which: "none", echo: false, actions: false });
    expect(sessionsAsked({ ...NONE, "no-live": true })).toEqual({ which: "none", echo: false, actions: false });
  });

  it("holds both sessions on --live, and only the short one with --short-only beside it", () => {
    expect(sessionsAsked({ ...NONE, live: true })).toEqual({ which: "both", echo: false, actions: false });
    expect(sessionsAsked({ ...NONE, live: true, "short-only": true })).toEqual({ which: "short", echo: false, actions: false });
  });

  it("takes --call for --live, as older notes say it", () => {
    expect(sessionsAsked({ ...NONE, call: true })).toEqual({ which: "both", echo: false, actions: false });
    expect(sessionsAsked({ ...NONE, call: true, "short-only": true })).toEqual({ which: "short", echo: false, actions: false });
    expect(sessionsAsked({ ...NONE, call: true, live: true })).toEqual({ which: "both", echo: false, actions: false });
  });

  it("holds the echo try only when --echo is given beside --live", () => {
    expect(sessionsAsked({ ...NONE, live: true, echo: true })).toEqual({ which: "both", echo: true, actions: false });
    expect(sessionsAsked({ ...NONE, live: true, "short-only": true, echo: true })).toEqual({ which: "short", echo: true, actions: false });
  });

  it("holds the actions session after the recorded one on --actions, and alone on --actions-only", () => {
    expect(sessionsAsked({ ...NONE, live: true, actions: true })).toEqual({ which: "both", echo: false, actions: true });
    expect(sessionsAsked({ ...NONE, live: true, "actions-only": true })).toEqual({ which: "actions", echo: false, actions: true });
    expect(sessionsAsked({ ...NONE, call: true, "actions-only": true, echo: true })).toEqual({ which: "actions", echo: true, actions: true });
  });

  it("holds no actions session without --live: it spends voice time like any other", () => {
    expect(() => sessionsAsked({ ...NONE, actions: true })).toThrow("--actions holds a session: pass --live with it");
    expect(() => sessionsAsked({ ...NONE, "actions-only": true })).toThrow("--actions-only holds a session: pass --live with it");
    expect(() => sessionsAsked({ ...NONE, actions: true, "no-live": true })).toThrow("--actions holds a session");
  });

  it("refuses --actions beside --actions-only or --short-only: each says which sessions come before it", () => {
    expect(() => sessionsAsked({ ...NONE, live: true, actions: true, "actions-only": true })).toThrow("--actions and --actions-only were both given");
    expect(() => sessionsAsked({ ...NONE, live: true, "short-only": true, actions: true })).toThrow("--short-only stops before the recorded session and --actions comes after it");
    expect(() => sessionsAsked({ ...NONE, live: true, "short-only": true, "actions-only": true })).toThrow("--short-only and --actions-only were both given");
  });

  it("refuses flags that say two things, before anything is started", () => {
    expect(() => sessionsAsked({ ...NONE, live: true, "no-live": true })).toThrow("--live and --no-live were both given");
    expect(() => sessionsAsked({ ...NONE, call: true, "no-live": true })).toThrow("--live and --no-live were both given");
    expect(() => sessionsAsked({ ...NONE, "short-only": true })).toThrow("--short-only holds a session: pass --live with it");
    expect(() => sessionsAsked({ ...NONE, "short-only": true, "no-live": true })).toThrow("--short-only holds a session");
    expect(() => sessionsAsked({ ...NONE, echo: true })).toThrow("--echo holds a session: pass --live with it");
    expect(() => sessionsAsked({ ...NONE, echo: true, "no-live": true })).toThrow("--echo holds a session");
  });
});
