import { describe, expect, it } from "vitest";

import { awaitingWords, committed, noUtterances, since, speechStarted, transcribed, transcriptFailed, type Utterances } from "./utterances";

const ids = (list: { itemId: string }[]): string[] => list.map((utterance) => utterance.itemId);

it("starts with nothing said", () => {
  expect(noUtterances).toEqual({ byId: {}, order: [] });
  expect(awaitingWords(noUtterances)).toEqual([]);
  expect(since(noUtterances, 0)).toEqual([]);
});

it("keeps one entry per audio item, from the start of speech to its words", () => {
  let u = speechStarted(noUtterances, "i1", 10);
  expect(u.byId.i1).toEqual({ itemId: "i1", startedAt: 10, committedAt: null, text: null, failed: false, own: false, used: false });
  u = committed(u, "i1", 20);
  u = transcribed(u, "i1", "Stop the login thread.");
  expect(u.byId.i1).toEqual({ itemId: "i1", startedAt: 10, committedAt: 20, text: "Stop the login thread.", failed: false, own: false, used: false });
  expect(u.order).toEqual(["i1"]);
});

it("a stretch keeps its first beginning: told again it does not move, and told only after its commit it is not believed", () => {
  const begun = speechStarted(noUtterances, "i1", 10);
  expect(speechStarted(begun, "i1", 500)).toBe(begun);
  const late = speechStarted(committed(noUtterances, "i1", 20), "i1", 500);
  expect(late.byId.i1.startedAt).toBeNull();
  expect(speechStarted(noUtterances, "constructor", 10).byId.constructor).toMatchObject({ startedAt: 10 });
});

it("a transcript joins its utterance by item id whatever order they arrive in", () => {
  const commitFirst = transcribed(committed(noUtterances, "i1", 20), "i1", "yes");
  const wordsFirst = committed(transcribed(noUtterances, "i1", "yes"), "i1", 20);
  expect(wordsFirst).toEqual(commitFirst);
  expect(wordsFirst.byId.i1).toEqual({ itemId: "i1", startedAt: null, committedAt: 20, text: "yes", failed: false, own: false, used: false });
  expect(wordsFirst.order).toEqual(["i1"]);
});

it("a transcript goes to its own item when a later one was committed meanwhile", () => {
  let u = committed(noUtterances, "i1", 20);
  u = committed(u, "i2", 30);
  u = transcribed(u, "i2", "second");
  u = transcribed(u, "i1", "first");
  expect(since(u, 0).map((utterance) => utterance.text)).toEqual(["first", "second"]);
});

describe("awaitingWords", () => {
  it("holds a committed item until its words arrive", () => {
    const u = committed(noUtterances, "i1", 20);
    expect(ids(awaitingWords(u))).toEqual(["i1"]);
    expect(awaitingWords(transcribed(u, "i1", "yes"))).toEqual([]);
  });

  it("a failed transcript is not awaited", () => {
    const u = transcriptFailed(committed(noUtterances, "i1", 20), "i1");
    expect(awaitingWords(u)).toEqual([]);
    expect(u.byId.i1).toEqual({ itemId: "i1", startedAt: null, committedAt: 20, text: null, failed: true, own: false, used: false });
  });

  it("a failure that arrives before the commit is not awaited either", () => {
    expect(awaitingWords(committed(transcriptFailed(noUtterances, "i1"), "i1", 20))).toEqual([]);
  });

  it("does not await speech that is not committed yet", () => {
    expect(awaitingWords(speechStarted(noUtterances, "i1", 10))).toEqual([]);
  });

  it("words that are empty have arrived", () => {
    expect(awaitingWords(transcribed(committed(noUtterances, "i1", 20), "i1", ""))).toEqual([]);
  });

  it("gives each with the time it was committed, which its deadline runs from", () => {
    const waiting = awaitingWords(committed(noUtterances, "i1", 20));
    const at: number[] = waiting.map((utterance) => utterance.committedAt);
    expect(at).toEqual([20]);
  });

  it("lists every item still waiting, in the order they were said", () => {
    let u = committed(noUtterances, "i1", 20);
    u = committed(u, "i2", 30);
    u = committed(u, "i3", 40);
    u = transcribed(u, "i2", "yes");
    expect(ids(awaitingWords(u))).toEqual(["i1", "i3"]);
  });
});

describe("since", () => {
  let u: Utterances = committed(noUtterances, "i1", 20);
  u = committed(u, "i2", 30);
  u = speechStarted(u, "i3", 35);

  it("gives what was committed after a moment, oldest first", () => {
    expect(ids(since(u, 0))).toEqual(["i1", "i2"]);
    expect(ids(since(u, 20))).toEqual(["i2"]);
    expect(since(u, 30)).toEqual([]);
  });

  it("leaves out speech that is not committed", () => {
    expect(ids(since(u, 0))).not.toContain("i3");
  });

  it("orders by when each was committed, not by when it was first seen", () => {
    let seenOutOfOrder = transcribed(noUtterances, "i2", "second");
    seenOutOfOrder = committed(seenOutOfOrder, "i1", 20);
    seenOutOfOrder = committed(seenOutOfOrder, "i2", 30);
    expect(ids(since(seenOutOfOrder, 0))).toEqual(["i1", "i2"]);
  });
});

it("changes nothing it was given", () => {
  const before = committed(noUtterances, "i1", 20);
  const copy = structuredClone(before);
  transcribed(before, "i1", "yes");
  transcriptFailed(before, "i1");
  speechStarted(before, "i2", 30);
  committed(before, "i2", 40);
  expect(before).toEqual(copy);
  expect(noUtterances).toEqual({ byId: {}, order: [] });
});

it("an item id that is also a property of every object gets an entry like any other", () => {
  const u = committed(noUtterances, "constructor", 20);
  expect(u.byId.constructor).toEqual({ itemId: "constructor", startedAt: null, committedAt: 20, text: null, failed: false, own: false, used: false });
  expect(ids(awaitingWords(u))).toEqual(["constructor"]);
});
