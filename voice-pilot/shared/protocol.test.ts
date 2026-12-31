import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  cardTitle,
  ClientSchema,
  END_REASONS,
  EndReasonSchema,
  endingSentence,
  LOG_KINDS,
  LogKindSchema,
  PhaseSchema,
  SESSION_CHANNEL,
  SessionViewSchema,
  SignalSchema,
  type Phase,
  type SessionView,
  type Signal,
} from "./protocol";

const view = (phase: Phase): SessionView => ({ sessionId: "s", holderId: "h", phase, startedAt: 0 });

describe("cardTitle", () => {
  it("names each live state", () => {
    expect(cardTitle(view({ kind: "connecting" }))).toBe("Voice Pilot · Connecting");
    expect(cardTitle(view({ kind: "live", muted: false, activity: "listening" }))).toBe("Voice Pilot · Listening");
    expect(cardTitle(view({ kind: "live", muted: false, activity: "hearing-you" }))).toBe("Voice Pilot · Hearing you");
    expect(cardTitle(view({ kind: "live", muted: false, activity: "speaking" }))).toBe("Voice Pilot · Speaking");
    expect(cardTitle(view({ kind: "live", muted: true, activity: "listening" }))).toBe("Voice Pilot · Muted");
  });

  it.each(["listening", "hearing-you", "speaking"] as const)("SE-6: muted wins over %s", (activity) => {
    expect(cardTitle(view({ kind: "live", muted: true, activity }))).toBe("Voice Pilot · Muted");
  });

  it("names the two states a pause brings", () => {
    expect(cardTitle(view({ kind: "paused", why: "a phone call" }))).toBe("Voice Pilot · Paused");
    expect(cardTitle(view({ kind: "coming-back" }))).toBe("Voice Pilot · Coming back");
  });

  it("says why it ended, as F-1 words it", () => {
    expect(cardTitle(view({ kind: "ended", reason: "a new session took over" }))).toBe("Voice ended: a new session took over.");
  });

  it.each(END_REASONS)("F-1: an ending by %j shows that reason", (reason) => {
    expect(cardTitle(view({ kind: "ended", reason }))).toBe(`Voice ended: ${reason}.`);
  });
});

describe("the ending reasons", () => {
  it("has the eight reasons of F-1 and no other", () => expect(END_REASONS).toHaveLength(8));

  it("F-1: words them as the product does", () => {
    expect([...END_REASONS]).toEqual([
      "ended by you",
      "ended by voice",
      "quiet for ten minutes",
      "paused for thirty minutes",
      "the app stopped answering",
      "a new session took over",
      "the connection was lost",
      "the plugin stopped",
    ]);
  });

  it("words an ending nothing gave a reason for without one, and never as a session", () => {
    expect(endingSentence(null)).toBe("Voice ended.");
    expect(endingSentence("the plugin stopped")).toBe("Voice ended: the plugin stopped.");
  });

  it("refuses a reason F-1 does not have", () => {
    expect(EndReasonSchema.safeParse("the plugin stopped").success).toBe(true);
    expect(EndReasonSchema.safeParse("ended").success).toBe(false);
  });
});

describe("the schemas", () => {
  const phases: Phase[] = [
    { kind: "connecting" },
    { kind: "live", muted: false, activity: "hearing-you" },
    { kind: "paused", why: "a phone call" },
    { kind: "coming-back" },
    { kind: "ended", reason: "ended by you" },
  ];

  it.each(phases)("takes the phase $kind as it is", (phase) => {
    expect(PhaseSchema.parse(phase)).toEqual(phase);
    expect(SessionViewSchema.parse(view(phase))).toEqual(view(phase));
  });

  it("refuses a phase it does not know, and a live phase with an unknown activity", () => {
    expect(PhaseSchema.safeParse({ kind: "thinking" }).success).toBe(false);
    expect(PhaseSchema.safeParse({ kind: "live", muted: false, activity: "thinking" }).success).toBe(false);
    expect(PhaseSchema.safeParse({ kind: "ended", reason: "no reason" }).success).toBe(false);
  });

  it("takes both signals a window gets", () => {
    const signals: Signal[] = [
      { kind: "view", view: view({ kind: "connecting" }) },
      { kind: "mute", sessionId: "s", muted: true },
    ];
    for (const signal of signals) expect(SignalSchema.parse(signal)).toEqual(signal);
    expect(SignalSchema.safeParse({ kind: "unmute", sessionId: "s" }).success).toBe(false);
  });

  it("knows the three kinds of window", () => {
    expect(ClientSchema.options).toEqual(["desktop", "browser", "phone"]);
    expect(ClientSchema.safeParse("watch").success).toBe(false);
  });

  it("knows the six kinds of log entry", () => {
    expect([...LOG_KINDS]).toEqual(["heard", "ignored", "said", "lookup", "session", "error"]);
    expect(LogKindSchema.safeParse("said").success).toBe(true);
    expect(LogKindSchema.safeParse("thought").success).toBe(false);
  });
});

it("publishes on one channel", () => expect(SESSION_CHANNEL).toBe("session"));

it("imports only zod, because the app loads this module at run time", () => {
  const source = readFileSync(fileURLToPath(new URL("./protocol.ts", import.meta.url)), "utf8");
  const imported = [...source.matchAll(/\bfrom\s+"([^"]+)"/g)].map((match) => match[1]);
  expect(imported).toEqual(["zod"]);
});
