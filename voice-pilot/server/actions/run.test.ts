import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ActionId, ActionOutcome, Proposal } from "../catalog/types";
import { newHandles } from "../reading/handles";
import { FakeActions, FakeBbReads } from "../testing/fakes";
import { type ToolContext, runTool } from "../tools/run";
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

/** The whole outcome of an action that was done: what is said, and what would undo it. */
const did = (sentence: string, undo: ActionOutcome["undo"] = null, noUndo: string | null = null) => ({ ok: true, sentence, undo, noUndo, fault: null });
/** The whole outcome of one that was not: "Not done: …", nothing to undo, and the error's own message for the log. */
const notDone = (reason: string, fault: string | null = null) => ({ ok: false, sentence: `Not done: ${reason}.`, undo: null, noUndo: null, fault });

describe("carryOut: a message, a new thread, a stop", () => {
  it("S-2: the note says the message came by voice and quotes that request's words, and only those", () => {
    expect(voiceNote(WORDS)).toBe(NOTE);
  });

  // M-9: marking a thread read is an action of its own, with its own read-back (ACT-1), so a send does not do it.
  it("CF-8: sends the text the proposal stored, with the note, and does nothing else: the thread is not marked read", async () => {
    expect(await done("send", { text: "Add tests." })).toEqual(did("Sent to Fix the login test in web."));
    expect(port.calls).toEqual([["send", { threadId: "thr_login", text: "Add tests.", note: NOTE }]]);
  });

  // I-2: a turn ends by itself and a question does not, so the voice says only what bb said the message waits for.
  it.each<["turn" | "question" | "other", string]>([
    ["turn", "Queued for Fix the login test in web: it waits for the running turn to end."],
    ["question", "Queued for Fix the login test in web: it waits until the thread's question is answered."],
    ["other", "Queued for Fix the login test in web."],
  ])("S-1: a queued message is said to wait for what bb said it waits for (%s)", async (waitsFor, sentence) => {
    port.delivery = "queued";
    port.waitsFor = waitsFor;
    expect(await done("send", { text: "Add tests." })).toEqual(did(sentence));
  });

  it("S-3: starts a new thread in the project with the request and the note", async () => {
    expect(await done("start", { threadId: null, threadTitle: null, text: "Write the release notes." })).toEqual(did("Started a new thread in web."));
    expect(port.calls).toEqual([["start", { projectId: "proj_web", text: "Write the release notes.", note: NOTE }]]);
  });

  it("S-3: stops the thread, and has nothing to undo", async () => {
    expect(await done("stop")).toEqual(did("Stopped Fix the login test in web."));
    expect(port.calls).toEqual([["stop", "thr_login"]]);
  });
});

describe("carryOut: the light actions (ACT-6)", () => {
  it("renames, says what the title was and is, and can rename back", async () => {
    expect(await done("rename", { text: "Login error path" })).toEqual(
      // Of what would undo it, only what propose reads: the action, the thread and the text. The names are bb's, read anew.
      did("Renamed: it was Fix the login test, it is now Login error path.", { action: "rename", threadId: "thr_login", threadTitle: null, projectId: null, projectName: null, text: "Fix the login test" }),
    );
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
    // M-3: propose trims a title, so what undo wrote would not be the title bb had.
    ["spaces at its ends", "  Padded title ", "Padded title"],
    ["a character that is not said", "Do\u{200B}cs", "Do\u{200B}cs"],
  ])("an old title that could not be read back as it would be written (%s) is said, and the outcome says that it cannot be undone", async (_, old, said) => {
    reads.rows[0].title = old;
    // M-3: "There is nothing to undo." would not be so: something was done, and the voice cannot put it back.
    expect(await done("rename", { text: "New" })).toEqual(did(`Renamed: it was ${said}, it is now New.`, null, "That rename cannot be undone by voice."));
  });

  it("renames nothing when the thread is gone, or bb cannot be read for its title", async () => {
    reads.rows = [];
    expect(await done("rename", { text: "New" })).toEqual(notDone("that thread is no longer there"));
    reads.unreadable = new Error("HTTP 503: bb is restarting");
    expect(await done("rename", { text: "New" })).toEqual(notDone("bb answered: bb is restarting", "HTTP 503: bb is restarting"));
    expect(port.calls).toEqual([]);
  });

  it.each<[ActionId, string, string, ActionId]>([
    ["pin", "pin", "Pinned Fix the login test in web.", "unpin"],
    ["unpin", "unpin", "Unpinned Fix the login test in web.", "pin"],
    ["mark_read", "markRead", "Marked Fix the login test in web as read.", "mark_unread"],
    ["mark_unread", "markUnread", "Marked Fix the login test in web as unread.", "mark_read"],
  ])("%s: one call, what was done, and its inverse to undo", async (action, call, sentence, inverse) => {
    expect(await done(action)).toEqual(did(sentence, { action: inverse, threadId: "thr_login", threadTitle: null, projectId: null, projectName: null, text: null }));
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
    expect(await done(action, fields)).toEqual(notDone("bb answered: The thread is archived", "HTTP 409: The thread is archived."));
  });

  it("P-8: bb's reason is said plain: no id, no path, no address, one line, and not at length", async () => {
    port.fails.set("stop", new Error('HTTP 500: thr_abc123 at /Users/someone/bb/data\nsee "https://example.com/x"'));
    expect((await done("stop")).sentence).toBe("Not done: bb answered: an id at a path see 'a link'.");
    port.fails.set("stop", new Error(`HTTP 500: ${"word ".repeat(100)}`));
    const { sentence } = await done("stop");
    expect(sentence.length).toBeLessThan(240);
    expect(sentence.endsWith("….")).toBe(true);
  });

  it("says so when bb refused and gave no reason", async () => {
    for (const refusal of ["HTTP 500: ", "HTTP 502"]) {
      port.fails.set("pin", new Error(refusal));
      expect(await done("pin")).toEqual(notDone("bb gave no reason", refusal));
    }
  });

  // M-8: only what bb answered is bb's to quote. An error of the plugin's own is JavaScript's words, not for speech.
  it.each<[string, unknown, string]>([
    ["a fault of the plugin's own", new TypeError("Cannot read properties of undefined (reading 'rows')"), "Cannot read properties of undefined (reading 'rows')"],
    ["a failure that never reached bb", new Error("fetch failed"), "fetch failed"],
    ["an error that says nothing", new RangeError(""), "RangeError"],
    ["something that is no error", "nope", "nope"],
  ])("what failed without bb's answer (%s) is not said in its own words, and the outcome keeps them for the log", async (_, thrown, fault) => {
    port.fails.set("pin", thrown);
    expect(await done("pin")).toEqual(notDone("it could not be carried out", fault));
  });

  it("the same for a fault while a rename reads what the title was: nothing is renamed", async () => {
    reads.unreadable = new TypeError("Cannot read properties of undefined (reading 'rows')");
    expect(await done("rename", { text: "New" })).toEqual(notDone("it could not be carried out", "Cannot read properties of undefined (reading 'rows')"));
    expect(port.calls).toEqual([]);
  });

  it("a reason the port words itself is said as it is", async () => {
    port.fails.set("stop", new NotDone("bb has not confirmed the stop yet"));
    expect(await done("stop")).toEqual(notDone("bb has not confirmed the stop yet"));
  });

  it.each<[ActionId, Partial<Proposal>]>([
    ["send", { threadId: null }],
    ["send", { text: null }],
    ["start", { projectId: null, text: "Go." }],
    ["rename", { text: null }],
    ["stop", { threadId: null }],
  ])("a proposal that lacks what %s needs does nothing", async (action, fields) => {
    expect(await done(action, fields)).toEqual(notDone("the proposal was not whole"));
    expect(port.calls).toEqual([]);
  });

  // M-10: the yes was for now. Once the action's time is up or the session has ended, whoever asked says so, and
  // nothing is written to bb after that, however late a read comes back.
  it.each(ALL)("%s: asks whether it is still wanted before it changes bb, and writes nothing when it is not", async (action, _call, fields) => {
    expect(await carryOut(port, proposal(action, fields), reads, () => false)).toEqual(notDone("it was no longer wanted"));
    expect(port.calls).toEqual([]);
  });

  it("a rename asks after it has read what the title was: a read that outlasts the action's time renames nothing", async () => {
    let wanted = true;
    vi.spyOn(reads, "threads").mockImplementation(async () => {
      wanted = false;
      return { rows: [...reads.rows], complete: true };
    });
    expect(await carryOut(port, proposal("rename", { text: "New" }), reads, () => wanted)).toEqual(notDone("it was no longer wanted"));
    expect(port.calls).toEqual([]);
  });

  it.each(ALL)("%s: asks once, before its one call, and carries out what is still wanted", async (action, call, fields) => {
    const callsWhenAsked: number[] = [];
    const outcome = await carryOut(port, proposal(action, fields), reads, () => {
      callsWhenAsked.push(port.calls.length);
      return true;
    });
    expect(outcome.ok).toBe(true);
    expect(callsWhenAsked).toEqual([0]);
    expect(port.calls.map(([name]) => name)).toEqual([call]);
  });

  it("an action that is in no catalog does nothing", async () => {
    expect(await done("archive" as ActionId)).toEqual(notDone("the proposal was not whole"));
    expect(port.calls).toEqual([]);
  });
});

// One proposal at a time, from the tool that makes its read-back to the port that writes: the parts are joined
// here as the session joins them, with bb played by the two fakes.
describe("from the read-back to bb", () => {
  let ctx: ToolContext;

  beforeEach(() => {
    ctx = { reads, handles: newHandles(), replies: new Map(), screen: { selected: () => ({ then: null, now: null }) }, lastDone: { undo: null } };
    ctx.handles.thread("thr_login");
  });

  /** Proposes, checks the read-back, and carries the proposal out as a yes would; the session keeps what would undo it. */
  async function yesTo(args: Record<string, unknown>, readBack: string) {
    const { control } = await runTool("propose", JSON.stringify(args), ctx, { words: WORDS, beganAt: 0 });
    if (control === null || typeof control === "string" || !("propose" in control)) throw new Error(`Nothing was proposed for ${JSON.stringify(args)}.`);
    expect(control.propose.readBack).toBe(readBack);
    const outcome = await carryOut(port, control.propose, reads);
    ctx.lastDone = { undo: outcome.undo, noUndo: outcome.noUndo };
    return outcome;
  }

  const refusal = async (args: Record<string, unknown>) => (JSON.parse((await runTool("propose", JSON.stringify(args), ctx, { words: WORDS, beganAt: 0 })).output) as { error?: string }).error;

  it("AC-CF-2: the text that was read back is the text that is sent, to the thread the read-back named", async () => {
    expect(await yesTo({ action: "send", thread: "T1", text: "  Add tests.\n" }, "The message is: Add tests. Send it to Fix the login test in web?")).toEqual(did("Sent to Fix the login test in web."));
    expect(port.calls).toEqual([["send", { threadId: "thr_login", text: "Add tests.", note: NOTE }]]);
  });

  it("ACT-6: a rename and its undo are two actions, each read back, and the undo writes the title bb had", async () => {
    const renamed = await yesTo({ action: "rename", thread: "T1", text: "Login error path" }, "Rename Fix the login test in web to Login error path?");
    expect(renamed.sentence).toBe("Renamed: it was Fix the login test, it is now Login error path.");
    reads.rows[0].title = "Login error path";
    const back = await yesTo({ action: "undo" }, "Rename Login error path in web to Fix the login test?");
    expect(back.sentence).toBe("Renamed: it was Login error path, it is now Fix the login test.");
    expect(port.calls).toEqual([
      ["rename", "thr_login", "Login error path"],
      ["rename", "thr_login", "Fix the login test"],
    ]);
  });

  it("M-3: after a rename whose old title cannot be said, undo says that it cannot be undone by voice, and nothing more is written", async () => {
    reads.rows[0].title = "See https://example.com/x";
    expect((await yesTo({ action: "rename", thread: "T1", text: "New" }, "Rename See a link in web to New?")).ok).toBe(true);
    reads.rows[0].title = "New";
    expect(await refusal({ action: "undo" })).toBe("That rename cannot be undone by voice.");
    expect(port.calls).toEqual([["rename", "thr_login", "New"]]);
  });

  it("M-2: a pin and its undo; neither is proposed again for a thread that is already so", async () => {
    expect((await yesTo({ action: "pin", thread: "T1" }, "Pin Fix the login test in web?")).sentence).toBe("Pinned Fix the login test in web.");
    reads.rows[0].pinned = true;
    expect(await refusal({ action: "pin", thread: "T1" })).toBe("It is pinned already.");
    expect((await yesTo({ action: "undo" }, "Unpin Fix the login test in web?")).sentence).toBe("Unpinned Fix the login test in web.");
    reads.rows[0].pinned = false;
    expect(await refusal({ action: "unpin", thread: "T1" })).toBe("It is not pinned.");
    expect(port.calls).toEqual([
      ["pin", "thr_login"],
      ["unpin", "thr_login"],
    ]);
  });
});
