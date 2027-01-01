import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { describe, expect, it, vi } from "vitest";

import defaultPlugin, { createPlugin } from "./server";
import type { ActionOutcome, Proposal } from "./server/catalog/types";
import type { Effect, Event } from "./server/core/types";
import type { BbReads } from "./server/reading/bb-reads";
import { MIGRATIONS } from "./server/log/store";
import { FakeClock, FakeRealtime, settle } from "./server/testing/fakes";
import { rpcContract } from "./shared/contract";
import { SESSION_CHANNEL, type SessionView, type Signal } from "./shared/protocol";
import { SOUND_ROUTE, WORKLETS_ROUTE, soundQuery } from "./shared/sound";
import { WORKLETS } from "./shared/worklets";

/**
 * The core that waits for the yes, the actions port and what carries an action out are built beside this wiring,
 * so one test stands in for the three: while `on`, the core asks for `asks` at the next sign of life and keeps
 * what it is told of an action, and the two others keep what they were handed. Off, each is the real one.
 */
const stoodIn = vi.hoisted(() => ({
  on: false,
  asks: [] as unknown[],
  answers: [] as unknown[],
  ports: [] as unknown[],
  carried: [] as unknown[][],
  outcome: null as unknown,
}));

vi.mock("./server/actions/sdk-port", async (original) => {
  const real = await original<typeof import("./server/actions/sdk-port")>();
  const sdkActions = (bb: BbPluginApi) => (stoodIn.on ? (stoodIn.ports.push(bb), { over: bb }) : real.sdkActions(bb));
  return { ...real, sdkActions };
});

vi.mock("./server/actions/run", async (original) => {
  const real = await original<typeof import("./server/actions/run")>();
  const carryOut = (...handed: Parameters<typeof real.carryOut>) => (stoodIn.on ? (stoodIn.carried.push(handed), Promise.resolve(stoodIn.outcome)) : real.carryOut(...handed));
  return { ...real, carryOut };
});

vi.mock("./server/core/step", async (original) => {
  const real = await original<typeof import("./server/core/step")>();
  const step: typeof real.step = (state, event) => {
    if (!stoodIn.on) return real.step(state, event);
    if (event.type === "action.done") return stoodIn.answers.push(event), { state, effects: [] };
    const out = real.step(state, event);
    return event.type === "alive" ? { ...out, effects: [...out.effects, ...(stoodIn.asks.splice(0) as Effect[])] } : out;
  };
  return { ...real, step };
});

const CLIENT = { experimental_caller: { kind: "client" as const } };
const OTHER_PLUGIN = { experimental_caller: { kind: "plugin" as const, pluginId: "other" } };

const START = { holderId: "w1", intent: 1, client: "desktop", threadOnScreen: "thr_a", hostId: null };

type Started = { sessionId: string; ticket: string };

/** An input each method takes. */
const SAMPLE: Record<string, unknown> = {
  "session.start": START,
  "session.cancel": { holderId: "w1", intent: 1 },
  "session.intent": { sessionId: "s1", seq: 2, action: "mute" },
  "session.alive": { sessionId: "s1" },
  "session.screen": { sessionId: "s1", seq: 1, threadId: "thr_a" },
  "session.view": {},
  "log.sessions": {},
  "log.entries": { sessionId: "s1" },
};

/** What codex-realtime's `realtimeConnection` answers. */
const SIGN_IN = {
  protocol: "openai-realtime",
  url: "wss://api.openai.com/v1/realtime?model=gpt-realtime-2.1",
  headers: { authorization: "Bearer chatgpt-token" },
  model: "gpt-realtime-2.1",
};

/** bb with no threads, and a codex-realtime that hands the sign-in over. */
function sdk(subscription: () => Promise<unknown> = async () => SIGN_IN) {
  return {
    projects: { list: async () => [] },
    threads: { list: async () => [] },
    plugins: { callRpc: () => subscription() },
  };
}

async function load(options: { settings?: Record<string, string | boolean>; subscription?: () => Promise<unknown> } = {}) {
  const realtime = new FakeRealtime();
  const clock = new FakeClock();
  const host = createFakePluginHost({ pluginId: "voice-pilot", settings: options.settings, sdk: sdk(options.subscription) });
  await createPlugin({ realtime, clock })(host.bb);
  const call = (method: string, input: unknown = {}) => host.harness.behavior.callRpc(method, input, CLIENT);
  /** The holding window opens the sound socket with what its Talk was answered. */
  const join = (started: Started) => host.harness.behavior.experimental_openWebSocket(SOUND_ROUTE + soundQuery(started.sessionId, started.ticket));
  const views = (): SessionView[] =>
    host.harness.realtimeSignals.flatMap((signal) => {
      const payload = signal.payload as Signal;
      return signal.channel === SESSION_CHANNEL && payload.kind === "view" ? [payload.view] : [];
    });
  return { ...host, realtime, clock, call, join, views };
}

describe("the server", () => {
  it("loads, registers the contract's methods and its two routes, and asks nothing of bb while it loads", async () => {
    const { harness } = await load();
    expect(harness.registrations.rpcMethods).toEqual(Object.keys(rpcContract));
    expect(harness.registrations.settingsDescriptors).toHaveProperty("style");
    // Both routes sit behind bb's own sign-in.
    expect(harness.registrations.websocketRoutes.map((route) => [route.path, route.auth])).toEqual([["/sound", "local"]]);
    expect(harness.registrations.httpRoutes.map((route) => [route.method, route.path, route.auth])).toEqual([["GET", "/worklets.js", "local"]]);
    // A plugin call made while the plugin loads is refused by bb: the sign-in is asked for only when a Talk is taken.
    expect(harness.sdk.calls).toEqual([]);
    expect(typeof defaultPlugin).toBe("function");
  });

  it("PS-3: every method refuses a plugin caller and accepts a client", async () => {
    const { harness, call } = await load();
    for (const method of Object.keys(rpcContract)) {
      await expect(harness.behavior.callRpc(method, SAMPLE[method], OTHER_PLUGIN), method).rejects.toThrow(/forbidden/iu);
    }
    expect(harness.sdk.calls).toEqual([]);
    for (const method of Object.keys(rpcContract)) await expect(call(method, SAMPLE[method]), method).resolves.toBeDefined();
  });

  it("tells a window that there is no session, and that nothing is logged yet", async () => {
    const { call } = await load();
    expect(await call("session.view")).toBeNull();
    expect(await call("log.sessions")).toEqual([]);
    expect(await call("session.alive", { sessionId: "vp_none" })).toEqual({ live: false, muted: false, reason: null });
    // A report of the screen for a session there is not is taken and does nothing.
    expect(await call("session.screen", { sessionId: "vp_none", seq: 1, threadId: "thr_a" })).toEqual({ ok: true });
  });

  it("hands out the window's sound processors as a script that is never kept", async () => {
    const { harness } = await load();
    const answered = await harness.behavior.fetchHttp("GET", WORKLETS_ROUTE);
    expect(answered.status).toBe(200);
    expect(answered.headers.get("content-type")).toMatch(/^text\/javascript\b/u);
    expect(answered.headers.get("cache-control")).toBe("no-store");
    expect(await answered.text()).toBe(WORKLETS);
  });

  it("carries a Talk through to the voice service and the window's sound, shows it to the windows, and keeps its log", async () => {
    const { harness, realtime, call, join, views } = await load({ settings: { voice: "cedar", style: "Speak like a ship's bosun." } });
    const started = (await call("session.start", START)) as Started;
    expect(Object.keys(started)).toEqual(["sessionId", "ticket"]);
    expect(started.sessionId).toMatch(/^vp_[0-9a-f-]{36}$/u);
    // The ticket is random, and no part of the session's id.
    expect(started.ticket).toMatch(/^[0-9a-f-]{36}$/u);
    expect(started.sessionId).not.toContain(started.ticket);
    // The subscription's bearer, asked of codex-realtime by its RPC, and the settings as the session's.
    const asked = harness.sdk.callsTo("plugins.callRpc");
    expect(asked).toEqual([[expect.objectContaining({ pluginId: "codex-realtime", method: "realtimeConnection", input: {} })]]);
    const voice = realtime.last;
    expect(voice).toMatchObject({ model: "gpt-realtime-2.1", bearer: "chatgpt-token" });
    expect(voice.settings).toMatchObject({ audio: { output: { voice: "cedar" } } });
    expect(voice.settings.instructions).toContain("Speak like a ship's bosun.");
    // The Talk was answered once the service had accepted the settings; the session waits for its window's sound.
    expect(await call("session.view")).toMatchObject({ sessionId: started.sessionId, holderId: "w1", phase: { kind: "connecting" } });

    const socket = await join(started);
    expect(socket.sent).toEqual(['{"t":"ready"}']);
    expect(await call("session.view")).toMatchObject({ sessionId: started.sessionId, phase: { kind: "live" } });
    // Sound both ways: the microphone up, a reply down.
    await socket.receive(new Uint8Array(960).fill(3));
    expect(voice.ofType("input_audio_buffer.append")).toHaveLength(1);
    voice.emit({ type: "response.output_audio.delta", response_id: "resp_1", item_id: "item_1", delta: Buffer.alloc(1_920, 1).toString("base64") });
    expect(socket.sent.at(-1)).toHaveLength(4 + 1_920);

    await settle();
    expect(await call("session.alive", { sessionId: started.sessionId })).toEqual({ live: true, muted: false, reason: null });
    expect(await call("session.screen", { sessionId: started.sessionId, seq: 1, threadId: "thr_a" })).toEqual({ ok: true });
    expect(await call("session.intent", { sessionId: started.sessionId, seq: 2, action: "mute" })).toEqual({ ok: true });
    expect(await call("session.alive", { sessionId: started.sessionId })).toEqual({ live: true, muted: true, reason: null });
    expect(await call("session.intent", { sessionId: started.sessionId, seq: 3, action: "end" })).toEqual({ ok: true });
    await settle();

    const phases = views().map((view) => (view.phase.kind === "live" ? `live${view.phase.muted ? ", muted" : ""}` : view.phase.kind));
    expect(phases).toEqual(["live", "live, muted", "ended"]);
    expect(views().at(-1)?.phase).toEqual({ kind: "ended", reason: "ended by you" });
    // End closed the service's connection and the window's socket: nothing else was open.
    expect(realtime.live()).toEqual([]);
    expect(socket.closeCalls.map((close) => close.code)).toEqual([1000]);
    expect(await call("session.view")).toBeNull();
    // A window that was not shown the ending is told why at its next sign of life.
    expect(await call("session.alive", { sessionId: started.sessionId })).toEqual({ live: false, muted: false, reason: "ended by you" });
    expect(await call("log.sessions")).toEqual([{ id: started.sessionId, startedAt: expect.any(Number), endedAt: expect.any(Number), reason: "ended by you" }]);
    const entries = (await call("log.entries", { sessionId: started.sessionId })) as Array<{ kind: string; title: string; text: string | null }>;
    expect(entries.at(-1)).toMatchObject({ kind: "session", title: "Voice ended", text: "ended by you" });
  });

  it("the sound socket refuses a caller without the session's ticket, and one who brings it a second time", async () => {
    const { harness, realtime, call, join } = await load();
    const started = (await call("session.start", START)) as Started;
    const open = (query: string) => harness.behavior.experimental_openWebSocket(SOUND_ROUTE + query);
    for (const query of ["", `?session=${started.sessionId}`, soundQuery(started.sessionId, "a-guess"), soundQuery("vp_none", started.ticket)]) {
      const refused = await open(query);
      expect(refused.closeCalls.map((close) => close.code), query).toEqual([1008]);
      expect(refused.sent).toEqual([]);
    }
    expect(await call("session.view")).toMatchObject({ phase: { kind: "connecting" } });
    const socket = await join(started);
    expect(socket.sent).toEqual(['{"t":"ready"}']);
    const again = await join(started);
    expect(again.closeCalls.map((close) => close.code)).toEqual([1008]);
    // What the refused one sends is nobody's microphone.
    expect(realtime.last.ofType("input_audio_buffer.append")).toEqual([]);
    expect(await call("session.view")).toMatchObject({ phase: { kind: "live" } });
  });

  it("End while a Talk is starting reaches the server: the Talk is given up before the service took its session", async () => {
    const { realtime, call, views } = await load();
    realtime.takes = "open";
    const starting = call("session.start", START).catch((error: unknown) => error);
    await settle();
    // The window has no session id to end: it names its Talk by its own name and the number it gave the Talk.
    expect(await call("session.cancel", { holderId: START.holderId, intent: START.intent })).toEqual({ ok: true });
    expect(await starting).toMatchObject({ code: "conflict", message: "Voice ended: ended by you." });
    await settle();
    expect(realtime.live()).toEqual([]);
    expect(views()).toEqual([]);
    expect(await call("session.view")).toBeNull();
    expect(await call("log.sessions")).toEqual([]);
    // A cancel that names no Talk is answered the same.
    expect(await call("session.cancel", { holderId: "w9", intent: 3 })).toEqual({ ok: true });
  });

  it("uses the OpenAI API key when one is set, and never asks for the sign-in then", async () => {
    const { harness, realtime, call, join } = await load({ settings: { openaiApiKey: "  sk-test-key-0123456789  " } });
    const started = (await call("session.start", START)) as Started;
    const socket = await join(started);
    expect(realtime.last.bearer).toBe("sk-test-key-0123456789");
    expect(harness.sdk.callsTo("plugins.callRpc")).toEqual([]);
    // The key reaches the voice service's connection and nothing else: not the Talk's answer, no signal, no
    // log entry, nothing the window is sent, and no event on the connection itself.
    const elsewhere = [started, harness.realtimeSignals, await call("log.entries", { sessionId: started.sessionId }), socket.sent, realtime.last.sent, harness.logEntries];
    expect(JSON.stringify(elsewhere)).not.toContain("sk-test-key");
  });

  it("Review Focus 2: an unusable subscription fails Talk with what to do", async () => {
    const { harness, realtime, call, views } = await load({
      subscription: async () => {
        throw new Error('HTTP 404: unknown plugin "codex-realtime"');
      },
    });
    const refused = (await call("session.start", START).catch((error: unknown) => error)) as Error & { code?: string };
    expect(refused.message).toBe(
      [
        "No OpenAI API key is set, so Voice Pilot tried the ChatGPT subscription.",
        "The ChatGPT subscription is reached through the codex-realtime plugin, and it is not installed. Install codex-realtime in bb.",
        "Or add an OpenAI API key in Voice Pilot's settings.",
      ].join(" "),
    );
    // An expected refusal, not a crash of the plugin.
    expect(refused.code).toBe("conflict");
    expect(realtime.sessions).toEqual([]);
    expect(views()).toEqual([]);
    expect(await call("session.view")).toBeNull();
    expect(harness.logEntries.filter((entry) => entry.level === "error")).toEqual([]);
    // A Talk that failed is no session, so it has no session log: bb's own log of the plugin says what failed.
    expect(await call("log.sessions")).toEqual([]);
    const warned = harness.logEntries.filter((entry) => entry.level === "warn").map((entry) => entry.message);
    expect(warned).toEqual([expect.stringMatching(/^Voice could not start: No OpenAI API key is set, .* Behind it: HTTP 404: unknown plugin "codex-realtime"$/u)]);
  });

  it("ST-1: a setting saved during a session applies from the next one", async () => {
    const { harness, realtime, call, join } = await load({ settings: { voice: "cedar" } });
    await join((await call("session.start", START)) as Started);
    await harness.behavior.setSettings({ voice: "ash" });
    await settle();
    await call("session.start", { ...START, holderId: "w2" });
    expect(realtime.sessions.map((voice) => (voice.settings as { audio: { output: { voice: string } } }).audio.output.voice)).toEqual(["cedar", "ash"]);
  });

  it("ends the session as the plugin stopped, and closes its connections, when bb unloads the plugin", async () => {
    const { harness, realtime, call, join, views } = await load();
    const socket = await join((await call("session.start", START)) as Started);
    await settle();
    await harness.lifecycle.dispose();
    expect(views().at(-1)?.phase).toEqual({ kind: "ended", reason: "the plugin stopped" });
    expect(realtime.live()).toEqual([]);
    // bb closes a plugin's sockets itself (1012) before its dispose runs. The session did not end for that close
    // as a lost connection: the plugin's stopping came within the wait for the window's word.
    expect(socket.closeCalls.map((close) => close.code)).toEqual([1012]);
    expect(views().filter((view) => view.phase.kind === "ended")).toHaveLength(1);
  });
});

describe("what the user said yes to", () => {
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
  const RENAMED: ActionOutcome = { ok: true, sentence: "Renamed: it was Fix the login test, it is now Login error path.", undo: null };
  stoodIn.outcome = RENAMED;

  it("is carried out through the actions port over this bb, with what bb is read through, and only when it is asked for", async () => {
    const { bb, call } = await load();
    const started = (await call("session.start", START)) as Started;
    stoodIn.on = true;
    try {
      // No port is made while the plugin loads, or for a session nobody said yes in.
      expect(stoodIn.ports).toEqual([]);
      stoodIn.asks.push({ type: "action.run", proposalId: 1, proposal: RENAME });
      await call("session.alive", { sessionId: started.sessionId });
      await settle();
      // By identity: bb is not a thing to compare field by field.
      expect(stoodIn.ports).toHaveLength(1);
      expect(stoodIn.ports[0]).toBe(bb);
      expect(stoodIn.carried).toHaveLength(1);
      const [port, proposal, reads, wanted] = stoodIn.carried[0] as [unknown, unknown, unknown, (() => boolean) | undefined];
      expect((port as { over?: unknown }).over).toBe(bb);
      expect(proposal).toBe(RENAME);
      // What an outcome's sentence is read through: bb, as the session's tools read it.
      expect(typeof (reads as BbReads | undefined)?.threads).toBe("function");
      expect(stoodIn.answers).toEqual([expect.objectContaining({ type: "action.done", proposalId: 1, ok: true, sentence: RENAMED.sentence })]);
      // And with the session's word on whether the action is still wanted: not once the session is over.
      expect(wanted?.()).toBe(true);
      await call("session.intent", { sessionId: started.sessionId, seq: 2, action: "end" });
      expect(wanted?.()).toBe(false);
    } finally {
      stoodIn.on = false;
    }
  });
});

describe("what an update of the earlier version meets", () => {
  /** The earlier version's plugin, as far as its stored state goes: its two tables. */
  function earlier(bb: BbPluginApi): void {
    const db = bb.storage.database();
    bb.storage.migrate(db, MIGRATIONS.slice(0, 2));
    db.prepare("INSERT INTO debug_sessions (id, started_at, last_at) VALUES ('vp_old', 1, 2)").run();
    db.prepare("INSERT INTO debug_entries (session_id, seq, at, kind, title, text) VALUES ('vp_old', 1, 2, 'heard', 'The user said', 'an old transcript')").run();
  }

  it("drops the old logs with their transcripts, and works", async () => {
    const host = createFakePluginHost({ pluginId: "voice-pilot", sdk: sdk() });
    earlier(host.bb);
    const realtime = new FakeRealtime();
    const updated = await host.harness.lifecycle.reload(createPlugin({ realtime, clock: new FakeClock() }));

    const db = updated.bb.storage.database();
    const names = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map((row) => row.name);
    expect(names).toEqual(expect.arrayContaining(["log_sessions", "log_entries"]));
    expect(names.filter((name) => name.startsWith("debug_"))).toEqual([]);

    expect(await updated.harness.behavior.callRpc("log.sessions", {}, CLIENT)).toEqual([]);
    await expect(updated.harness.behavior.callRpc("session.start", START, CLIENT)).resolves.toMatchObject({ ticket: expect.any(String) });
  });
});
