import { describe, expect, it } from "vitest";

import {
  asked,
  audioCut,
  audioEnded,
  audioStarted,
  created,
  finished,
  heardToItsEnd,
  noSpeech,
  refused,
  replyOf,
  saidWords,
  type Reply,
  type Speech,
} from "./speech";

/** A reply the server asked for and the service started: key "k1", response "r1". */
const started = created(asked(noSpeech, { key: "k1", purpose: "request", requestId: 1, askedAt: 100, retries: 0 }), "k1", "r1");

const reply = (s: Speech, key = "k1"): Reply => {
  const found = s.byKey[key];
  if (found === undefined) throw new Error(`no reply ${key}`);
  return found;
};

it("starts with nothing said and no reply active", () => {
  expect(noSpeech).toEqual({ byKey: {}, order: [], activeKey: null });
});

describe("asking for a reply", () => {
  it("adds it with nothing said yet, and makes it the active one", () => {
    const s = asked(noSpeech, { key: "k1", purpose: "greeting", requestId: null, askedAt: 100, retries: 0 });
    expect(reply(s)).toEqual({
      key: "k1",
      responseId: null,
      purpose: "greeting",
      requestId: null,
      askedAt: 100,
      retries: 0,
      said: "",
      done: false,
      completed: false,
      audioStartedAt: null,
      heardAt: null,
      cut: false,
    });
    expect(s.order).toEqual(["k1"]);
    expect(s.activeKey).toBe("k1");
  });

  it("refuses a key it already holds", () => {
    const over = audioEnded(finished(audioStarted(started, "r1", 110), "r1", "completed"), "r1", 120);
    expect(() => asked(over, { key: "k1", purpose: "request", requestId: 2, askedAt: 200, retries: 0 })).toThrow('The reply "k1" was already asked for.');
  });

  it("refuses a second reply while one is active: the service speaks one at a time", () => {
    expect(() => asked(started, { key: "k2", purpose: "script", requestId: null, askedAt: 200, retries: 0 })).toThrow(
      'The reply "k2" was asked for while "k1" is still active.',
    );
  });
});

it("the service's response id joins the reply by its key", () => {
  expect(reply(started).responseId).toBe("r1");
  expect(created(started, "unknown", "r9")).toBe(started);
});

describe("the reply's words", () => {
  it("are what the service wrote down for it", () => {
    expect(reply(saidWords(started, "r1", "Three threads are waiting.")).said).toBe("Three threads are waiting.");
  });

  it("are all kept when the service writes a reply down in two parts", () => {
    const s = saidWords(saidWords(started, "r1", "Sure."), "r1", "Stop the login thread?");
    expect(reply(s).said).toBe("Sure. Stop the login thread?");
  });
});

describe("heard to its end", () => {
  it("a reply is heard to its end only after its audio ended", () => {
    let s = audioStarted(started, "r1", 110);
    expect(reply(s).audioStartedAt).toBe(110);
    s = finished(s, "r1", "completed");
    expect(reply(s)).toMatchObject({ done: true, completed: true, heardAt: null });
    expect(heardToItsEnd(reply(s))).toBe(false);
    s = audioEnded(s, "r1", 150);
    expect(reply(s).heardAt).toBe(150);
    expect(heardToItsEnd(reply(s))).toBe(true);
  });

  it("its sound ended when that was first told: a second report moves nothing, so the thirty seconds for a yes are not counted anew", () => {
    const ended = audioEnded(finished(audioStarted(started, "r1", 110), "r1", "completed"), "r1", 150);
    expect(audioEnded(ended, "r1", 9_000)).toBe(ended);
    const early = audioEnded(audioStarted(started, "r1", 110), "r1", 150);
    expect(reply(finished(audioEnded(early, "r1", 9_000), "r1", "completed")).heardAt).toBe(150);
  });

  it("audio that ended is not enough while the service has not reported the reply done", () => {
    const s = audioEnded(audioStarted(started, "r1", 110), "r1", 150);
    expect(heardToItsEnd(reply(s))).toBe(false);
  });

  it("a cut reply is never heard to its end", () => {
    const cleared = audioEnded(audioCut(finished(audioStarted(started, "r1", 110), "r1", "completed"), "r1"), "r1", 150);
    expect(reply(cleared)).toMatchObject({ cut: true, heardAt: null });
    expect(heardToItsEnd(reply(cleared))).toBe(false);

    const clearedFirst = finished(audioEnded(audioCut(audioStarted(started, "r1", 110), "r1"), "r1", 150), "r1", "completed");
    expect(reply(clearedFirst)).toMatchObject({ cut: true, heardAt: null });
    expect(heardToItsEnd(reply(clearedFirst))).toBe(false);

    const cancelled = audioEnded(finished(audioStarted(started, "r1", 110), "r1", "cancelled"), "r1", 150);
    expect(reply(cancelled)).toMatchObject({ done: true, completed: false, cut: true });
    expect(heardToItsEnd(reply(cancelled))).toBe(false);
  });

  it.each(["cancelled", "failed", "incomplete"])("a reply the service reports as %s is cut", (status) => {
    expect(reply(finished(started, "r1", status))).toMatchObject({ done: true, completed: false, cut: true });
  });

  it("a reply cut after its audio ended is still not counted as heard", () => {
    const s = audioCut(audioEnded(audioStarted(started, "r1", 110), "r1", 150), "r1");
    expect(heardToItsEnd(reply(finished(s, "r1", "completed")))).toBe(false);
  });

  it("a reply cut after its audio ended keeps the time its audio ended: heardAt alone does not say it was heard", () => {
    const s = finished(audioCut(audioEnded(audioStarted(started, "r1", 110), "r1", 150), "r1"), "r1", "completed");
    expect(reply(s)).toMatchObject({ heardAt: 150, cut: true, completed: true });
    expect(heardToItsEnd(reply(s))).toBe(false);
  });
});

describe("a reply reported done before its sound", () => {
  it("stays active when it completed with written words, until its sound started and ended, or was cut", () => {
    const reported = finished(saidWords(started, "r1", "Three threads are waiting."), "r1", "completed");
    expect(reported.activeKey).toBe("k1");
    const sounding = audioStarted(reported, "r1", 120);
    expect(sounding.activeKey).toBe("k1");
    expect(audioEnded(sounding, "r1", 150).activeKey).toBeNull();
    expect(audioEnded(reported, "r1", 150).activeKey).toBeNull();
    expect(audioCut(reported, "r1").activeKey).toBeNull();
  });

  it("is over at once when it wrote no words, or did not complete", () => {
    expect(finished(started, "r1", "completed").activeKey).toBeNull();
    expect(finished(saidWords(started, "r1", "Three threads"), "r1", "cancelled").activeKey).toBeNull();
  });
});

describe("which reply an event belongs to", () => {
  it("an event without a response id belongs to the active reply, and to none when no reply is active", () => {
    expect(replyOf(started, null)).toBe(reply(started));
    expect(replyOf(started, "r1")).toBe(reply(started));
    expect(replyOf(finished(started, "r1", "completed"), null)).toBeNull();
    expect(replyOf(noSpeech, null)).toBeNull();
  });

  it("an event that names a response belongs to that reply, active or not", () => {
    let s = audioEnded(finished(audioStarted(started, "r1", 110), "r1", "completed"), "r1", 150);
    s = created(asked(s, { key: "k2", purpose: "after-tool", requestId: 1, askedAt: 200, retries: 0 }), "k2", "r2");
    s = audioCut(s, "r1");
    expect(reply(s, "k1").cut).toBe(true);
    expect(reply(s, "k2").cut).toBe(false);
    expect(s.order).toEqual(["k1", "k2"]);
  });

  it("an event for a response this ledger does not hold changes nothing", () => {
    expect(saidWords(started, "r9", "words")).toBe(started);
    expect(finished(started, "r9", "completed")).toBe(started);
    expect(audioStarted(started, "r9", 110)).toBe(started);
    expect(audioEnded(started, "r9", 150)).toBe(started);
    expect(audioCut(started, "r9")).toBe(started);
  });
});

describe("the active reply", () => {
  it("stays active while its audio plays, though the service reported it done", () => {
    const s = finished(audioStarted(started, "r1", 110), "r1", "completed");
    expect(s.activeKey).toBe("k1");
  });

  it("stays active while the service has not reported it done, though its audio ended", () => {
    expect(audioEnded(audioStarted(started, "r1", 110), "r1", 150).activeKey).toBe("k1");
    expect(audioCut(audioStarted(started, "r1", 110), "r1").activeKey).toBe("k1");
  });

  it("is over once it is done and its audio ended", () => {
    expect(audioEnded(finished(audioStarted(started, "r1", 110), "r1", "completed"), "r1", 150).activeKey).toBeNull();
    expect(finished(audioEnded(audioStarted(started, "r1", 110), "r1", 150), "r1", "completed").activeKey).toBeNull();
  });

  it("is over once it is done and was cut, in either order", () => {
    expect(finished(audioCut(audioStarted(started, "r1", 110), "r1"), "r1", "cancelled").activeKey).toBeNull();
    expect(audioCut(finished(audioStarted(started, "r1", 110), "r1", "completed"), "r1").activeKey).toBeNull();
    expect(finished(audioStarted(started, "r1", 110), "r1", "cancelled").activeKey).toBeNull();
  });

  it("is over when it is done and made no sound, as a reply that only calls a tool", () => {
    expect(finished(started, "r1", "completed").activeKey).toBeNull();
  });

  it("an event for an earlier reply leaves the active one active", () => {
    let s = finished(started, "r1", "completed");
    s = created(asked(s, { key: "k2", purpose: "after-tool", requestId: 1, askedAt: 200, retries: 0 }), "k2", "r2");
    expect(audioCut(s, "r1").activeKey).toBe("k2");
  });
});

describe("a reply the service refused to make", () => {
  const waiting = asked(noSpeech, { key: "k1", purpose: "request", requestId: 1, askedAt: 100, retries: 0 });

  it("is taken out of the ledger, and no reply is active", () => {
    expect(refused(waiting, "k1")).toEqual(noSpeech);
  });

  it("can be asked for again under the same key", () => {
    const again = asked(refused(waiting, "k1"), { key: "k1", purpose: "request", requestId: 1, askedAt: 300, retries: 0 });
    expect(reply(again)).toMatchObject({ key: "k1", responseId: null, askedAt: 300, done: false });
    expect(again.order).toEqual(["k1"]);
    expect(again.activeKey).toBe("k1");
    expect(reply(created(again, "k1", "r1")).responseId).toBe("r1");
  });

  it("leaves room for another reply", () => {
    const other = asked(refused(waiting, "k1"), { key: "k2", purpose: "script", requestId: null, askedAt: 300, retries: 0 });
    expect(other.order).toEqual(["k2"]);
    expect(other.activeKey).toBe("k2");
    expect(Object.hasOwn(other.byKey, "k1")).toBe(false);
  });

  it("keeps the replies made before it, in their order", () => {
    const earlier = finished(started, "r1", "completed");
    const second = asked(earlier, { key: "k2", purpose: "after-tool", requestId: 1, askedAt: 200, retries: 0 });
    const after = refused(second, "k2");
    expect(after).toEqual(earlier);
  });

  it("changes nothing for a reply the service did create", () => {
    expect(refused(started, "k1")).toBe(started);
    const over = audioEnded(finished(audioStarted(started, "r1", 110), "r1", "completed"), "r1", 150);
    expect(refused(over, "k1")).toBe(over);
  });

  it("changes nothing for a key this ledger does not hold", () => {
    expect(refused(waiting, "k9")).toBe(waiting);
    expect(refused(noSpeech, "k1")).toBe(noSpeech);
    expect(refused(waiting, "constructor")).toBe(waiting);
  });

  it("changes nothing it was given", () => {
    const copy = structuredClone(waiting);
    refused(waiting, "k1");
    expect(waiting).toEqual(copy);
  });
});

it("changes nothing it was given", () => {
  const before = audioStarted(started, "r1", 110);
  const copy = structuredClone(before);
  saidWords(before, "r1", "words");
  finished(before, "r1", "completed");
  audioEnded(before, "r1", 150);
  audioCut(before, "r1");
  expect(before).toEqual(copy);
  expect(noSpeech).toEqual({ byKey: {}, order: [], activeKey: null });
});
