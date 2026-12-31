import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { describe, expect, it } from "vitest";

import defaultPlugin, { createPlugin } from "./server";
import { MIGRATIONS } from "./server/log/store";
import { STAGED_EDIT_KEY } from "./server/style-edits";
import { FakeClock, FakeRealtime, settle } from "./server/testing/fakes";
import { rpcContract } from "./shared/contract";
import { SESSION_CHANNEL, type SessionView, type Signal } from "./shared/protocol";

const CLIENT = { experimental_caller: { kind: "client" as const } };
const OTHER_PLUGIN = { experimental_caller: { kind: "plugin" as const, pluginId: "other" } };

const START = { holderId: "w1", intent: 1, client: "desktop", offerSdp: "v=0 the offer of w1", threadOnScreen: "thr_a", hostId: null };

/** An input each method takes. */
const SAMPLE: Record<string, unknown> = {
  "session.start": START,
  "session.cancel": { holderId: "w1", intent: 1 },
  "session.intent": { sessionId: "s1", seq: 2, action: "mute" },
  "session.alive": { sessionId: "s1" },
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
  const views = (): SessionView[] =>
    host.harness.realtimeSignals.flatMap((signal) => {
      const payload = signal.payload as Signal;
      return signal.channel === SESSION_CHANNEL && payload.kind === "view" ? [payload.view] : [];
    });
  return { ...host, realtime, clock, call, views };
}

describe("the server", () => {
  it("loads, registers the contract's methods, and asks nothing of bb while it loads", async () => {
    const { harness } = await load();
    expect(harness.registrations.rpcMethods).toEqual(Object.keys(rpcContract));
    expect(harness.registrations.settingsDescriptors).toHaveProperty("style");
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
    expect(await call("session.alive", { sessionId: "vp_none" })).toEqual({ live: false, muted: false });
  });

  it("carries a Talk through to the voice service, shows it to the windows, and keeps its log", async () => {
    const { harness, realtime, call, views } = await load({ settings: { voice: "cedar", style: "Speak like a ship's bosun." } });
    const started = (await call("session.start", START)) as { sessionId: string; answerSdp: string };
    expect(started.sessionId).toMatch(/^vp_[0-9a-f-]{36}$/u);
    expect(started.answerSdp).toBe("answer for rtc_1");
    // The subscription's bearer, asked of codex-realtime by its RPC, and the settings as the call's session.
    const asked = harness.sdk.callsTo("plugins.callRpc");
    expect(asked).toEqual([[expect.objectContaining({ pluginId: "codex-realtime", method: "realtimeConnection", input: {} })]]);
    expect(realtime.calls[0]).toMatchObject({ offerSdp: START.offerSdp, bearer: "chatgpt-token", session: { audio: { output: { voice: "cedar" } } } });
    expect((realtime.calls[0].session as { instructions: string }).instructions).toContain("Speak like a ship's bosun.");
    // The Talk was answered once the call's control connection had opened: the session is live.
    expect(await call("session.view")).toMatchObject({ sessionId: started.sessionId, holderId: "w1", phase: { kind: "live" } });

    await settle();
    expect(await call("session.alive", { sessionId: started.sessionId })).toEqual({ live: true, muted: false });
    expect(await call("session.intent", { sessionId: started.sessionId, seq: 2, action: "mute" })).toEqual({ ok: true });
    expect(await call("session.alive", { sessionId: started.sessionId })).toEqual({ live: true, muted: true });
    expect(await call("session.intent", { sessionId: started.sessionId, seq: 3, action: "end" })).toEqual({ ok: true });
    await settle();

    const phases = views().map((view) => (view.phase.kind === "live" ? `live${view.phase.muted ? ", muted" : ""}` : view.phase.kind));
    expect(phases).toEqual(["live", "live, muted", "ended"]);
    expect(views().at(-1)?.phase).toEqual({ kind: "ended", reason: "ended by you" });
    expect(realtime.openCalls()).toEqual([]);
    expect(await call("session.view")).toBeNull();
    expect(await call("log.sessions")).toEqual([{ id: started.sessionId, startedAt: expect.any(Number), endedAt: expect.any(Number), reason: "ended by you" }]);
    const entries = (await call("log.entries", { sessionId: started.sessionId })) as Array<{ kind: string; title: string; text: string | null }>;
    expect(entries.at(-1)).toMatchObject({ kind: "session", title: "Voice ended", text: "ended by you" });
  });

  it("End while a Talk is starting reaches the server: the Talk is given up before its call is up", async () => {
    const { realtime, call, views } = await load();
    const release = realtime.holdCalls();
    const starting = call("session.start", START).catch((error: unknown) => error);
    await settle();
    // The window has no session id to end: it names its Talk by its own name and the number it gave the Talk.
    expect(await call("session.cancel", { holderId: START.holderId, intent: START.intent })).toEqual({ ok: true });
    expect(await starting).toMatchObject({ code: "conflict", message: "Voice ended: ended by you." });
    release();
    await settle();
    expect(realtime.calls).toEqual([]);
    expect(views()).toEqual([]);
    expect(await call("session.view")).toBeNull();
    expect(await call("log.sessions")).toEqual([]);
    // A cancel that names no Talk is answered the same.
    expect(await call("session.cancel", { holderId: "w9", intent: 3 })).toEqual({ ok: true });
  });

  it("uses the OpenAI API key when one is set, and never asks for the sign-in then", async () => {
    const { harness, realtime, call } = await load({ settings: { openaiApiKey: "  sk-test-key-0123456789  " } });
    await call("session.start", START);
    expect(realtime.calls[0].bearer).toBe("sk-test-key-0123456789");
    expect(harness.sdk.callsTo("plugins.callRpc")).toEqual([]);
    // The key reaches the voice service and nothing else: no signal and no log entry holds it.
    expect(JSON.stringify(harness.realtimeSignals)).not.toContain("sk-test-key");
    expect(JSON.stringify(await call("log.entries", { sessionId: ((await call("session.view")) as SessionView).sessionId }))).not.toContain("sk-test-key");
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
    expect(realtime.calls).toEqual([]);
    expect(views()).toEqual([]);
    expect(await call("session.view")).toBeNull();
    expect(harness.logEntries.filter((entry) => entry.level === "error")).toEqual([]);
    // A Talk that failed is no session, so it has no session log: bb's own log of the plugin says what failed.
    expect(await call("log.sessions")).toEqual([]);
    const warned = harness.logEntries.filter((entry) => entry.level === "warn").map((entry) => entry.message);
    expect(warned).toEqual([expect.stringMatching(/^Voice could not start: No OpenAI API key is set, .* Behind it: HTTP 404: unknown plugin "codex-realtime"$/u)]);
  });

  it("ST-1: a setting saved during a session applies from the next one", async () => {
    const { harness, realtime, call } = await load({ settings: { voice: "cedar" } });
    await call("session.start", START);
    await harness.behavior.setSettings({ voice: "ash" });
    realtime.last.open();
    await settle();
    expect(realtime.calls.map((made) => (made.session as { audio: { output: { voice: string } } }).audio.output.voice)).toEqual(["cedar"]);
    await call("session.start", { ...START, holderId: "w2" });
    expect((realtime.calls[1].session as { audio: { output: { voice: string } } }).audio.output.voice).toBe("ash");
  });

  it("ends the session as the plugin stopped, and hangs up, when bb unloads the plugin", async () => {
    const { harness, realtime, call, views } = await load();
    await call("session.start", START);
    realtime.last.open();
    await settle();
    await harness.lifecycle.dispose();
    expect(views().at(-1)?.phase).toEqual({ kind: "ended", reason: "the plugin stopped" });
    expect(realtime.openCalls()).toEqual([]);
  });
});

describe("what an update of the earlier version meets", () => {
  /** The earlier version's plugin, as far as its stored state goes: its two tables, and a staged edit. */
  async function earlier(bb: BbPluginApi): Promise<void> {
    const db = bb.storage.database();
    bb.storage.migrate(db, MIGRATIONS.slice(0, 2));
    db.prepare("INSERT INTO debug_sessions (id, started_at, last_at) VALUES ('vp_old', 1, 2)").run();
    db.prepare("INSERT INTO debug_entries (session_id, seq, at, kind, title, text) VALUES ('vp_old', 1, 2, 'heard', 'The user said', 'an old transcript')").run();
    await bb.storage.kv.set(STAGED_EDIT_KEY, { id: "edit_1", proposed: "Be brief.", base: "Be thorough.", summary: "Shorter", stagedAt: 1, replaced: null });
  }

  it("drops the old logs with their transcripts, clears the old staged edit, and works", async () => {
    const host = createFakePluginHost({ pluginId: "voice-pilot", sdk: sdk() });
    await earlier(host.bb);
    const realtime = new FakeRealtime();
    const updated = await host.harness.lifecycle.reload(createPlugin({ realtime, clock: new FakeClock() }));

    const db = updated.bb.storage.database();
    const names = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map((row) => row.name);
    expect(names).toEqual(expect.arrayContaining(["log_sessions", "log_entries"]));
    expect(names.filter((name) => name.startsWith("debug_"))).toEqual([]);
    expect(await updated.bb.storage.kv.get(STAGED_EDIT_KEY)).toBeUndefined();
    expect(updated.harness.logEntries.map((entry) => entry.message)).toContain("Cleared a staged instructions edit that an earlier version of Voice Pilot left.");

    expect(await updated.harness.behavior.callRpc("log.sessions", {}, CLIENT)).toEqual([]);
    await expect(updated.harness.behavior.callRpc("session.start", START, CLIENT)).resolves.toMatchObject({ answerSdp: "answer for rtc_1" });
  });

  it("keeps a staged edit of its own across a reload", async () => {
    const host = createFakePluginHost({ pluginId: "voice-pilot", sdk: sdk() });
    const staged = { kind: "style-edit", proposed: "Call me Sam.", base: "Speak plainly.", stagedAt: 5 };
    await host.bb.storage.kv.set(STAGED_EDIT_KEY, staged);
    await createPlugin({ realtime: new FakeRealtime(), clock: new FakeClock() })(host.bb);
    expect(await host.bb.storage.kv.get(STAGED_EDIT_KEY)).toEqual(staged);
  });
});
