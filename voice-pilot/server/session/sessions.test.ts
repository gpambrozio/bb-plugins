import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { StartInput } from "../../shared/contract";
import { cardTitle, type Signal } from "../../shared/protocol";
import { type Played, soundQuery } from "../../shared/sound";
import { CUT_ANSWER_MS } from "../core/deadlines";
import { ALIVE_TIMEOUT_MS } from "../core/step";
import type { ServiceEvent } from "../core/types";
import { MIGRATIONS, logStore, type LogStore } from "../log/store";
import { ConnectionError, callBearer } from "../service/credentials";
import { type SessionConfig, sessionConfig } from "../settings";
import { FakeBbReads, FakeClock, FakeRealtime, type FakeVoice, FakeWindow, settle } from "../testing/fakes";
import { Runner } from "./runner";
import { BEARER_WAIT_MS, MICROPHONE_ALIVE_MS, SERVICE_WAIT_MS, SETTINGS_WAIT_MS, SOUND_WAIT_MS, Sessions, type SessionsDeps, type SoundHandlers, StartEnded, WINDOW_WORD_MS } from "./sessions";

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

type Started = { sessionId: string; ticket: string };

function input(holderId = "w1", intent = 1): StartInput {
  return { holderId, intent, client: "desktop", threadOnScreen: null, hostId: null };
}

/** The one Sessions of a bb, with what a test wants different. */
function make(different: Partial<SessionsDeps> = {}): Sessions {
  let ids = 0;
  let tickets = 0;
  return new Sessions({
    realtime,
    clock,
    reads,
    config: async () => {
      configReads += 1;
      return settings;
    },
    bearer: (config) => bearer(config),
    // No test of this file gets as far as a yes: the core that asks for an action is played in sessions.acts.test.ts.
    act: async () => {
      throw new Error("No action is carried out in this test.");
    },
    publish: (signal) => published.push(signal),
    warn: (message) => warnings.push(message),
    log,
    newId: () => {
      ids += 1;
      return `s${ids}`;
    },
    newTicket: () => {
      tickets += 1;
      return `ticket-${tickets}`;
    },
    ...different,
  });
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
  sessions = make();
});

afterEach(() => {
  vi.restoreAllMocks();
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

/** A window opens the sound connection of a session with a ticket, as the socket's route does. */
function joins(sessionId: string, ticket: string, from: Sessions = sessions): { window: FakeWindow; socket: SoundHandlers } {
  const window = new FakeWindow();
  const socket = from.sound(new URLSearchParams(soundQuery(sessionId, ticket)));
  socket.onOpen(window);
  return { window, socket };
}

/** A session's two connections as a test plays them: the voice service's, and the holding window's sound socket. */
type Sounding = { voice: FakeVoice; window: FakeWindow; socket: SoundHandlers };

/** Talk is tapped, the service takes the session and the window's sound connection comes: the session is live, and the greeting's facts were read. */
async function live(holderId = "w1", intent = 1, from: Sessions = sessions): Promise<Sounding & { sessionId: string }> {
  const started = await from.start(input(holderId, intent));
  const voice = realtime.last;
  const joined = joins(started.sessionId, started.ticket, from);
  await settle();
  return { sessionId: started.sessionId, voice, ...joined };
}

/** 20 ms of microphone, every byte `fill`. */
function microphone(fill: number): Uint8Array {
  return new Uint8Array(960).fill(fill);
}

/** `ms` of a reply's sound, as the service sends it, every byte `fill`. */
function sound(voice: FakeVoice, responseId: string, ms: number, fill = 1): void {
  voice.emit({ type: "response.output_audio.delta", response_id: responseId, item_id: `item_of_${responseId}`, delta: Buffer.alloc(ms * 48, fill).toString("base64") });
}

/** The window says how much of a reply it has played, and what it is doing with it. */
function reports({ window, socket }: Sounding, reply: number, ms: number, state: Played["state"]): void {
  socket.onMessage(window, JSON.stringify({ t: "played", reply, ms, state } satisfies Played));
}

/** How long the sound of a reply of `speaks` is: short enough to go to the window at once. */
const SPOKEN_MS = 120;

/**
 * The service makes the reply it was asked for under `key` and says `words`. Its sound goes down to the window,
 * which plays it to its end and says so. Answers the reply's number on the sound connection.
 */
function speaks(session: Sounding, key: string, id: string, words: string): number {
  const { voice, window } = session;
  voice.emit({ type: "response.created", response: { id, metadata: { vp: key } } });
  sound(voice, id, SPOKEN_MS);
  const reply = window.frames().at(-1)?.reply ?? 0;
  reports(session, reply, 40, "playing");
  voice.emit({ type: "response.output_audio_transcript.done", response_id: id, transcript: words });
  voice.emit({ type: "response.output_audio.done", response_id: id });
  voice.emit({ type: "response.done", response: { id, status: "completed" } });
  reports(session, reply, SPOKEN_MS, "ended");
  return reply;
}

/** The user says something and the service writes it down. */
function says(voice: FakeVoice, itemId: string, words: string): void {
  voice.emit({ type: "input_audio_buffer.speech_started", item_id: itemId });
  voice.emit({ type: "input_audio_buffer.speech_stopped", item_id: itemId });
  voice.emit({ type: "input_audio_buffer.committed", item_id: itemId });
  voice.emit({ type: "conversation.item.input_audio_transcription.completed", item_id: itemId, transcript: words });
}

/** The reply `id`, made for `key`, calls a tool and ends without a word. */
async function calls(voice: FakeVoice, key: string, id: string, callId: string, name: string): Promise<void> {
  voice.emit({ type: "response.created", response: { id, metadata: { vp: key } } });
  voice.emit({ type: "response.function_call_arguments.done", response_id: id, call_id: callId, name, arguments: "{}" });
  voice.emit({ type: "response.done", response: { id, status: "completed" } });
  await settle();
}

/** The keys of the replies asked of the service, oldest first. */
function asked(voice: FakeVoice): string[] {
  return voice.ofType("response.create").map((event) => String(event.event_id));
}

/** What went to the service after the session's settings, as one line each. */
function sent(voice: FakeVoice): string[] {
  return voice.sent.slice(1).map((event) => `${String(event.type)}${event.type === "response.create" ? ` ${String(event.event_id)}` : ""}`);
}

async function failure(promise: Promise<unknown>): Promise<Error> {
  return promise.then(
    () => {
      throw new Error("expected a failure");
    },
    (error: unknown) => error as Error,
  );
}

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

const SERVICE_SILENT = "The voice service did not answer. Try again.";
const SERVICE_REFUSED = "The voice service did not take the connection. Check the key or the sign-in in Voice Pilot's settings, then try again.";
/** The first entry of a session's log, when the service answered the settings as they were asked for. */
const TOOK = "session: The voice service took the session: Model gpt-realtime-2.1. Words are written down in en.";
const NO_KEY = "Voice Pilot's connection is set to the OpenAI API key, and no key is set. Add one in Voice Pilot's settings.";

describe("a session, from Talk to its end", () => {
  it("plays a whole session: Talk, the window's sound connection, greeting, a question answered from bb, goodbye", async () => {
    reads.thread({ id: "thr_login", title: "Fix the login test", state: "waiting", updatedAt: 2 });
    reads.thread({ id: "thr_docs", title: "Write the docs", state: "working", updatedAt: 1 });
    reads.reply("thr_login", "May I run the tests?");
    settings = { ...settings, style: "Speak like a ship's bosun." };

    // Talk: one session at the voice service, of the settings' model, opened with the session's settings.
    const started = await sessions.start(input());
    expect(started).toEqual({ sessionId: "s1", ticket: "ticket-1" });
    expect(realtime.sessions).toHaveLength(1);
    const voice = realtime.last;
    expect(voice).toMatchObject({ model: "gpt-realtime-2.1", bearer: "tok" });
    expect(voice.sent).toHaveLength(1);
    const opened = voice.settings as { instructions: string; tools: Array<{ name: string }>; audio: { input: { turn_detection: { create_response: boolean; interrupt_response: boolean } } } };
    expect(opened.instructions).toContain("Speak like a ship's bosun.");
    expect(opened.tools.map((tool) => tool.name)).toEqual(["briefing", "waiting", "find_threads", "read_reply", "mute_microphone", "end_session", "find_action", "propose", "selected_thread", "show_thread"]);
    expect(opened.audio.input.turn_detection).toMatchObject({ create_response: false, interrupt_response: false });
    // The Talk was answered once the service had accepted the settings. The session is connecting until its
    // window's sound connection is there, and no window has been shown anything yet.
    expect(sessions.view()).toMatchObject({ sessionId: "s1", holderId: "w1", phase: { kind: "connecting" } });
    expect(shown()).toEqual([]);

    // The window opens its sound connection with the ticket: the session is live.
    const session = { voice, ...joins(started.sessionId, started.ticket) };
    const { window } = session;
    expect(window.told()).toEqual([{ t: "ready" }]);
    expect(sessions.view()).toMatchObject({ sessionId: "s1", phase: { kind: "live" } });
    expect(shown()).toEqual(["s1: Voice Pilot · Listening"]);

    // The voice greets from what bb's threads are doing.
    await settle();
    expect(sent(voice)).toEqual(["response.create vp_1"]);
    const greeting = voice.sent[1] as { response: { tool_choice: string; instructions: string } };
    expect(greeting.response.tool_choice).toBe("none");
    expect(greeting.response.instructions).toContain('"Fix the login test", in the project "web", is waiting on the user.');
    expect(greeting.response.instructions).toContain("Speak like a ship's bosun.");
    expect(speaks(session, "vp_1", "resp_1", "Ahoy. Fix the login test is waiting on you, and Write the docs is under way.")).toBe(1);

    // A question, answered from bb.
    says(voice, "item_1", "What's going on?");
    expect(asked(voice)).toEqual(["vp_1", "vp_2"]);
    await calls(voice, "vp_2", "resp_2", "call_1", "briefing");
    const briefing = voice.outputs().call_1 as { information: string };
    expect(briefing.information).toContain("T1");
    expect(briefing.information).toContain("Fix the login test");
    expect(briefing.information).toContain("May I run the tests?");
    expect(briefing.information).not.toContain("thr_login");
    expect(asked(voice)).toEqual(["vp_1", "vp_2", "vp_3"]);
    // A reply that only called a tool made no sound: the next one that speaks is the window's second.
    expect(speaks(session, "vp_3", "resp_3", "Fix the login test asks whether it may run the tests.")).toBe(2);

    // Goodbye.
    says(voice, "item_2", "Goodbye.");
    await calls(voice, "vp_4", "resp_4", "call_2", "end_session");
    expect(sessions.view()).toMatchObject({ phase: { kind: "live" } });
    expect(speaks(session, "vp_5", "resp_5", "Fair winds.")).toBe(3);

    // The window was sent each spoken reply's sound, whole, and told each one's end.
    expect([1, 2, 3].map((reply) => window.soundMs(reply))).toEqual([SPOKEN_MS, SPOKEN_MS, SPOKEN_MS]);
    expect(window.told()).toEqual([{ t: "ready" }, { t: "end", reply: 1 }, { t: "end", reply: 2 }, { t: "end", reply: 3 }]);
    // What went to the service, in order: each reply asked for, each tool answered before its reply.
    expect(sent(voice)).toEqual([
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
      TOOK,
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
    // The session is over: its connection to the service and its window's sound connection are closed, which is
    // all there is to close, and the windows were told why.
    expect(shown()).toContain("s1: Voice Pilot · Speaking");
    expect(shown()).toContain("s1: Voice Pilot · Hearing you");
    expect(shown().at(-1)).toBe("s1: Voice ended: ended by voice.");
    expect(sessions.view()).toBeNull();
    expect(voice.closed).toBe(true);
    expect(realtime.live()).toEqual([]);
    expect(window.closedWith).toBe(1000);
    expect(clock.waiting).toBe(0);
  });

  it("SE-3: when the voice service cannot even be tried, start rejects with the sentence and nothing is left", async () => {
    realtime.failNextOpen(new ConnectionError("The connection to the voice service could not be opened (SyntaxError)."));
    await expect(sessions.start(input())).rejects.toThrow("The connection to the voice service could not be opened (SyntaxError).");
    expect(sessions.view()).toBeNull();
    expect(realtime.sessions).toEqual([]);
    // No window was told of a session: there never was one, so there is no Connecting to leave standing.
    expect(published).toEqual([]);
    expect(clock.waiting).toBe(0);
    // It never was a session, so it has no session log: what failed is said in bb's own log of the plugin.
    expect(log.sessions()).toEqual([]);
    expect(warnings).toEqual(["Voice could not start: The connection to the voice service could not be opened (SyntaxError)."]);
    // And the next Talk starts as if nothing had been.
    await expect(sessions.start(input("w1", 2))).resolves.toEqual({ sessionId: "s2", ticket: "ticket-2" });
  });

  it("a failed start writes no log session: five failed Talks after one real session leave that session's log in place", async () => {
    const real = await live("w1");
    speaks(real, "vp_1", "resp_1", "Hello.");
    sessions.intent({ sessionId: real.sessionId, seq: 2, action: "end" });
    await settle();
    const kept = logged(real.sessionId);
    expect(kept).toEqual([TOOK, "said: Said: Hello.", "session: Voice ended: ended by you"]);

    // Five Talks that fail, each in another way a Talk can fail.
    bearer = async () => {
      throw new ConnectionError(NO_KEY);
    };
    await expect(sessions.start(input("w1", 3))).rejects.toThrow(/no key is set/u);
    bearer = async () => {
      throw new TypeError("not a function");
    };
    await expect(sessions.start(input("w1", 4))).rejects.toThrow(/could not start/u);
    bearer = async () => "tok";
    realtime.failNextOpen(new ConnectionError("The connection to the voice service could not be opened (SyntaxError)."));
    await expect(sessions.start(input("w1", 5))).rejects.toThrow(/could not be opened/u);
    realtime.takes = "nothing";
    const closedUnopened = talk("w1", 6);
    await settle();
    realtime.last.drop(1006);
    await expect(closedUnopened.outcome).rejects.toThrow(SERVICE_REFUSED);
    realtime.takes = "open";
    const refused = talk("w1", 7);
    await settle();
    realtime.last.emit({ type: "error", error: { message: "Unknown parameter." } });
    await expect(refused.outcome).rejects.toThrow("The voice service refused the session: Unknown parameter.");
    realtime.takes = "all";

    // D-2 keeps the last five sessions, and none of these was one.
    expect(log.sessions().map((session) => session.id)).toEqual([real.sessionId]);
    expect(logged(real.sessionId)).toEqual(kept);
    expect(warnings).toHaveLength(5);
    for (const warning of warnings) expect(warning).toMatch(/^Voice could not start: /u);
    expect(realtime.live()).toEqual([]);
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
    // The voice service was never asked, and no window was told of anything.
    expect(realtime.sessions).toEqual([]);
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
      throw new ConnectionError(NO_KEY);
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
    expect(first.voice.closed).toBe(false);
    expect(first.window.closedWith).toBeNull();
    expect(realtime.live()).toEqual([first.voice]);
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
    let second: Started | null = null;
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
    expect(second).toEqual({ sessionId: "s2", ticket: "ticket-2" });
    expect(sessions.view()).toMatchObject({ sessionId: "s2", holderId: "w2" });
    expect(realtime.sessions).toHaveLength(1);
    // Nothing is waited for but the new session's own deadline, and its window's sound connection.
    expect(clock.waiting).toBe(2);
  });

  it("a sign-in that throws before it answers fails the Talk like one that is refused", async () => {
    bearer = () => {
      throw new ConnectionError(NO_KEY);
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

  it("Review Focus 5: two Talks at once leave exactly one session, and no voice time besides its own", async () => {
    const [a, b] = await Promise.allSettled([sessions.start(input("w1")), sessions.start(input("w2"))]);
    expect(endings()).toEqual(["a new session took over"]);
    // The later Talk has the session; the earlier window was given its answer, and then told that it was over.
    expect(a).toEqual({ status: "fulfilled", value: { sessionId: "s1", ticket: "ticket-1" } });
    expect(b).toEqual({ status: "fulfilled", value: { sessionId: "s2", ticket: "ticket-2" } });
    expect(sessions.view()).toMatchObject({ sessionId: "s2", holderId: "w2" });
    expect(realtime.live()).toEqual([realtime.sessions[1]]);
    expect(shown()).toEqual(["s1: Voice ended: a new session took over."]);
    expect(log.sessions().map((session) => [session.id, session.reason])).toEqual([
      ["s2", null],
      ["s1", "a new session took over"],
    ]);
    // The earlier window's ticket is good for nothing any more; the later one's is.
    expect(joins("s1", "ticket-1").window.closedWith).toBe(1008);
    expect(joins("s2", "ticket-2").window.told()).toEqual([{ t: "ready" }]);
  });

  it("SE-4: Talk elsewhere takes over, and the earlier session's voice time has ended before the new one's begins", async () => {
    const first = await live("w1");
    const open = realtime.open.bind(realtime);
    let liveWhenOpened: FakeVoice[] | null = null;
    realtime.open = (a) => {
      liveWhenOpened = realtime.live();
      return open(a);
    };
    await sessions.start(input("w2"));
    expect(liveWhenOpened).toEqual([]);
    expect(first.voice.closed).toBe(true);
    expect(first.window.closedWith).toBe(1000);
    expect(endings()).toEqual(["a new session took over"]);
    expect(sessions.alive(first.sessionId).live).toBe(false);
    expect(sessions.alive("s2").live).toBe(true);
  });

  it("says that the settings could not be read, and starts nothing", async () => {
    const broken = new Error("SQLITE_BUSY: database is locked");
    const failing = make({
      config: async () => {
        throw broken;
      },
    });
    const failed = await failure(failing.start(input()));
    expect(failed.message).toBe("Voice Pilot's settings could not be read.");
    expect(failed.cause).toBe(broken);
    expect(log.sessions()).toEqual([]);
    expect(realtime.sessions).toEqual([]);
    expect(published).toEqual([]);
  });

  it("End while the sign-in is being fetched gives the Talk up at once, and the next Talk starts", async () => {
    bearer = () => new Promise<string>(() => undefined);
    const starting = failure(sessions.start(input("w1", 4)));
    await settle();
    sessions.cancel({ holderId: "w1", intent: 4 });
    const gone = await starting;
    expect(gone).toBeInstanceOf(StartEnded);
    expect(gone.message).toBe("Voice ended: ended by you.");
    expect(realtime.sessions).toEqual([]);
    expect(published).toEqual([]);
    expect(log.sessions()).toEqual([]);
    expect(warnings).toEqual([]);
    expect(clock.waiting).toBe(0);
    bearer = async () => "tok";
    await expect(sessions.start(input("w1", 6))).resolves.toEqual({ sessionId: "s2", ticket: "ticket-2" });
  });

  it("End of a Talk that waits its turn refuses it when its turn comes, and nothing is read or opened for it", async () => {
    realtime.takes = "nothing";
    const first = sessions.start(input("w1"));
    const second = failure(sessions.start(input("w2", 7)));
    await settle();
    sessions.cancel({ holderId: "w2", intent: 7 });
    realtime.last.open();
    await settle();
    realtime.last.accept();
    await expect(first).resolves.toMatchObject({ sessionId: "s1" });
    const gone = await second;
    expect(gone).toBeInstanceOf(StartEnded);
    expect(gone.message).toBe("Voice ended: ended by you.");
    // The first Talk's session was not taken over for it.
    expect(sessions.view()).toMatchObject({ sessionId: "s1", holderId: "w1" });
    expect(endings()).toEqual([]);
    expect(realtime.sessions).toHaveLength(1);
    expect(configReads).toBe(1);
  });

  it("a cancel for a Talk that already answered ends its session as ended by you, whatever its controls' numbers have reached", async () => {
    const { sessionId, voice, window } = await live("w1");
    sessions.intent({ sessionId, seq: 9, action: "mute" });
    // The window tapped End before the Talk's answer reached it, so it never learned the session's id.
    sessions.cancel({ holderId: "w1", intent: 1 });
    await settle();
    expect(endings()).toEqual(["ended by you"]);
    expect(sessions.view()).toBeNull();
    expect(sessions.alive(sessionId).live).toBe(false);
    expect(voice.closed).toBe(true);
    expect(window.closedWith).toBe(1000);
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
    expect(realtime.live()).toEqual([second.voice]);
    // A Talk that failed is not there to be cancelled either.
    realtime.failNextOpen(new ConnectionError("The connection to the voice service could not be opened (SyntaxError)."));
    await expect(sessions.start(input("w3", 5))).rejects.toThrow(/could not be opened/u);
    expect(() => sessions.cancel({ holderId: "w3", intent: 5 })).not.toThrow();
  });

  it("P-9: only the newest control of the holding window applies, and one for another session does nothing", async () => {
    const { sessionId, voice } = await live();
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
    expect(voice.closed).toBe(true);
  });

  it("lives as long as its window shows it is there, and ends when the window stops", async () => {
    const { sessionId, voice } = await live();
    for (let beat = 0; beat < 8; beat += 1) {
      await clock.advance(15_000);
      expect(sessions.alive(sessionId).live).toBe(true);
    }
    expect(sessions.view()).toMatchObject({ phase: { kind: "live" } });
    await clock.advance(ALIVE_TIMEOUT_MS);
    expect(endings()).toEqual(["the app stopped answering"]);
    expect(sessions.alive(sessionId).live).toBe(false);
    expect(voice.closed).toBe(true);
  });

  it("takes the microphone's frames as the window showing it is there, at most once in ten seconds", async () => {
    expect(MICROPHONE_ALIVE_MS).toBe(10_000);
    const session = await live();
    const { sessionId, window, socket } = session;
    speaks(session, "vp_1", "resp_1", "Hello.");
    const timers = vi.spyOn(clock, "setTimeout");
    // A page that is out of sight may run its timers only once a minute, so nothing says `session.alive`; its
    // sound keeps flowing.
    for (let passed = 0; passed < 3 * ALIVE_TIMEOUT_MS; passed += 500) {
      await clock.advance(500);
      socket.onMessage(window, microphone(1));
    }
    expect(endings()).toEqual([]);
    expect(sessions.view()).toMatchObject({ sessionId, phase: { kind: "live" } });
    // The session's deadline moved once for each sign of life, and not for each frame.
    expect(timers.mock.calls.length).toBeGreaterThan(0);
    expect(timers.mock.calls.length).toBeLessThanOrEqual((3 * ALIVE_TIMEOUT_MS) / MICROPHONE_ALIVE_MS);

    // The frames stop. What another connection sends is nobody's microphone, and no sign of life either.
    const stranger = joins(sessionId, "a-guess");
    for (let passed = 0; passed < ALIVE_TIMEOUT_MS; passed += 500) {
      await clock.advance(500);
      stranger.socket.onMessage(stranger.window, microphone(1));
    }
    expect(endings()).toEqual(["the app stopped answering"]);
  });

  it("ends as the connection was lost when its window says it lost its sound, whatever its controls' numbers have reached", async () => {
    const { sessionId, voice } = await live();
    sessions.intent({ sessionId, seq: 9, action: "mute" });
    // No control, so no number decides it: it is what happened to the window's own connection.
    sessions.intent({ sessionId, seq: 2, action: "lost" });
    await settle();
    expect(endings()).toEqual(["the connection was lost"]);
    expect(sessions.view()).toBeNull();
    expect(sessions.alive(sessionId).live).toBe(false);
    expect(voice.closed).toBe(true);
    expect(logged(sessionId).slice(-2)).toEqual(["error: The window lost its sound connection", "session: Voice ended: the connection was lost"]);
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
    expect(realtime.live()).toEqual([second.voice]);
  });

  it("ST-1: a setting changed during a session does not change that session", async () => {
    settings = { ...settings, style: "Speak like a ship's bosun.", voice: "cedar" };
    realtime.takes = "nothing";
    const starting = sessions.start(input());
    await settle();
    // The settings change while the voice service has not even taken the connection.
    settings = { ...settings, style: "Speak like a judge.", voice: "ash" };
    const voice = realtime.last;
    voice.open();
    await settle();
    voice.accept();
    const started = await starting;
    expect(voice.settings).toMatchObject({ audio: { output: { voice: "cedar" } } });
    joins(started.sessionId, started.ticket);
    await settle();
    const greeting = voice.sent[1].response as { instructions: string };
    expect(greeting.instructions).toContain("Speak like a ship's bosun.");
    expect(greeting.instructions).not.toContain("judge");
    expect(configReads).toBe(1);

    // The next session starts with the settings as they are then.
    realtime.takes = "all";
    await sessions.start(input("w1", 2));
    expect(realtime.last.settings).toMatchObject({ audio: { output: { voice: "ash" } } });
    expect(realtime.last.settings.instructions).toContain("Speak like a judge.");
    expect(configReads).toBe(2);
  });

  it("gives each session handles of its own", async () => {
    reads.thread({ id: "thr_a", title: "Alpha" });
    reads.thread({ id: "thr_b", title: "Beta", updatedAt: 5 });
    const first = await live("w1");
    speaks(first, "vp_1", "resp_1", "Hello.");
    says(first.voice, "item_1", "Find beta.");
    reads.finds(["thr_b"]);
    first.voice.emit({ type: "response.created", response: { id: "resp_2", metadata: { vp: "vp_2" } } });
    first.voice.emit({ type: "response.function_call_arguments.done", response_id: "resp_2", call_id: "call_1", name: "find_threads", arguments: '{"query":"beta"}' });
    await settle();
    expect((first.voice.outputs().call_1 as { information: string }).information).toContain("T1: \"Beta\"");

    const second = await live("w2");
    speaks(second, "vp_1", "resp_1", "Hello.");
    says(second.voice, "item_1", "Read T1.");
    second.voice.emit({ type: "response.created", response: { id: "resp_2", metadata: { vp: "vp_2" } } });
    second.voice.emit({ type: "response.function_call_arguments.done", response_id: "resp_2", call_id: "call_1", name: "read_reply", arguments: '{"thread":"T1"}' });
    await settle();
    // T1 was the first session's name for a thread. The second was never told of one.
    expect(second.voice.outputs().call_1).toEqual({ error: "There is no such thread." });
  });
});

describe("a Talk waits for the voice service, and not for ever", () => {
  /** Nothing is left of a Talk that failed: no session, no voice time, nothing shown, no session log, no timer. */
  function nothingLeft(): void {
    expect(sessions.view()).toBeNull();
    expect(sessions.alive("s1")).toEqual({ live: false, muted: false, reason: null });
    expect(realtime.live()).toEqual([]);
    expect(published).toEqual([]);
    expect(log.sessions()).toEqual([]);
    expect(clock.waiting).toBe(0);
    // The ticket it would have been answered with opens nothing.
    expect(joins("s1", "ticket-1").window.closedWith).toBe(1008);
  }

  it("a connection the voice service never takes fails the Talk after fifteen seconds, with a sentence, and is given up", async () => {
    expect(SERVICE_WAIT_MS).toBe(15_000);
    realtime.takes = "nothing";
    const { outcome, state } = talk();
    await settle();
    await clock.advance(SERVICE_WAIT_MS - 1);
    expect(state.settled).toBe(false);
    await clock.advance(1);
    const failed = await failure(outcome);
    expect(failed).toBeInstanceOf(ConnectionError);
    expect(failed.message).toBe(SERVICE_SILENT);
    expect(realtime.last.closed).toBe(true);
    nothingLeft();
    expect(warnings).toEqual([`Voice could not start: ${SERVICE_SILENT} Behind it: Its connection had not opened after 15 seconds.`]);
    // The Talk behind it is taken.
    realtime.takes = "all";
    await expect(sessions.start(input("w1", 2))).resolves.toMatchObject({ sessionId: "s2" });
  });

  it("a connection that closes before it opened fails the Talk at once, with a sentence of its own: that is how the service refuses a key or a sign-in", async () => {
    realtime.takes = "nothing";
    const { outcome, state } = talk();
    await settle();
    expect(state.settled).toBe(false);
    // A refused handshake reaches this runtime as a close with no status, so nothing says more than this.
    realtime.last.drop(1006);
    const failed = await failure(outcome);
    expect(failed).toBeInstanceOf(ConnectionError);
    expect(failed.message).toBe(SERVICE_REFUSED);
    nothingLeft();
    // What lay behind it is said in bb's own log of the plugin, and only there.
    expect(warnings).toEqual([`Voice could not start: ${SERVICE_REFUSED} Behind it: Its connection closed with code 1006 before the session had begun.`]);
  });

  it("settings the service refuses fail the Talk with its own reason, without the bearer, and the connection is closed", async () => {
    bearer = async () => "tok-secret";
    realtime.takes = "open";
    const { outcome } = talk();
    await settle();
    const voice = realtime.last;
    expect(voice.ofType("session.update")).toHaveLength(1);
    voice.emit({ type: "error", error: { type: "invalid_request_error", message: "Unknown parameter 'session.audio' for Bearer tok-secret." } });
    const failed = await failure(outcome);
    expect(failed).toBeInstanceOf(ConnectionError);
    expect(failed.message).toBe("The voice service refused the session: Unknown parameter 'session.audio' for Bearer [token].");
    expect(voice.closed).toBe(true);
    nothingLeft();
    expect(warnings).toEqual(["Voice could not start: The voice service refused the session: Unknown parameter 'session.audio' for Bearer [token]."]);
  });

  it("settings the service neither accepts nor refuses fail the Talk five seconds after they were sent", async () => {
    expect(SETTINGS_WAIT_MS).toBe(5_000);
    realtime.takes = "open";
    const { outcome, state } = talk();
    await settle();
    // What the service says meanwhile that is neither answer changes nothing.
    realtime.last.emit({ type: "session.created", session: {} });
    await clock.advance(SETTINGS_WAIT_MS - 1);
    expect(state.settled).toBe(false);
    expect(realtime.last.closed).toBe(false);
    await clock.advance(1);
    const failed = await failure(outcome);
    expect(failed).toBeInstanceOf(ConnectionError);
    expect(failed.message).toBe(SERVICE_SILENT);
    expect(realtime.last.closed).toBe(true);
    expect(warnings).toEqual([`Voice could not start: ${SERVICE_SILENT} Behind it: It had not accepted the session's settings after 5 seconds.`]);
    nothingLeft();
  });

  it("a connection that closes once it was open, while the settings are waited for, fails the Talk as a service that did not answer", async () => {
    realtime.takes = "open";
    const { outcome } = talk();
    await settle();
    realtime.last.drop(1011);
    expect((await failure(outcome)).message).toBe(SERVICE_SILENT);
    nothingLeft();
    expect(warnings).toEqual([`Voice could not start: ${SERVICE_SILENT} Behind it: Its connection closed with code 1011 before the session had begun.`]);
  });

  it("the usual order: the settings go out once the connection is open, and nothing is answered, shown or logged until the service accepted them", async () => {
    realtime.takes = "nothing";
    const { outcome, state } = talk();
    await settle();
    const voice = realtime.last;
    expect(voice.sent).toEqual([]);
    voice.open();
    await settle();
    expect(voice.sent.map((event) => event.type)).toEqual(["session.update"]);
    await clock.advance(SETTINGS_WAIT_MS - 1);
    expect(state.settled).toBe(false);
    expect(sessions.view()).toBeNull();
    expect(published).toEqual([]);
    expect(log.sessions()).toEqual([]);

    voice.accept();
    await expect(outcome).resolves.toEqual({ sessionId: "s1", ticket: "ticket-1" });
    expect(sessions.view()).toMatchObject({ sessionId: "s1", phase: { kind: "connecting" } });
    expect(log.sessions().map((session) => session.id)).toEqual(["s1"]);
    expect(warnings).toEqual([]);
    // The waits' limits went with them: only the session's own deadline and its window's sound connection are waited for.
    expect(clock.waiting).toBe(2);
  });

  it("D-1: a session's log begins with what the service took: the model, and the language its own answer names for the written words", async () => {
    await sessions.start(input());
    expect(logged("s1")).toEqual([TOOK]);

    // The language is the service's own word, which is how the hint is seen to be accepted, or not.
    settings = { ...settings, model: "gpt-realtime-2.1-mini" };
    realtime.takes = "open";
    const second = talk("w1", 2);
    await settle();
    realtime.last.emit({ type: "session.updated", session: { audio: { input: { transcription: { model: "gpt-4o-mini-transcribe", language: "de" } } } } });
    await second.outcome;
    expect(logged("s2")).toEqual(["session: The voice service took the session: Model gpt-realtime-2.1-mini. Words are written down in de."]);

    const third = talk("w1", 3);
    await settle();
    realtime.last.emit({ type: "session.updated", session: { audio: { input: { transcription: null } } } });
    await third.outcome;
    expect(logged("s3")).toEqual(["session: The voice service took the session: Model gpt-realtime-2.1-mini. Words are written down in a language it did not name."]);
  });

  it("an answer that comes in the same moment as the connection opens is not missed", async () => {
    realtime.takes = "nothing";
    const { outcome } = talk();
    await settle();
    realtime.last.open();
    realtime.last.emit({ type: "session.updated", session: {} });
    await expect(outcome).resolves.toEqual({ sessionId: "s1", ticket: "ticket-1" });
  });

  it("what the service sends behind its acceptance, in the same moment, is the session's: nothing is dropped, and the order is kept", async () => {
    realtime.takes = "open";
    const { outcome } = talk();
    await settle();
    const voice = realtime.last;
    const pushed = vi.spyOn(Runner.prototype, "push");
    // One read of the service's socket can hold several events: no promise settles between them.
    voice.accept();
    voice.emit({ type: "rate_limits.updated", rate_limits: [] });
    sound(voice, "resp_1", 40, 1);
    voice.emit({ type: "input_audio_buffer.speech_started", item_id: "item_1" });
    sound(voice, "resp_1", 40, 2);
    voice.emit({ type: "response.output_audio.done", response_id: "resp_1" });
    voice.emit({ type: "response.done", response: { id: "resp_1", status: "completed" } });
    // The core was handed every event that is its own, in the order they came.
    expect(pushed.mock.calls.map(([happening]) => (happening.type === "service" ? happening.event.type : happening.type))).toEqual([
      "rate_limits.updated",
      "input_audio_buffer.speech_started",
      "response.output_audio.done",
      "response.done",
    ]);
    // The sound is the relay's, which keeps it for the window: it goes down, in order, once the window is there.
    const started = await outcome;
    const { window } = joins(started.sessionId, started.ticket);
    expect(window.frames().map((frame) => [frame.reply, frame.ms, frame.sound[0]])).toEqual([
      [1, 40, 1],
      [1, 40, 2],
    ]);
    expect(window.told()).toEqual([{ t: "ready" }, { t: "end", reply: 1 }]);
  });

  it("an acceptance that still arrives after the Talk was given up makes no session of it", async () => {
    // A port that, against its word, goes on reporting after it was closed.
    let late: (event: ServiceEvent) => void = () => undefined;
    sessions = make({
      realtime: {
        open: (a) => {
          late = a.onEvent;
          queueMicrotask(a.onOpen);
          return { send: () => undefined, close: () => undefined };
        },
      },
    });
    const { outcome } = talk();
    await settle();
    sessions.cancel({ holderId: "w1", intent: 1 });
    expect(await failure(outcome)).toBeInstanceOf(StartEnded);
    late({ type: "session.updated", session: {} });
    await settle();
    expect(sessions.view()).toBeNull();
    expect(log.sessions()).toEqual([]);
    expect(published).toEqual([]);
    expect(clock.waiting).toBe(0);
  });

  it("End during the wait gives the Talk up: its connection is closed, and nothing failed", async () => {
    for (const takes of ["nothing", "open"] as const) {
      realtime.takes = takes;
      const { outcome } = talk("w1", 1);
      await settle();
      sessions.cancel({ holderId: "w1", intent: 1 });
      const gone = await failure(outcome);
      expect(gone).toBeInstanceOf(StartEnded);
      expect(gone.message).toBe("Voice ended: ended by you.");
      expect(realtime.last.closed).toBe(true);
      // A service that takes the connection, or accepts the settings, after all changes nothing.
      realtime.last.open();
      realtime.last.accept();
      await settle();
      expect(sessions.view()).toBeNull();
      expect(published).toEqual([]);
      expect(log.sessions()).toEqual([]);
      expect(clock.waiting).toBe(0);
      expect(warnings).toEqual([]);
    }
  });

  it("a window that gives its start up as failed during the wait ends the Talk as the connection was lost", async () => {
    realtime.takes = "open";
    const { outcome } = talk();
    await settle();
    sessions.cancel({ holderId: "w1", intent: 1, reason: "failed" });
    const gone = await failure(outcome);
    expect(gone).toBeInstanceOf(StartEnded);
    expect(gone.message).toBe("Voice ended: the connection was lost.");
    expect(realtime.last.closed).toBe(true);
    nothingLeft();
    // It never was a session, so what the window said goes to bb's own log of the plugin.
    expect(warnings).toEqual(["The window could not open its sound connection, and gave the session up"]);
  });

  it("the plugin stopping during the wait ends the Talk as the plugin stopped, and closes its connection", async () => {
    realtime.takes = "open";
    const { outcome } = talk();
    await settle();
    sessions.dispose();
    expect((await failure(outcome)).message).toBe("Voice ended: the plugin stopped.");
    expect(realtime.live()).toEqual([]);
    expect(published).toEqual([]);
    expect(log.sessions()).toEqual([]);
  });

  it("SE-4: a Talk elsewhere during the wait takes its turn: it takes over the session that came up, and one is left", async () => {
    realtime.takes = "open";
    const first = talk("w1");
    await settle();
    const second = talk("w2");
    await settle();
    // The second waits its turn: no second session at the service while the first Talk is not through.
    expect(realtime.sessions).toHaveLength(1);
    realtime.sessions[0].accept();
    await expect(first.outcome).resolves.toMatchObject({ sessionId: "s1" });
    await settle();
    expect(realtime.sessions).toHaveLength(2);
    realtime.sessions[1].accept();
    await expect(second.outcome).resolves.toMatchObject({ sessionId: "s2" });
    expect(shown()).toEqual(["s1: Voice ended: a new session took over."]);
    expect(realtime.live()).toEqual([realtime.sessions[1]]);
  });

  it("a Talk behind one the service never answered starts, and no window is told of a take-over", async () => {
    realtime.takes = "open";
    const first = talk("w1");
    await settle();
    const second = talk("w2");
    await clock.advance(SETTINGS_WAIT_MS);
    expect((await failure(first.outcome)).message).toBe(SERVICE_SILENT);
    await settle();
    realtime.last.accept();
    await expect(second.outcome).resolves.toMatchObject({ sessionId: "s2" });
    expect(shown()).toEqual([]);
    expect(realtime.live()).toEqual([realtime.sessions[1]]);
  });

  it("a session whose log cannot be opened begins all the same, without a log, and bb's own log says so once", async () => {
    // The real store never throws: it says once that the session's log could not be written, and keeps nothing of it.
    const { bb } = createFakePluginHost({ pluginId: "voice-pilot" });
    // No table was made in this database.
    const unwritable = logStore(bb.storage.database(), (message) => warnings.push(message));
    const own = make({ log: unwritable });
    const { sessionId, voice, window } = await live("w1", 1, own);
    expect(own.view()).toMatchObject({ sessionId, phase: { kind: "live" } });
    own.intent({ sessionId, seq: 1, action: "end" });
    expect(endings()).toEqual(["ended by you"]);
    expect(voice.closed).toBe(true);
    expect(window.closedWith).toBe(1000);
    expect(warnings).toEqual([expect.stringMatching(/^The session log could not be written: /u)]);
  });

  it("whatever throws on the way fails the Talk and leaves no session behind", async () => {
    // A log store that throws, against its word (the real one does not: the test before this), where the Talk becomes a session.
    const open = log.open.bind(log);
    log.open = () => {
      throw new Error("database is locked");
    };
    const failed = await failure(sessions.start(input()));
    expect(failed.message).toBe("Voice Pilot could not start the voice session. bb's log of the plugin says why.");
    expect(sessions.alive("s1")).toEqual({ live: false, muted: false, reason: null });
    expect(sessions.view()).toBeNull();
    expect(realtime.live()).toEqual([]);
    expect(published).toEqual([]);
    expect(warnings).toEqual([expect.stringContaining("Behind it: database is locked")]);
    expect(clock.waiting).toBe(0);
    log.open = open;

    // The voice service's port throws something that is no sentence.
    realtime.failNextOpen(new Error("no such port"));
    await expect(sessions.start(input("w1", 2))).rejects.toThrow("Voice Pilot could not start the voice session.");
    expect(sessions.alive("s2")).toEqual({ live: false, muted: false, reason: null });
    expect(clock.waiting).toBe(0);
  });

  it("the bearer goes to the voice service's connection and nowhere else", async () => {
    bearer = async () => "tok-secret";
    const session = await live();
    const { sessionId, voice, window } = session;
    speaks(session, "vp_1", "resp_1", "Hello.");
    sessions.intent({ sessionId, seq: 2, action: "end" });
    expect(voice.bearer).toBe("tok-secret");
    const elsewhere = [voice.sent, published, warnings, log.entries(sessionId), log.sessions(), window.told()];
    expect(JSON.stringify(elsewhere)).not.toContain("tok-secret");
  });
});

describe("the window's sound connection", () => {
  it("the session is connecting until it is there, and ends as the connection was lost when it does not come within ten seconds", async () => {
    expect(SOUND_WAIT_MS).toBe(10_000);
    const started = await sessions.start(input());
    const voice = realtime.last;
    await clock.advance(SOUND_WAIT_MS - 1);
    expect(sessions.view()).toMatchObject({ sessionId: "s1", phase: { kind: "connecting" } });
    expect(voice.closed).toBe(false);
    // Nothing is asked of the voice while nobody can hear it.
    expect(voice.sent).toHaveLength(1);
    await clock.advance(1);
    expect(endings()).toEqual(["the connection was lost"]);
    expect(sessions.view()).toBeNull();
    expect(voice.closed).toBe(true);
    // The log says which connection it was.
    expect(logged("s1")).toEqual([
      TOOK,
      "error: The window's sound connection did not open: It had not opened 10 seconds after the Talk was answered.",
      "session: Voice ended: the connection was lost",
    ]);
    expect(clock.waiting).toBe(0);
    // The ticket died with the session.
    expect(joins(started.sessionId, started.ticket).window.closedWith).toBe(1008);
  });

  it("a connection that comes in time stops that wait", async () => {
    const { sessionId } = await live();
    await clock.advance(SOUND_WAIT_MS);
    expect(sessions.alive(sessionId).live).toBe(true);
    expect(endings()).toEqual([]);
  });

  it("refuses a caller without the session's ticket, and one that names no session, with 1008", async () => {
    const started = await sessions.start(input());
    for (const [sessionId, ticket] of [
      [started.sessionId, ""],
      [started.sessionId, "ticket-2"],
      ["s0", started.ticket],
      ["", ""],
    ]) {
      const { window, socket } = joins(sessionId, ticket);
      expect(window.closedWith, `${sessionId} ${ticket}`).toBe(1008);
      expect(window.sent).toEqual([]);
      // Whatever a refused caller sends is nobody's microphone, and its closing loses nothing.
      socket.onMessage(window, microphone(7));
      socket.onClose(window, { code: 1008 });
    }
    expect(sessions.view()).toMatchObject({ phase: { kind: "connecting" } });
    expect(realtime.last.sent).toHaveLength(1);
    // A wrong guess spends nothing: the window's own ticket still opens the session's sound.
    expect(joins(started.sessionId, started.ticket).window.told()).toEqual([{ t: "ready" }]);
    expect(sessions.view()).toMatchObject({ phase: { kind: "live" } });
  });

  it("a ticket is good once: a second connection with it is refused, and the first stays", async () => {
    const started = await sessions.start(input());
    const first = joins(started.sessionId, started.ticket);
    const second = joins(started.sessionId, started.ticket);
    expect(second.window.closedWith).toBe(1008);
    expect(second.window.sent).toEqual([]);
    second.socket.onMessage(second.window, microphone(7));
    second.socket.onClose(second.window, { code: 1008 });
    await clock.advance(WINDOW_WORD_MS);
    expect(sessions.view()).toMatchObject({ phase: { kind: "live" } });
    expect(first.window.closedWith).toBeNull();
    first.socket.onMessage(first.window, microphone(3));
    expect(realtime.last.ofType("input_audio_buffer.append")).toHaveLength(1);
  });

  it("carries the microphone up to the service, and silence while the session is muted (M-1)", async () => {
    const { sessionId, voice, window, socket } = await live();
    socket.onMessage(window, microphone(3));
    sessions.intent({ sessionId, seq: 1, action: "mute" });
    socket.onMessage(window, microphone(4));
    sessions.intent({ sessionId, seq: 2, action: "unmute" });
    socket.onMessage(window, microphone(5));
    const frames = voice.ofType("input_audio_buffer.append").map((event) => [...new Set(Buffer.from(String(event.audio), "base64"))]);
    expect(frames).toEqual([[3], [0], [5]]);
  });

  it("carries a reply's sound down to the window, and keeps the service's sound from the core", async () => {
    const { sessionId, voice, window } = await live();
    sound(voice, "resp_1", 80);
    voice.emit({ type: "response.output_audio.done", response_id: "resp_1" });
    expect(window.told()).toEqual([{ t: "ready" }]);
    voice.emit({ type: "response.done", response: { id: "resp_1", status: "completed" } });
    expect(window.frames().map((frame) => [frame.reply, frame.ms])).toEqual([
      [1, 40],
      [1, 40],
    ]);
    expect(window.told()).toEqual([{ t: "ready" }, { t: "end", reply: 1 }]);
    // Megabytes of sound are no events for the core to read, or to log as unreadable.
    expect(logged(sessionId)).toEqual([TOOK]);
  });

  it("a phone's word that its page left the screen ends the session, whatever its controls' numbers have reached", async () => {
    const { sessionId, voice, window } = await live();
    sessions.intent({ sessionId, seq: 9, action: "mute" });
    // No control, so no number decides it: it is what happened to the phone's page.
    sessions.intent({ sessionId, seq: 2, action: "away" });
    expect(endings()).toEqual(["the app stopped answering"]);
    expect(sessions.view()).toBeNull();
    expect(voice.closed).toBe(true);
    expect(window.closedWith).toBe(1000);
    expect(logged(sessionId).at(-2)).toMatch(/^session: .*left the screen/u);
    expect(logged(sessionId).at(-1)).toBe("session: Voice ended: the app stopped answering");
    // One for a session that is not there does nothing.
    expect(() => sessions.intent({ sessionId: "s0", seq: 3, action: "away" })).not.toThrow();
    expect(endings()).toHaveLength(1);
  });

  describe("when it closes", () => {
    it("waits a second for the window's own word, and ends as the connection was lost when none comes", async () => {
      expect(WINDOW_WORD_MS).toBe(1_000);
      const { sessionId, voice, window, socket } = await live();
      sound(voice, "resp_1", 5_000);
      const before = window.sent.length;
      socket.onClose(window, { code: 1006 });
      await clock.advance(WINDOW_WORD_MS - 1);
      expect(sessions.alive(sessionId).live).toBe(true);
      expect(endings()).toEqual([]);
      // Meanwhile no more sound is sent.
      expect(window.sent).toHaveLength(before);
      await clock.advance(1);
      expect(endings()).toEqual(["the connection was lost"]);
      expect(voice.closed).toBe(true);
      expect(logged(sessionId).slice(-2)).toEqual([
        "error: The window's sound connection closed: Code 1006, and the window said nothing of it within 1000 ms.",
        "session: Voice ended: the connection was lost",
      ]);
      expect(clock.waiting).toBe(0);
    });

    it("the wait is over before a cut that the gone window can never answer is given up: no reply is asked for a window that is not there", async () => {
      expect(WINDOW_WORD_MS).toBeLessThan(CUT_ANSWER_MS);
      const session = await live();
      const { sessionId, voice, window, socket } = session;
      speaks(session, "vp_1", "resp_1", "Hello.");
      says(voice, "item_1", "What's going on?");
      voice.emit({ type: "response.created", response: { id: "resp_2", metadata: { vp: "vp_2" } } });
      sound(voice, "resp_2", 5_000);
      reports(session, 2, 100, "playing");
      // The socket closes while the reply plays, and the user's words cut the reply: nobody answers that cut.
      socket.onClose(window, { code: 1006 });
      says(voice, "item_2", "Stop.");
      await clock.advance(CUT_ANSWER_MS);
      expect(endings()).toEqual(["the connection was lost"]);
      expect(asked(voice)).toEqual(["vp_1", "vp_2"]);
      expect(logged(sessionId).filter((line) => line.includes("did not say how much"))).toEqual([]);
      expect(clock.waiting).toBe(0);
    });

    it("End within the wait ends the session as ended by you, with no error in its log", async () => {
      const { sessionId, voice, window, socket } = await live();
      // The window acts on its device first: its socket's close reaches the server before its End.
      socket.onClose(window, { code: 1000 });
      await clock.advance(50);
      sessions.intent({ sessionId, seq: 1, action: "end" });
      expect(endings()).toEqual(["ended by you"]);
      expect(voice.closed).toBe(true);
      expect(logged(sessionId)).toEqual([TOOK, "session: Voice ended: ended by you"]);
      // The wait went with the session: nothing ends it a second time, and nothing is added to its log.
      expect(clock.waiting).toBe(0);
      await clock.advance(WINDOW_WORD_MS);
      expect(logged(sessionId)).toEqual([TOOK, "session: Voice ended: ended by you"]);
      expect(endings()).toEqual(["ended by you"]);
    });

    it("a Talk given up within the wait ends it the same way", async () => {
      const { sessionId, window, socket } = await live();
      socket.onClose(window, { code: 1000 });
      sessions.cancel({ holderId: "w1", intent: 1 });
      expect(endings()).toEqual(["ended by you"]);
      expect(logged(sessionId)).toEqual([TOOK, "session: Voice ended: ended by you"]);
      expect(clock.waiting).toBe(0);
    });

    it("the service's own connection closing ends the session at once, and the log says which connection it was", async () => {
      const { sessionId, voice, window } = await live();
      voice.drop(1011);
      expect(endings()).toEqual(["the connection was lost"]);
      expect(sessions.view()).toBeNull();
      expect(window.closedWith).toBe(1000);
      expect(logged(sessionId).slice(-2)).toEqual(["error: The voice service closed the session's connection: Code 1011.", "session: Voice ended: the connection was lost"]);
      expect(clock.waiting).toBe(0);
    });
  });
});

describe("talking over the voice (N-2), from the service's word to the window and back", () => {
  /**
   * A session that greeted and was asked something. Its answer (vp_2, resp_2, the window's second reply) is being
   * made: `ms` of its sound arrived, and the window plays the first of it.
   */
  async function answering(ms: number): Promise<Sounding & { sessionId: string }> {
    const session = await live();
    speaks(session, "vp_1", "resp_1", "Hello.");
    says(session.voice, "item_1", "What's going on?");
    session.voice.emit({ type: "response.created", response: { id: "resp_2", metadata: { vp: "vp_2" } } });
    sound(session.voice, "resp_2", ms);
    reports(session, 2, 100, "playing");
    expect(shown().at(-1)).toBe("s1: Voice Pilot · Speaking");
    return session;
  }

  /** The service hears a stretch of speech to its end and writes it down as `words`. */
  function writtenDown(voice: FakeVoice, itemId: string, words: string): void {
    voice.emit({ type: "input_audio_buffer.speech_stopped", item_id: itemId });
    voice.emit({ type: "input_audio_buffer.committed", item_id: itemId });
    voice.emit({ type: "conversation.item.input_audio_transcription.completed", item_id: itemId, transcript: words });
  }

  /** The window plays on and says so, until all `ms` of the reply were sent to it. */
  function playsOn(session: Sounding, reply: number, ms: number): void {
    for (let turn = 0; turn < 100 && session.window.soundMs(reply) < ms; turn += 1) reports(session, reply, session.window.soundMs(reply), "playing");
  }

  it("speech over a sounding reply holds it in the window, and a noise lets it go on to its end", async () => {
    const session = await answering(1_000);
    const { sessionId, voice, window } = session;
    const before = shown().length;
    // The service hears speech begin, and says no more than that: the window is told to hold, at once.
    voice.emit({ type: "input_audio_buffer.speech_started", item_id: "item_2" });
    expect(window.told().at(-1)).toEqual({ t: "hold", reply: 2 });
    expect(shown().at(-1)).toBe("s1: Voice Pilot · Hearing you");
    reports(session, 2, 180, "held");
    // While it is held no more of it goes down, whatever arrives and however long it lasts.
    const sentWhenHeld = window.soundMs(2);
    sound(voice, "resp_2", 500);
    await clock.advance(1_000);
    expect(window.soundMs(2)).toBe(sentWhenHeld);

    // It was a cough: the service wrote down nothing. The reply goes on where it was held.
    writtenDown(voice, "item_2", "");
    expect(window.told().at(-1)).toEqual({ t: "resume", reply: 2 });
    expect(shown().slice(before, -1)).not.toContain("s1: Voice Pilot · Speaking");
    expect(shown().at(-1)).toBe("s1: Voice Pilot · Speaking");
    expect(voice.ofType("conversation.item.delete")).toEqual([{ type: "conversation.item.delete", item_id: "item_2" }]);
    expect(logged(sessionId).at(-1)).toBe("ignored: Paused for a sound that was not speech");

    // The service finishes the reply, the rest of its sound goes down, and the window plays it out: it was heard.
    voice.emit({ type: "response.output_audio_transcript.done", response_id: "resp_2", transcript: "Two threads are working." });
    voice.emit({ type: "response.output_audio.done", response_id: "resp_2" });
    voice.emit({ type: "response.done", response: { id: "resp_2", status: "completed" } });
    playsOn(session, 2, 1_500);
    expect(window.soundMs(2)).toBe(1_500);
    expect(window.told().at(-1)).toEqual({ t: "end", reply: 2 });
    reports(session, 2, 1_500, "ended");
    expect(shown().at(-1)).toBe("s1: Voice Pilot · Listening");
    // Nothing of it was stopped at the service, or cut back there.
    expect(voice.ofType("response.cancel")).toEqual([]);
    expect(voice.ofType("conversation.item.truncate")).toEqual([]);
    expect(window.told().filter((word) => word.t === "cut")).toEqual([]);
    // And the next thing the user says is answered.
    says(voice, "item_3", "And the other one?");
    expect(asked(voice)).toEqual(["vp_1", "vp_2", "vp_3"]);
  });

  it("real words over a sounding reply cut it: the window drops the rest, and the service is told how far it was played", async () => {
    const session = await answering(5_000);
    const { sessionId, voice, window } = session;
    voice.emit({ type: "input_audio_buffer.speech_started", item_id: "item_2" });
    expect(window.told().at(-1)).toEqual({ t: "hold", reply: 2 });
    // The words are in before the window has said anything of the hold.
    writtenDown(voice, "item_2", "Stop.");
    expect(window.told().slice(-2)).toEqual([
      { t: "hold", reply: 2 },
      { t: "cut", reply: 2 },
    ]);
    // The service was still making the reply: it is told to stop. How far the window got is the window's to say.
    expect(voice.ofType("response.cancel")).toEqual([{ type: "response.cancel", response_id: "resp_2" }]);
    expect(voice.ofType("conversation.item.truncate")).toEqual([]);
    const sentWhenCut = window.soundMs(2);

    // The window answers the cut: the reply is cut back at the service to what was played, in whole milliseconds.
    reports(session, 2, 248.6, "cut");
    expect(voice.ofType("conversation.item.truncate")).toEqual([{ type: "conversation.item.truncate", item_id: "item_of_resp_2", content_index: 0, audio_end_ms: 248 }]);
    // What the service still sends of the reply reaches nobody.
    sound(voice, "resp_2", 400);
    voice.emit({ type: "response.output_audio.done", response_id: "resp_2" });
    voice.emit({ type: "response.done", response: { id: "resp_2", status: "cancelled" } });
    expect(window.soundMs(2)).toBe(sentWhenCut);
    expect(window.told().filter((word) => word.t === "end" && word.reply === 2)).toEqual([]);

    // The user's words get their reply, after the service knew what was not heard, and its sound is the window's next.
    expect(sent(voice).slice(-3)).toEqual(["response.cancel", "conversation.item.truncate", "response.create vp_3"]);
    expect(logged(sessionId)).toContain("heard: Heard: Stop.");
    expect(speaks(session, "vp_3", "resp_3", "Stopped.")).toBe(3);
    expect(shown().at(-1)).toBe("s1: Voice Pilot · Listening");
    // Nothing waits to go down any more: the pacing's timer is not set again, and only the session's own deadline is left.
    await clock.advance(20);
    expect(clock.waiting).toBe(1);
  });

  it("a reply the service fails while it sounds does not play on: the window drops the rest, and the service is told how far it was played", async () => {
    const session = await answering(5_000);
    const { sessionId, voice, window } = session;
    voice.emit({ type: "response.done", response: { id: "resp_2", status: "failed", status_details: { error: { message: "Too many requests." } } } });
    expect(window.told().at(-1)).toEqual({ t: "cut", reply: 2 });
    expect(window.told().filter((word) => word.t === "end" && word.reply === 2)).toEqual([]);
    expect(shown().at(-1)).toBe("s1: Voice Pilot · Listening");
    // The service has no reply under way: there is nothing to cancel.
    expect(voice.ofType("response.cancel")).toEqual([]);
    const sentWhenFailed = window.soundMs(2);
    await clock.advance(1_000);
    expect(window.soundMs(2)).toBe(sentWhenFailed);
    reports(session, 2, 300, "cut");
    expect(voice.ofType("conversation.item.truncate")).toEqual([{ type: "conversation.item.truncate", item_id: "item_of_resp_2", content_index: 0, audio_end_ms: 300 }]);
    expect(logged(sessionId)).toContain("error: A reply failed: Too many requests.");
    // What the user says next is answered, and its sound is the window's next.
    says(voice, "item_2", "What happened?");
    expect(asked(voice)).toEqual(["vp_1", "vp_2", "vp_3"]);
    expect(speaks(session, "vp_3", "resp_3", "Something went wrong.")).toBe(3);
  });

  it("a noise while a reply only calls a tool keeps nothing back: the reply that tells what was found is heard", async () => {
    const session = await live();
    const { voice, window } = session;
    speaks(session, "vp_1", "resp_1", "Hello.");
    says(voice, "item_1", "What's going on?");
    voice.emit({ type: "response.created", response: { id: "resp_2", metadata: { vp: "vp_2" } } });
    // A cough while the reply is being made. It turns out to call a tool, and makes no sound at all.
    voice.emit({ type: "input_audio_buffer.speech_started", item_id: "item_2" });
    voice.emit({ type: "response.function_call_arguments.done", response_id: "resp_2", call_id: "call_1", name: "briefing", arguments: "{}" });
    voice.emit({ type: "response.done", response: { id: "resp_2", status: "completed" } });
    await settle();
    writtenDown(voice, "item_2", "");
    // Whatever was held for the cough is let go, and the next reply's sound reaches the window, whole.
    const key = asked(voice).at(-1) ?? "";
    expect(key).not.toBe("vp_2");
    const reply = speaks(session, key, "resp_3", "Nothing is waiting.");
    expect(reply).toBeGreaterThan(1);
    expect(window.soundMs(reply)).toBe(SPOKEN_MS);
    expect(window.told().at(-1)).toEqual({ t: "end", reply });
    expect(shown().at(-1)).toBe("s1: Voice Pilot · Listening");
  });

  it("a window that already said how far it got when it was held is not waited for: the reply is cut back at once", async () => {
    const session = await answering(5_000);
    const { voice, window } = session;
    voice.emit({ type: "input_audio_buffer.speech_started", item_id: "item_2" });
    reports(session, 2, 212.4, "held");
    writtenDown(voice, "item_2", "Stop.");
    // The window is still told to drop the rest; what the service is told does not wait for its answer.
    expect(window.told().at(-1)).toEqual({ t: "cut", reply: 2 });
    expect(sent(voice).slice(-2)).toEqual(["response.cancel", "conversation.item.truncate"]);
    expect(voice.ofType("conversation.item.truncate")).toEqual([{ type: "conversation.item.truncate", item_id: "item_of_resp_2", content_index: 0, audio_end_ms: 212 }]);
    // Its answer, when it comes, cuts nothing a second time.
    reports(session, 2, 212.4, "cut");
    expect(voice.ofType("conversation.item.truncate")).toHaveLength(1);
  });
});

describe("what the holding window is answered when it shows it is there", () => {
  it("B5: says whether the session is live, and whether its microphone is muted as the server has it", async () => {
    const session = await live();
    const { sessionId, voice } = session;
    expect(sessions.alive(sessionId)).toEqual({ live: true, muted: false, reason: null });
    sessions.intent({ sessionId, seq: 1, action: "mute" });
    expect(sessions.alive(sessionId)).toEqual({ live: true, muted: true, reason: null });
    sessions.intent({ sessionId, seq: 2, action: "unmute" });
    expect(sessions.alive(sessionId)).toEqual({ live: true, muted: false, reason: null });

    // Muted by voice: the one broadcast that tells the window may be lost, and this answer says it again.
    speaks(session, "vp_1", "resp_1", "Hello.");
    says(voice, "item_1", "Mute the microphone.");
    await calls(voice, "vp_2", "resp_2", "call_1", "mute_microphone");
    expect(published.filter((signal) => signal.kind === "mute")).toHaveLength(1);
    expect(sessions.alive(sessionId)).toEqual({ live: true, muted: true, reason: null });

    sessions.intent({ sessionId, seq: 3, action: "end" });
    expect(sessions.alive(sessionId)).toEqual({ live: false, muted: false, reason: "ended by you" });
    expect(sessions.alive("s0")).toEqual({ live: false, muted: false, reason: null });
  });

  it("says why a session that is no longer live ended, from the sessions that are kept", async () => {
    const first = await live("w1");
    expect(sessions.alive(first.sessionId).reason).toBeNull();
    // SE-4: another window's Talk takes over. The first window may never be shown that view, and asks.
    const second = await live("w2", 1);
    expect(sessions.alive(first.sessionId)).toEqual({ live: false, muted: false, reason: "a new session took over" });
    expect(sessions.alive(second.sessionId)).toEqual({ live: true, muted: false, reason: null });
    // Asking changes nothing: no sign of life is counted for a session that is over, and none for another.
    expect(log.sessions().map((kept) => [kept.id, kept.reason])).toEqual([
      [second.sessionId, null],
      [first.sessionId, "a new session took over"],
    ]);
    second.socket.onClose(second.window, { code: 1006 });
    await clock.advance(WINDOW_WORD_MS);
    expect(sessions.alive(second.sessionId)).toEqual({ live: false, muted: false, reason: "the connection was lost" });
    // A session that is not among the kept ones, or never was one, has no reason to give.
    expect(sessions.alive("s9")).toEqual({ live: false, muted: false, reason: null });
  });

  it("says why from the session itself when it ends at that very sign of life, whatever the log holds", async () => {
    const { sessionId } = await live();
    const sessionsRead = vi.spyOn(log, "sessions");
    // The sign of life is the event at which the session ends: here the plugin's stopping overtakes it.
    const push = Runner.prototype.push;
    vi.spyOn(Runner.prototype, "push").mockImplementationOnce(function (this: Runner) {
      push.call(this, { type: "dispose" });
    });
    expect(sessions.alive(sessionId)).toEqual({ live: false, muted: false, reason: "the plugin stopped" });
    expect(sessionsRead).not.toHaveBeenCalled();
  });

  it("a kept session that never said why it ended has no reason, and a log that cannot be read is no failure of the sign of life", async () => {
    // As after a bb that stopped without unloading the plugin: the session was opened and never closed.
    log.open({ id: "s_before", startedAt: clock.now() - 60_000 });
    expect(sessions.alive("s_before")).toEqual({ live: false, muted: false, reason: null });
    vi.spyOn(log, "sessions").mockImplementation(() => {
      throw new Error("database is locked");
    });
    expect(sessions.alive("s_before")).toEqual({ live: false, muted: false, reason: null });
    expect(warnings).toEqual(["Why a session ended could not be read from the session log: database is locked"]);
  });

  it("reads no log once the plugin has stopped: bb has closed its database", async () => {
    const { sessionId } = await live();
    sessions.dispose();
    const sessionsRead = vi.spyOn(log, "sessions");
    expect(sessions.alive(sessionId)).toEqual({ live: false, muted: false, reason: null });
    expect(sessionsRead).not.toHaveBeenCalled();
  });
});

describe("a start the window gave up because it failed", () => {
  it("ends a session already made as the connection was lost, and the log says what was lost", async () => {
    const started = await sessions.start(input());
    const voice = realtime.last;
    sessions.cancel({ holderId: "w1", intent: 1, reason: "failed" });
    await settle();
    expect(endings()).toEqual(["the connection was lost"]);
    expect(logged(started.sessionId)).toEqual([TOOK, "error: The window could not open its sound connection, and gave the session up", "session: Voice ended: the connection was lost"]);
    expect(voice.closed).toBe(true);
    expect(clock.waiting).toBe(0);
  });

  it("gives up a Talk that has no session yet like any other cancel", async () => {
    bearer = () => new Promise<string>(() => undefined);
    const starting = sessions.start(input());
    starting.catch(() => undefined);
    await settle();
    sessions.cancel({ holderId: "w1", intent: 1, reason: "failed" });
    await expect(starting).rejects.toBeInstanceOf(StartEnded);
    expect(realtime.sessions).toEqual([]);
    expect(published).toEqual([]);
    expect(log.sessions()).toEqual([]);
  });
});

describe("when the plugin stops", () => {
  it("dispose ends the session as the plugin stopped and closes its connections, at once", async () => {
    const { sessionId, voice, window } = await live();
    sessions.dispose();
    expect(endings()).toEqual(["the plugin stopped"]);
    expect(voice.closed).toBe(true);
    expect(window.closedWith).toBe(1000);
    expect(sessions.view()).toBeNull();
    expect(logged(sessionId).at(-1)).toBe("session: Voice ended: the plugin stopped");
    expect(log.sessions()[0]).toMatchObject({ id: sessionId, reason: "the plugin stopped" });
    expect(clock.waiting).toBe(0);
    // Nothing starts once the plugin stopped.
    const refused = await failure(sessions.start(input("w2")));
    expect(refused).toBeInstanceOf(StartEnded);
    expect(refused.message).toBe("Voice ended: the plugin stopped.");
    expect(realtime.sessions).toHaveLength(1);
  });

  it("releases a Talk that waits for a sign-in which never answers", async () => {
    bearer = () => new Promise<string>(() => undefined);
    const starting = failure(sessions.start(input()));
    await settle();
    sessions.dispose();
    const gone = await starting;
    expect(gone).toBeInstanceOf(StartEnded);
    expect(gone.message).toBe("Voice ended: the plugin stopped.");
    expect(clock.waiting).toBe(0);
    expect(warnings).toEqual([]);
    expect(realtime.sessions).toEqual([]);
  });

  it("refuses a Talk that was waiting its turn", async () => {
    realtime.takes = "open";
    const first = sessions.start(input("w1"));
    const second = sessions.start(input("w2"));
    first.catch(() => undefined);
    second.catch(() => undefined);
    await settle();
    sessions.dispose();
    await expect(first).rejects.toThrow("Voice ended: the plugin stopped.");
    await expect(second).rejects.toThrow("Voice ended: the plugin stopped.");
    expect(realtime.sessions).toHaveLength(1);
    expect(realtime.live()).toEqual([]);
    expect(configReads).toBe(1);
  });

  it("writes nothing once it has stopped: bb has closed the plugin's database and log by then", async () => {
    // A Talk whose sign-in fails after the plugin stopped: what failed has nowhere to be said.
    let fail: (error: Error) => void = () => undefined;
    bearer = () =>
      new Promise<string>((_resolve, reject) => {
        fail = reject;
      });
    const starting = failure(sessions.start(input()));
    await settle();
    sessions.dispose();
    fail(new ConnectionError(NO_KEY));
    expect(await starting).toBeInstanceOf(StartEnded);
    await settle();
    expect(warnings).toEqual([]);
    expect(log.sessions()).toEqual([]);
  });
});
