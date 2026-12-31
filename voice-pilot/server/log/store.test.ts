import { createHash } from "node:crypto";

import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { describe, expect, it } from "vitest";

import { ENTRIES_MAX, KEEP_SESSIONS, MIGRATIONS, TEXT_MAX, TEXT_READ_MAX, logStore } from "./store";

function store(bb: BbPluginApi, warnings: string[] = []) {
  const db = bb.storage.database();
  bb.storage.migrate(db, MIGRATIONS);
  return { db, log: logStore(db, (message) => warnings.push(message)) };
}

function fresh() {
  const { bb } = createFakePluginHost({ pluginId: "voice-pilot" });
  return store(bb);
}

function tables(db: ReturnType<BbPluginApi["storage"]["database"]>): string[] {
  const rows = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_bb%' ESCAPE '\\' ORDER BY name").all() as Array<{ name: string }>;
  return rows.map((row) => row.name);
}

describe("the session log's store", () => {
  it("the log keeps five sessions, scrubs a key-shaped string, and applies over a database that already has the old two tables", async () => {
    // The installed version's database: its two tables, made by its two statements, with a transcript in them.
    const host = createFakePluginHost({ pluginId: "voice-pilot" });
    const old = host.bb.storage.database();
    host.bb.storage.migrate(old, MIGRATIONS.slice(0, 2));
    old.prepare("INSERT INTO debug_sessions (id, started_at, last_at) VALUES ('vp_old', 1, 2)").run();
    old.prepare("INSERT INTO debug_entries (session_id, seq, at, kind, title, text) VALUES ('vp_old', 1, 2, 'heard', 'The user said', 'an old transcript')").run();

    let kept: ReturnType<typeof store> | null = null;
    await host.harness.lifecycle.reload((bb) => {
      kept = store(bb);
    });
    const { db, log } = kept as unknown as ReturnType<typeof store>;
    // The old tables, and the transcripts in them, are gone; the new ones are there.
    expect(tables(db)).toEqual(["log_entries", "log_sessions"]);

    for (let n = 1; n <= KEEP_SESSIONS + 1; n += 1) {
      log.open({ id: `s${n}`, startedAt: n * 1_000 });
      log.append(`s${n}`, { at: n * 1_000 + 1, kind: "heard", title: "Heard", text: `session ${n}, and my key is sk-proj-ABCDEFGHIJKLMNOP` });
      log.close(`s${n}`, n * 1_000 + 2, "ended by you");
    }
    expect(KEEP_SESSIONS).toBe(5);
    expect(log.sessions().map((session) => session.id)).toEqual(["s6", "s5", "s4", "s3", "s2"]);
    expect(log.sessions()[0]).toEqual({ id: "s6", startedAt: 6_000, endedAt: 6_002, reason: "ended by you" });
    // D-2: the sixth session dropped the oldest, entries and all.
    expect(log.entries("s1")).toEqual([]);
    expect((db.prepare("SELECT COUNT(*) AS n FROM log_entries WHERE session_id = 's1'").get() as { n: number }).n).toBe(0);
    // D-3: nothing key-shaped is kept, in what is read or in the file.
    expect(log.entries("s2")).toEqual([{ seq: 1, at: 2_001, kind: "heard", title: "Heard", text: "session 2, and my key is sk-[redacted]" }]);
    expect(JSON.stringify(db.prepare("SELECT * FROM log_entries").all())).not.toContain("ABCDEFGHIJKLMNOP");
  });

  it("starts with the installed version's two statements, character for character", () => {
    // bb records each statement it applied by its place in the list and by its hash, and refuses a list whose
    // statement at a recorded place differs. These are the hashes of the installed version's two.
    expect(MIGRATIONS.slice(0, 2).map((statement) => createHash("sha256").update(statement).digest("hex"))).toEqual([
      "6c54901d130a4a2ffad32071217e98e9a169694749d156bb4b1093da921fd90a",
      "2736ebb910dc14744eef389ff33afdf2fc9f3b7fca1bfbaf43a2b32dd9be526f",
    ]);
    expect(MIGRATIONS.slice(-2)).toEqual(["DROP TABLE IF EXISTS debug_entries", "DROP TABLE IF EXISTS debug_sessions"]);
  });

  it("applies to a database that never had the old tables", () => {
    expect(tables(fresh().db)).toEqual(["log_entries", "log_sessions"]);
  });

  it("numbers a session's entries in the order they were written, and lists a session that has not ended", () => {
    const { log } = fresh();
    log.open({ id: "s1", startedAt: 100 });
    log.append("s1", { at: 101, kind: "said", title: "Said", text: "Hello." });
    log.append("s1", { at: 105, kind: "lookup", title: "Looked up", text: "briefing" });
    log.append("s1", { at: 105, kind: "session", title: "Voice ended", text: null });
    expect(log.entries("s1")).toEqual([
      { seq: 1, at: 101, kind: "said", title: "Said", text: "Hello." },
      { seq: 2, at: 105, kind: "lookup", title: "Looked up", text: "briefing" },
      { seq: 3, at: 105, kind: "session", title: "Voice ended", text: null },
    ]);
    expect(log.sessions()).toEqual([{ id: "s1", startedAt: 100, endedAt: null, reason: null }]);
    expect(log.entries("no such session")).toEqual([]);
  });

  it("keeps nothing for a session that is not kept any more", () => {
    const { db, log } = fresh();
    for (let n = 1; n <= KEEP_SESSIONS + 1; n += 1) log.open({ id: `s${n}`, startedAt: n });
    // A lookup of the first session answers after five newer ones began.
    log.append("s1", { at: 99, kind: "error", title: "A lookup failed", text: "late" });
    log.close("s1", 100, "the plugin stopped");
    expect((db.prepare("SELECT COUNT(*) AS n FROM log_entries").get() as { n: number }).n).toBe(0);
    expect(log.sessions().map((session) => session.id)).toEqual(["s6", "s5", "s4", "s3", "s2"]);
  });

  it("keeps the session just opened when the clock stepped backwards, and lists the sessions in the order they began", () => {
    const { log } = fresh();
    for (let n = 1; n <= KEEP_SESSIONS; n += 1) log.open({ id: `s${n}`, startedAt: n * 1_000 });
    // The machine's clock was set back: the next session starts before every one that is kept.
    log.open({ id: "s6", startedAt: 500 });
    log.append("s6", { at: 501, kind: "said", title: "Said", text: "Hello." });
    expect(log.sessions().map((session) => session.id)).toEqual(["s6", "s5", "s4", "s3", "s2"]);
    expect(log.entries("s6")).toHaveLength(1);
  });

  it("scrubs JSON as data, so a quoted value does not slip through once it is printed", () => {
    const { log } = fresh();
    log.open({ id: "s1", startedAt: 1 });
    log.append("s1", { at: 2, kind: "error", title: "A lookup failed", text: JSON.stringify({ error: 'PASSWORD="hunter two" was refused', cookie: "sid=abc" }) });
    const [entry] = log.entries("s1");
    expect(entry.text).not.toContain("hunter");
    expect(entry.text).not.toContain("sid=abc");
    expect(entry.text).toContain("was refused");
  });

  it("cuts a long text and says by how much, and keeps none of a text too long to read through", () => {
    const { log } = fresh();
    log.open({ id: "s1", startedAt: 1 });
    log.append("s1", { at: 2, kind: "said", title: "Said", text: "word ".repeat(TEXT_MAX / 5 + 2) });
    log.append("s1", { at: 3, kind: "error", title: "The voice service reported an error", text: "x".repeat(TEXT_READ_MAX + 1) });
    const [cut, unread] = log.entries("s1");
    expect(cut.text).toHaveLength(TEXT_MAX + "… (10 more characters cut)".length);
    expect(cut.text?.endsWith("… (10 more characters cut)")).toBe(true);
    expect(unread.text).toBe(`(${TEXT_READ_MAX + 1} characters: too long to keep)`);
  });

  // Reading such a text through goes as deep as its brackets do, and past some depth the runtime gives up.
  it.each([
    { shape: "12,000 characters of brackets", text: "[".repeat(6_000) + "]".repeat(6_000), tooDeepAnywhere: false },
    { shape: "an object nested 3,000 deep", text: `${'{"a":'.repeat(3_000)}1${"}".repeat(3_000)}`, tooDeepAnywhere: false },
    { shape: "brackets as deep as a text that is read can hold", text: "[".repeat(24_000) + "]".repeat(24_000), tooDeepAnywhere: true },
    { shape: "objects as deep as a text that is read can hold", text: `${'{"a":'.repeat(8_000)}1${"}".repeat(8_000)}`, tooDeepAnywhere: true },
  ])("goes on logging a session after a text nested too deep to read through: $shape", ({ text, tooDeepAnywhere }) => {
    expect(text.length).toBeLessThanOrEqual(TEXT_READ_MAX);
    const warnings: string[] = [];
    const { bb } = createFakePluginHost({ pluginId: "voice-pilot" });
    const { log } = store(bb, warnings);
    log.open({ id: "s1", startedAt: 1 });
    log.append("s1", { at: 2, kind: "lookup", title: "Looked up", text });
    log.append("s1", { at: 3, kind: "said", title: "Said", text: "Hello." });
    // The session's log was not given up: nothing was said in the plugin's log, and what came next is kept.
    expect(warnings).toEqual([]);
    const [deep, next] = log.entries("s1");
    expect(next).toEqual({ seq: 2, at: 3, kind: "said", title: "Said", text: "Hello." });
    expect(deep).toMatchObject({ seq: 1, kind: "lookup", title: "Looked up" });
    expect(deep.text?.length).toBeLessThanOrEqual(TEXT_MAX + 40);
    // How deep is too deep is the runtime's to say; these two are far past it on any.
    if (tooDeepAnywhere) expect(deep.text).toBe(`(${text.length} characters: could not be read through for credentials, so not kept)`);
  });

  it("holds a session to its most entries by dropping the oldest", () => {
    const { log } = fresh();
    log.open({ id: "s1", startedAt: 1 });
    for (let n = 1; n <= ENTRIES_MAX + 3; n += 1) log.append("s1", { at: n, kind: "said", title: "Said", text: `${n}` });
    const entries = log.entries("s1");
    expect(entries).toHaveLength(ENTRIES_MAX);
    expect(entries[0]).toMatchObject({ seq: 4, text: "4" });
    expect(entries.at(-1)).toMatchObject({ seq: ENTRIES_MAX + 3 });
  });

  it("reads a reason or a kind it does not know as none it could show", () => {
    const { db, log } = fresh();
    log.open({ id: "s1", startedAt: 1 });
    db.prepare("UPDATE log_sessions SET ended_at = 9, reason = 'a reason of a later version' WHERE id = 's1'").run();
    db.prepare("INSERT INTO log_entries (session_id, seq, at, kind, title, text) VALUES ('s1', 1, 2, 'a later kind', 'Something', NULL)").run();
    expect(log.sessions()).toEqual([{ id: "s1", startedAt: 1, endedAt: 9, reason: null }]);
    expect(log.entries("s1")).toEqual([{ seq: 1, at: 2, kind: "session", title: "Something", text: null }]);
  });

  it("says once in the plugin's own log that a session cannot be written, and goes on", () => {
    const warnings: string[] = [];
    const { bb } = createFakePluginHost({ pluginId: "voice-pilot" });
    const { db, log } = store(bb, warnings);
    log.open({ id: "s1", startedAt: 1 });
    // bb closes the file when the plugin stops; a session may still be writing its last entries.
    db.close();
    expect(() => log.append("s1", { at: 2, kind: "said", title: "Said", text: "Hello." })).not.toThrow();
    expect(() => log.close("s1", 3, "the plugin stopped")).not.toThrow();
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/^The session log could not be written: /u);
  });
});
