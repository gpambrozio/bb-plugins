import { beforeEach, describe, expect, it } from "vitest";

import { ALIVE_TIMEOUT_MS, initial, nextWake, step } from "../core/step";
import type { Carried } from "../actions/run";
import type { Proposal } from "../catalog/types";
import type { Effect, Event, ServiceEvent } from "../core/types";
import { FakeClock, settle } from "../testing/fakes";
import type { ToolAbout, ToolResult } from "../tools/run";
import type { EndReason, LogKind, Signal } from "../../shared/protocol";
import { ACTION_TIMEOUT_MS, type Core, GREETING_TIMEOUT_MS, type Happening, Runner, type Shell, TOOL_TIMEOUT_MS } from "./runner";

/** A promise a test settles by hand. */
function deferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  let reject: (error: unknown) => void = () => undefined;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

/** A shell that records what the runner asks of it, in order, and whose tools and facts a test answers by hand. */
class RecordingShell implements Shell {
  /** Everything asked, as one line each. */
  readonly asked: string[] = [];
  readonly sent: Array<Record<string, unknown>> = [];
  readonly signals: Signal[] = [];
  readonly logged: Array<{ at: number; kind: LogKind; title: string; text: string | null }> = [];
  readonly tools: Array<{ name: string; args: string; about: ToolAbout; answer: ReturnType<typeof deferred<ToolResult>> }> = [];
  readonly acts: Array<{ proposal: Proposal; wanted: () => boolean; answer: ReturnType<typeof deferred<Carried>> }> = [];
  readonly endings: Array<{ reason: EndReason; at: number }> = [];
  facts = deferred<string>();
  /** Called with each event sent to the service, for a test that answers from inside an effect. */
  onSend: (event: Record<string, unknown>) => void = () => undefined;

  send(event: Record<string, unknown>): void {
    this.sent.push(event);
    this.asked.push(`send ${String(event.type)}`);
    this.onSend(event);
  }
  close(): void {
    this.asked.push("close");
  }
  readonly relay = {
    hold: (responseId: string) => void this.asked.push(`hold ${responseId}`),
    resume: (responseId: string) => void this.asked.push(`resume ${responseId}`),
    cut: (responseId: string) => void this.asked.push(`cut ${responseId}`),
  };
  signal(signal: Signal): void {
    this.signals.push(signal);
    this.asked.push(signal.kind === "view" ? `view ${signal.view.phase.kind}` : signal.kind === "mute" ? `mute ${signal.muted}` : `show ${signal.threadId}`);
  }
  log(entry: { at: number; kind: LogKind; title: string; text: string | null }): void {
    this.logged.push(entry);
    this.asked.push(`log ${entry.kind}: ${entry.title}`);
  }
  tool(name: string, args: string, about: ToolAbout): Promise<ToolResult> {
    const answer = deferred<ToolResult>();
    this.tools.push({ name, args, about, answer });
    this.asked.push(`tool ${name}`);
    return answer.promise;
  }
  act(proposal: Proposal, wanted: () => boolean): Promise<Carried> {
    const answer = deferred<Carried>();
    this.acts.push({ proposal, wanted, answer });
    this.asked.push(`act ${proposal.action}`);
    return answer.promise;
  }
  greetingFacts(): Promise<string> {
    this.asked.push("facts");
    return this.facts.promise;
  }
  ended(reason: EndReason, at: number): void {
    this.endings.push({ reason, at });
    this.asked.push(`ended ${reason}`);
  }

  /** The replies asked of the service, by their keys. */
  creates(): string[] {
    return this.sent.filter((event) => event.type === "response.create").map((event) => String(event.event_id));
  }
  /** What a tool call was answered, parsed. */
  output(callId: string): unknown {
    for (const event of this.sent) {
      const item = event.item as { type?: string; call_id?: string; output?: string } | undefined;
      if (event.type === "conversation.item.create" && item?.type === "function_call_output" && item.call_id === callId) return JSON.parse(item.output ?? "null");
    }
    return undefined;
  }
}

let clock: FakeClock;
let shell: RecordingShell;
let runner: Runner;

function svc(type: string, fields: Record<string, unknown> = {}): { type: "service"; event: ServiceEvent } {
  return { type: "service", event: { type, ...fields } };
}

/** What the relay tells of a reply's sound in the window. */
function sound(what: "started" | "ended", id: string, playedMs: number): Happening {
  return { type: "sound", what, responseId: id, playedMs, itemId: `item_of_${id}` };
}

/** A reply that speaks and is heard to its end: the service's events for it, and the relay's word of its sound. */
function spoken(key: string, id: string, words: string): void {
  runner.push(svc("response.created", { response: { id, metadata: { vp: key } } }));
  runner.push(sound("started", id, 40));
  runner.push(svc("response.output_audio_transcript.done", { response_id: id, transcript: words }));
  runner.push(svc("response.done", { response: { id, status: "completed" } }));
  runner.push(sound("ended", id, 1_200));
}

/** The user says one stretch of speech and the service writes it down. */
function said(itemId: string, words: string): void {
  runner.push(svc("input_audio_buffer.speech_started", { item_id: itemId }));
  runner.push(svc("input_audio_buffer.committed", { item_id: itemId }));
  runner.push(svc("conversation.item.input_audio_transcription.completed", { item_id: itemId, transcript: words }));
}

/** A session that greeted and was asked something: its reply (vp_2, resp_2) is created and may call tools. */
async function askedSomething(): Promise<void> {
  runner.push({ type: "sound.connected" });
  shell.facts.resolve("FACTS");
  await settle();
  spoken("vp_1", "resp_1", "Hello.");
  said("item_1", "What is going on?");
  runner.push(svc("response.created", { response: { id: "resp_2", metadata: { vp: "vp_2" } } }));
}

function callTool(callId: string, name: string): void {
  runner.push(svc("response.function_call_arguments.done", { response_id: "resp_2", call_id: callId, name, arguments: "{}" }));
}

beforeEach(() => {
  clock = new FakeClock();
  shell = new RecordingShell();
  runner = new Runner(initial({ sessionId: "s1", holderId: "w1", at: clock.now(), style: "Plainly." }), clock, shell);
});

describe("the runner", () => {
  it("steps each event with the time it arrived at, and runs its effects", async () => {
    const started = clock.now();
    await clock.advance(700);
    runner.push({ type: "sound.connected" });
    expect(runner.state.phase).toEqual({ kind: "live", muted: false, activity: "listening" });
    expect(shell.asked).toEqual(["view live", "facts"]);
    shell.facts.resolve("FACTS");
    await settle();
    expect(shell.creates()).toEqual(["vp_1"]);
    await clock.advance(300);
    runner.push({ type: "intent", seq: 1, action: "end" });
    expect(shell.asked.slice(-4)).toEqual(["close", "log session: Voice ended", "view ended", "ended ended by you"]);
    expect(shell.logged.at(-1)).toEqual({ at: started + 1_000, kind: "session", title: "Voice ended", text: "ended by you" });
    expect(shell.endings).toEqual([{ reason: "ended by you", at: started + 1_000 }]);
  });

  it("events are stepped in order even when a tool answers late", async () => {
    await askedSomething();
    callTool("call_1", "briefing");
    expect(shell.tools.map((tool) => tool.name)).toEqual(["briefing"]);
    // While the tool is out, the reply that called it ends and the user says more: all of it is stepped as it
    // arrives. The newer words join the request the tool is running for, and get no reply of their own.
    runner.push(svc("response.done", { response: { id: "resp_2", status: "completed" } }));
    said("item_2", "And what is waiting?");
    expect(shell.logged.map((entry) => entry.title)).toEqual(["Said", "Heard", "Looked up", "Heard"]);
    expect(shell.creates()).toEqual(["vp_1", "vp_2"]);

    shell.tools[0].answer.resolve({ output: '{"information":"All quiet."}', control: null });
    await settle();
    // The tool's answer is one more event, stepped when it came: its output goes in after everything before it,
    // and then one reply is asked for, which answers the request and the newer words together.
    expect(shell.output("call_1")).toEqual({ information: "All quiet." });
    expect(shell.asked.slice(shell.asked.lastIndexOf("send conversation.item.create"))).toEqual(["send conversation.item.create", "send response.create"]);
    expect(runner.state.toolCalls).toEqual({});
    expect(runner.state.waitingReplies).toEqual([]);
    expect(shell.creates()).toEqual(["vp_1", "vp_2", "vp_3"]);
  });

  it("finishes one event's effects before it steps an event that arrived while they ran", async () => {
    runner.push({ type: "sound.connected" });
    shell.facts.resolve("FACTS");
    await settle();
    spoken("vp_1", "resp_1", "Hello.");
    // The user taps End at the very moment the server takes a noise out of the conversation: the intent arrives
    // from inside that send, before the noise's log entry is written.
    shell.onSend = (event) => {
      if (event.type === "conversation.item.delete") runner.push({ type: "intent", seq: 1, action: "end" });
    };
    said("item_1", "");
    expect(shell.asked.slice(shell.asked.indexOf("send conversation.item.delete"))).toEqual([
      "send conversation.item.delete",
      "log ignored: Ignored",
      "close",
      "log session: Voice ended",
      "view ended",
      "ended ended by you",
    ]);
  });

  it("gives every tool one answer: what the tool answered, with what the session is to do", async () => {
    await askedSomething();
    callTool("call_1", "mute_microphone");
    shell.tools[0].answer.resolve({ output: '{"result":"Muted."}', control: "mute" });
    await settle();
    expect(shell.output("call_1")).toEqual({ result: "Muted." });
    expect(shell.signals.at(-2)).toEqual({ kind: "mute", sessionId: "s1", muted: true });
    expect(runner.state.phase).toMatchObject({ kind: "live", muted: true });
  });

  it("turns a tool that failed into a plain sentence for the voice, and keeps the error in the log", async () => {
    await askedSomething();
    callTool("call_1", "briefing");
    shell.tools[0].answer.reject(new Error("HTTP 500: thr_8dyshu9smj could not be listed\n    at list (/srv/bb/server.js:1:1)"));
    await settle();
    expect(shell.output("call_1")).toEqual({ error: "bb could not be read just now." });
    expect(shell.logged.at(-1)).toMatchObject({ kind: "error", title: "A lookup failed" });
    expect(shell.logged.at(-1)?.text).toContain("HTTP 500");
    expect(runner.state.toolCalls).toEqual({});
  });

  it("answers for a tool that has not answered within twenty seconds, and drops its late answer", async () => {
    await askedSomething();
    callTool("call_1", "briefing");
    await clock.advance(TOOL_TIMEOUT_MS - 1);
    expect(shell.output("call_1")).toBeUndefined();
    await clock.advance(1);
    expect(shell.output("call_1")).toEqual({ error: "bb took too long to answer." });
    expect(shell.logged.at(-1)).toMatchObject({ kind: "error", title: "A lookup took too long" });
    const sends = shell.sent.length;
    shell.tools[0].answer.resolve({ output: '{"information":"Late."}', control: "end" });
    await settle();
    expect(shell.sent).toHaveLength(sends);
    expect(runner.state.endingByVoice).toBe(false);
  });

  it("answers a tool that throws before it returns a promise", async () => {
    await askedSomething();
    shell.tool = () => {
      throw new Error("not even a promise");
    };
    callTool("call_1", "briefing");
    await settle();
    expect(shell.output("call_1")).toEqual({ error: "bb could not be read just now." });
  });

  it("greets without facts when they cannot be read, or take longer than ten seconds", async () => {
    runner.push({ type: "sound.connected" });
    shell.facts.reject(new Error("bb did not answer"));
    await settle();
    expect(shell.creates()).toEqual(["vp_1"]);
    const greeting = shell.sent[0].response as { instructions: string };
    expect(greeting.instructions).toContain("The threads could not be read just now.");
    expect(shell.logged.at(-1)).toMatchObject({ kind: "error", title: "The threads could not be read for the greeting", text: "bb did not answer" });

    const slow = new RecordingShell();
    const second = new Runner(initial({ sessionId: "s2", holderId: "w1", at: clock.now(), style: "Plainly." }), clock, slow);
    second.push({ type: "sound.connected" });
    await clock.advance(GREETING_TIMEOUT_MS - 1);
    expect(slow.creates()).toEqual([]);
    await clock.advance(1);
    expect(slow.creates()).toEqual(["vp_1"]);
    expect((slow.sent[0].response as { instructions: string }).instructions).toContain("The threads could not be read just now.");
    // The facts arrive after all: the greeting was asked for once, and is not asked for again.
    slow.facts.resolve("FACTS");
    await settle();
    expect(slow.creates()).toEqual(["vp_1"]);
  });

  it("keeps one timer, at the session's next deadline, and moves it when the deadline moves", async () => {
    expect(clock.waiting).toBe(1);
    await clock.advance(ALIVE_TIMEOUT_MS - 1_000);
    runner.push({ type: "alive" });
    expect(clock.waiting).toBe(1);
    // The first deadline passes: the window showed it is there, so the session lives on.
    await clock.advance(2_000);
    expect(runner.state.phase.kind).toBe("connecting");
    expect(clock.waiting).toBe(1);
    await clock.advance(ALIVE_TIMEOUT_MS - 2_000);
    expect(runner.state.phase).toEqual({ kind: "ended", reason: "the app stopped answering" });
    expect(shell.endings.map((ending) => ending.reason)).toEqual(["the app stopped answering"]);
    expect(clock.waiting).toBe(0);
  });

  it("wakes for a deadline of what is being said, and releases what it held", async () => {
    runner.push({ type: "sound.connected" });
    shell.facts.resolve("FACTS");
    await settle();
    // The service never starts the greeting it was asked for.
    await clock.advance(20_000);
    expect(shell.logged.at(-1)).toMatchObject({ kind: "error", title: "A reply did not start" });
    expect(runner.state.speech.activeKey).toBeNull();
    expect(clock.waiting).toBe(1);
  });

  it("tells its shell once that the session ended, stops every timer, and steps nothing more", async () => {
    await askedSomething();
    callTool("call_1", "briefing");
    runner.push({ type: "dispose" });
    expect(shell.endings.map((ending) => ending.reason)).toEqual(["the plugin stopped"]);
    expect(clock.waiting).toBe(0);
    const asked = shell.asked.length;
    runner.push({ type: "takeover" });
    runner.push({ type: "intent", seq: 9, action: "end" });
    shell.tools[0].answer.resolve({ output: "{}", control: null });
    await settle();
    await clock.advance(ALIVE_TIMEOUT_MS * 2);
    expect(shell.asked).toHaveLength(asked);
    expect(shell.endings).toHaveLength(1);
  });

  it("keeps going when its shell fails at one thing, and says so in the log", async () => {
    runner.push({ type: "sound.connected" });
    shell.facts.resolve("FACTS");
    await settle();
    shell.onSend = () => {
      throw new Error("the socket is gone");
    };
    spoken("vp_1", "resp_1", "Hello.");
    expect(() => said("item_1", "What is going on?")).not.toThrow();
    expect(shell.logged.at(-1)).toEqual({ at: clock.now(), kind: "error", title: "Voice Pilot failed at something it had to do", text: "the socket is gone" });
    // The session is as the core left it: the reply counts as asked for, and its deadline will release it.
    expect(runner.state.speech.activeKey).toBe("vp_2");
    shell.onSend = () => undefined;
    runner.push({ type: "intent", seq: 1, action: "end" });
    expect(shell.endings).toHaveLength(1);
  });
});

describe("what the core asks of the session's sound", () => {
  it("goes to the shell: a hold, a resume and a cut, each with its reply, in the order asked", () => {
    const own = new FakeClock();
    const asked = new RecordingShell();
    // A core that asks for each of the three at an event of the service's, and steps as usual otherwise.
    const core: Core = {
      step: (state, event) => {
        if (event.type !== "service") return step(state, event);
        return {
          state,
          effects: [
            { type: "sound.hold", responseId: "resp_1" },
            { type: "sound.resume", responseId: "resp_1" },
            { type: "sound.hold", responseId: "resp_2" },
            { type: "sound.cut", responseId: "resp_2" },
          ],
        };
      },
      nextWake,
    };
    const running = new Runner(initial({ sessionId: "s2", holderId: "w1", at: own.now(), style: "Plainly." }), own, asked, core);
    running.push(svc("input_audio_buffer.speech_started", { item_id: "item_1" }));
    expect(asked.asked).toEqual(["hold resp_1", "resume resp_1", "hold resp_2", "cut resp_2"]);
    // The session's end closes its connection to the service, which is all there is to close.
    running.push({ type: "intent", seq: 1, action: "end" });
    expect(asked.asked.slice(4)).toEqual(["close", "log session: Voice ended", "view ended", "ended ended by you"]);
  });

  it("hands the relay's word of a reply's sound to the core as it came, with the time it arrived at", () => {
    const own = new FakeClock();
    const seen: unknown[] = [];
    const core: Core = {
      step: (state, event) => {
        seen.push(event);
        return { state, effects: [] };
      },
      nextWake,
    };
    const running = new Runner(initial({ sessionId: "s2", holderId: "w1", at: own.now(), style: "Plainly." }), own, new RecordingShell(), core);
    running.push({ type: "sound", what: "cut", responseId: "resp_1", playedMs: 4_448, itemId: "item_9" });
    running.push({ type: "away" });
    expect(seen).toEqual([
      { type: "sound", what: "cut", responseId: "resp_1", playedMs: 4_448, itemId: "item_9", at: own.now() },
      { type: "away", at: own.now() },
    ]);
  });
});

describe("a core that throws", () => {
  const ENDING = ["close", "log session: Voice ended", "view ended", "ended the plugin stopped"];

  it("ends the session at a tick that throws, once, and leaves no timer to try it again", async () => {
    // A clock of its own: the runner every test is given keeps a timer too.
    const own = new FakeClock();
    const broken = new RecordingShell();
    const core: Core = {
      step: () => {
        throw new Error("the core is broken");
      },
      nextWake,
    };
    const startedAt = own.now();
    const failing = new Runner(initial({ sessionId: "s3", holderId: "w1", at: startedAt, style: "Plainly." }), own, broken, core);
    expect(own.waiting).toBe(1);
    // The session's first deadline: the tick is stepped, and the core throws.
    await own.advance(ALIVE_TIMEOUT_MS);
    expect(broken.asked).toEqual(["log error: Voice Pilot failed at something it had to do", ...ENDING]);
    expect(broken.logged[0]).toEqual({ at: startedAt + ALIVE_TIMEOUT_MS, kind: "error", title: "Voice Pilot failed at something it had to do", text: "the core is broken" });
    expect(broken.logged[1]).toMatchObject({ kind: "session", title: "Voice ended", text: "the plugin stopped" });
    const phase = { kind: "ended", reason: "the plugin stopped" };
    expect(failing.state.phase).toEqual(phase);
    expect(broken.signals).toEqual([{ kind: "view", view: { sessionId: "s3", holderId: "w1", phase, startedAt } }]);
    expect(broken.endings).toEqual([{ reason: "the plugin stopped", at: startedAt + ALIVE_TIMEOUT_MS }]);
    expect(own.waiting).toBe(0);
    // It is over: the core is not asked again, whatever arrives and however long it is waited.
    failing.push({ type: "alive" });
    failing.push({ type: "intent", seq: 1, action: "end" });
    await own.advance(ALIVE_TIMEOUT_MS * 2);
    expect(broken.asked).toHaveLength(1 + ENDING.length);
    expect(own.waiting).toBe(0);
  });

  it("ends a live session at the one event that throws, with its tools' time limits, and drops what was queued behind it", async () => {
    const own = new FakeClock();
    const broken = new RecordingShell();
    const core: Core = {
      step: (state, event) => {
        if (event.type === "service" && event.event.type === "error") throw new Error("this event breaks the core");
        return step(state, event);
      },
      nextWake,
    };
    runner = new Runner(initial({ sessionId: "s4", holderId: "w1", at: own.now(), style: "Plainly." }), own, broken, core);
    shell = broken;
    await askedSomething();
    callTool("call_1", "briefing");
    // The tool's time limit, and the session's next deadline.
    expect(own.waiting).toBe(2);
    const asked = broken.asked.length;
    // The event that throws arrives with another behind it, from inside the shell's work for the first.
    broken.log = (entry) => {
      RecordingShell.prototype.log.call(broken, entry);
      if (entry.kind === "error") runner.push({ type: "intent", seq: 1, action: "mute" });
    };
    runner.push(svc("error", { error: { message: "odd" } }));
    expect(broken.asked.slice(asked)).toEqual(["log error: Voice Pilot failed at something it had to do", ...ENDING]);
    expect(runner.state.phase).toEqual({ kind: "ended", reason: "the plugin stopped" });
    expect(own.waiting).toBe(0);
    // The tool answers after all: nobody is told.
    broken.tools[0].answer.resolve({ output: "{}", control: null });
    await settle();
    expect(broken.asked).toHaveLength(asked + 1 + ENDING.length);
  });

  it("ends the session when its next deadline cannot be told, as when a step throws, and never throws itself", async () => {
    const own = new FakeClock();
    const broken = new RecordingShell();
    let asks = 0;
    const core: Core = {
      step,
      nextWake: (state) => {
        asks += 1;
        // The first is asked for when the session is made; the second, after its first event.
        if (asks === 2) throw new Error("no deadline can be told");
        return nextWake(state);
      },
    };
    const failing = new Runner(initial({ sessionId: "s5", holderId: "w1", at: own.now(), style: "Plainly." }), own, broken, core);
    expect(() => failing.push({ type: "alive" })).not.toThrow();
    expect(broken.asked).toEqual(["log error: Voice Pilot failed at something it had to do", ...ENDING]);
    expect(broken.logged[0].text).toBe("no deadline can be told");
    expect(failing.state.phase).toEqual({ kind: "ended", reason: "the plugin stopped" });
    expect(own.waiting).toBe(0);
    failing.push({ type: "alive" });
    await own.advance(ALIVE_TIMEOUT_MS * 2);
    expect(broken.asked).toHaveLength(1 + ENDING.length);
  });

  it("a session whose first deadline cannot be told is ended as it is made", () => {
    const own = new FakeClock();
    const broken = new RecordingShell();
    const core: Core = {
      step,
      nextWake: () => {
        throw new Error("no deadline can be told");
      },
    };
    const failing = new Runner(initial({ sessionId: "s6", holderId: "w1", at: own.now(), style: "Plainly." }), own, broken, core);
    expect(failing.state.phase).toEqual({ kind: "ended", reason: "the plugin stopped" });
    expect(broken.endings).toHaveLength(1);
    expect(own.waiting).toBe(0);
  });
});

/** What the user said yes to: a rename, as it was read back. */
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

/**
 * The slice's core is another builder's, so the runner's part is played with a core that asks for `effects` when
 * the window shows it is there, asks for nothing otherwise, and keeps every event it was stepped with.
 */
function asking(effects: Effect[]): { core: Core; stepped: Event[] } {
  const stepped: Event[] = [];
  const core: Core = {
    step: (state, event) => {
      stepped.push(event);
      return { state, effects: event.type === "alive" ? effects : [] };
    },
    nextWake: () => null,
  };
  return { core, stepped };
}

describe("what the user said yes to (CF-4, P-7)", () => {
  const RUN: Effect = { type: "action.run", proposalId: 7, proposal: RENAME };
  let own: FakeClock;
  let acting: RecordingShell;
  let stepped: Event[];
  let ran: Runner;

  /** A session whose core asks for `effects` at the next sign of life. */
  function session(effects: Effect[]): void {
    own = new FakeClock();
    acting = new RecordingShell();
    const scripted = asking(effects);
    stepped = scripted.stepped;
    ran = new Runner(initial({ sessionId: "s7", holderId: "w1", at: own.now(), style: "Plainly." }), own, acting, scripted.core);
  }

  /** What the core was told of actions, oldest first. */
  const done = (): Event[] => stepped.filter((event) => event.type === "action.done");

  it("is carried out through the shell, exactly as it was stored, and the core is told what bb answered", async () => {
    session([RUN]);
    ran.push({ type: "alive" });
    expect(acting.acts.map((act) => act.proposal)).toEqual([RENAME]);
    expect(acting.acts[0].proposal).toBe(RENAME);
    // Started and not waited for: nothing is told before bb answered (P-7).
    expect(done()).toEqual([]);
    await own.advance(900);
    const outcome: Carried = { ok: true, sentence: "Renamed: it was Fix the login test, it is now Login error path.", undo: null, fault: null, noUndo: null };
    acting.acts[0].answer.resolve(outcome);
    await settle();
    expect(done()).toEqual([{ type: "action.done", at: own.now(), proposalId: 7, ok: true, sentence: "Renamed: it was Fix the login test, it is now Login error path." }]);
    expect(acting.logged).toEqual([]);
    // Its time limit is let go.
    expect(own.waiting).toBe(0);
  });

  it("an outcome that says it was not done is told as bb gave it (F-3)", async () => {
    session([RUN]);
    ran.push({ type: "alive" });
    acting.acts[0].answer.resolve({ ok: false, sentence: "Not done: that thread is gone.", undo: null, fault: null, noUndo: null });
    await settle();
    expect(done()).toEqual([expect.objectContaining({ proposalId: 7, ok: false, sentence: "Not done: that thread is gone." })]);
    expect(acting.logged).toEqual([]);
  });

  it("an outcome that names the fault behind it has the fault kept in the log, as the error behind its sentence, and never said", async () => {
    session([RUN]);
    ran.push({ type: "alive" });
    acting.acts[0].answer.resolve({ ok: false, sentence: "Not done: bb gave no reason.", undo: null, fault: "TypeError: threads.update is not a function", noUndo: null });
    await settle();
    expect(acting.logged).toEqual([{ at: own.now(), kind: "error", title: "An action could not be carried out", text: "TypeError: threads.update is not a function" }]);
    expect(done()).toEqual([expect.objectContaining({ proposalId: 7, ok: false, sentence: "Not done: bb gave no reason." })]);
  });

  it("the fault behind an outcome that came too late is kept with it", async () => {
    session([RUN]);
    ran.push({ type: "alive" });
    await own.advance(ACTION_TIMEOUT_MS);
    acting.acts[0].answer.resolve({ ok: false, sentence: "Not done: bb gave no reason.", undo: null, fault: "socket hang up", noUndo: null });
    await settle();
    expect(acting.logged.slice(1)).toEqual([
      { at: own.now(), kind: "error", title: "An action could not be carried out", text: "socket hang up" },
      { at: own.now(), kind: "session", title: "An action bb answered late", text: "Not done: bb gave no reason." },
    ]);
  });

  it("one that throws is not done, said in a plain sentence, with the error in the log and never in the sentence", async () => {
    session([RUN]);
    ran.push({ type: "alive" });
    acting.acts[0].answer.reject(new Error("HTTP 500 for thr_a"));
    await settle();
    expect(done()).toEqual([expect.objectContaining({ proposalId: 7, ok: false, sentence: "Not done: it could not be carried out." })]);
    expect(acting.logged).toEqual([{ at: own.now(), kind: "error", title: "An action could not be carried out", text: "HTTP 500 for thr_a" }]);
    expect(own.waiting).toBe(0);
  });

  it("one that throws before it returns anything is not done either", async () => {
    session([RUN]);
    acting.act = () => {
      throw new Error("no port");
    };
    ran.push({ type: "alive" });
    await settle();
    expect(done()).toEqual([expect.objectContaining({ ok: false, sentence: "Not done: it could not be carried out." })]);
    expect(acting.logged.map((entry) => entry.text)).toEqual(["no port"]);
  });

  it("one that has not answered after twenty seconds is told as not known, and what bb answers later goes to the log and never to the core", async () => {
    session([RUN]);
    ran.push({ type: "alive" });
    expect(ACTION_TIMEOUT_MS).toBe(20_000);
    expect(ACTION_TIMEOUT_MS).toBe(TOOL_TIMEOUT_MS);
    await own.advance(ACTION_TIMEOUT_MS - 1);
    expect(done()).toEqual([]);
    // What carries it out can ask whether it is still wanted before it changes anything: no, once its time is up.
    expect(acting.acts[0].wanted()).toBe(true);
    await own.advance(1);
    expect(acting.acts[0].wanted()).toBe(false);
    // Neither done nor not done: the call was not taken back, so nobody knows.
    expect(done()).toEqual([{ type: "action.done", at: own.now(), proposalId: 7, ok: null, sentence: "bb did not answer in time, so it may or may not have been done. Look in bb before asking again." }]);
    const tooLong = { at: own.now(), kind: "error", title: "An action took too long", text: "rename had not been answered after 20 seconds." };
    expect(acting.logged).toEqual([tooLong]);
    // bb answers after all: the core has had its one answer, and gets no second. What bb did is kept (D-1).
    await own.advance(3_000);
    acting.acts[0].answer.resolve({ ok: true, sentence: "Renamed: it was Fix the login test, it is now Login error path.", undo: null, fault: null, noUndo: null });
    await settle();
    expect(done()).toHaveLength(1);
    expect(acting.logged).toEqual([tooLong, { at: own.now(), kind: "session", title: "An action bb answered late", text: "Renamed: it was Fix the login test, it is now Login error path." }]);
  });

  it("one that fails after its time limit has no outcome of bb's to keep, and one answered in time is not kept twice", async () => {
    session([RUN, { ...RUN, proposalId: 8 }]);
    ran.push({ type: "alive" });
    acting.acts[1].answer.resolve({ ok: true, sentence: "Renamed.", undo: null, fault: null, noUndo: null });
    await settle();
    await own.advance(ACTION_TIMEOUT_MS);
    acting.acts[0].answer.reject(new Error("HTTP 500"));
    await settle();
    expect(acting.logged.map((entry) => entry.title)).toEqual(["An action took too long"]);
  });

  it("CF-4: a proposal is carried out once, however often the core asks for it, and the second asking is in the log", async () => {
    session([RUN, RUN]);
    ran.push({ type: "alive" });
    expect(acting.acts).toHaveLength(1);
    const fault = { at: own.now(), kind: "error", title: "Voice Pilot failed at something it had to do", text: "The session core asked for action 7 a second time. It was not carried out again." };
    expect(acting.logged).toEqual([fault]);
    acting.acts[0].answer.resolve({ ok: true, sentence: "Renamed.", undo: null, fault: null, noUndo: null });
    await settle();
    // Not after its outcome either: one yes confirms one action (P-4).
    ran.push({ type: "alive" });
    expect(acting.acts).toHaveLength(1);
    expect(done()).toEqual([expect.objectContaining({ proposalId: 7, ok: true })]);
    expect(ran.state.phase.kind).not.toBe("ended");
  });

  it("each action has its own answer, by the proposal's number", async () => {
    const pin: Proposal = { ...RENAME, action: "pin", text: null, readBack: "Pin Fix the login test in web?", verb: "pin" };
    session([RUN, { type: "action.run", proposalId: 8, proposal: pin }]);
    ran.push({ type: "alive" });
    acting.acts[1].answer.resolve({ ok: true, sentence: "Pinned Fix the login test in web.", undo: null, fault: null, noUndo: null });
    await settle();
    acting.acts[0].answer.reject(new Error("gone"));
    await settle();
    expect(done().map((event) => (event.type === "action.done" ? [event.proposalId, event.ok] : []))).toEqual([[8, true], [7, false]]);
  });

  it("the core is told nothing of an action whose session ended meanwhile, the log is told what bb answered, and its time limit goes with the session", async () => {
    own = new FakeClock();
    acting = new RecordingShell();
    stepped = [];
    // The real core but for the one event that asks for the action: it ends the session as it would.
    const core: Core = {
      step: (state, event) => {
        stepped.push(event);
        return event.type === "alive" ? { state, effects: [RUN] } : step(state, event);
      },
      nextWake,
    };
    ran = new Runner(initial({ sessionId: "s8", holderId: "w1", at: own.now(), style: "Plainly." }), own, acting, core);
    ran.push({ type: "alive" });
    expect(acting.acts[0].wanted()).toBe(true);
    ran.push({ type: "intent", seq: 1, action: "end" });
    expect(ran.state.phase).toEqual({ kind: "ended", reason: "ended by you" });
    // An action that has not begun its change by now is not to begin it: the user ended everything.
    expect(acting.acts[0].wanted()).toBe(false);
    expect(own.waiting).toBe(0);
    expect(acting.logged.at(-1)).toMatchObject({ kind: "session", title: "Voice ended", text: "ended by you" });
    await own.advance(400);
    acting.acts[0].answer.resolve({ ok: true, sentence: "Renamed.", undo: null, fault: null, noUndo: null });
    await settle();
    // The session's log is still there to be written to: what bb did after the ending is its last entry.
    expect(acting.logged.at(-1)).toEqual({ at: own.now(), kind: "session", title: "An action bb answered late", text: "Renamed." });
    await own.advance(ACTION_TIMEOUT_MS * 2);
    expect(done()).toEqual([]);
    expect(acting.logged.filter((entry) => entry.title === "An action bb answered late")).toHaveLength(1);
  });
});

describe("what a tool is handed, and what it hands back", () => {
  it("a tool gets the words of the request it answers, and when they began (S-2, T-1)", async () => {
    const own = new FakeClock();
    const told = new RecordingShell();
    const run: Effect = { type: "tool.run", callId: "call_9", name: "propose", args: '{"action":"stop"}', requestId: 3, words: "Stop the selected thread.", beganAt: 41_000 };
    const { core } = asking([run]);
    new Runner(initial({ sessionId: "s9", holderId: "w1", at: own.now(), style: "Plainly." }), own, told, core).push({ type: "alive" });
    expect(told.tools.map(({ name, args, about }) => ({ name, args, about }))).toEqual([{ name: "propose", args: '{"action":"stop"}', about: { words: "Stop the selected thread.", beganAt: 41_000 } }]);
  });

  it("whatever a tool asks of the session goes to the core as it is: a proposal, a thread to show", async () => {
    const own = new FakeClock();
    const told = new RecordingShell();
    const run = (callId: string): Effect => ({ type: "tool.run", callId, name: "x", args: "{}", requestId: 3, words: "", beganAt: 0 });
    const { core, stepped } = asking([run("call_1"), run("call_2")]);
    new Runner(initial({ sessionId: "s9", holderId: "w1", at: own.now(), style: "Plainly." }), own, told, core).push({ type: "alive" });
    told.tools[0].answer.resolve({ output: "{}", control: { propose: RENAME } });
    told.tools[1].answer.resolve({ output: "{}", control: { show: "thr_a" } });
    await settle();
    expect(stepped.flatMap((event) => (event.type === "tool.done" ? [event.control] : []))).toEqual([{ propose: RENAME }, { show: "thr_a" }]);
    // The runner shows nothing itself: the signal is the core's to ask for.
    expect(told.signals).toEqual([]);
  });
});
