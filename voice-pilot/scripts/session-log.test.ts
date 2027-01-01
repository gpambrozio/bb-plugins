import { describe, expect, it } from "vitest";

import { type LogEntry, PAUSED, askedAgain, carriedOut, firstAfter, heard, inLatinLetters, notConfirmed, paused, proposed, said, sessionSince, toldBy, writtenDown, yes } from "./session-log.ts";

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
      proposed: [],
      yes: [],
      done: [],
      notConfirmed: [],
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
      proposed: [],
      yes: [],
      done: [],
      notConfirmed: [],
      errors: ["Speech did not end"],
      ending: null,
    });
  });

  it("keeps the read-backs, the yeses and what became of each apart from what was looked up and heard", () => {
    expect(toldBy(ACTIONS)).toEqual({
      said: ["Pin Launch plan in Acme Web?", "Pinned.", "Pin Launch plan in Acme Web?", "I did not catch that. Please answer in a few words. Pin Launch plan in Acme Web?", "Nothing was done."],
      heard: ["Pin the Launch plan thread.", "Yes.", "Pin the Launch plan thread.", "Ja."],
      paused: [],
      ignored: ["Um."],
      lookups: ["find_threads"],
      proposed: ["Pin Launch plan in Acme Web?", "Pin Launch plan in Acme Web?"],
      yes: ["Yes."],
      done: ["Done: Pinned.", "Not done: bb did not answer."],
      notConfirmed: ["The answer was not clear, twice."],
      errors: [],
      ending: null,
    });
  });
});

/** A read-back taken with a yes, and one answered unclearly twice: the entries server/core writes for a proposal. */
const ACTIONS: LogEntry[] = [
  entry(1, "heard", "Heard", "Pin the Launch plan thread."),
  entry(2, "lookup", "Looked up", "find_threads"),
  entry(3, "lookup", "Proposed", "Pin Launch plan in Acme Web?"),
  entry(4, "said", "Said", "Pin Launch plan in Acme Web?"),
  entry(5, "heard", "Heard", "Yes."),
  entry(6, "heard", "Yes", "Yes."),
  entry(7, "session", "Done", "Pinned."),
  entry(8, "said", "Said", "Pinned."),
  entry(9, "heard", "Heard", "Pin the Launch plan thread."),
  entry(10, "lookup", "Proposed", "Pin Launch plan in Acme Web?"),
  entry(11, "said", "Said", "Pin Launch plan in Acme Web?"),
  entry(12, "heard", "Heard", "Ja."),
  entry(13, "said", "Said", "I did not catch that. Please answer in a few words. Pin Launch plan in Acme Web?"),
  entry(14, "ignored", "Ignored", "Um."),
  entry(15, "session", "Not confirmed", "The answer was not clear, twice."),
  entry(16, "said", "Said", "Nothing was done."),
  entry(17, "session", "Not done", "bb did not answer."),
];

describe("a proposal in a session's log", () => {
  it("is found by its read-back, its yes, its outcome and its being dropped", () => {
    expect(ACTIONS.filter(proposed).map((each) => each.seq)).toEqual([3, 10]);
    expect(ACTIONS.filter(yes).map((each) => each.seq)).toEqual([6]);
    expect(ACTIONS.filter(carriedOut).map((each) => each.seq)).toEqual([7, 17]);
    expect(ACTIONS.filter(notConfirmed).map((each) => each.seq)).toEqual([15]);
    expect(firstAfter(ACTIONS, 11, askedAgain)?.seq).toBe(13);
    expect(ACTIONS.filter(askedAgain)).toHaveLength(1);
  });

  it("does not take a lookup for a proposal, or the end of a session for an outcome", () => {
    expect(LOG.filter(proposed)).toEqual([]);
    expect(LOG.filter(carriedOut)).toEqual([]);
    expect(LOG.filter(notConfirmed)).toEqual([]);
  });

  it("tells how an answer was written down: as words, as words taken for a yes, as a filler, or as nothing", () => {
    expect(firstAfter(ACTIONS, 4, writtenDown)?.seq).toBe(5);
    expect(firstAfter(ACTIONS, 11, writtenDown)?.text).toBe("Ja.");
    expect(firstAfter(ACTIONS, 13, writtenDown)).toMatchObject({ title: "Ignored", text: "Um." });
    expect(firstAfter(LOG, 8, writtenDown)).toMatchObject({ title: "Heard words that could not be written down", text: null });
    // A log that has only the "Yes" entry for a yes still tells its words.
    expect(firstAfter([entry(1, "heard", "Yes", "Yeah.")], 0, writtenDown)?.text).toBe("Yeah.");
    expect(firstAfter([entry(1, "heard", "Stopped for what was said"), entry(2, "said", "Said", "Hello.")], 0, writtenDown)).toBeNull();
  });

  it("counts the words of a yes once among what was heard", () => {
    expect(ACTIONS.filter(heard).map((each) => each.seq)).toEqual([1, 5, 9, 12]);
  });
});
