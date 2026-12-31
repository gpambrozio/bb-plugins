import { beforeEach, describe, expect, it } from "vitest";

import type { ActionId, Proposal } from "../catalog/types";
import { FakeActions, FakeBbReads } from "../testing/fakes";
import type { ActionsPort } from "./port";
import { NotDone, carryOut, voiceNote } from "./run";

const WORDS = "tell the login thread to add tests";
const NOTE = "This message came by voice through Voice Pilot. The user's words were: “tell the login thread to add tests”";

let port: FakeActions;
let reads: FakeBbReads;

beforeEach(() => {
  port = new FakeActions();
  reads = new FakeBbReads();
  reads.thread({ id: "thr_login", title: "Fix the login test" });
});

/** A proposal as the propose tool stores it, for the thread "Fix the login test" in "web". */
function proposal(action: ActionId, fields: Partial<Proposal> = {}): Proposal {
  return {
    action,
    threadId: "thr_login",
    threadTitle: "Fix the login test",
    projectId: "proj_web",
    projectName: "web",
    text: null,
    words: WORDS,
    readBack: "A read-back.",
    verb: "do",
    ...fields,
  };
}

const done = (action: ActionId, fields: Partial<Proposal> = {}) => carryOut(port, proposal(action, fields), reads);

describe("carryOut: a message, a new thread, a stop", () => {
  it("S-2: the note says the message came by voice and quotes that request's words, and only those", () => {
    expect(voiceNote(WORDS)).toBe(NOTE);
  });

  it("AC-CF-2: sends exactly the text that was read back, with the note, and then marks the thread read", async () => {
    expect(await done("send", { text: "Add tests." })).toEqual({ ok: true, sentence: "Sent to Fix the login test in web.", undo: null });
    expect(port.calls).toEqual([
      ["send", { threadId: "thr_login", text: "Add tests.", note: NOTE }],
      ["markRead", "thr_login"],
    ]);
  });

  // I-2: a turn ends by itself and a question does not, so the voice says only what bb said the message waits for.
  it.each<["turn" | "question" | "other", string]>([
    ["turn", "Queued for Fix the login test in web: it waits for the running turn to end."],
    ["question", "Queued for Fix the login test in web: it waits until the thread's question is answered."],
    ["other", "Queued for Fix the login test in web."],
  ])("S-1: a queued message is said to wait for what bb said it waits for (%s)", async (waitsFor, sentence) => {
    port.delivery = "queued";
    port.waitsFor = waitsFor;
    expect(await done("send", { text: "Add tests." })).toEqual({ ok: true, sentence, undo: null });
  });

  it("a message that went is sent, whatever became of marking its thread read", async () => {
    port.fails.set("markRead", new Error("HTTP 500: no"));
    expect(await done("send", { text: "Add tests." })).toMatchObject({ ok: true, sentence: "Sent to Fix the login test in web." });
  });

  it("P-7: says that the message went as soon as bb answered the send, though marking the thread read never answers", async () => {
    port.hangs.add("markRead");
    expect(await done("send", { text: "Add tests." })).toMatchObject({ ok: true, sentence: "Sent to Fix the login test in web." });
    expect(port.calls.map(([call]) => call)).toEqual(["send", "markRead"]);
  });

  it("S-3: starts a new thread in the project with the request and the note", async () => {
    expect(await done("start", { threadId: null, threadTitle: null, text: "Write the release notes." })).toEqual({
      ok: true,
      sentence: "Started a new thread in web.",
      undo: null,
    });
    expect(port.calls).toEqual([["start", { projectId: "proj_web", text: "Write the release notes.", note: NOTE }]]);
  });

  it("S-3: stops the thread, and has nothing to undo", async () => {
    expect(await done("stop")).toEqual({ ok: true, sentence: "Stopped Fix the login test in web.", undo: null });
    expect(port.calls).toEqual([["stop", "thr_login"]]);
  });
});

describe("carryOut: the light actions (ACT-6)", () => {
  it("renames, says what the title was and is, and can rename back", async () => {
    expect(await done("rename", { text: "Login error path" })).toEqual({
      ok: true,
      sentence: "Renamed: it was Fix the login test, it is now Login error path.",
      undo: { action: "rename", threadId: "thr_login", threadTitle: "Login error path", projectId: "proj_web", projectName: "web", text: "Fix the login test" },
    });
    expect(port.calls).toEqual([["rename", "thr_login", "Login error path"]]);
  });

  it("the old title is the one bb has when the yes comes, not the one the read-back named", async () => {
    reads.rows[0].title = "Renamed meanwhile";
    const outcome = await done("rename", { text: "Login error path" });
    expect(outcome.sentence).toBe("Renamed: it was Renamed meanwhile, it is now Login error path.");
    expect(outcome.undo?.text).toBe("Renamed meanwhile");
  });

  it.each([
    ["none", "", "an untitled thread"],
    ["a bb id in it", "Follow thr_abc123", "Follow an id"],
    ["two lines", "One\ntwo", "One two"],
    ["more than a title may have", "t".repeat(201), `${"t".repeat(80)}…`],
  ])("an old title that could not be read back as it would be written (%s) is said, and is not offered to undo", async (_, old, said) => {
    reads.rows[0].title = old;
    expect(await done("rename", { text: "New" })).toEqual({ ok: true, sentence: `Renamed: it was ${said}, it is now New.`, undo: null });
  });

  it("renames nothing when the thread is gone, or bb cannot be read for its title", async () => {
    reads.rows = [];
    expect(await done("rename", { text: "New" })).toEqual({ ok: false, sentence: "Not done: that thread is no longer there.", undo: null });
    reads.unreadable = new Error("HTTP 503: bb is restarting");
    expect(await done("rename", { text: "New" })).toEqual({ ok: false, sentence: "Not done: bb answered: bb is restarting.", undo: null });
    expect(port.calls).toEqual([]);
  });

  it.each<[ActionId, string, string, ActionId]>([
    ["pin", "pin", "Pinned Fix the login test in web.", "unpin"],
    ["unpin", "unpin", "Unpinned Fix the login test in web.", "pin"],
    ["mark_read", "markRead", "Marked Fix the login test in web as read.", "mark_unread"],
    ["mark_unread", "markUnread", "Marked Fix the login test in web as unread.", "mark_read"],
  ])("%s: one call, what was done, and its inverse to undo", async (action, call, sentence, inverse) => {
    expect(await done(action)).toEqual({
      ok: true,
      sentence,
      undo: { action: inverse, threadId: "thr_login", threadTitle: "Fix the login test", projectId: "proj_web", projectName: "web", text: null },
    });
    expect(port.calls).toEqual([[call, "thr_login"]]);
  });
});

describe("carryOut: what fails (F-3)", () => {
  const ALL: Array<[ActionId, keyof ActionsPort, Partial<Proposal>]> = [
    ["send", "send", { text: "Add tests." }],
    ["start", "start", { threadId: null, threadTitle: null, text: "Go." }],
    ["stop", "stop", {}],
    ["rename", "rename", { text: "New" }],
    ["pin", "pin", {}],
    ["unpin", "unpin", {}],
    ["mark_read", "markRead", {}],
    ["mark_unread", "markUnread", {}],
  ];

  it.each(ALL)("%s: a failure is an outcome that says so, with nothing to undo, and is never thrown", async (action, call, fields) => {
    port.fails.set(call, new Error("HTTP 409: The thread is archived."));
    expect(await done(action, fields)).toEqual({ ok: false, sentence: "Not done: bb answered: The thread is archived.", undo: null });
  });

  it("P-8: bb's reason is said plain: no id, no path, no address, one line, and not at length", async () => {
    port.fails.set("stop", new Error('HTTP 500: thr_abc123 at /Users/someone/bb/data\nsee "https://example.com/x"'));
    expect((await done("stop")).sentence).toBe("Not done: bb answered: an id at a path see 'a link'.");
    port.fails.set("stop", new Error(`HTTP 500: ${"word ".repeat(100)}`));
    const { sentence } = await done("stop");
    expect(sentence.length).toBeLessThan(240);
    expect(sentence.endsWith("….")).toBe(true);
  });

  it("says so when bb gave no reason, or failed with something that is no error", async () => {
    port.fails.set("pin", new Error(""));
    expect((await done("pin")).sentence).toBe("Not done: bb gave no reason.");
    port.fails.set("pin", "nope");
    expect(await done("pin")).toEqual({ ok: false, sentence: "Not done: bb gave no reason.", undo: null });
  });

  it("a reason the port words itself is said as it is", async () => {
    port.fails.set("stop", new NotDone("bb has not confirmed the stop yet"));
    expect((await done("stop")).sentence).toBe("Not done: bb has not confirmed the stop yet.");
  });

  it.each<[ActionId, Partial<Proposal>]>([
    ["send", { threadId: null }],
    ["send", { text: null }],
    ["start", { projectId: null, text: "Go." }],
    ["rename", { text: null }],
    ["stop", { threadId: null }],
  ])("a proposal that lacks what %s needs does nothing", async (action, fields) => {
    expect(await done(action, fields)).toEqual({ ok: false, sentence: "Not done: the proposal was not whole.", undo: null });
    expect(port.calls).toEqual([]);
  });

  it("an action that is in no catalog does nothing", async () => {
    expect(await done("archive" as ActionId)).toEqual({ ok: false, sentence: "Not done: the proposal was not whole.", undo: null });
    expect(port.calls).toEqual([]);
  });
});
