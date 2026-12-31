import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { beforeEach, describe, expect, it } from "vitest";

import type { StartInput } from "../../shared/contract";
import { cardTitle, type Signal } from "../../shared/protocol";
import { ALIVE_TIMEOUT_MS } from "../core/step";
import { MIGRATIONS, logStore, type LogStore } from "../log/store";
import { ConnectionError, callBearer } from "../service/credentials";
import { type SessionConfig, sessionConfig } from "../settings";
import { FakeBbReads, FakeClock, FakeRealtime, type FakeSideband, settle } from "../testing/fakes";
import { BEARER_WAIT_MS, CALL_WAIT_MS, CONTROL_WAIT_MS, HANGUP_WAIT_MS, Sessions, StartEnded } from "./sessions";

let clock: FakeClock;
let realtime: FakeRealtime;
let reads: FakeBbReads;
let log: LogStore;
let published: Signal[];
/** What was said in bb's own log of the plugin. */
let warnings: string[];
/** The settings as they now are: a test changes them to see what a running session keeps. */
let settings: SessionConfig;
let configReads: number;
let bearer: (config: SessionConfig) => Promise<string>;
let sessions: Sessions;

function input(holderId = "w1", intent = 1): StartInput {
  return { holderId, intent, client: "desktop", offerSdp: `v=0 offer of ${holderId}`, threadOnScreen: null, hostId: null };
}

beforeEach(() => {
  clock = new FakeClock();
  realtime = new FakeRealtime();
  reads = new FakeBbReads();
  const { bb } = createFakePluginHost({ pluginId: "voice-pilot" });
  const db = bb.storage.database();
  bb.storage.migrate(db, MIGRATIONS);
  log = logStore(db, (message) => {
    throw new Error(message);
  });
  published = [];
  warnings = [];
  settings = sessionConfig({});
  configReads = 0;
  bearer = async () => "tok";
  let ids = 0;
  sessions = new Sessions({
    realtime,
    clock,
    reads,
    config: async () => {
      configReads += 1;
      return settings;
    },
    bearer: (config) => bearer(config),
    publish: (signal) => published.push(signal),
    warn: (message) => warnings.push(message),
    log,
    newId: () => {
      ids += 1;
      return `s${ids}`;
    },
  });
});

/** What the windows were shown, as the card would title it, oldest first. */
function shown(): string[] {
  return published.flatMap((signal) => (signal.kind === "view" ? [`${signal.view.sessionId}: ${cardTitle(signal.view)}`] : []));
}

function endings(): string[] {
  return published.flatMap((signal) => (signal.kind === "view" && signal.view.phase.kind === "ended" ? [signal.view.phase.reason] : []));
}

/** A session's log as lines. */
function logged(sessionId: string): string[] {
  return log.entries(sessionId).map((entry) => `${entry.kind}: ${entry.title}${entry.text === null ? "" : `: ${entry.text}`}`);
}

/** Talk is tapped and the call comes up: the control connection is open and the greeting's facts were read. */
async function live(holderId = "w1", intent = 1): Promise<{ sessionId: string; sideband: FakeSideband }> {
  const { sessionId } = await sessions.start(input(holderId, intent));
  const sideband = realtime.last;
  sideband.open();
  await settle();
  return { sessionId, sideband };
}

/** The service makes the reply it was asked for under `key`, says `words`, and the sound plays to its end. */
function speaks(sideband: FakeSideband, key: string, id: string, words: string): void {
  sideband.emit({ type: "response.created", response: { id, metadata: { vp: key } } });
  sideband.emit({ type: "output_audio_buffer.started", response_id: id });
  sideband.emit({ type: "response.output_audio_transcript.done", response_id: id, transcript: words });
  sideband.emit({ type: "response.done", response: { id, status: "completed" } });
  sideband.emit({ type: "output_audio_buffer.stopped", response_id: id });
}

/** The user says something and the service writes it down. */
function says(sideband: FakeSideband, itemId: string, words: string): void {
  sideband.emit({ type: "input_audio_buffer.speech_started", item_id: itemId });
  sideband.emit({ type: "input_audio_buffer.speech_stopped", item_id: itemId });
  sideband.emit({ type: "input_audio_buffer.committed", item_id: itemId });
  sideband.emit({ type: "conversation.item.input_audio_transcription.completed", item_id: itemId, transcript: words });
}

/** The reply `id`, made for `key`, calls a tool and ends without a word. */
async function calls(sideband: FakeSideband, key: string, id: string, callId: string, name: string): Promise<void> {
  sideband.emit({ type: "response.created", response: { id, metadata: { vp: key } } });
  sideband.emit({ type: "response.function_call_arguments.done", response_id: id, call_id: callId, name, arguments: "{}" });
  sideband.emit({ type: "response.done", response: { id, status: "completed" } });
  await settle();
}

/** The keys of the replies asked of the service, oldest first. */
function asked(sideband: FakeSideband): string[] {
  return sideband.ofType("response.create").map((event) => String(event.event_id));
}

async function failure(promise: Promise<unknown>): Promise<Error> {
  return promise.then(
    () => {
      throw new Error("expected a failure");
    },
    (error: unknown) => error as Error,
  );
}

describe("a session, from Talk to its end", () => {
  it("plays a whole session: Talk, greeting, a question answered from bb, goodbye", async () => {
    reads.thread({ id: "thr_login", title: "Fix the login test", state: "waiting", updatedAt: 2 });
    reads.thread({ id: "thr_docs", title: "Write the docs", state: "working", updatedAt: 1 });
    reads.reply("thr_login", "May I run the tests?");
    settings = { ...settings, style: "Speak like a ship's bosun." };

    // Talk.
    const started = await sessions.start(input());
    expect(started).toEqual({ sessionId: "s1", answerSdp: "answer for rtc_1" });
    expect(realtime.calls).toHaveLength(1);
    const call = realtime.calls[0];
    expect(call).toMatchObject({ offerSdp: "v=0 offer of w1", bearer: "tok" });
    const session = call.session as { instructions: string; tools: Array<{ name: string }>; audio: { input: { turn_detection: { create_response: boolean } } } };
    expect(session.instructions).toContain("Speak like a ship's bosun.");
    expect(session.tools.map((tool) => tool.name)).toEqual(["briefing", "waiting", "find_threads", "read_reply", "mute_microphone", "end_session"]);
    expect(session.audio.input.turn_detection.create_response).toBe(false);
    // The Talk was answered once the call's control connection had opened: the session is live.
    expect(sessions.view()).toMatchObject({ sessionId: "s1", holderId: "w1", phase: { kind: "live" } });
    expect(shown()).toEqual(["s1: Voice Pilot · Listening"]);

    // The voice greets from what bb's threads are doing.
    const sideband = realtime.last;
    expect(sideband.callId).toBe("rtc_1");
    await settle();
    expect(sideband.sent).toHaveLength(1);
    const greeting = sideband.sent[0] as { type: string; event_id: string; response: { tool_choice: string; instructions: string } };
    expect(greeting).toMatchObject({ type: "response.create", event_id: "vp_1", response: { tool_choice: "none" } });
    expect(greeting.response.instructions).toContain('"Fix the login test", in the project "web", is waiting on the user.');
    expect(greeting.response.instructions).toContain("Speak like a ship's bosun.");
    speaks(sideband, "vp_1", "resp_1", "Ahoy. Fix the login test is waiting on you, and Write the docs is under way.");

    // A question, answered from bb.
    says(sideband, "item_1", "What's going on?");
    expect(asked(sideband)).toEqual(["vp_1", "vp_2"]);
    await calls(sideband, "vp_2", "resp_2", "call_1", "briefing");
    const briefing = sideband.outputs().call_1 as { information: string };
    expect(briefing.information).toContain("T1");
    expect(briefing.information).toContain("Fix the login test");
    expect(briefing.information).toContain("May I run the tests?");
    expect(briefing.information).not.toContain("thr_login");
    expect(asked(sideband)).toEqual(["vp_1", "vp_2", "vp_3"]);
    speaks(sideband, "vp_3", "resp_3", "Fix the login test asks whether it may run the tests.");

    // Goodbye.
    says(sideband, "item_2", "Goodbye.");
    await calls(sideband, "vp_4", "resp_4", "call_2", "end_session");
    expect(sessions.view()).toMatchObject({ phase: { kind: "live" } });
    speaks(sideband, "vp_5", "resp_5", "Fair winds.");

    // What went to the service, in order: each reply asked for, each tool answered before its reply.
    expect(sideband.sent.map((event) => `${String(event.type)}${event.type === "response.create" ? ` ${String(event.event_id)}` : ""}`)).toEqual([
      "response.create vp_1",
      "response.create vp_2",
      "conversation.item.create",
      "response.create vp_3",
      "response.create vp_4",
      "conversation.item.create",
      "response.create vp_5",
    ]);
    // D-1: the log, in order.
    expect(logged("s1")).toEqual([
      "said: Said: Ahoy. Fix the login test is waiting on you, and Write the docs is under way.",
      "heard: Heard: What's going on?",
      "lookup: Looked up: briefing",
      "said: Said: Fix the login test asks whether it may run the tests.",
      "heard: Heard: Goodbye.",
      "lookup: Looked up: end_session",
      "said: Said: Fair winds.",
      "session: Voice ended: ended by voice",
    ]);
    expect(log.sessions()).toEqual([{ id: "s1", startedAt: expect.any(Number), endedAt: clock.now(), reason: "ended by voice" }]);
    // The session is over: its call is hung up, its control connection closed, and the windows were told why.
    expect(shown().at(0)).toBe("s1: Voice Pilot · Listening");
    expect(shown()).toContain("s1: Voice Pilot · Speaking");
    expect(shown()).toContain("s1: Voice Pilot · Hearing you");
    expect(shown().at(-1)).toBe("s1: Voice ended: ended by voice.");
    expect(sessions.view()).toBeNull();
    expect(realtime.openCalls()).toEqual([]);
    expect(sideband.closed).toBe(true);
    expect(clock.waiting).toBe(0);
  });

  it("SE-3: when the service refuses the call, start rejects with the sentence and nothing is left", async () => {
    realtime.failNextCall(new ConnectionError("The voice service refused the call."));
    await expect(sessions.start(input())).rejects.toThrow("The voice service refused the call.");
    expect(sessions.view()).toBeNull();
    expect(realtime.openCalls()).toEqual([]);
    expect(realtime.sidebands).toEqual([]);
    // No window was told of a session: there never was one, so there is no Connecting to leave standing.
    expect(published).toEqual([]);
    expect(clock.waiting).toBe(0);
    // It never was a session, so it has no session log: what failed is said in bb's own log of the plugin.
    expect(log.sessions()).toEqual([]);
    expect(warnings).toEqual(["Voice could not start: The voice service refused the call."]);
    // And the next Talk starts as if nothing had been.
    await expect(sessions.start(input("w1", 2))).resolves.toEqual({ sessionId: "s2", answerSdp: "answer for rtc_1" });
  });

  it("SE-3: a control connection that cannot be opened fails the start, and the call it was for is hung up", async () => {
    realtime.openSideband = () => {
      throw new ConnectionError("The control connection to the voice service could not be opened (SyntaxError).");
    };
    await expect(sessions.start(input())).rejects.toThrow("The control connection to the voice service could not be opened (SyntaxError).");
    expect(realtime.calls).toHaveLength(1);
    expect(realtime.openCalls()).toEqual([]);
    expect(sessions.view()).toBeNull();
    expect(published).toEqual([]);
    expect(log.sessions()).toEqual([]);
    expect(warnings).toEqual(["Voice could not start: The control connection to the voice service could not be opened (SyntaxError)."]);
  });

  it("a failed start writes no log session: five failed Talks after one real session leave that session's log in place", async () => {
    const real = await live("w1");
    speaks(real.sideband, "vp_1", "resp_1", "Hello.");
    sessions.intent({ sessionId: real.sessionId, seq: 2, action: "end" });
    await settle();
    const kept = logged(real.sessionId);
    expect(kept).toEqual(["said: Said: Hello.", "session: Voice ended: ended by you"]);

    // Five Talks that fail, each in another way a Talk can fail.
    bearer = async () => {
      throw new ConnectionError("Voice Pilot's connection is set to the OpenAI API key, and no key is set. Add one in Voice Pilot's settings.");
    };
    await expect(sessions.start(input("w1", 3))).rejects.toThrow(/no key is set/u);
    bearer = async () => {
      throw new TypeError("not a function");
    };
    await expect(sessions.start(input("w1", 4))).rejects.toThrow(/could not start/u);
    bearer = async () => "tok";
    realtime.failNextCall(new ConnectionError("The voice service refused the call (500)."));
    await expect(sessions.start(input("w1", 5))).rejects.toThrow("The voice service refused the call (500).");
    realtime.failNextCall(new ConnectionError("The voice service could not be reached: timed out"));
    await expect(sessions.start(input("w1", 6))).rejects.toThrow(/could not be reached/u);
    const open = realtime.openSideband.bind(realtime);
    realtime.openSideband = () => {
      throw new ConnectionError("The control connection to the voice service could not be opened (SyntaxError).");
    };
    await expect(sessions.start(input("w1", 7))).rejects.toThrow(/could not be opened/u);
    realtime.openSideband = open;

    // D-2 keeps the last five sessions, and none of these was one.
    expect(log.sessions().map((session) => session.id)).toEqual([real.sessionId]);
    expect(logged(real.sessionId)).toEqual(kept);
    expect(warnings).toHaveLength(5);
    for (const warning of warnings) expect(warning).toMatch(/^Voice could not start: /u);
    expect(realtime.openCalls()).toEqual([]);
    expect(published.filter((signal) => signal.kind === "view" && signal.view.sessionId !== real.sessionId)).toEqual([]);
  });

  it("Review Focus 2: an unusable subscription fails Talk with what to do", async () => {
    const answered = 'HTTP 500: Codex login at /srv/bb/.codex/auth.json expired on 2026-12-01. Sent "Authorization: Bearer chatgpt-secret-token".';
    bearer = (config) =>
      callBearer({
        connection: "chatgpt",
        apiKey: config.apiKey,
        subscription: async () => {
          throw new Error(answered);
        },
      });
    const failed = await failure(sessions.start(input()));
    expect(failed).toBeInstanceOf(ConnectionError);
    // The sentence says which and what to do, and holds nothing of what codex-realtime answered.
    expect(failed.message).toBe(
      'The ChatGPT sign-in on the machine that runs bb has expired. Run "codex" there once to refresh it, or "codex login" to sign in again.',
    );
    expect(failed.message).not.toMatch(/auth\.json|chatgpt-secret-token|HTTP 500|\n {4}at /u);
    // No call was made and no window was told of anything.
    expect(realtime.calls).toEqual([]);
    expect(published).toEqual([]);
    expect(sessions.view()).toBeNull();
    // What was answered is said in bb's own log of the plugin, for whoever has to find out why, without the token.
    expect(log.sessions()).toEqual([]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/^Voice could not start: The ChatGPT sign-in on the machine that runs bb has expired\./u);
    expect(warnings[0]).toContain("Behind it: HTTP 500: Codex login at /srv/bb/.codex/auth.json expired on 2026-12-01");
    expect(warnings[0]).not.toContain("chatgpt-secret-token");
  });

  it("SE-4: a Talk whose sign-in fails leaves the earlier session live, and no window is told that a new session took over", async () => {
    const first = await live("w1");
    const before = shown();
    bearer = async () => {
      throw new ConnectionError("Voice Pilot's connection is set to the OpenAI API key, and no key is set. Add one in Voice Pilot's settings.");
    };
    await expect(sessions.start(input("w2"))).rejects.toThrow(/no key is set/u);
    // The same for a sign-in that never answers.
    bearer = () => new Promise<string>(() => undefined);
    const silent = failure(sessions.start(input("w2", 2)));
    await settle();
    await clock.advance(BEARER_WAIT_MS);
    expect((await silent).message).toBe("The sign-in did not answer. Try again.");

    // The earlier session is taken over only once the new Talk has its sign-in: it was not touched.
    expect(sessions.view()).toMatchObject({ sessionId: first.sessionId, holderId: "w1", phase: { kind: "live" } });
    expect(sessions.alive(first.sessionId).live).toBe(true);
    expect(first.sideband.closed).toBe(false);
    expect(realtime.openCalls()).toEqual(["rtc_1"]);
    expect(endings()).toEqual([]);
    expect(shown()).toEqual(before);
    expect(shown().join("\n")).not.toContain("took over");
  });

  it("a sign-in that never answers fails the Talk after fifteen seconds, and the Talk behind it starts", async () => {
    // What codex-realtime is asked through bb has no limit of its own.
    bearer = () => new Promise<string>(() => undefined);
    let first: Error | null = null;
    void sessions.start(input("w1")).catch((error: unknown) => {
      first = error as Error;
    });
    await settle();
    bearer = async () => "tok";
    let second: { sessionId: string; answerSdp: string } | null = null;
    void sessions.start(input("w2")).then((started) => {
      second = started;
    });
    await clock.advance(BEARER_WAIT_MS - 1);
    expect(first).toBeNull();
    expect(second).toBeNull();
    await clock.advance(1);
    expect(BEARER_WAIT_MS).toBe(15_000);
    expect(first).toBeInstanceOf(ConnectionError);
    expect((first as unknown as Error).message).toBe("The sign-in did not answer. Try again.");
    expect(warnings).toEqual(["Voice could not start: The sign-in did not answer. Try again."]);
    // The Talks are taken one at a time: the one behind was held up for those fifteen seconds, and no longer.
    expect(second).toEqual({ sessionId: "s2", answerSdp: "answer for rtc_1" });
    expect(sessions.view()).toMatchObject({ sessionId: "s2", holderId: "w2" });
    expect(realtime.calls).toHaveLength(1);
    // Nothing is waited for but the new session's own deadline.
    expect(clock.waiting).toBe(1);
  });

  it("a sign-in that throws before it answers fails the Talk like one that is refused", async () => {
    bearer = () => {
      throw new ConnectionError("Voice Pilot's connection is set to the OpenAI API key, and no key is set. Add one in Voice Pilot's settings.");
    };
    await expect(sessions.start(input())).rejects.toThrow(/no key is set/u);
    expect(clock.waiting).toBe(0);
    bearer = async () => "tok";
    await expect(sessions.start(input("w1", 2))).resolves.toMatchObject({ sessionId: "s2" });
  });

  it("an error that is not the connection's own is shown as a plain sentence, and said in bb's own log", async () => {
    bearer = async () => {
      throw new TypeError("Cannot read properties of undefined (reading 'authorization')\n    at bearer (/srv/bb/plugins/voice-pilot/server.js:10:3)");
    };
    const failed = await failure(sessions.start(input()));
    expect(failed.message).toBe("Voice Pilot could not start the voice session. bb's log of the plugin says why.");
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("Behind it: Cannot read properties of undefined");
  });

  it("Review Focus 5: two Talks at once leave exactly one session and no open call besides its own", async () => {
    const [a, b] = await Promise.allSettled([sessions.start(input("w1")), sessions.start(input("w2"))]);
    expect(realtime.openCalls()).toHaveLength(1);
    expect(endings()).toEqual(["a new session took over"]);
    // The later Talk has the session; the earlier window was given its answer, and then told that it was over.
    expect(a).toEqual({ status: "fulfilled", value: { sessionId: "s1", answerSdp: "answer for rtc_1" } });
    expect(b).toEqual({ status: "fulfilled", value: { sessionId: "s2", answerSdp: "answer for rtc_2" } });
    expect(sessions.view()).toMatchObject({ sessionId: "s2", holderId: "w2" });
    expect(realtime.openCalls()).toEqual(["rtc_2"]);
    expect(shown()).toEqual(["s1: Voice Pilot · Listening", "s1: Voice ended: a new session took over.", "s2: Voice Pilot · Listening"]);
    expect(log.sessions().map((session) => [session.id, session.reason])).toEqual([
      ["s2", null],
      ["s1", "a new session took over"],
    ]);
  });

  it("SE-4: Talk elsewhere takes over, and the earlier call is hung up before the new one is made", async () => {
    const first = await live("w1");
    const make = realtime.createCall.bind(realtime);
    let openWhenMade: string[] | null = null;
    realtime.createCall = async (a) => {
      openWhenMade = realtime.openCalls();
      return make(a);
    };
    await sessions.start(input("w2"));
    expect(openWhenMade).toEqual([]);
    expect(first.sideband.closed).toBe(true);
    expect(endings()).toEqual(["a new session took over"]);
    expect(sessions.alive(first.sessionId).live).toBe(false);
    expect(sessions.alive("s2").live).toBe(true);
  });

  it("does not wait for ever to take over when the service never answers the hang-up", async () => {
    await live("w1");
    realtime.hangup = () => new Promise<never>(() => undefined);
    let taken = false;
    const taking = sessions.start(input("w2")).then(() => {
      taken = true;
    });
    await settle();
    await clock.advance(HANGUP_WAIT_MS - 1);
    expect(taken).toBe(false);
    expect(endings()).toEqual(["a new session took over"]);
    await clock.advance(1);
    await taking;
    expect(sessions.view()).toMatchObject({ sessionId: "s2" });
  });

  it("says that the settings could not be read, and starts nothing", async () => {
    const broken = new Error("SQLITE_BUSY: database is locked");
    const failing = new Sessions({
      realtime,
      clock,
      reads,
      config: async () => {
        throw broken;
      },
      bearer: async () => "tok",
      publish: (signal) => published.push(signal),
      warn: (message) => warnings.push(message),
      log,
      newId: () => "s9",
    });
    const failed = await failure(failing.start(input()));
    expect(failed.message).toBe("Voice Pilot's settings could not be read.");
    expect(failed.cause).toBe(broken);
    expect(log.sessions()).toEqual([]);
    expect(realtime.calls).toEqual([]);
    expect(published).toEqual([]);
  });

  it("a call that connects after End is hung up, not installed", async () => {
    // The service finishes the call although the request for it was given up.
    realtime.deafToAborts = true;
    const release = realtime.holdCalls();
    const starting = sessions.start(input());
    await settle();
    // The window does not know the session's id yet: it names its Talk by the number it gave it.
    sessions.cancel({ holderId: "w1", intent: 1 });
    expect(realtime.calls).toEqual([]);
    release();
    const gone = await failure(starting);
    expect(gone).toBeInstanceOf(StartEnded);
    expect(gone.message).toBe("Voice ended: ended by you.");
    // The call was made after all, and nobody will join it: it is hung up, and no control connection is opened.
    expect(realtime.calls.map((call) => call.callId)).toEqual(["rtc_1"]);
    expect(realtime.openCalls()).toEqual([]);
    expect(realtime.sidebands).toEqual([]);
    expect(sessions.view()).toBeNull();
    expect(published).toEqual([]);
    // Nothing failed and there never was a session: no session log, and nothing in bb's log.
    expect(log.sessions()).toEqual([]);
    expect(warnings).toEqual([]);
  });

  it("says in bb's own log that a call made after End could not be hung up", async () => {
    realtime.deafToAborts = true;
    const release = realtime.holdCalls();
    const starting = sessions.start(input());
    await settle();
    sessions.cancel({ holderId: "w1", intent: 1 });
    realtime.failNextHangup(new ConnectionError("The voice service refused the hang-up (500)."));
    release();
    await expect(starting).rejects.toBeInstanceOf(StartEnded);
    // The call is open and paid for, and it has no session whose log could say so.
    expect(realtime.openCalls()).toEqual(["rtc_1"]);
    expect(warnings).toEqual(["The call could not be hung up: The voice service refused the hang-up (500). It may stay open until the voice service ends it."]);
    expect(log.sessions()).toEqual([]);
  });

  it("End while the call is being placed gives the request up, and shows nothing for it", async () => {
    const release = realtime.holdCalls();
    const starting = sessions.start(input());
    await settle();
    sessions.cancel({ holderId: "w1", intent: 1 });
    const gone = await failure(starting);
    release();
    expect(gone).toBeInstanceOf(StartEnded);
    expect(realtime.calls).toEqual([]);
    // Giving a call up is not a service that cannot be reached: nothing is said of it anywhere.
    expect(log.sessions()).toEqual([]);
    expect(warnings).toEqual([]);
    expect(published).toEqual([]);
    expect(clock.waiting).toBe(0);
  });

  it("End while the sign-in is being fetched gives the Talk up at once, and the next Talk starts", async () => {
    bearer = () => new Promise<string>(() => undefined);
    const starting = failure(sessions.start(input("w1", 4)));
    await settle();
    sessions.cancel({ holderId: "w1", intent: 4 });
    const gone = await starting;
    expect(gone).toBeInstanceOf(StartEnded);
    expect(gone.message).toBe("Voice ended: ended by you.");
    expect(realtime.calls).toEqual([]);
    expect(published).toEqual([]);
    expect(log.sessions()).toEqual([]);
    expect(warnings).toEqual([]);
    expect(clock.waiting).toBe(0);
    bearer = async () => "tok";
    await expect(sessions.start(input("w1", 6))).resolves.toEqual({ sessionId: "s2", answerSdp: "answer for rtc_1" });
  });

  it("End of a Talk that waits its turn refuses it when its turn comes, and nothing is read or called for it", async () => {
    const release = realtime.holdCalls();
    const first = sessions.start(input("w1"));
    const second = failure(sessions.start(input("w2", 7)));
    await settle();
    sessions.cancel({ holderId: "w2", intent: 7 });
    release();
    await expect(first).resolves.toMatchObject({ sessionId: "s1" });
    const gone = await second;
    expect(gone).toBeInstanceOf(StartEnded);
    expect(gone.message).toBe("Voice ended: ended by you.");
    // The first Talk's session was not taken over for it.
    expect(sessions.view()).toMatchObject({ sessionId: "s1", holderId: "w1" });
    expect(endings()).toEqual([]);
    expect(realtime.calls).toHaveLength(1);
    expect(configReads).toBe(1);
  });

  it("End while the earlier session is being taken over makes no call", async () => {
    await live("w1");
    realtime.hangup = () => new Promise<never>(() => undefined);
    const starting = failure(sessions.start(input("w2")));
    await settle();
    expect(endings()).toEqual(["a new session took over"]);
    sessions.cancel({ holderId: "w2", intent: 1 });
    await clock.advance(HANGUP_WAIT_MS);
    expect(await starting).toBeInstanceOf(StartEnded);
    expect(realtime.calls).toHaveLength(1);
    expect(sessions.view()).toBeNull();
    expect(shown().at(-1)).toBe("s1: Voice ended: a new session took over.");
  });

  it("a cancel for a Talk that already answered ends its session as ended by you, whatever its controls' numbers have reached", async () => {
    const { sessionId, sideband } = await live("w1");
    sessions.intent({ sessionId, seq: 9, action: "mute" });
    // The window tapped End before the Talk's answer reached it, so it never learned the session's id.
    sessions.cancel({ holderId: "w1", intent: 1 });
    await settle();
    expect(endings()).toEqual(["ended by you"]);
    expect(sessions.view()).toBeNull();
    expect(sessions.alive(sessionId).live).toBe(false);
    expect(sideband.closed).toBe(true);
    expect(realtime.openCalls()).toEqual([]);
    expect(logged(sessionId).at(-1)).toBe("session: Voice ended: ended by you");
  });

  it("a cancel that names no Talk does nothing: another window, another number, or a Talk that is over", async () => {
    const first = await live("w1");
    sessions.cancel({ holderId: "w2", intent: 1 });
    sessions.cancel({ holderId: "w1", intent: 2 });
    expect(sessions.view()).toMatchObject({ sessionId: first.sessionId, phase: { kind: "live" } });
    sessions.intent({ sessionId: first.sessionId, seq: 2, action: "end" });
    await settle();
    // The same window talks again, with its next number. A late cancel of its first Talk is not this one's.
    const second = await live("w1", 3);
    sessions.cancel({ holderId: "w1", intent: 1 });
    await settle();
    expect(sessions.view()).toMatchObject({ sessionId: second.sessionId, phase: { kind: "live" } });
    expect(endings()).toEqual(["ended by you"]);
    expect(realtime.openCalls()).toEqual(["rtc_2"]);
    // A Talk that failed is not there to be cancelled either.
    realtime.failNextCall(new ConnectionError("The voice service refused the call."));
    await expect(sessions.start(input("w3", 5))).rejects.toThrow("The voice service refused the call.");
    expect(() => sessions.cancel({ holderId: "w3", intent: 5 })).not.toThrow();
  });

  it("P-9: only the newest control of the holding window applies, and one for another session does nothing", async () => {
    const { sessionId } = await live();
    sessions.intent({ sessionId, seq: 3, action: "mute" });
    expect(sessions.view()).toMatchObject({ phase: { kind: "live", muted: true } });
    // An unmute tapped before the mute arrives after it.
    sessions.intent({ sessionId, seq: 2, action: "unmute" });
    expect(sessions.view()).toMatchObject({ phase: { kind: "live", muted: true } });
    sessions.intent({ sessionId: "s0", seq: 9, action: "end" });
    expect(sessions.view()).toMatchObject({ sessionId, phase: { kind: "live" } });
    sessions.intent({ sessionId, seq: 4, action: "end" });
    expect(sessions.view()).toBeNull();
    expect(endings()).toEqual(["ended by you"]);
    expect(realtime.openCalls()).toEqual([]);
  });

  it("lives as long as its window shows it is there, and ends when the window stops", async () => {
    const { sessionId } = await live();
    for (let beat = 0; beat < 8; beat += 1) {
      await clock.advance(15_000);
      expect(sessions.alive(sessionId).live).toBe(true);
    }
    expect(sessions.view()).toMatchObject({ phase: { kind: "live" } });
    await clock.advance(ALIVE_TIMEOUT_MS);
    expect(endings()).toEqual(["the app stopped answering"]);
    expect(sessions.alive(sessionId).live).toBe(false);
    expect(realtime.openCalls()).toEqual([]);
  });

  it("ends as the connection was lost when the control connection drops, and hangs the call up", async () => {
    const { sideband } = await live();
    sideband.drop(1006);
    await settle();
    expect(endings()).toEqual(["the connection was lost"]);
    expect(sessions.view()).toBeNull();
    expect(realtime.openCalls()).toEqual([]);
  });

  it("ends as the connection was lost when its window says it lost the call, whatever its controls' numbers have reached", async () => {
    const { sessionId, sideband } = await live();
    sessions.intent({ sessionId, seq: 9, action: "mute" });
    // No control, so no number decides it: it is what happened to the window's own connection.
    sessions.intent({ sessionId, seq: 2, action: "lost" });
    await settle();
    expect(endings()).toEqual(["the connection was lost"]);
    expect(sessions.view()).toBeNull();
    expect(sessions.alive(sessionId).live).toBe(false);
    expect(sideband.closed).toBe(true);
    expect(realtime.openCalls()).toEqual([]);
    expect(logged(sessionId).at(-1)).toBe("session: Voice ended: the connection was lost");
  });

  // A live run ended one second after its Talk as "the connection was lost", and nothing said which of the two
  // connections it was, or whether the control connection had ever opened.
  it("says in the log which connection was lost: the control connection, with its close code", async () => {
    const opened = await live("w1");
    opened.sideband.drop(1011);
    await settle();
    expect(logged(opened.sessionId).slice(-2)).toEqual([
      "error: The control connection to the voice service closed: Code 1011, after it had opened.",
      "session: Voice ended: the connection was lost",
    ]);
  });

  it("says in the log that it was the window that lost the call", async () => {
    const { sessionId } = await live();
    sessions.intent({ sessionId, seq: 2, action: "lost" });
    await settle();
    expect(logged(sessionId).slice(-2)).toEqual(["error: The window lost its connection to the call", "session: Voice ended: the connection was lost"]);
  });

  it("a lost connection said of a session that is over, or of none, does nothing", async () => {
    expect(() => sessions.intent({ sessionId: "s0", seq: 1, action: "lost" })).not.toThrow();
    const first = await live("w1");
    sessions.intent({ sessionId: first.sessionId, seq: 2, action: "end" });
    await settle();
    sessions.intent({ sessionId: first.sessionId, seq: 3, action: "lost" });
    await settle();
    expect(endings()).toEqual(["ended by you"]);
    expect(logged(first.sessionId).at(-1)).toBe("session: Voice ended: ended by you");
    // Nor does it end the session that came after the one it names.
    const second = await live("w1", 4);
    const told = published.length;
    sessions.intent({ sessionId: first.sessionId, seq: 5, action: "lost" });
    sessions.intent({ sessionId: "s0", seq: 6, action: "lost" });
    await settle();
    expect(published).toHaveLength(told);
    expect(sessions.view()).toMatchObject({ sessionId: second.sessionId, phase: { kind: "live" } });
    expect(realtime.openCalls()).toEqual(["rtc_2"]);
  });

  it("keeps a hang-up that failed in the log, and still starts the next Talk", async () => {
    const { sessionId } = await live("w1");
    realtime.failNextHangup(new ConnectionError("The voice service refused the hang-up (500)."));
    await expect(sessions.start(input("w2"))).resolves.toMatchObject({ sessionId: "s2" });
    expect(logged(sessionId).at(-1)).toBe(
      "error: The call could not be hung up: The voice service refused the hang-up (500). It may stay open until the voice service ends it.",
    );
    // This call is the one thing left open, and the log says so.
    expect(realtime.openCalls()).toEqual(["rtc_1", "rtc_2"]);
  });

  it("keeps a call's bearer no longer than until its hang-up is sent", async () => {
    bearer = async () => "tok-secret";
    const { sessionId } = await live();
    // The session keeps the call's id and bearer for the hang-up it owes. Its fields are read here as they are,
    // since nothing it does shows what it still holds.
    const held = (sessions as unknown as { current: { call: unknown } }).current;
    expect(held.call).toEqual({ callId: "rtc_1", bearer: "tok-secret" });
    // The service never answers the hang-up: what is kept does not wait for its answer.
    const sent: string[] = [];
    realtime.hangup = (call) => {
      sent.push(call.bearer);
      return new Promise<never>(() => undefined);
    };
    sessions.intent({ sessionId, seq: 2, action: "end" });
    expect(sent).toEqual(["tok-secret"]);
    expect(held.call).toBeNull();
  });

  it("does not keep the bearer of a call that was made after End", async () => {
    bearer = async () => "tok-secret";
    realtime.deafToAborts = true;
    const release = realtime.holdCalls();
    const starting = failure(sessions.start(input()));
    await settle();
    const held = (sessions as unknown as { starting: { call: unknown } }).starting;
    expect(held.call).toBeNull();
    sessions.cancel({ holderId: "w1", intent: 1 });
    release();
    expect(await starting).toBeInstanceOf(StartEnded);
    expect(realtime.hungUp).toEqual(["rtc_1"]);
    expect(held.call).toBeNull();
  });

  it("ST-1: a setting changed during a session does not change that session", async () => {
    settings = { ...settings, style: "Speak like a ship's bosun.", voice: "cedar" };
    const release = realtime.holdCalls();
    const starting = sessions.start(input());
    await settle();
    // The settings change while the call is still being placed.
    settings = { ...settings, style: "Speak like a judge.", voice: "ash" };
    release();
    await starting;
    expect(realtime.calls[0].session).toMatchObject({ audio: { output: { voice: "cedar" } } });
    const sideband = realtime.last;
    sideband.open();
    await settle();
    const greeting = sideband.sent[0].response as { instructions: string };
    expect(greeting.instructions).toContain("Speak like a ship's bosun.");
    expect(greeting.instructions).not.toContain("judge");
    expect(configReads).toBe(1);

    // The next session starts with the settings as they are then.
    await sessions.start(input("w1", 2));
    expect(realtime.calls[1].session).toMatchObject({ audio: { output: { voice: "ash" } } });
    expect((realtime.calls[1].session as { instructions: string }).instructions).toContain("Speak like a judge.");
    expect(configReads).toBe(2);
  });

  it("gives each session handles of its own", async () => {
    reads.thread({ id: "thr_a", title: "Alpha" });
    reads.thread({ id: "thr_b", title: "Beta", updatedAt: 5 });
    const first = await live("w1");
    speaks(first.sideband, "vp_1", "resp_1", "Hello.");
    says(first.sideband, "item_1", "Find beta.");
    reads.finds(["thr_b"]);
    first.sideband.emit({ type: "response.created", response: { id: "resp_2", metadata: { vp: "vp_2" } } });
    first.sideband.emit({ type: "response.function_call_arguments.done", response_id: "resp_2", call_id: "call_1", name: "find_threads", arguments: '{"query":"beta"}' });
    await settle();
    expect((first.sideband.outputs().call_1 as { information: string }).information).toContain("T1: \"Beta\"");

    const second = await live("w2");
    speaks(second.sideband, "vp_1", "resp_1", "Hello.");
    says(second.sideband, "item_1", "Read T1.");
    second.sideband.emit({ type: "response.created", response: { id: "resp_2", metadata: { vp: "vp_2" } } });
    second.sideband.emit({ type: "response.function_call_arguments.done", response_id: "resp_2", call_id: "call_1", name: "read_reply", arguments: '{"thread":"T1"}' });
    await settle();
    // T1 was the first session's name for a thread. The second was never told of one.
    expect(second.sideband.outputs().call_1).toEqual({ error: "There is no such thread." });
  });
});

const CONTROL_REFUSED =
  "The voice service made the call but refused the server's connection to it. Try again; if it keeps happening on a ChatGPT sign-in, an OpenAI key may be needed.";

describe("a Talk waits for the voice service, and not for ever", () => {
  /** A Talk whose outcome a test reads when it wants to: `settled` says whether it has one yet. */
  function talk(holderId = "w1", intent = 1) {
    const state = { settled: false };
    const outcome = sessions.start(input(holderId, intent)).finally(() => {
      state.settled = true;
    });
    // Read later, so not unhandled meanwhile.
    outcome.catch(() => undefined);
    return { outcome, state };
  }

  /** Nothing is left of a Talk that failed: no session, no call, nothing shown, no session log. */
  function nothingLeft(): void {
    expect(sessions.view()).toBeNull();
    expect(sessions.alive("s1")).toEqual({ live: false, muted: false });
    expect(realtime.openCalls()).toEqual([]);
    expect(published).toEqual([]);
    expect(log.sessions()).toEqual([]);
    expect(clock.waiting).toBe(0);
  }

  it("a call the voice service never answers fails the Talk after fifteen seconds, with a sentence, and gives the request up", async () => {
    expect(CALL_WAIT_MS).toBe(15_000);
    const release = realtime.holdCalls();
    const { outcome, state } = talk();
    await settle();
    await clock.advance(CALL_WAIT_MS - 1);
    expect(state.settled).toBe(false);
    await clock.advance(1);
    const failed = await failure(outcome);
    expect(failed).toBeInstanceOf(ConnectionError);
    expect(failed.message).toBe("The voice service did not answer. Try again.");
    // The request was given up: the service made no call.
    expect(realtime.calls).toEqual([]);
    nothingLeft();
    expect(warnings).toEqual(["Voice could not start: The voice service did not answer. Try again."]);
    // The Talk behind it is taken.
    release();
    await expect(sessions.start(input("w1", 2))).resolves.toMatchObject({ sessionId: "s2" });
  });

  it("a call the service makes after those fifteen seconds all the same is hung up, and the Talk still fails", async () => {
    realtime.deafToAborts = true;
    const release = realtime.holdCalls();
    const { outcome } = talk();
    await settle();
    await clock.advance(CALL_WAIT_MS);
    release();
    expect((await failure(outcome)).message).toBe("The voice service did not answer. Try again.");
    expect(realtime.calls.map((call) => call.callId)).toEqual(["rtc_1"]);
    expect(realtime.sidebands).toEqual([]);
    nothingLeft();
  });

  // What the live run saw, six times of six: the call was made, and its control connection was closed unopened.
  it("a control connection that closes before it opened fails the Talk with a sentence: the call is hung up and nothing is left", async () => {
    realtime.sidebandsOpen = "by-hand";
    const { outcome, state } = talk();
    await settle();
    expect(state.settled).toBe(false);
    realtime.last.drop(1006);
    const failed = await failure(outcome);
    expect(failed).toBeInstanceOf(ConnectionError);
    expect(failed.message).toBe(CONTROL_REFUSED);
    expect(realtime.hungUp).toEqual(["rtc_1"]);
    nothingLeft();
    // What lay behind it is said in bb's own log of the plugin, and only there.
    expect(warnings).toEqual([`Voice could not start: ${CONTROL_REFUSED} Behind it: The control connection closed with code 1006 before it had opened.`]);
    realtime.sidebandsOpen = "at-once";
    await expect(sessions.start(input("w1", 2))).resolves.toMatchObject({ sessionId: "s2" });
  });

  it("one that neither opens nor closes fails the Talk five seconds after the call was accepted", async () => {
    expect(CONTROL_WAIT_MS).toBe(5_000);
    realtime.sidebandsOpen = "by-hand";
    const { outcome, state } = talk();
    await settle();
    await clock.advance(CONTROL_WAIT_MS - 1);
    expect(state.settled).toBe(false);
    expect(realtime.hungUp).toEqual([]);
    await clock.advance(1);
    const failed = await failure(outcome);
    expect(failed).toBeInstanceOf(ConnectionError);
    expect(failed.message).toBe(CONTROL_REFUSED);
    expect(realtime.hungUp).toEqual(["rtc_1"]);
    expect(realtime.last.closed).toBe(true);
    expect(warnings).toEqual([`Voice could not start: ${CONTROL_REFUSED} Behind it: The control connection had not opened after 5 seconds.`]);
    nothingLeft();
  });

  it("the usual order: nothing is answered, shown or logged until the control connection opened, and then all of it is", async () => {
    realtime.sidebandsOpen = "by-hand";
    const { outcome, state } = talk();
    await settle();
    await clock.advance(CONTROL_WAIT_MS - 1);
    expect(state.settled).toBe(false);
    expect(sessions.view()).toBeNull();
    expect(published).toEqual([]);
    expect(log.sessions()).toEqual([]);

    realtime.last.open();
    await expect(outcome).resolves.toEqual({ sessionId: "s1", answerSdp: "answer for rtc_1" });
    // The windows never see this session connecting: its first view is live.
    expect(shown()).toEqual(["s1: Voice Pilot · Listening"]);
    expect(sessions.view()).toMatchObject({ sessionId: "s1", phase: { kind: "live" } });
    expect(log.sessions().map((session) => session.id)).toEqual(["s1"]);
    // The wait's limit went with it.
    await clock.advance(CONTROL_WAIT_MS);
    expect(endings()).toEqual([]);
    expect(realtime.openCalls()).toEqual(["rtc_1"]);
    expect(warnings).toEqual([]);
  });

  it("End during the wait gives the Talk up: its call is hung up, and nothing failed", async () => {
    realtime.sidebandsOpen = "by-hand";
    const { outcome } = talk();
    await settle();
    sessions.cancel({ holderId: "w1", intent: 1 });
    const gone = await failure(outcome);
    expect(gone).toBeInstanceOf(StartEnded);
    expect(gone.message).toBe("Voice ended: ended by you.");
    expect(realtime.hungUp).toEqual(["rtc_1"]);
    expect(realtime.last.closed).toBe(true);
    nothingLeft();
    expect(warnings).toEqual([]);
  });

  it("a window that gives its start up as failed during the wait ends the Talk as the connection was lost, and its call is hung up", async () => {
    realtime.sidebandsOpen = "by-hand";
    const { outcome } = talk();
    await settle();
    sessions.cancel({ holderId: "w1", intent: 1, reason: "failed" });
    const gone = await failure(outcome);
    expect(gone).toBeInstanceOf(StartEnded);
    expect(gone.message).toBe("Voice ended: the connection was lost.");
    expect(realtime.hungUp).toEqual(["rtc_1"]);
    nothingLeft();
    // It never was a session, so what the window said goes to bb's own log of the plugin.
    expect(warnings).toEqual(["The window could not join the call, and gave it up"]);
  });

  it("the plugin stopping during the wait ends the Talk as the plugin stopped, and hangs its call up", async () => {
    realtime.sidebandsOpen = "by-hand";
    const { outcome } = talk();
    await settle();
    await sessions.dispose();
    expect((await failure(outcome)).message).toBe("Voice ended: the plugin stopped.");
    expect(realtime.openCalls()).toEqual([]);
    expect(published).toEqual([]);
    expect(log.sessions()).toEqual([]);
  });

  it("SE-4: a Talk elsewhere during the wait takes its turn: it takes over a session that came up, and one call is left", async () => {
    realtime.sidebandsOpen = "by-hand";
    const first = talk("w1");
    await settle();
    const second = talk("w2");
    await settle();
    // The second waits its turn: no second call while the first is not through.
    expect(realtime.calls).toHaveLength(1);
    realtime.sidebands[0].open();
    await expect(first.outcome).resolves.toMatchObject({ sessionId: "s1" });
    await settle();
    expect(realtime.calls).toHaveLength(2);
    realtime.sidebands[1].open();
    await expect(second.outcome).resolves.toMatchObject({ sessionId: "s2" });
    expect(shown()).toEqual(["s1: Voice Pilot · Listening", "s1: Voice ended: a new session took over.", "s2: Voice Pilot · Listening"]);
    expect(realtime.openCalls()).toEqual(["rtc_2"]);
  });

  it("a Talk behind one whose control connection never opened starts, and no window is told of a take-over", async () => {
    realtime.sidebandsOpen = "by-hand";
    const first = talk("w1");
    await settle();
    const second = talk("w2");
    await clock.advance(CONTROL_WAIT_MS);
    expect((await failure(first.outcome)).message).toBe(CONTROL_REFUSED);
    await settle();
    realtime.last.open();
    await expect(second.outcome).resolves.toMatchObject({ sessionId: "s2" });
    expect(shown()).toEqual(["s2: Voice Pilot · Listening"]);
    expect(realtime.openCalls()).toEqual(["rtc_2"]);
  });

  it("whatever fails while the call is placed fails the Talk and leaves no session behind", async () => {
    // The log cannot be opened: the session cannot begin.
    const open = log.open.bind(log);
    log.open = () => {
      throw new Error("database is locked");
    };
    const failed = await failure(sessions.start(input()));
    expect(failed.message).toBe("Voice Pilot could not start the voice session. bb's log of the plugin says why.");
    expect(sessions.alive("s1")).toEqual({ live: false, muted: false });
    expect(sessions.view()).toBeNull();
    expect(realtime.openCalls()).toEqual([]);
    expect(published).toEqual([]);
    expect(warnings).toEqual([expect.stringContaining("Behind it: database is locked")]);
    expect(clock.waiting).toBe(0);
    log.open = open;

    // The voice service's port throws before it returns a promise.
    realtime.createCall = () => {
      throw new Error("no such port");
    };
    await expect(sessions.start(input("w1", 2))).rejects.toThrow("Voice Pilot could not start the voice session.");
    expect(sessions.alive("s2")).toEqual({ live: false, muted: false });
    expect(clock.waiting).toBe(0);
  });
});

describe("a hang-up the voice service answers as if the call did not exist", () => {
  const UNPROVEN = "error: The hang-up was answered as if the call did not exist (404), though its control connection had opened: the call may stay open until its window closes its end, or the voice service ends it.";

  it("is said once in the session's log when the call's control connection had opened", async () => {
    const { sessionId } = await live();
    realtime.hangupAnswers = "not-found";
    sessions.intent({ sessionId, seq: 1, action: "end" });
    await settle();
    expect(logged(sessionId).slice(-2)).toEqual(["session: Voice ended: ended by you", UNPROVEN]);
    expect(logged(sessionId).filter((line) => line.startsWith("error:"))).toHaveLength(1);
    expect(warnings).toEqual([]);
    // The next Talk starts all the same.
    realtime.hangupAnswers = "hung-up";
    await expect(sessions.start(input("w1", 2))).resolves.toMatchObject({ sessionId: "s2" });
  });

  it("is nothing to say of a call whose control connection never opened: the window may have closed its end", async () => {
    realtime.sidebandsOpen = "by-hand";
    realtime.hangupAnswers = "not-found";
    const starting = sessions.start(input());
    starting.catch(() => undefined);
    await settle();
    realtime.last.drop(1006);
    await expect(starting).rejects.toBeInstanceOf(ConnectionError);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).not.toContain("404");
  });
});

describe("what the holding window is answered when it shows it is there", () => {
  it("B5: says whether the session is live, and whether its microphone is muted as the server has it", async () => {
    const { sessionId, sideband } = await live();
    expect(sessions.alive(sessionId)).toEqual({ live: true, muted: false });
    sessions.intent({ sessionId, seq: 1, action: "mute" });
    expect(sessions.alive(sessionId)).toEqual({ live: true, muted: true });
    sessions.intent({ sessionId, seq: 2, action: "unmute" });
    expect(sessions.alive(sessionId)).toEqual({ live: true, muted: false });

    // Muted by voice: the one broadcast that tells the window may be lost, and this answer says it again.
    speaks(sideband, "vp_1", "resp_1", "Hello.");
    says(sideband, "item_1", "Mute the microphone.");
    await calls(sideband, "vp_2", "resp_2", "call_1", "mute_microphone");
    expect(published.filter((signal) => signal.kind === "mute")).toHaveLength(1);
    expect(sessions.alive(sessionId)).toEqual({ live: true, muted: true });

    sessions.intent({ sessionId, seq: 3, action: "end" });
    expect(sessions.alive(sessionId)).toEqual({ live: false, muted: false });
    expect(sessions.alive("s0")).toEqual({ live: false, muted: false });
  });
});

describe("a start the window gave up because it failed", () => {
  it("ends a session already made as the connection was lost, and the log says what was lost", async () => {
    const { sessionId, sideband } = await live("w1");
    sessions.cancel({ holderId: "w1", intent: 1, reason: "failed" });
    await settle();
    expect(endings()).toEqual(["the connection was lost"]);
    expect(logged(sessionId).slice(-2)).toEqual(["error: The window could not join the call, and gave it up", "session: Voice ended: the connection was lost"]);
    expect(sideband.closed).toBe(true);
    expect(realtime.openCalls()).toEqual([]);
  });

  it("gives up a Talk that has no session yet like any other cancel", async () => {
    const release = realtime.holdCalls();
    const starting = sessions.start(input());
    starting.catch(() => undefined);
    await settle();
    sessions.cancel({ holderId: "w1", intent: 1, reason: "failed" });
    await expect(starting).rejects.toBeInstanceOf(StartEnded);
    release();
    expect(realtime.calls).toEqual([]);
    expect(published).toEqual([]);
    expect(log.sessions()).toEqual([]);
  });
});

describe("when the plugin stops", () => {
  it("dispose ends the session as the plugin stopped and hangs up", async () => {
    const { sessionId, sideband } = await live();
    await sessions.dispose();
    expect(endings()).toEqual(["the plugin stopped"]);
    expect(realtime.openCalls()).toEqual([]);
    expect(sideband.closed).toBe(true);
    expect(sessions.view()).toBeNull();
    expect(logged(sessionId).at(-1)).toBe("session: Voice ended: the plugin stopped");
    expect(log.sessions()[0]).toMatchObject({ id: sessionId, reason: "the plugin stopped" });
    expect(clock.waiting).toBe(0);
    // Nothing starts once the plugin stopped.
    const refused = await failure(sessions.start(input("w2")));
    expect(refused).toBeInstanceOf(StartEnded);
    expect(refused.message).toBe("Voice ended: the plugin stopped.");
    expect(realtime.calls).toHaveLength(1);
  });

  it("gives up a call that is still being placed, and one that is made all the same is hung up", async () => {
    realtime.deafToAborts = true;
    const release = realtime.holdCalls();
    const starting = sessions.start(input());
    await settle();
    const disposing = sessions.dispose();
    release();
    await disposing;
    await expect(starting).rejects.toThrow("Voice ended: the plugin stopped.");
    expect(realtime.calls).toHaveLength(1);
    expect(realtime.openCalls()).toEqual([]);
    expect(published).toEqual([]);
  });

  it("releases a Talk that waits for a sign-in which never answers", async () => {
    bearer = () => new Promise<string>(() => undefined);
    const starting = failure(sessions.start(input()));
    await settle();
    let disposed = false;
    void sessions.dispose().then(() => {
      disposed = true;
    });
    await settle();
    // Not after the five seconds the stopping waits at most, and not after the sign-in's fifteen: at once.
    expect(disposed).toBe(true);
    const gone = await starting;
    expect(gone).toBeInstanceOf(StartEnded);
    expect(gone.message).toBe("Voice ended: the plugin stopped.");
    expect(clock.waiting).toBe(0);
    expect(warnings).toEqual([]);
    expect(realtime.calls).toEqual([]);
  });

  it("refuses a Talk that was waiting its turn", async () => {
    const release = realtime.holdCalls();
    const first = sessions.start(input("w1"));
    const second = sessions.start(input("w2"));
    await settle();
    const disposing = sessions.dispose();
    release();
    await disposing;
    await expect(first).rejects.toThrow("Voice ended: the plugin stopped.");
    await expect(second).rejects.toThrow("Voice ended: the plugin stopped.");
    expect(realtime.calls).toEqual([]);
    expect(configReads).toBe(1);
  });

  it("does not wait for ever on a hang-up the service never answers, and writes nothing once it has stopped", async () => {
    const { sessionId } = await live();
    let fail: (error: Error) => void = () => undefined;
    realtime.hangup = () =>
      new Promise<never>((_resolve, reject) => {
        fail = reject;
      });
    let disposed = false;
    const disposing = sessions.dispose().then(() => {
      disposed = true;
    });
    await clock.advance(HANGUP_WAIT_MS - 1);
    expect(disposed).toBe(false);
    await clock.advance(1);
    await disposing;
    expect(disposed).toBe(true);
    // bb has closed the plugin's database and log by now: a hang-up that fails this late is not written anywhere.
    const before = logged(sessionId);
    fail(new ConnectionError("The voice service could not be reached: timed out"));
    await settle();
    expect(logged(sessionId)).toEqual(before);
  });
});
