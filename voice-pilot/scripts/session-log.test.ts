import { describe, expect, it } from "vitest";

import { type LogEntry, PAUSED, firstAfter, heard, inLatinLetters, paused, said, sessionSince, toldBy } from "./session-log.ts";

const entry = (seq: number, kind: string, title: string, text: string | null = null): LogEntry => ({ seq, at: 1_000 + seq, kind, title, text });

const LOG: LogEntry[] = [
  entry(1, "said", "Said", "One thread is waiting on you."),
  entry(2, "heard", "Heard", "What's going on?"),
  entry(3, "lookup", "Looked up", "briefing"),
  entry(4, "said", "Said", "Deploy the site is waiting."),
  entry(5, "ignored", PAUSED, null),
  entry(6, "ignored", PAUSED, "Hmm."),
  entry(7, "ignored", "Ignored", "Um."),
  entry(8, "heard", "Heard", "Stop."),
  entry(9, "heard", "Heard words that could not be written down", null),
  entry(10, "error", "A reply failed", "server_error"),
  entry(11, "session", "Voice ended", "ended by voice"),
];

describe("the session a Talk became", () => {
  const session = (id: string) => ({ id, startedAt: 1, endedAt: null, reason: null });

  it("is the newest one the log did not know before the tap", () => {
    expect(sessionSince([session("c"), session("b"), session("a")], ["a", "b"])?.id).toBe("c");
    expect(sessionSince([session("d"), session("c"), session("a")], ["a"])?.id).toBe("d");
  });

  it("is none while the log knows only earlier sessions", () => {
    expect(sessionSince([session("b"), session("a")], ["a", "b"])).toBeNull();
    expect(sessionSince([], [])).toBeNull();
  });
});

describe("waiting on a session's log", () => {
  it("finds the first matching entry after a place in the log, and none before it", () => {
    expect(firstAfter(LOG, 0, said)?.seq).toBe(1);
    expect(firstAfter(LOG, 1, said)?.seq).toBe(4);
    expect(firstAfter(LOG, 4, said)).toBeNull();
    expect(firstAfter(LOG, 2, heard)?.text).toBe("Stop.");
  });

  it("tells a pause for a sound that was not speech from other ignored sounds", () => {
    expect(firstAfter(LOG, 0, paused)?.seq).toBe(5);
    expect(LOG.filter(paused)).toHaveLength(2);
  });

  it("counts words that could not be written down as heard, and not what the voice said", () => {
    expect(LOG.filter(heard).map((each) => each.seq)).toEqual([2, 8, 9]);
    expect(LOG.filter(said).map((each) => each.seq)).toEqual([1, 4]);
  });
});

describe("the letters words were written down in", () => {
  it("are Latin ones for English, with its digits and marks", () => {
    expect(inLatinLetters("Stop.")).toBe(true);
    expect(inLatinLetters("What's going on — at 5, café?")).toBe(true);
    expect(inLatinLetters("")).toBe(true);
  });

  it("are not when a word was taken for another language", () => {
    expect(inLatinLetters("ストップ")).toBe(false);
    expect(inLatinLetters("스톱")).toBe(false);
    expect(inLatinLetters("Stop стоп")).toBe(false);
  });
});

describe("what a session's log told", () => {
  it("keeps each kind's words in order, and the ending", () => {
    expect(toldBy(LOG)).toEqual({
      said: ["One thread is waiting on you.", "Deploy the site is waiting."],
      heard: ["What's going on?", "Stop.", null],
      paused: [null, "Hmm."],
      ignored: ["Um."],
      lookups: ["briefing"],
      errors: ["A reply failed: server_error"],
      ending: "ended by voice",
    });
  });

  it("has no ending for a session that is still going, and says an error without a text by its title", () => {
    expect(toldBy([entry(1, "said", "Said", "Hello."), entry(2, "error", "Speech did not end")])).toEqual({
      said: ["Hello."],
      heard: [],
      paused: [],
      ignored: [],
      lookups: [],
      errors: ["Speech did not end"],
      ending: null,
    });
  });
});
