// Shot list for Voice Pilot. Run with `npm run shots -- voice-pilot` in tools/shots; it writes into
// voice-pilot/docs/screenshots/.
//
// The shots harness's dev bb has no way to OpenAI (its OPENAI_BASE_URL is a closed port and it has no
// sign-in), so no call is made here: these are the surfaces as you meet them before you tap Talk. The live
// session (greeting, a question answered by voice, hooks) is `scripts/e2e-desktop.ts`, against a dev bb that
// can reach OpenAI; its screenshots go on the pull request.
//
// One fixture project with three threads on the scripted agent: one working (its turn held), one waiting on
// a permission request, one finished. The shots: the Voice page in the sidebar, light and dark; Talk in a
// thread's header; the settings page with the instructions and the voice hooks; the Voice page on a phone;
// the log's session selector, over five past sessions written into the plugin's database as fixtures (no
// call can be made here to fill it).
import { execFileSync } from "node:child_process";
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";

import { THREAD_EVENTS } from "../../tools/shots/lib/seed.mjs";

const PROJECT = "Acme Web";

export const turns = [
  { match: "payment", reply: "Working on the payment retries.", waitFor: "payments-done" },
  {
    match: "release notes",
    reply: "I drafted the release notes.",
    permission: { title: "Publish the release notes draft", kind: "execute", command: "node scripts/publish-notes.mjs --draft" },
  },
  { match: "flaky", reply: "The login test was racing the session cookie; it now waits for it. All green." },
];

export async function seed({ seed }) {
  const web = seed.project(PROJECT, { "README.md": "# Acme Web\n\nThe Acme storefront.\n" });
  await seed.thread({ projectId: web.id, title: "Fix the flaky login test", prompt: "Fix the flaky login test" });
  await seed.thread({
    projectId: web.id,
    title: "Draft the release notes",
    prompt: "Draft the release notes",
    permissionMode: "accept-edits",
    until: THREAD_EVENTS.interaction,
  });
  await seed.thread({ projectId: web.id, title: "Retry failed payments", prompt: "Retry failed payments", until: THREAD_EVENTS.turnStarted });
}

function threadId(bb, title) {
  const listed = bb.cliJson(["thread", "list", "--json"]);
  const thread = (listed.threads ?? listed).find((candidate) => candidate.title === title);
  if (!thread) throw new Error(`no "${title}" thread was seeded`);
  return thread.id;
}

async function settle(page, ms = 700) {
  await page.mouse.move(2, 2);
  await page.waitForTimeout(ms);
}

async function voicePage(shots, variant) {
  const page = await shots.page(variant, "/plugins/voice-pilot/voice");
  await page.getByRole("button", { name: /^Talk$/u }).first().waitFor();
  await page.getByText("No voice session yet").waitFor();
  return page;
}

/** The plugin's SQLite file in the dev bb's data dir: the one holding the debug tables. */
function pluginDatabase(dataDir) {
  const found = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.(db|sqlite3?)$/u.test(name) && path.includes("voice-pilot")) found.push(path);
    }
  };
  walk(join(dataDir, "plugins"));
  const db = found.find((path) => execFileSync("sqlite3", [path, "SELECT name FROM sqlite_master WHERE name = 'debug_sessions'"], { encoding: "utf8" }).trim() !== "");
  if (db === undefined) throw new Error(`no Voice Pilot database with debug tables under ${dataDir}/plugins (found: ${found.join(", ") || "none"})`);
  return db;
}

const MINUTE = 60_000;

/** Five ended sessions, newest first: [minutes ago it started, minutes it ran, where, what was said]. */
const PAST_SESSIONS = [
  [25, 12, "Studio Mac", ["What's going on?", "Two threads are running and one waits on you: Draft the release notes asks to run its publish script."], "Answered: allow once"],
  [190, 4, "bb's phone app", ["What did the flaky login test thread say?", "It found the login test racing the session cookie; the test now waits for it, and all is green."], null],
  [26 * 60, 38, "Studio Mac", ["Tell the payments thread to retry only card declines.", "Sent to Retry failed payments."], null],
  [28 * 60, 2, "a browser", ["Is anything waiting on me?", "Nothing waits on you."], null],
  [50 * 60, 17, "bb's phone app", ["Start a thread in Acme Web to bump the checkout library.", "Started a thread in Acme Web."], null],
];

function seedDebugSessions(dataDir) {
  const db = pluginDatabase(dataDir);
  const now = Date.now();
  const q = (text) => (text === null ? "NULL" : `'${String(text).replaceAll("'", "''")}'`);
  const sql = ["BEGIN;"];
  PAST_SESSIONS.forEach(([ago, ran, place, [heard, said], answered], index) => {
    const id = `vp_shot_${index + 1}`;
    const start = now - ago * MINUTE;
    const end = start + ran * MINUTE;
    const entries = [
      [start, "session", "Listening started", "Model gpt-realtime-2.1, reasoning low, voice marin, turn taking auto."],
      [start + 900, "briefing", "Standing instructions", "You are Voice Pilot, a voice for bb. Keep answers short."],
      [start + 4_000, "said", "The voice said", "Hi. Three threads are running in Acme Web."],
      [start + 9_000, "heard", "You said", heard],
      [start + 9_600, "tool-call", "Tool call: list_threads", "{}"],
      [start + 11_000, "said", "The voice said", said],
      ...(answered === null ? [] : [[start + 20_000, "question", answered, null]]),
      [end, "session", "The session ended: you ended it", null],
    ];
    sql.push(`INSERT OR REPLACE INTO debug_sessions (id, started_at, last_at, ended_at, place) VALUES (${q(id)}, ${start}, ${end}, ${end}, ${q(place)});`);
    entries.forEach(([at, kind, title, text], seq) => {
      sql.push(`INSERT OR REPLACE INTO debug_entries (session_id, seq, at, kind, title, text) VALUES (${q(id)}, ${seq + 1}, ${at}, ${q(kind)}, ${q(title)}, ${q(text)});`);
    });
  });
  sql.push("COMMIT;");
  execFileSync("sqlite3", [db, sql.join("\n")]);
}

export async function shoot({ bb, shots, VARIANTS }) {
  for (const [variant, file] of [
    [VARIANTS.desktopLight, "voice-page-light.png"],
    [VARIANTS.desktopDark, "voice-page-dark.png"],
  ]) {
    const page = await voicePage(shots, variant);
    await settle(page);
    await shots.still(page, file);
    await shots.closePage(page);
  }

  // Talk in a thread's header: the thread waiting on a permission, as you would talk to answer it.
  const waiting = threadId(bb, "Draft the release notes");
  {
    const page = await shots.page(VARIANTS.desktopLight, `/threads/${waiting}`);
    const talk = page.getByRole("button", { name: /^Talk$/u }).first();
    await talk.waitFor();
    await settle(page);
    await shots.still(page, "thread-header-light.png");
    await shots.closePage(page);
  }

  // The settings: connection, model, announcements, the instructions (greeting included) and the hooks.
  {
    const page = await shots.page(VARIANTS.desktopLight, "/settings/plugins/voice-pilot");
    await page.getByText("Voice hooks").first().waitFor();
    await page.getByText(/Has no|No hook file|Did not answer/u).first().waitFor();
    await settle(page);
    await shots.still(page, "settings-light.png");
    await page.getByText("Voice hooks").first().evaluate((node) => node.scrollIntoView({ block: "start" }));
    await settle(page);
    await shots.still(page, "settings-hooks-light.png");
    await shots.closePage(page);
  }

  for (const [variant, file] of [
    [VARIANTS.phoneLight, "voice-page-phone-light.png"],
    [VARIANTS.phoneDark, "voice-page-phone-dark.png"],
  ]) {
    const page = await voicePage(shots, variant);
    await settle(page);
    await shots.still(page, file);
    await shots.closePage(page);
  }

  // The log's header after five sessions: the selector shows the latest, and an older one reads read-only.
  seedDebugSessions(bb.cfg.data);
  for (const [variant, suffix] of [
    [VARIANTS.desktopLight, "light"],
    [VARIANTS.desktopDark, "dark"],
  ]) {
    const page = await shots.page(variant, "/plugins/voice-pilot/voice");
    const select = page.getByRole("combobox", { name: "Voice session" });
    await select.waitFor();
    await page.getByText("Hi. Three threads are running in Acme Web.").first().waitFor();
    const log = page.getByLabel("Voice Pilot debug log");
    await settle(page);
    await shots.still(page, `debug-sessions-${suffix}.png`, { around: [log] });
    if (suffix === "light") {
      await select.selectOption({ index: 2 });
      await page.getByText("ended, read-only").first().waitFor();
      await page.getByText("Tell the payments thread to retry only card declines.").first().waitFor();
      // Headless Chromium draws no native drop-down, so the list is shown in place, as a list box, for this one.
      await select.evaluate((node) => {
        node.size = node.options.length;
        node.style.height = "auto";
      });
      await settle(page);
      await shots.still(page, "debug-sessions-list-light.png", { around: [log] });
    }
    await shots.closePage(page);
  }
}
