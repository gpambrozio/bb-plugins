/**
 * The session's part in an action, played on its own: the core that waits for a yes and the tools that propose
 * are built elsewhere, so both are stood in for here. The core asks for what a test gives it at the next sign of
 * life, and the tools only keep what they were handed.
 */
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Carried } from "../actions/run";
import type { Proposal } from "../catalog/types";
import type { Effect, Event } from "../core/types";
import { type LogStore, MIGRATIONS, logStore } from "../log/store";
import { sessionConfig } from "../settings";
import { FakeBbReads, FakeClock, FakeRealtime, FakeWindow, settle } from "../testing/fakes";
import type { ToolAbout, ToolContext } from "../tools/run";
import { soundQuery } from "../../shared/sound";
import { ACTION_TIMEOUT_MS } from "./runner";
import { Sessions } from "./sessions";

const played = vi.hoisted(() => ({
  /** What the core asks for at the next sign of life. */
  effects: [] as unknown[],
  /** What the core was told of the tools and actions it asked for. */
  answers: [] as unknown[],
  /** Every tool call the session ran: its name, the session's context, and what the call is about. */
  tools: [] as Array<{ name: string; args: string; context: unknown; about: unknown }>,
}));

vi.mock("../core/step", async (original) => {
  const real = await original<typeof import("../core/step")>();
  const step: typeof real.step = (state, event) => {
    if (event.type === "tool.done" || event.type === "action.done") {
      played.answers.push(event);
      return { state, effects: [] };
    }
    const out = real.step(state, event);
    return event.type === "alive" ? { ...out, effects: [...out.effects, ...(played.effects.splice(0) as Effect[])] } : out;
  };
  return { ...real, step };
});

vi.mock("../tools/run", () => ({
  runTool: async (name: string, args: string, context: unknown, about: unknown) => {
    played.tools.push({ name, args, context, about });
    return { output: "{}", control: null };
  },
}));

const RENAME: Proposal = {
  action: "rename",
  threadId: "thr_a",
  threadTitle: "Fix the login test",
  projectId: "proj_web",
  projectName: "web",
  text: "Login error path",
  words: "Rename the login thread to Login error path.",
  readBack: "Rename Fix the login test in web to Login error path?",
  verb: "rename",
};
const BACK: Carried["undo"] = { action: "rename", threadId: "thr_a", threadTitle: "Login error path", projectId: "proj_web", projectName: "web", text: "Fix the login test" };
const RENAMED: Carried = { ok: true, sentence: "Renamed: it was Fix the login test, it is now Login error path.", undo: BACK, fault: null, noUndo: null };

let clock: FakeClock;
let sessions: Sessions;
let log: LogStore;
/** Every proposal the session handed on to be carried out, oldest first. */
let carried: Proposal[];
/** For each of them, the way it was given to ask whether it is still wanted. */
let wants: Array<() => boolean>;
/** What bb answers for the next action. */
let outcome: () => Promise<Carried>;

/** A live session: Talk, the service's acceptance, the window's sound connection. */
async function live(holderId = "w1", threadOnScreen: string | null = null): Promise<string> {
  const started = await sessions.start({ holderId, intent: 1, client: "desktop", threadOnScreen, hostId: null });
  sessions.sound(new URLSearchParams(soundQuery(started.sessionId, started.ticket))).onOpen(new FakeWindow());
  await settle();
  return started.sessionId;
}

/** The session's core asks for `effects`, and everything they lead to without the clock happens. */
async function asks(sessionId: string, ...effects: Effect[]): Promise<void> {
  played.effects.push(...effects);
  sessions.alive(sessionId);
  await settle();
}

/** The session's tools as a tool sees them: what a call was handed. */
async function toolsOf(sessionId: string): Promise<ToolContext> {
  await asks(sessionId, { type: "tool.run", callId: `call_${played.tools.length}`, name: "selected_thread", args: "{}", requestId: 1, words: "", beganAt: 0 });
  return played.tools.at(-1)?.context as ToolContext;
}

const run = (proposalId: number, proposal = RENAME): Effect => ({ type: "action.run", proposalId, proposal });
/** What the core was told of everything it asked for, and of the actions alone. */
const told = (): Event[] => played.answers as Event[];
const done = (): Event[] => told().filter((event) => event.type === "action.done");
/** A session's log as lines. */
const logged = (sessionId: string): string[] => log.entries(sessionId).map((entry) => `${entry.kind}: ${entry.title}${entry.text === null ? "" : `: ${entry.text}`}`);

beforeEach(() => {
  played.effects.length = 0;
  played.answers.length = 0;
  played.tools.length = 0;
  clock = new FakeClock();
  carried = [];
  wants = [];
  outcome = async () => RENAMED;
  const { bb } = createFakePluginHost({ pluginId: "voice-pilot" });
  const db = bb.storage.database();
  bb.storage.migrate(db, MIGRATIONS);
  log = logStore(db, (message) => {
    throw new Error(message);
  });
  let ids = 0;
  sessions = new Sessions({
    realtime: new FakeRealtime(),
    clock,
    reads: new FakeBbReads(),
    config: async () => sessionConfig({}),
    bearer: async () => "tok",
    act: (proposal, wanted) => {
      carried.push(proposal);
      wants.push(wanted);
      return outcome();
    },
    publish: () => undefined,
    warn: (message) => {
      throw new Error(message);
    },
    log,
    newId: () => `s${(ids += 1)}`,
    newTicket: () => "ticket",
  });
});

describe("a tool call", () => {
  it("is handed the request it is about: its words, and when they began", async () => {
    const sessionId = await live();
    await asks(sessionId, { type: "tool.run", callId: "call_1", name: "propose", args: '{"action":"stop"}', requestId: 4, words: "Stop the selected thread.", beganAt: 77_000 });
    expect(played.tools.map(({ name, args, about }) => ({ name, args, about }))).toEqual([
      { name: "propose", args: '{"action":"stop"}', about: { words: "Stop the selected thread.", beganAt: 77_000 } satisfies ToolAbout },
    ]);
    expect(told()).toEqual([expect.objectContaining({ type: "tool.done", callId: "call_1", output: "{}", control: null })]);
  });

  it("is handed the same context every time, and another session has its own", async () => {
    const first = await live("w1");
    const tools = await toolsOf(first);
    expect(await toolsOf(first)).toBe(tools);
    expect(tools.lastDone).toEqual({ undo: null });
    const second = await live("w2");
    expect(await toolsOf(second)).not.toBe(tools);
  });
});

describe("the thread on the holding window's screen (T-1, T-3)", () => {
  it("is none until the window says one", async () => {
    const tools = await toolsOf(await live());
    expect(tools.screen.selected(clock.now())).toEqual({ then: null, now: null });
  });

  it("starts from the thread the window's Talk named, until the window's first report", async () => {
    const before = clock.now() - 1;
    const sessionId = await live("w1", "thr_a");
    const tools = await toolsOf(sessionId);
    // The first report may be lost, or late: "the selected thread" has a meaning from the session's start.
    expect(tools.screen.selected(clock.now())).toEqual({ then: "thr_a", now: "thr_a" });
    // Nothing is known of the screen before the session.
    expect(tools.screen.selected(before)).toEqual({ then: null, now: "thr_a" });
    // The window numbers its reports from 1: each is newer than what its Talk named.
    await clock.advance(500);
    sessions.screen({ sessionId, seq: 1, threadId: null });
    expect(tools.screen.selected(clock.now())).toEqual({ then: null, now: null });
  });

  it("AC-T-1: a move after the request's words began is seen, by the time each report arrived", async () => {
    const sessionId = await live();
    const tools = await toolsOf(sessionId);
    sessions.screen({ sessionId, seq: 1, threadId: "thr_a" });
    await clock.advance(2_000);
    const beganAt = clock.now();
    await clock.advance(600);
    sessions.screen({ sessionId, seq: 2, threadId: "thr_b" });
    expect(tools.screen.selected(beganAt)).toEqual({ then: "thr_a", now: "thr_b" });
    // AC-T-2: a request that begins after the move means the thread moved to.
    await clock.advance(600);
    expect(tools.screen.selected(clock.now())).toEqual({ then: "thr_b", now: "thr_b" });
  });

  it("P-9: only the newest report counts, and a window that shows no thread says so", async () => {
    const sessionId = await live();
    const tools = await toolsOf(sessionId);
    sessions.screen({ sessionId, seq: 3, threadId: "thr_c" });
    sessions.screen({ sessionId, seq: 2, threadId: "thr_b" });
    expect(tools.screen.selected(clock.now())).toEqual({ then: "thr_c", now: "thr_c" });
    sessions.screen({ sessionId, seq: 4, threadId: null });
    expect(tools.screen.selected(clock.now())).toEqual({ then: null, now: null });
  });

  it("a report for a session that is not live does nothing, and is no other session's", async () => {
    const first = await live("w1");
    const second = await live("w2");
    const tools = await toolsOf(second);
    expect(() => sessions.screen({ sessionId: first, seq: 1, threadId: "thr_a" })).not.toThrow();
    expect(() => sessions.screen({ sessionId: "s9", seq: 1, threadId: "thr_a" })).not.toThrow();
    expect(tools.screen.selected(clock.now())).toEqual({ then: null, now: null });
  });
});

describe("what the user said yes to", () => {
  it("is carried out exactly as the core stored it, once, and the core is told what bb answered", async () => {
    const sessionId = await live();
    await asks(sessionId, run(1));
    expect(carried).toEqual([RENAME]);
    expect(carried[0]).toBe(RENAME);
    expect(done()).toEqual([expect.objectContaining({ type: "action.done", proposalId: 1, ok: true, sentence: RENAMED.sentence })]);
  });

  it('ACT-6: what would put the last action back is kept for "undo that", and nothing once the last one cannot be put back', async () => {
    const sessionId = await live();
    const tools = await toolsOf(sessionId);
    await asks(sessionId, run(1));
    expect(tools.lastDone.undo).toEqual(BACK);
    // A message cannot be taken back: after it there is nothing to undo, not the rename before it either.
    outcome = async () => ({ ok: true, sentence: "Sent to Login error path in web.", undo: null, fault: null, noUndo: null });
    await asks(sessionId, run(2, { ...RENAME, action: "send", text: "Add tests.", readBack: "The message is: Add tests. Send it to Login error path in web?", verb: "send" }));
    expect(tools.lastDone.undo).toBeNull();
    expect(carried.map((proposal) => proposal.action)).toEqual(["rename", "send"]);
  });

  it("an action that was not done leaves nothing to undo", async () => {
    const sessionId = await live();
    const tools = await toolsOf(sessionId);
    await asks(sessionId, run(1));
    outcome = async () => ({ ok: false, sentence: "Not done: that thread is gone.", undo: null, fault: null, noUndo: null });
    await asks(sessionId, run(2));
    expect(tools.lastDone.undo).toBeNull();
    expect(done().at(-1)).toMatchObject({ type: "action.done", proposalId: 2, ok: false, sentence: "Not done: that thread is gone." });
  });

  it("one that fails against its word is said as not done, and leaves nothing to undo", async () => {
    const sessionId = await live();
    const tools = await toolsOf(sessionId);
    await asks(sessionId, run(1));
    outcome = async () => {
      throw new Error("HTTP 500");
    };
    await asks(sessionId, run(2));
    expect(done().at(-1)).toMatchObject({ type: "action.done", proposalId: 2, ok: false, sentence: "Not done: it could not be carried out." });
    // What became of it in bb is not known, so "that" is no longer the rename before it.
    expect(tools.lastDone.undo).toBeNull();
  });

  it('while an action is unanswered "undo that" means nothing: not the action before it', async () => {
    const sessionId = await live();
    const tools = await toolsOf(sessionId);
    await asks(sessionId, run(1));
    expect(tools.lastDone.undo).toEqual(BACK);
    outcome = () => new Promise<Carried>(() => undefined);
    await asks(sessionId, run(2, { ...RENAME, action: "mark_unread", text: null, readBack: "Mark Login error path in web as unread?", verb: "mark" }));
    expect(tools.lastDone.undo).toBeNull();
  });

  it("one bb answers only after the time limit: nobody knew, the log keeps what bb did after all, and it can be undone once it is there", async () => {
    const sessionId = await live();
    const tools = await toolsOf(sessionId);
    let answer: (outcome: Carried) => void = () => undefined;
    outcome = () => new Promise<Carried>((resolve) => (answer = resolve));
    played.effects.push(run(1));
    sessions.alive(sessionId);
    // Signs of life go on meanwhile, as the window's do.
    for (let waited = 0; waited < ACTION_TIMEOUT_MS; waited += 10_000) {
      await clock.advance(10_000);
      sessions.alive(sessionId);
    }
    expect(done()).toEqual([expect.objectContaining({ type: "action.done", proposalId: 1, ok: null, sentence: "bb did not answer in time, so it may or may not have been done. Look in bb before asking again." })]);
    expect(tools.lastDone.undo).toBeNull();
    expect(logged(sessionId).at(-1)).toBe("error: An action took too long: rename had not been answered after 20 seconds.");
    answer(RENAMED);
    await settle();
    // The voice has said its one sentence. What bb did after all is in the log (D-1), and is what "undo that" now means.
    expect(done()).toHaveLength(1);
    expect(logged(sessionId).at(-1)).toBe(`session: An action bb answered late: ${RENAMED.sentence}`);
    expect(tools.lastDone.undo).toEqual(BACK);
  });

  it("one bb answers after the session ended is no longer wanted from the ending on, and is kept in that session's log, after its ending", async () => {
    const sessionId = await live();
    let answer: (outcome: Carried) => void = () => undefined;
    outcome = () => new Promise<Carried>((resolve) => (answer = resolve));
    await asks(sessionId, run(1));
    expect(wants.map((wanted) => wanted())).toEqual([true]);
    sessions.intent({ sessionId, seq: 1, action: "end" });
    await settle();
    // What carries it out asks this before it changes anything in bb: after End nothing is to begin.
    expect(wants.map((wanted) => wanted())).toEqual([false]);
    expect(logged(sessionId).at(-1)).toBe("session: Voice ended: ended by you");
    answer(RENAMED);
    await settle();
    expect(done()).toEqual([]);
    expect(logged(sessionId).slice(-2)).toEqual(["session: Voice ended: ended by you", `session: An action bb answered late: ${RENAMED.sentence}`]);
  });

  it("one bb answers after the plugin stopped is written nowhere: bb has closed the plugin's database", async () => {
    const sessionId = await live();
    let answer: (outcome: Carried) => void = () => undefined;
    outcome = () => new Promise<Carried>((resolve) => (answer = resolve));
    await asks(sessionId, run(1));
    sessions.dispose();
    const before = logged(sessionId);
    expect(before.at(-1)).toBe("session: Voice ended: the plugin stopped");
    const append = vi.spyOn(log, "append");
    answer(RENAMED);
    await settle();
    expect(append).not.toHaveBeenCalled();
    expect(logged(sessionId)).toEqual(before);
  });
});
