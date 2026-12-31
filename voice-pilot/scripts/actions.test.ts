import { describe, expect, it } from "vitest";

import { type Answer, compared, messagesIn, readBack, sameWords, sentMessage, threadNow, visibleTexts, yesTally } from "./actions.ts";

describe("the read-backs a run expects", () => {
  it("are worded as the catalog words them", () => {
    expect(readBack.rename("Review the pull requests", "Acme Web", "Launch plan")).toBe("Rename Review the pull requests in Acme Web to Launch plan?");
    expect(readBack.send("Add tests", "Launch plan", "Acme Web")).toBe("The message is: Add tests. Send it to Launch plan in Acme Web?");
    expect(readBack.pin("Launch plan", "Acme Web")).toBe("Pin Launch plan in Acme Web?");
    expect(readBack.unpin("Launch plan", "Acme Web")).toBe("Unpin Launch plan in Acme Web?");
    expect(readBack.markUnread("Launch plan", "Acme Web")).toBe("Mark Launch plan in Acme Web as unread?");
  });

  it("are the same as a proposed one with case, punctuation and spacing aside, and exact only letter for letter", () => {
    const expected = readBack.rename("Review the pull requests", "Acme Web", "Launch plan");
    expect(compared(expected, expected)).toEqual({ expected, proposed: expected, same: true, exact: true });
    const loose = "Rename Review the pull requests in Acme Web to launch Plan ?";
    expect(compared(expected, loose)).toEqual({ expected, proposed: loose, same: true, exact: false });
    expect(compared(expected, "Rename Deploy the site in Acme Web to Launch plan?").same).toBe(false);
    expect(compared(expected, "Pin Review the pull requests in Acme Web?").same).toBe(false);
  });

  it("are not the same as nothing: no proposal, or one without words", () => {
    const expected = readBack.pin("Launch plan", "Acme Web");
    expect(compared(expected, null)).toEqual({ expected, proposed: null, same: false, exact: false });
    expect(compared(expected, "")).toEqual({ expected, proposed: "", same: false, exact: false });
  });

  it("compare words in any letters, and not their marks", () => {
    expect(sameWords("Add tests.", "add  tests")).toBe(true);
    expect(sameWords("Add tests.", "Add the tests.")).toBe(false);
    expect(sameWords("Yes.", "はい")).toBe(false);
    expect(sameWords("...", "?")).toBe(true);
  });
});

describe("the message a send's read-back holds", () => {
  it("is what stands between the read-back's fixed words, as it was proposed", () => {
    expect(sentMessage("The message is: Add tests. Send it to Launch plan in Acme Web?")).toBe("Add tests");
    expect(sentMessage("The message is: add tests.. Send it to Launch plan in Acme Web?")).toBe("add tests.");
    expect(sentMessage("The message is: Fix it. Send it to me. Send it to Launch plan in Acme Web?")).toBe("Fix it. Send it to me");
  });

  it("is none for any other read-back, and for no read-back", () => {
    expect(sentMessage("Pin Launch plan in Acme Web?")).toBeNull();
    expect(sentMessage(null)).toBeNull();
  });
});

describe("a thread as the throwaway bb's command line shows it", () => {
  it("has its title, whether it is pinned and whether it is unread", () => {
    expect(threadNow({ thread: { id: "thr_1", title: "Launch plan", pinnedAt: null, lastReadAt: 20, latestAttentionAt: 20 } })).toEqual({ title: "Launch plan", pinned: false, unread: false });
    expect(threadNow({ thread: { title: "Launch plan", pinnedAt: 1_700, lastReadAt: 10, latestAttentionAt: 20 } })).toEqual({ title: "Launch plan", pinned: true, unread: true });
    expect(threadNow({ thread: { title: null, pinnedAt: null, lastReadAt: null, latestAttentionAt: 20 } })).toEqual({ title: null, pinned: false, unread: true });
  });

  it("says null for what the row does not tell, and guesses nothing", () => {
    expect(threadNow({ thread: { title: "Launch plan" } })).toEqual({ title: "Launch plan", pinned: null, unread: null });
    expect(threadNow({})).toEqual({ title: null, pinned: null, unread: null });
    expect(threadNow(null)).toEqual({ title: null, pinned: null, unread: null });
  });
});

describe("the messages a thread received", () => {
  const visible = { type: "text", text: "Add tests.", mentions: [] };
  const note = { type: "text", text: "This message came by voice through Voice Pilot. The user's words were: “Tell the Launch plan thread to add tests.”", mentions: [], visibility: "agent-only" };

  it("are the visible texts of the turns asked of it, and not what only the agent reads", () => {
    const events = [
      { seq: 1, type: "client/turn/requested", data: { initiator: "user", input: [{ type: "text", text: "Review the open pull requests." }] } },
      { seq: 2, type: "item/completed", data: { item: { type: "agentMessage", content: [{ type: "text", text: "Two are open." }] } } },
      { seq: 3, type: "client/turn/requested", data: { initiator: "user", input: [visible, note] } },
    ];
    expect(messagesIn(events)).toEqual(["Review the open pull requests.", "Add tests."]);
  });

  it("are read from a queue's rows the same way, wherever the parts are", () => {
    expect(visibleTexts([{ id: "q1", state: "queued", payload: { kind: "message", input: [visible, note] } }])).toEqual(["Add tests."]);
    expect(visibleTexts([])).toEqual([]);
    expect(visibleTexts("Add tests.")).toEqual([]);
  });

  it("are none in what is not a list of events", () => {
    expect(messagesIn(null)).toEqual([]);
    expect(messagesIn({ ok: false })).toEqual([]);
  });
});

describe("the yes count", () => {
  const answer = (said: string, text: string | null, outcome: Answer["outcome"], title = "Heard"): Answer => ({ said, writtenAs: text === null && title === "Heard" ? null : { title, text }, outcome });

  it("counts the plain yeses said, how each was written down, and what became of each", () => {
    const rounds = [
      { answers: [answer("Yes.", "Yes.", "taken")] },
      { answers: [answer("Yes.", "yes", "taken")] },
      { answers: [answer("Yes.", "Ja.", "asked again"), answer("Yes, pin it.", "Yes, pin it.", "taken")] },
      { answers: [answer("Yes.", null, "asked again", "Heard words that could not be written down"), answer("Yes, unpin it.", "Yes, I'm pinning it.", "not confirmed")] },
      { answers: [answer("Yes.", null, "nothing")] },
      { answers: [answer("Yes.", "Yeah.", "taken")] },
    ];
    expect(yesTally(rounds)).toEqual({
      said: 6,
      writtenAs: ["Yes.", "yes", "Ja.", null, null, "Yeah."],
      writtenAsYes: 2,
      takenAtOnce: 3,
      neededLonger: 1,
      lost: 2,
    });
  });

  it("leaves out a round with no answer, and one answered with something other than the plain yes", () => {
    const rounds = [{ answers: [] }, { answers: [answer("Yes, send it.", "Yes, send it.", "taken")] }, { answers: [answer("Um.", "Um.", "asked again", "Ignored"), answer("Um.", "Um.", "not confirmed", "Ignored")] }];
    expect(yesTally(rounds)).toEqual({ said: 0, writtenAs: [], writtenAsYes: 0, takenAtOnce: 0, neededLonger: 0, lost: 0 });
  });

  it("counts a yes written down as one and still not taken as lost: the count shows both", () => {
    expect(yesTally([{ answers: [answer("Yes.", "Yes.", "not confirmed")] }])).toEqual({ said: 1, writtenAs: ["Yes."], writtenAsYes: 1, takenAtOnce: 0, neededLonger: 0, lost: 1 });
  });
});
