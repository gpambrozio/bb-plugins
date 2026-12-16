/**
 * The kept debug logs: the last five sessions in the plugin's own database, read back after a reload, held to
 * the per-session cap, and with nothing secret in them.
 */
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { describe, expect, it } from "vitest";

import { DEBUG_MAX_SESSION_CHARS, DEBUG_MAX_TEXT, DebugLog, type DebugEntry } from "./debug-log";
import { DEBUG_KEEP_SESSIONS, DEBUG_MIGRATIONS, DebugStore } from "./debug-store";
import { VoiceSessions } from "./session";
import { FakeBb, FakeClock, FakeRealtime, quietLog, settle, thread } from "./testing/fakes";

function store(bb: BbPluginApi, warnings: string[] = []): DebugStore {
  const db = bb.storage.database();
  bb.storage.migrate(db, DEBUG_MIGRATIONS);
  return new DebugStore(db, (message) => warnings.push(message));
}

/** The voice sessions as `server.ts` wires them, over the fake host's database. */
function voiceSessions(bb: BbPluginApi, clock: FakeClock, realtime = new FakeRealtime(), fakeBb = new FakeBb()) {
  const sessions = new VoiceSessions(
    { realtime, bb: fakeBb, clock, log: quietLog(), publish: () => undefined },
    async () => ({ model: "gpt-realtime-2.1", effort: "low", voice: "marin", eagerness: "auto" as const, instructions: "", announce: "talked-to" as const }),
    store(bb),
  );
  bb.onDispose(() => sessions.dispose());
  return { sessions, realtime };
}

/** Every entry of a page and the ones after it. */
function allEntries(read: (afterSeq: number) => { entries: DebugEntry[]; more: boolean }): DebugEntry[] {
  const all: DebugEntry[] = [];
  for (let after = 0; ; ) {
    const page = read(after);
    all.push(...page.entries);
    after = page.entries.at(-1)?.seq ?? after;
    if (!page.more) return all;
  }
}

describe("the kept debug logs", () => {
  it("keep the last five sessions: a sixth drops the oldest, entries and all", () => {
    const { bb } = createFakePluginHost({ pluginId: "voice-pilot" });
    const kept = store(bb);
    for (let i = 1; i <= DEBUG_KEEP_SESSIONS + 1; i += 1) {
      const log = new DebugLog(`vp_${i}`, i * 1_000, () => i * 1_000 + 500, kept, "Studio Mac");
      log.add("heard", "You said", `session ${i}`);
      log.end();
    }
    const sessions = kept.sessions();
    expect(sessions.map((session) => session.id)).toEqual(["vp_6", "vp_5", "vp_4", "vp_3", "vp_2"]);
    expect(sessions[0]).toEqual({ id: "vp_6", startedAt: 6_000, lastAt: 6_500, endedAt: 6_500, place: "Studio Mac", entries: 1 });
    expect(kept.page("vp_1", 0)).toBeNull();
    const rows = bb.storage.database().prepare("SELECT COUNT(*) AS n FROM debug_entries WHERE session_id = 'vp_1'").get() as { n: number };
    expect(rows.n).toBe(0);
    expect(kept.page("vp_2", 0)?.entries).toEqual([{ seq: 1, at: 2_500, kind: "heard", title: "You said", text: "session 2" }]);
  });

  it("survive a reload of the plugin: the new copy lists the last session and reads it read-only", async () => {
    const clock = new FakeClock();
    const host = createFakePluginHost({ pluginId: "voice-pilot" });
    const { sessions, realtime } = voiceSessions(host.bb, clock);
    const { sessionId } = await sessions.start("v=0 offer", null, "thr_a", false, "Studio Mac");
    realtime.last.open();
    await settle();
    realtime.last.emit({ type: "conversation.item.input_audio_transcription.completed", item_id: "item_1", transcript: "What is running?" });
    await settle();
    const before = allEntries((after) => sessions.debugPage(after, sessionId));

    let reloaded: VoiceSessions | null = null;
    await host.harness.lifecycle.reload((bb) => {
      reloaded = voiceSessions(bb, clock).sessions;
    });
    const next = reloaded as unknown as VoiceSessions;
    const listed = next.debugSessions();
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ id: sessionId, place: "Studio Mac", live: false, entries: before.length + 1 });
    expect(listed[0]?.endedAt).not.toBeNull();
    // With nothing picked, the latest is the kept one; it reads the same as before, ended by the reload.
    const after = allEntries((seq) => next.debugPage(seq));
    expect(after.slice(0, before.length)).toEqual(before);
    expect(after.at(-1)).toMatchObject({ kind: "session", title: "The session ended: the plugin stopped" });
    expect(next.debugPage(0).live).toBe(false);
    expect(after.some((entry) => "text" in entry && entry.text === "What is running?")).toBe(true);
  });

  it("list the running session first and live, and read an older one by its id", async () => {
    const clock = new FakeClock();
    const { bb } = createFakePluginHost({ pluginId: "voice-pilot" });
    const { sessions, realtime } = voiceSessions(bb, clock);
    const first = await sessions.start("v=0 offer", null, null, false, "a browser");
    realtime.last.open();
    await settle();
    await clock.advance(5_000);
    const second = await sessions.start("v=0 offer", null, null, false, "bb's phone app");
    realtime.last.open();
    await settle();
    expect(sessions.debugSessions().map(({ id, live, place }) => ({ id, live, place }))).toEqual([
      { id: second.sessionId, live: true, place: "bb's phone app" },
      { id: first.sessionId, live: false, place: "a browser" },
    ]);
    expect(sessions.debugPage(0).sessionId).toBe(second.sessionId);
    const older = sessions.debugPage(0, first.sessionId);
    expect(older).toMatchObject({ sessionId: first.sessionId, live: false });
    expect(older.entries.at(-1)?.title).toBe("The session ended: a new session took over");
    expect(() => sessions.debugPage(0, "vp_gone")).toThrow(/no longer kept/u);
  });

  it("hold each session to its character cap, in memory and in the database alike, keeping the briefing", () => {
    const { bb } = createFakePluginHost({ pluginId: "voice-pilot" });
    const kept = store(bb);
    const log = new DebugLog("vp_big", 0, () => 0, kept);
    log.add("briefing", "Standing instructions", "Be brief.");
    const count = Math.ceil((DEBUG_MAX_SESSION_CHARS * 2) / DEBUG_MAX_TEXT);
    for (let i = 0; i < count; i += 1) log.add("context", `Reply ${i}`, "x".repeat(DEBUG_MAX_TEXT));
    const memory = allEntries((after) => log.page(after));
    const stored = allEntries((after) => kept.page("vp_big", after) ?? { entries: [], more: false });
    expect(stored).toEqual(memory);
    const chars = memory.reduce((sum, entry) => sum + entry.title.length + (entry.text?.length ?? 0), 0);
    expect(chars).toBeLessThanOrEqual(DEBUG_MAX_SESSION_CHARS);
    expect(chars).toBeGreaterThan(DEBUG_MAX_SESSION_CHARS - DEBUG_MAX_TEXT - 100);
    expect(memory[0]).toMatchObject({ kind: "briefing", text: "Be brief." });
    expect(memory.at(-1)?.title).toBe(`Reply ${count - 1}`);
    expect(kept.page("vp_big", 0)?.dropped).toBe(log.page(0).dropped);
    expect(kept.page("vp_big", 0)?.keptFrom).toEqual(log.page(0).keptFrom);
    expect(log.page(0).dropped).toBeGreaterThan(count / 2 - 2);
  });

  it("keep the session going when the database refuses a write, and say so once", () => {
    const { bb } = createFakePluginHost({ pluginId: "voice-pilot" });
    const warnings: string[] = [];
    const kept = store(bb, warnings);
    const log = new DebugLog("vp_1", 0, () => 0, kept);
    bb.storage.database().close();
    log.add("heard", "You said", "one");
    log.add("heard", "You said", "two");
    log.end();
    expect(log.page(0).entries.map((entry) => entry.text)).toEqual(["one", "two"]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/^The debug log of voice session vp_1 is no longer saved: /u);
  });

  // Astra review pass 2, finding 10: a quoted value in a tool's answer is JSON-escaped (\") before it is logged,
  // and one passed the text rules into the kept log.
  it("store no quoted secret from a real tool answer, in any row of the session", async () => {
    const clock = new FakeClock();
    const host = createFakePluginHost({ pluginId: "voice-pilot" });
    const fakeBb = new FakeBb();
    const marker = "marker-7f3a9c";
    fakeBb.replies.set("thr_a", `Deployed with PASSWORD="${marker}-double" and API_KEY='${marker}-single', then ran mysql --password "${marker}-option".`);
    const { sessions, realtime } = voiceSessions(host.bb, clock, new FakeRealtime(), fakeBb);
    const { sessionId } = await sessions.start("v=0 offer", null, "thr_a", false, null);
    const sideband = realtime.last;
    sideband.open();
    await settle();
    sideband.emit({ type: "response.created", response: { id: "resp_1", metadata: null } });
    sideband.emit({ type: "response.function_call_arguments.done", response_id: "resp_1", call_id: "call_1", name: "read_reply", arguments: JSON.stringify({ thread_id: "thr_a" }) });
    sideband.emit({ type: "response.done", response: { id: "resp_1", status: "completed", metadata: null } });
    await settle();
    const rows = host.bb.storage.database().prepare("SELECT * FROM debug_entries WHERE session_id = ?").all(sessionId) as Array<{ kind: string }>;
    expect(rows.some((row) => row.kind === "tool-result")).toBe(true);
    expect(JSON.stringify(rows)).not.toContain(marker);
    expect(JSON.stringify(allEntries((after) => sessions.debugPage(after, sessionId)))).not.toContain(marker);
  });

  // Astra review pass 3, finding 10: an answer past the tool output cap was logged as a cut of its own JSON text,
  // where the escaped quotes hid a quoted password; and `password: value` passed as it was.
  /** A session that reads `reply` with read_reply, and every row it stored. */
  async function readReplyRows(reply: string, title?: string) {
    const clock = new FakeClock();
    const host = createFakePluginHost({ pluginId: "voice-pilot" });
    const fakeBb = new FakeBb();
    fakeBb.replies.set("thr_a", reply);
    if (title !== undefined) fakeBb.threads.set("thr_a", thread("thr_a", { title }));
    const { sessions, realtime } = voiceSessions(host.bb, clock, new FakeRealtime(), fakeBb);
    const { sessionId } = await sessions.start("v=0 offer", null, "thr_a", false, null);
    const sideband = realtime.last;
    sideband.open();
    await settle();
    sideband.emit({ type: "response.created", response: { id: "resp_1", metadata: null } });
    sideband.emit({ type: "response.function_call_arguments.done", response_id: "resp_1", call_id: "call_1", name: "read_reply", arguments: JSON.stringify({ thread_id: "thr_a" }) });
    sideband.emit({ type: "response.done", response: { id: "resp_1", status: "completed", metadata: null } });
    await settle();
    const sent = sideband.ofType("conversation.item.create").map((event) => JSON.stringify(event));
    const rows = host.bb.storage.database().prepare("SELECT * FROM debug_entries WHERE session_id = ?").all(sessionId) as Array<{ kind: string }>;
    return { sent, rows };
  }

  // Astra review pass 3, finding 10: an answer past the tool output cap was logged as a cut of its own JSON text,
  // where the escaped quotes hid a quoted password. Two guards close it, each alone: the log takes the answer
  // itself, scrubbed value by value before any cut, and the scrub reads escaped quotes.
  it("store no quoted secret from a tool answer past the output cap, in any row of the session", async () => {
    const marker = "marker-4b2e81";
    // A reply's parts fit a tool answer, links and all; a thread title as long as this one does not.
    const { sent, rows } = await readReplyRows([`Deployed with PASSWORD="${marker}".`, "Done."].join("\n"), `The release ${"a".repeat(4_000)}`);
    // The answer was over the cap, so the model got a cut copy.
    expect(sent.some((event) => event.includes("cut short"))).toBe(true);
    expect(rows.map((row) => row.kind)).toContain("tool-result");
    expect(JSON.stringify(rows)).not.toContain(marker);
  });

  it("store no unquoted YAML secret, in the context row or the tool answer", async () => {
    const marker = "marker-9d31c0";
    const { rows } = await readReplyRows(["config.yml:", `  password: ${marker}-yaml`, `  db_token:${marker}-tight`, "Authorization: Bearer abc.def", "Done."].join("\n"));
    expect(rows.map((row) => row.kind)).toEqual(expect.arrayContaining(["context", "tool-result"]));
    expect(JSON.stringify(rows)).not.toContain(marker);
  });

  // Astra review pass 4, finding 26: an HTTP trace's Basic credential stayed in the context and tool-result rows.
  it("store no HTTP Basic credential from a request trace, in any row of the session", async () => {
    const basic = Buffer.from("alice:marker-77c1e4").toString("base64");
    const { rows } = await readReplyRows(["The request was:", "GET /v1/items HTTP/1.1", "Host: api.example.com", `authorization: basic ${basic}`, "Accept: */*", "Done."].join("\n"));
    expect(rows.map((row) => row.kind)).toEqual(expect.arrayContaining(["context", "tool-result"]));
    expect(JSON.stringify(rows)).not.toContain(basic);
  });

  // Astra review pass 5, finding 26: a quoted Set-Cookie value and a JSON request's Cookie header stayed in the
  // context and tool-result rows.
  it("store no cookie from a request trace, quoted or in JSON, in any row of the session", async () => {
    const { rows } = await readReplyRows(
      [
        "The response was:",
        'Set-Cookie: "session=marker-5e0a11; Path=/; HttpOnly"',
        "And the request, as sent:",
        JSON.stringify({ method: "GET", url: "https://api.example.com/v1/items", headers: { Cookie: "session=marker-5e0a12", Accept: "*/*" } }),
        "Done.",
      ].join("\n"),
    );
    expect(rows.map((row) => row.kind)).toEqual(expect.arrayContaining(["context", "tool-result"]));
    expect(JSON.stringify(rows)).not.toContain("marker-5e0a1");
  });

  // Astra review pass 6, finding 26: a browser capture's header record named "Cookie" kept its value in the context
  // and tool-result rows.
  it("store no cookie from a browser capture's header records, in any row of the session", async () => {
    const capture = { log: { entries: [{ request: { method: "GET", url: "https://app.example.com/", headers: [{ name: "Cookie", value: "session=marker-7a11c3" }, { name: "Accept", value: "text/html" }] } }] } };
    const { rows } = await readReplyRows(["The capture:", JSON.stringify(capture, null, 2), "Done."].join("\n"));
    expect(rows.map((row) => row.kind)).toEqual(expect.arrayContaining(["context", "tool-result"]));
    expect(JSON.stringify(rows)).not.toContain("marker-7a11c3");
  });

  // Astra review pass 7, finding 26: a capture with its cookie in both its header list and its request's cookie
  // list kept the session value in the tool-result row, which holds the reply as a string inside the answer's JSON.
  it("store no cookie from a browser capture's header list and cookie list, in any row of the session", async () => {
    const capture = {
      log: {
        entries: [
          {
            request: {
              method: "GET",
              url: "https://app.example.com/",
              headers: [{ name: "Cookie", value: "session=marker-3c9e21" }, { name: "Accept", value: "text/html" }],
              cookies: [{ name: "session", value: "marker-3c9e22", httpOnly: true }],
            },
          },
        ],
      },
    };
    for (const printed of [JSON.stringify(capture, null, 2), JSON.stringify(capture)]) {
      const { rows } = await readReplyRows(["The capture:", "```json", printed, "```", "Done."].join("\n"));
      expect(rows.map((row) => row.kind)).toEqual(expect.arrayContaining(["context", "tool-result"]));
      expect(JSON.stringify(rows)).not.toContain("marker-3c9e2");
      // What is not a secret stays readable.
      expect(JSON.stringify(rows)).toContain("text/html");
    }
  });

  // Astra review pass 3, finding 23: an entry added after its session was dropped stayed in the database.
  it("keep nothing a dropped session writes late, and sweep what an older copy left", () => {
    const { bb } = createFakePluginHost({ pluginId: "voice-pilot" });
    const kept = store(bb);
    const first = new DebugLog("vp_1", 1_000, () => 1_500, kept);
    first.add("heard", "You said", "first");
    first.end();
    for (let i = 2; i <= DEBUG_KEEP_SESSIONS + 1; i += 1) new DebugLog(`vp_${i}`, i * 1_000, () => i * 1_000 + 500, kept).end();
    expect(kept.page("vp_1", 0)).toBeNull();
    // A reply read that finishes now, for the dropped session.
    first.add("context", "Read the latest reply", "late reply text");
    const db = bb.storage.database();
    const all = () => JSON.stringify(db.prepare("SELECT * FROM debug_entries").all());
    expect(all()).not.toContain("late reply text");
    // A row an older copy left with no session is swept at the next start.
    db.prepare("INSERT INTO debug_entries (session_id, seq, at, kind, title, text) VALUES ('vp_gone', 1, 0, 'heard', 'You said', 'orphan text')").run();
    new DebugLog("vp_next", 99_000, () => 99_000, kept).end();
    expect(all()).not.toContain("orphan text");
  });

  it("store nothing secret", () => {
    const { bb } = createFakePluginHost({ pluginId: "voice-pilot" });
    const kept = store(bb);
    const log = new DebugLog("vp_1", 0, () => 0, kept);
    const secrets = [
      "sk-proj-ABCDEFGHIJKLMNOPQRSTUV",
      "ghp_0123456789abcdefghijABCDEFGHIJ",
      "github_pat_11ABCDEFG0123456789_abcdefghijklmnop",
      "xoxb-1234567890-abcdefghij",
      "AKIAIOSFODNN7EXAMPLE",
      "AIzaSyA-0123456789abcdefghijklmnopqrstu",
      "hunter2-password-value",
      "q1w2e3r4-query-token",
      "env-secret-value",
      // Quoted, as a shell or a config file writes them (review pass 3).
      "quoted double value",
      "single-quoted-value",
      "colon-quoted-value",
      "option-value-123",
    ];
    log.add("tool-result", "Tool answer: read_reply", [
      `The agent printed ${secrets[0]} and ${secrets[1]}, then ${secrets[2]}.`,
      `Slack ${secrets[3]}, AWS ${secrets[4]}, Google ${secrets[5]}.`,
      JSON.stringify({ openaiApiKey: secrets[0], password: secrets[6], question: "Which database?" }),
      `https://example.com/callback?code=1&access_token=${secrets[7]}&page=2`,
      `export OPENAI_API_KEY=${secrets[8]}`,
      `PASSWORD="${secrets[9]}" DB_TOKEN='${secrets[10]}' ./deploy.sh`,
      `api_key: "${secrets[11]}"`,
      `mysql --password "${secrets[12]}" -h db`,
    ].join("\n"));
    const saved = JSON.stringify(bb.storage.database().prepare("SELECT * FROM debug_entries").all());
    for (const secret of secrets) expect(saved).not.toContain(secret);
    // What is not secret stays readable.
    expect(saved).toContain("Which database?");
    expect(saved).toContain("code=1");
    expect(saved).toContain("page=2");
    expect(saved).toContain("./deploy.sh");
    expect(saved).toContain("-h db");
  });
});
