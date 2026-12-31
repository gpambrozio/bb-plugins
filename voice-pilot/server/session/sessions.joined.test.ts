/**
 * The parts of slice 2 joined, with nothing stood in for but the outside: the real core, the real tools, the
 * one session, what carries an action out, and a port that only records. The service's events and the window's
 * reports are played by hand; nothing here reaches bb or the voice service.
 */
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { beforeEach, describe, expect, it } from "vitest";

import { type Played, soundQuery } from "../../shared/sound";
import type { ActionsPort } from "../actions/port";
import { carryOut } from "../actions/run";
import { type LogStore, MIGRATIONS, logStore } from "../log/store";
import { sessionConfig } from "../settings";
import { FakeActions, FakeBbReads, FakeClock, FakeRealtime, type FakeVoice, FakeWindow, settle } from "../testing/fakes";
import { ACTION_TIMEOUT_MS } from "./runner";
import { Sessions, type SoundHandlers } from "./sessions";

let clock: FakeClock;
let realtime: FakeRealtime;
let reads: FakeBbReads;
let log: LogStore;
let sessions: Sessions;
let actions: FakeActions;
/** Numbers the replies, the calls and the stretches of speech a test plays. */
let played = 0;

type CarryOutWhileWanted = (...given: [...Parameters<typeof carryOut>, wanted: () => boolean]) => ReturnType<typeof carryOut>;

type Sounding = { voice: FakeVoice; window: FakeWindow; socket: SoundHandlers; sessionId: string };

beforeEach(() => {
  clock = new FakeClock();
  realtime = new FakeRealtime();
  reads = new FakeBbReads();
  actions = new FakeActions();
  played = 0;
  const { bb } = createFakePluginHost({ pluginId: "voice-pilot" });
  const db = bb.storage.database();
  bb.storage.migrate(db, MIGRATIONS);
  const fails = (message: string): never => {
    throw new Error(message);
  };
  log = logStore(db, fails);
  let ids = 0;
  sessions = new Sessions({
    realtime,
    clock,
    reads,
    config: async () => sessionConfig({}),
    bearer: async () => "tok",
    // As server.ts joins them. Both casts are for the fix round's contract, which the parts built beside this one
    // follow only once they are joined: `carryOut` then has its fourth argument (and this no longer compiles),
    // and FakeActions answers `send` as the port does. They go then.
    act: (proposal, wanted) => (carryOut as CarryOutWhileWanted)(actions as unknown as ActionsPort, proposal, reads, wanted),
    publish: () => undefined,
    warn: fails,
    log,
    newId: () => `s${(ids += 1)}`,
    newTicket: () => "ticket",
  });
});

/** A session's log as lines. */
function logged(sessionId: string): string[] {
  return log.entries(sessionId).map((entry) => `${entry.kind}: ${entry.title}${entry.text === null ? "" : `: ${entry.text}`}`);
}

/** bb takes the pin and answers it only when the function this returns is called. */
function slowPin(): () => void {
  let answer: () => void = () => undefined;
  const waited = new Promise<void>((resolve) => (answer = resolve));
  const pin = actions.pin;
  actions.pin = async (threadId) => {
    await waited;
    return pin(threadId);
  };
  return answer;
}

/** Talk, the service's acceptance and the window's sound connection: a live session. */
async function live(): Promise<Sounding> {
  const started = await sessions.start({ holderId: "w1", intent: 1, client: "desktop", threadOnScreen: null, hostId: null });
  const voice = realtime.last;
  const window = new FakeWindow();
  const socket = sessions.sound(new URLSearchParams(soundQuery(started.sessionId, started.ticket)));
  socket.onOpen(window);
  await settle();
  return { sessionId: started.sessionId, voice, window, socket };
}

function reports({ window, socket }: Sounding, reply: number, ms: number, state: Played["state"]): void {
  socket.onMessage(window, JSON.stringify({ t: "played", reply, ms, state } satisfies Played));
}

/** How long the sound of a reply of `speaks` is: short enough to go to the window at once. */
const SPOKEN_MS = 120;

/** The service makes the reply asked for under `key` and says `words`; the window plays its sound to the end and says so. */
function speaks(session: Sounding, key: string, words: string): void {
  const { voice, window } = session;
  const id = `resp_${(played += 1)}`;
  voice.emit({ type: "response.created", response: { id, metadata: { vp: key } } });
  voice.emit({ type: "response.output_audio.delta", response_id: id, item_id: `item_of_${id}`, delta: Buffer.alloc(SPOKEN_MS * 48, 1).toString("base64") });
  const reply = window.frames().at(-1)?.reply ?? 0;
  reports(session, reply, 40, "playing");
  voice.emit({ type: "response.output_audio_transcript.done", response_id: id, transcript: words });
  voice.emit({ type: "response.output_audio.done", response_id: id });
  voice.emit({ type: "response.done", response: { id, status: "completed" } });
  reports(session, reply, SPOKEN_MS, "ended");
}

/** The user says one stretch of speech, and the service writes it down. */
function says(voice: FakeVoice, words: string): void {
  const itemId = `item_${(played += 1)}`;
  voice.emit({ type: "input_audio_buffer.speech_started", item_id: itemId });
  voice.emit({ type: "input_audio_buffer.speech_stopped", item_id: itemId });
  voice.emit({ type: "input_audio_buffer.committed", item_id: itemId });
  voice.emit({ type: "conversation.item.input_audio_transcription.completed", item_id: itemId, transcript: words });
}

/** The key of the newest reply the server asked the service for. */
const lastKey = (voice: FakeVoice): string => String(voice.ofType("response.create").at(-1)?.event_id);

/** The exact words the newest reply asked for is to say, when it is a script: what follows its instruction. */
function script(voice: FakeVoice): string {
  const response = voice.ofType("response.create").at(-1)?.response as { input?: Array<{ content: Array<{ text: string }> }> } | undefined;
  const text = response?.input?.[0]?.content?.[0]?.text ?? "";
  return text.split("\n\n").slice(1).join("\n\n");
}

/** The newest reply calls a tool and ends; everything that leads to without the clock happens. */
async function calls(voice: FakeVoice, name: string, args: Record<string, unknown> = {}): Promise<void> {
  const key = lastKey(voice);
  const id = `resp_${(played += 1)}`;
  voice.emit({ type: "response.created", response: { id, metadata: { vp: key } } });
  voice.emit({ type: "response.function_call_arguments.done", response_id: id, call_id: `call_${played}`, name, arguments: JSON.stringify(args) });
  voice.emit({ type: "response.done", response: { id, status: "completed" } });
  await settle();
}

/** A request that asks for the thread on screen and proposes, its read-back heard to its end. Answers the read-back. */
async function proposes(session: Sounding, words: string, args: Record<string, unknown>): Promise<string> {
  const { voice } = session;
  says(voice, words);
  await settle();
  await calls(voice, "selected_thread");
  await calls(voice, "propose", args);
  const readBack = script(voice);
  speaks(session, lastKey(voice), readBack);
  await settle();
  return readBack;
}

/** A live session that has greeted, with two threads in bb and the first of them on the window's screen. */
async function greeted(): Promise<Sounding> {
  reads.thread({ id: "thr_a", title: "Fix the login test", updatedAt: 2 });
  reads.thread({ id: "thr_b", title: "Write the docs", updatedAt: 1 });
  const session = await live();
  sessions.screen({ sessionId: session.sessionId, seq: 1, threadId: "thr_a" });
  speaks(session, lastKey(session.voice), "Hello.");
  await settle();
  await clock.advance(1_000);
  return session;
}

describe("the parts of slice 2, joined", () => {
  it("the selected thread is proposed, its read-back is heard, a plain yes carries it out through the port once, and a second yes does nothing", async () => {
    const session = await greeted();
    const { voice } = session;
    const readBack = await proposes(session, "Pin the selected thread.", { action: "pin", thread: "T1" });
    expect(readBack).toBe("Pin Fix the login test in web?");
    // Proposed and read back: nothing was done.
    expect(actions.calls).toEqual([]);
    await clock.advance(500);
    says(voice, "Yes.");
    await settle();
    expect(actions.calls).toEqual([["pin", "thr_a"]]);
    // P-7: what the voice then says is the outcome's sentence, word for word.
    expect(script(voice)).toBe("Pinned Fix the login test in web.");
    speaks(session, lastKey(voice), "Pinned Fix the login test in web.");
    await settle();
    // P-4: the yes is spent.
    await clock.advance(500);
    says(voice, "Yes.");
    await settle();
    expect(actions.calls).toEqual([["pin", "thr_a"]]);
  });

  it("D-1: bb answers after the time limit: the voice said nobody knows, and the log keeps what bb did after all", async () => {
    const session = await greeted();
    const { voice, sessionId } = session;
    await proposes(session, "Pin the selected thread.", { action: "pin", thread: "T1" });
    const answer = slowPin();
    await clock.advance(500);
    says(voice, "Yes.");
    await settle();
    // Signs of life go on meanwhile, as the window's do.
    for (let waited = 0; waited < ACTION_TIMEOUT_MS; waited += 10_000) {
      await clock.advance(10_000);
      sessions.alive(sessionId);
    }
    expect(script(voice)).toBe("bb did not answer in time, so it may or may not have been done. Look in bb before asking again.");
    expect(actions.calls).toEqual([]);
    const sent = voice.sent.length;
    answer();
    await settle();
    expect(actions.calls).toEqual([["pin", "thr_a"]]);
    expect(logged(sessionId).at(-1)).toBe("session: An action bb answered late: Pinned Fix the login test in web.");
    // The voice is told nothing more of it: that would be a reply nobody asked for.
    expect(voice.sent).toHaveLength(sent);
  });

  it("D-1: End while bb carries the action out: the action lands, and the ended session's log says so", async () => {
    const session = await greeted();
    const { voice, sessionId } = session;
    await proposes(session, "Pin the selected thread.", { action: "pin", thread: "T1" });
    const answer = slowPin();
    await clock.advance(500);
    says(voice, "Yes.");
    await settle();
    sessions.intent({ sessionId, seq: 1, action: "end" });
    await settle();
    answer();
    await settle();
    expect(actions.calls).toEqual([["pin", "thr_a"]]);
    expect(logged(sessionId).slice(-3)).toEqual(["heard: Yes: Yes.", "session: Voice ended: ended by you", "session: An action bb answered late: Pinned Fix the login test in web."]);
  });

  it('ACT-6: "undo that", said of an action bb has not answered, is not read back as undoing the action before it', async () => {
    const session = await greeted();
    const { voice, sessionId } = session;
    await proposes(session, "Pin the selected thread.", { action: "pin", thread: "T1" });
    await clock.advance(500);
    says(voice, "Yes.");
    await settle();
    speaks(session, lastKey(voice), script(voice));
    await settle();
    await clock.advance(5_000);
    expect(await proposes(session, "Mark the selected thread as unread.", { action: "mark_unread", thread: "T1" })).toBe("Mark Fix the login test in web as unread?");
    actions.hangs.add("markUnread");
    await clock.advance(500);
    says(voice, "Yes.");
    await settle();
    for (let waited = 0; waited < ACTION_TIMEOUT_MS; waited += 10_000) {
      await clock.advance(10_000);
      sessions.alive(sessionId);
    }
    speaks(session, lastKey(voice), script(voice));
    await settle();
    await clock.advance(1_000);
    const asked = voice.ofType("response.create").length;
    says(voice, "Undo that.");
    await settle();
    await calls(voice, "propose", { action: "undo" });
    expect(Object.values(voice.outputs()).at(-1)).toEqual({ error: "There is nothing to undo." });
    // No read-back was asked for: the pin before it stays pinned, whatever is then said.
    const repliesSince = voice.ofType("response.create").slice(asked).map((reply) => JSON.stringify(reply));
    expect(repliesSince.length).toBeGreaterThan(0);
    expect(repliesSince).not.toContainEqual(expect.stringContaining("Unpin"));
    expect(actions.calls).toEqual([["pin", "thr_a"], ["markUnread", "thr_a"]]);
  });
});
