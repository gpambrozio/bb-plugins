// Shot list for FirstMate. First the first-run guide, on the fresh install the harness makes: its toast,
// each setup step, and the first mate it starts greeting the captain beside the board, as stills and as
// the README's demo GIF. Then the board beside the first mate's chat, a shelf per project, with suggestions, a
// crewmate at work, held cards with the captain's answer buttons, a failed and a parked crewmate (Notify parent
// off), queued work, landed work with its archived thread, and the watches; light and dark, on a desktop window
// and at phone width.
// Run with `npm run shots -- firstmate-crew` in tools/shots; it writes into firstmate-crew/docs/screenshots/.
// FIRSTMATE_SHOTS=board leaves out the guide and shoots the board alone.
//
// The guide's first mate runs on the scripted agent in ~/FirstMate in the dev bb's fake HOME, a folder the
// demo makes with the guide's folder browser, and is released and archived once shot. The board's first mate lives in a second home,
// ~/Voyage, a fixture: its backlog, suggestions and projects are written before its launch, which keeps
// them (the plugin never overwrites records). Its one watch is the built-in pr-watch, replaced by an
// inert copy that prints nothing and calls nothing (the plugin keeps an edited copy as it is), with a
// last run seeded in its state file. The board's first mate and its crew run on the scripted agent;
// the crew is dispatched with the plugin's own `crew spawn`, run as the first mate's thread (bb's CLI
// takes the caller's thread from BB_THREAD_ID). Nothing is sent from the browser: the guide's start is
// the plugin's own RPC, which spawns on the scripted agent.
import { createHash } from "node:crypto";
import { chmodSync, readFileSync, utimesSync } from "node:fs";
import { crc32, deflateSync } from "node:zlib";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { THREAD_EVENTS, writeTree } from "../../tools/shots/lib/seed.mjs";

const PLUGIN = "firstmate-crew";
const HERE = dirname(fileURLToPath(import.meta.url));
const WEB = "Acme Web";
const API = "Acme API";
const DAY = 86_400_000;

/** A date `days` before today, as the backlog writes it. */
const ago = (days) => new Date(Date.now() - days * DAY).toISOString().slice(0, 10);

/** The crew: each one's backlog task, brief, and what its scripted turn says. */
const CREW = [
  {
    task: "login-redirect",
    title: "Fix the login redirect",
    project: WEB,
    kind: "ship",
    brief: "Signing in from a deep link lands on the home page instead of the page asked for. Find out why and fix it.",
    reply:
      "The session cookie was written after the redirect, so the dashboard saw no session yet. It is now set first, and a new test signs in from a deep link.\n\nneeds-decision: PR https://github.com/acme/web/pull/42 is green; merge it?",
    tools: [
      { title: "Read src/auth/login.ts", kind: "read" },
      { title: "Edit src/auth/login.ts", kind: "edit" },
      { title: "npm test", kind: "execute" },
    ],
  },
  {
    task: "rate-limit",
    title: "Add rate limiting to the public API",
    project: API,
    kind: "ship",
    brief: "Add rate limiting to the public API: 100 requests a minute per API key, then 429 with Retry-After.",
    reply: "Added the limiter as middleware, with a test for the 429 and its Retry-After header.\n\ndone: PR https://github.com/acme/api/pull/17 ready, CI green",
    tools: [
      { title: "Edit src/middleware/rate-limit.ts", kind: "edit" },
      { title: "npm test", kind: "execute" },
    ],
  },
  {
    task: "nightly-e2e",
    title: "Find why the nightly end-to-end run fails",
    project: WEB,
    kind: "scout",
    brief: "The nightly end-to-end suite has failed three nights running. Find out why; change nothing.",
    reply: "Running the end-to-end suite the way the nightly job does.",
    tools: [{ title: "npm run test:e2e", kind: "execute" }],
    error: "The end-to-end browser ran out of memory.",
  },
  {
    task: "date-library",
    title: "Upgrade the date library to version 4",
    project: WEB,
    kind: "ship",
    brief: "Upgrade the date library to version 4 and fix whatever breaks.",
    reply: "Version 4.0 still formats some time zones wrongly; 4.1 fixes it and is due next week.\n\npaused: waiting for date-fns 4.1, which fixes the time zone bug",
    tools: [{ title: "Read package.json", kind: "read" }],
    // Its Notify parent is set to Off while its turn is held, so its card says so.
    notifyParent: "off",
    waitFor: "date-library",
  },
  {
    task: "dark-mode",
    title: "Add dark mode",
    project: WEB,
    kind: "ship",
    brief: "Add a dark theme to the customer site, following the system setting, with a toggle in the header.",
    reply: "Adding dark colour tokens beside the light ones, then the header toggle.",
    tools: [
      { title: "Read src/styles/tokens.css", kind: "read" },
      { title: "Edit src/styles/tokens.css", kind: "edit" },
    ],
    // Never released: this crewmate is still at work when the board is shot.
    waitFor: "dark-mode-never",
  },
];

/** A crewmate whose work has landed: its thread is archived before the board is shot. */
const LANDED_CREW = {
  task: "signup-captcha",
  title: "Add a captcha to sign-up",
  project: WEB,
  kind: "ship",
  brief: "Sign-up gets a few hundred fake accounts a day. Add a captcha to the form.",
  reply: "The form asks for the captcha after the e-mail address, and the server checks it.\n\ndone: PR https://github.com/acme/web/pull/39 ready, CI green",
  tools: [{ title: "Edit src/signup/form.tsx", kind: "edit" }],
};

const BEARINGS =
  "**Needs your call**\n\n- **web#42**, the login redirect fix, is green: merge it? The card has Merge and Hold.\n- **Analytics store**: Postgres or SQLite?\n\n" +
  "**Landed**\n\n- api#17, rate limiting, is ready for review.\n\n" +
  "**Under way**\n\n- Dark mode is being built. The date library upgrade waits for date-fns 4.1.\n\n" +
  "**Next**\n\n- Full-text search, once rate limiting lands. The nightly run failed on memory; I can rerun it with more.";

const CATCHUP =
  "Here is what's new, captain.\n\n" +
  "- **Ready:** the login redirect fix, web#42, is green. Rate limiting, api#17, is up for review.\n" +
  "- **Failed:** the nightly scout ran out of memory. I can rerun it with more.\n" +
  "- **Under way:** dark mode. The date library upgrade waits for date-fns 4.1.";

/** The guide's first mate, greeting a new captain as `templates/messages/first-session.md` asks. */
const GREETING =
  "Welcome aboard, captain! I'm your first mate.\n\n" +
  "You tell me what you want done. I turn it into work items, start a crewmate for each one in its own git worktree, keep an eye on them, and come back to you only for decisions, work ready for review, failures and credentials. Nothing merges without your word.\n\n" +
  "Let's set up your first project. You have **Acme Web** and **Acme API** in bb. Which one should I work on first?";

export const turns = [
  {
    match: "my first time with FirstMate",
    reply: GREETING,
    tools: [
      { title: "Read AGENTS.md", kind: "read" },
      { title: "bb project list --json", kind: "execute" },
    ],
  },
  {
    match: "You are the first mate",
    reply: "Aboard, captain. Two projects on the books, Acme Web and Acme API, both shipping through pull requests. Nothing under way yet. What first?",
    tools: [
      { title: "Read AGENTS.md", kind: "read" },
      { title: "Read data/projects.md", kind: "read" },
      { title: "Read data/backlog.md", kind: "read" },
    ],
  },
  {
    match: "deep links land",
    reply: "Aye. Six crewmates dispatched, one per task, each in its own worktree. The board has them.",
    tools: [
      { title: "Edit data/backlog.md", kind: "edit" },
      ...CREW.map((crew) => ({ title: `bb firstmate-crew crew spawn --task ${crew.task}`, kind: "execute" })),
    ],
    // Held while the seed dispatches the crew, so their outcomes reach the first mate in one notice.
    waitFor: "dispatch",
  },
  // Held while the shot list makes the first mate's offer of questions, as the first mate would mid-turn.
  { match: "Catchup, please", reply: CATCHUP, tools: [{ title: "Read data/backlog.md", kind: "read" }], waitFor: "catchup" },
  { match: "Bearings", reply: BEARINGS, tools: [{ title: "Read data/backlog.md", kind: "read" }] },
  ...[...CREW, LANDED_CREW].map((crew) => ({ match: escapeRegExp(crew.brief), reply: crew.reply, tools: crew.tools, error: crew.error, waitFor: crew.waitFor })),
  // bb's notices of the crew's finished turns. They end while the dispatch turn is held, so bb steers them
  // into that turn: up to bb 0.51 as one batch, on bb 0.52 one by one, the failed one last. The batch or that
  // last one is answered.
  { match: "@thread:\\S+ completed:", reply: "" },
  {
    match: "Child thread updates|@thread:\\S+ failed:",
    reply:
      "Three back. **web#42** is green and waits on your word to merge; the board has Merge and Hold. **api#17**, rate limiting, is up for review. The nightly scout's browser ran out of memory: I can rerun it with more, your call.",
    tools: [
      { title: "Read data/backlog.md", kind: "read" },
      { title: "Edit data/backlog.md", kind: "edit" },
      { title: "Edit data/suggestions.md", kind: "edit" },
    ],
  },
];

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The first mate's records, as a captain mid-voyage would have them. */
function records() {
  const line = (crew, extra = "") => `- [ ] ${crew.task} - ${crew.title} (project: ${crew.project}) (kind: ${crew.kind})${extra} (since ${ago(1)})`;
  const [login, rate, nightly, dates, dark] = CREW;
  const backlog = `# Backlog

Work items only, one line each. The first mate keeps this file; the FirstMate board reads it.

## In flight
${line(login, " https://github.com/acme/web/pull/42 (mode: reviewed-PR) (hold: merge web#42?) (actions: Merge => Merge https://github.com/acme/web/pull/42 | Hold => Hold https://github.com/acme/web/pull/42 until Monday)")}
${line(dark, " (mode: reviewed-PR)")}
${line(rate, " https://github.com/acme/api/pull/17 (mode: direct-PR)")}
${line(nightly)}
${line(dates, " (mode: reviewed-PR)")}

## Queued
- [ ] search-api - Add full-text search to the API (project: ${API}) (kind: ship) (blocked-by: rate-limit)
- [ ] analytics-db - Postgres or SQLite for the analytics store? (kind: captain) (hold: Postgres or SQLite) (actions: Postgres => Use Postgres for the analytics store | SQLite => Use SQLite for the analytics store)
- [ ] onboarding-emails - Rewrite the onboarding emails (project: ${WEB}) (kind: ship)

## Done
- [x] signup-captcha - Add a captcha to sign-up https://github.com/acme/web/pull/39 (project: ${WEB}) (kind: ship) (merged ${ago(1)}) (note: fake sign-ups fell from 300 a day to 4; the comparison of the three captchas is at https://claude.ai/artifact/captcha-comparison)
- [x] api-reference - Publish the API reference https://github.com/acme/api/pull/15 (project: ${API}) (kind: ship) (merged ${ago(5)})
- [x] slow-dashboard - Find why the dashboard loads slowly data/slow-dashboard/report.md (project: ${WEB}) (kind: scout) (done ${ago(7)})
`;
  const suggestions = `# Suggestions

- Land web#42 :: Merge https://github.com/acme/web/pull/42
- Review loop on api#17 :: Run a review loop on https://github.com/acme/api/pull/17 until it comes back clean: fix what it finds, rerun the load test in scripts/load.js, and tell me whether the limits still hold at twice today's peak traffic
- Rerun nightly :: Rerun the nightly end-to-end suite with twice the memory; its last failure is in data/nightly-e2e/failure.log
`;
  const projects = `# Projects

One line per project: \`- <name> [<mode> +yolo] - <path or clone URL> - <description>\`.
Modes: direct-PR, local-only, reviewed-PR. \`+yolo\` lets the first mate merge green work itself.

- Acme-Web [reviewed-PR] - bb project "${WEB}" - The customer site.
- Acme-API [direct-PR] - bb project "${API}" - The public API.
`;
  return { backlog, suggestions, projects };
}

/**
 * The built-in pr-watch, made inert: it prints nothing and runs nothing. It carries the current
 * template's fingerprint line, so the plugin reads it as the captain's edit of the current version
 * (kept as it is, not outdated) and the Watches card draws it as usual.
 */
function inertPrWatch() {
  const template = readFileSync(join(HERE, "..", "templates", "watches", "pr-watch"), "utf8");
  const neutral = template.replace(/\r\n?/g, "\n").replace(/firstmate-watch ([0-9a-f]{16}|\{\{fingerprint\}\})/, "firstmate-watch");
  const fingerprint = createHash("sha256").update(neutral).digest("hex").slice(0, 16);
  return `#!/bin/sh
# schedule: */5 * * * *
# firstmate-watch ${fingerprint} (the FirstMate version this copy started from; leave it as it is)
#
# An inert copy for the screenshot dev bb: it prints nothing and asks nothing of GitHub.
exit 0
`;
}

/**
 * A PNG of a phone screen: the sign-in page a deep link now lands back on. Drawn here rather than kept as
 * a file in the repo.
 */
function phoneShot() {
  const width = 300;
  const height = 520;
  const pixel = (x, y) => {
    const card = x > 24 && x < width - 24 && y > 150 && y < 360;
    const field = card && x > 48 && x < width - 48 && ((y > 196 && y < 228) || (y > 244 && y < 276));
    const button = card && x > 48 && x < width - 48 && y > 300 && y < 336;
    const bar = y < 64;
    if (field) return [241, 243, 247];
    if (button) return [37, 99, 235];
    if (card) return [255, 255, 255];
    if (bar) return [30, 41, 59];
    const t = y / height;
    return [Math.round(224 - 40 * t), Math.round(231 - 30 * t), 255];
  };
  const rows = [];
  for (let y = 0; y < height; y++) {
    const row = Buffer.alloc(1 + width * 3);
    for (let x = 0; x < width; x++) Buffer.from(pixel(x, y)).copy(row, 1 + x * 3);
    rows.push(row);
  }
  const chunk = (type, data) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", header), chunk("IDAT", deflateSync(Buffer.concat(rows))), chunk("IEND", Buffer.alloc(0))]);
}

const REPORT = `# Login redirect: report

**Outcome:** fixed in https://github.com/acme/web/pull/42, green.

## Cause

The session cookie was written after the redirect, so the dashboard saw no session yet and sent the
visitor home.

## Fix

- Set the cookie before redirecting (\`src/auth/login.ts\`).
- A new test signs in from a deep link and checks the page it lands on.

## Checked

| Where | Result |
| --- | --- |
| Desktop, Chrome | lands on the page asked for |
| Phone, Safari | lands on the page asked for (see the checklist) |
`;

/**
 * Files the crew's work left in the home, by task, as `data/<task>/` holds them; each with how many
 * minutes ago it was written. The briefs are written beside them by the seed.
 */
const TASK_FILES = {
  "data/login-redirect/report.md": [REPORT, 4],
  "data/login-redirect/checklist-phone.md": ["# Phone checklist\n\n- [x] Deep link to /orders signs in and lands on /orders\n- [x] Back button returns to the sign-in page\n- [ ] Face ID prompt (needs a device)\n", 9],
  "data/login-redirect/screens/signed-in.png": [null, 12],
  "data/login-redirect/results.json": [JSON.stringify({ suite: "auth", passed: 48, failed: 0, durationSeconds: 31 }, null, 2) + "\n", 15],
  "data/login-redirect/steer-1.md": ["Keep the change to the login handler; leave the session store alone.\n", 50],
  "data/rate-limit/report.html": [`<!doctype html><title>Rate limiting</title><h1>Rate limiting</h1><p>100 requests a minute per key, then 429 with Retry-After.</p>\n`, 30],
  "data/slow-dashboard/report.md": ["# Slow dashboard\n\nThe dashboard ran one query per widget. One batched query brings the load from 4.1 s to 0.6 s.\n", 7 * 24 * 60],
  "data/signup-captcha/report.md": ["# Captcha on sign-up\n\nThree were compared; the one without a puzzle let the fewest fake accounts in.\n", 26 * 60],
  "data/nightly-e2e/failure.log": ["nightly e2e — run 3 of 3\nchromium: out of memory after 41 of 212 specs\n", 70],
};

/** Waits until the first mate has taken every turn bb gave it and stays idle for a moment. */
async function mateSettled(bb, mateId) {
  let quietSince = 0;
  await bb.waitFor(
    "the first mate to settle",
    () => {
      const { thread } = bb.cliJson(["thread", "show", mateId, "--json"]);
      const idle = thread.status === "idle" && !(thread.queuedMessageCount > 0);
      if (!idle) quietSince = 0;
      else quietSince ||= Date.now();
      return idle && Date.now() - quietSince > 2000;
    },
    { timeoutMs: 60_000 },
  );
}

/** The board's home: a second one, so the guide's run in the default home stays apart from it. */
const voyageHome = (seed) => join(seed.home, "Voyage");

export async function seed({ seed }) {
  const home = voyageHome(seed);
  // A lived-in home folder for the guide's folder browser (hidden files keep the folders and list nothing).
  seed.homeFiles(Object.fromEntries(["Desktop", "Documents", "Downloads", "Developer"].map((folder) => [`${folder}/.keep`, ""])));
  seed.project(WEB, { "README.md": "# Acme Web\n\nThe Acme customer site.\n" });
  seed.project(API, { "README.md": "# Acme API\n\nThe Acme public API.\n" });

  // The home's records and the inert watch, before the launch prepares the rest of it.
  const { backlog, suggestions, projects } = records();
  const briefs = Object.fromEntries([...CREW, LANDED_CREW].map((crew) => [`data/${crew.task}/brief.md`, `You are a crewmate.\n\n${crew.brief}\n`]));
  writeTree(home, {
    "data/backlog.md": backlog,
    "data/suggestions.md": suggestions,
    "data/projects.md": projects,
    "watches/pr-watch": inertPrWatch(),
    ".firstmate/watches.json": JSON.stringify({
      watches: { "pr-watch": { lastRunAt: new Date(Date.now() - 3 * 60_000).toISOString(), lastResult: "silent", lastOutput: null, lastOutputAt: null, lastError: null, failing: false } },
      queue: [],
      dropped: 0,
    }),
    ...briefs,
    ...Object.fromEntries(Object.entries(TASK_FILES).map(([path, [text]]) => [path, text ?? phoneShot()])),
  });
  chmodSync(join(home, "watches", "pr-watch"), 0o755);
  const now = Date.now() / 1000;
  for (const [path, [, minutes]] of Object.entries(TASK_FILES)) utimesSync(join(home, path), now - minutes * 60, now - minutes * 60);
  for (const path of Object.keys(briefs)) utimesSync(join(home, path), now - 3600, now - 3600);
}

/**
 * The board's voyage, after the guide has been shot: its first mate launched in ~/Voyage, the crew
 * dispatched and settled, and a bearings report. Returns the first mate's thread id.
 */
async function sailVoyage({ bb, seed }) {
  const home = voyageHome(seed);
  bb.cli(["plugin", "config", PLUGIN, "set", "homeDirectory", home]);
  bb.cli(["plugin", "config", PLUGIN, "set", "crewProvider", "acp-demo"]);
  bb.cli(["plugin", "config", PLUGIN, "set", "crewModel", "demo"]);

  const { threadId: mateId } = seed.rpc(PLUGIN, "mate.launch", { providerId: "acp-demo", model: "demo" });
  await seed.waitForEvent(mateId, THREAD_EVENTS.turnEnded, 1);
  bb.cli(["thread", "tell", mateId, "Deep links land on the home page after signing in, the API needs rate limiting, and dark mode is overdue. The nightly run keeps failing, and the date library wants version 4."]);
  await seed.waitForEvent(mateId, THREAD_EVENTS.turnStarted, 2);

  // The crew, dispatched as the first mate would: through the plugin's `crew spawn`, from its thread. Most by
  // their project's id and one by its name, as first mates do; the board must name and group them all the same.
  const ids = new Map(bb.cliJson(["project", "list", "--json"]).map((project) => [project.name, project.id]));
  for (const crew of [LANDED_CREW, ...CREW]) {
    const out = seed.cliAs(mateId, [
      PLUGIN, "crew", "spawn",
      "--task", crew.task,
      "--project", crew.task === "dark-mode" ? crew.project : ids.get(crew.project),
      "--kind", crew.kind,
      "--title", crew.title,
      "--provider", "acp-demo",
      "--model", "demo",
      "--prompt-file", join(home, "data", crew.task, "brief.md"),
      "--json",
    ]);
    const { threadId } = JSON.parse(out);
    if (crew.notifyParent) {
      await seed.waitForEvent(threadId, THREAD_EVENTS.turnStarted, 1);
      bb.cli(["thread", "update", threadId, "--parent-notifications", crew.notifyParent]);
      seed.release(crew.waitFor);
      await seed.waitForEvent(threadId, THREAD_EVENTS.turnEnded, 1);
    } else if (crew.waitFor) {
      // Never released: it stays at work.
      await seed.waitForEvent(threadId, THREAD_EVENTS.turnStarted, 1);
    } else {
      await seed.waitForEvent(threadId, THREAD_EVENTS.turnEnded, 1);
    }
    if (crew === LANDED_CREW) bb.cli(["thread", "archive", threadId]);
  }
  const back = CREW.filter((crew) => !crew.waitFor).length;
  await bb.waitFor("bb's notices of the crew's turns", () => {
    const kinds = seed.events(mateId, "client/turn/requested").map((event) => event.data?.systemMessageKind);
    return kinds.includes("child-outcome-batch") || kinds.filter((kind) => kind === "child-completed" || kind === "child-failed").length >= back;
  });
  seed.release("dispatch");
  await seed.waitForEvent(mateId, THREAD_EVENTS.turnEnded, 2);
  await mateSettled(bb, mateId);
  await seed.send({ threadId: mateId, prompt: "Bearings, please." });
  await mateSettled(bb, mateId);
  return mateId;
}

/** What is open and folded on the board, which each browser keeps in localStorage (`app/board-view.ts`). */
const VIEWS = {
  calls: { open: null, folded: {} },
  worker: { open: "date-library", folded: {} },
  landed: { open: "landed:signup-captcha", folded: { "section:landed": false } },
};
const keepView = (page, view) => page.evaluate((stored) => localStorage.setItem("firstmate.board", JSON.stringify(stored)), VIEWS[view]);

/** The first mate's thread with the board open in its panel, as the captain opens it: + → FirstMate. */
async function openBoard(shots, variant, mateId, view) {
  const page = await shots.page(variant, "/");
  return showBoard(page, variant, mateId, view);
}

/** `openBoard` on a page already open (a video's). */
async function showBoard(page, variant, mateId, view) {
  await keepView(page, view);
  await page.goto(new URL(`/threads/${mateId}`, page.url()).href, { waitUntil: "networkidle" });
  await page.getByText("Needs your call", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Show right panel (⌘ J)" }).click();
  await page.getByRole("button", { name: "Open new tab (⌘ T)" }).click();
  await page.getByText("FirstMate", { exact: true }).last().click();
  await page.getByText("SUGGESTIONS", { exact: false }).first().waitFor();
  await page.getByRole("button", { name: /^Merge: send/ }).waitFor();
  await page.getByText(/Notify parent is Off/).waitFor();
  await page.getByRole("button", { name: /^Watches/ }).waitFor();
  if (view === "landed") await page.getByRole("button", { name: /archived/ }).waitFor();
  // An install with a first mate aboard is never offered the guide.
  if ((await page.locator("[data-sonner-toast]").filter({ hasText: "Start using FirstMate?" }).count()) > 0) {
    throw new Error("the first-run guide was offered to an install that is set up");
  }
  // Away from every card, so none is drawn hovered.
  await page.mouse.move(2, (variant.viewport.height ?? 800) - 2);
  await page.waitForTimeout(600);
  return page;
}

/** A card on the board, by its title. By attribute: an open menu hides the page behind it from roles. */
const cardByTitle = (page, title) => page.locator(`article[aria-label="${title}"]`);
const shelf = (page, name) => page.locator(`section[aria-label="${name}"]`);

/** The card whose files the shots open. */
const LOGIN_CARD = "Fix the login redirect";

/** Opens a card's Files list and waits for its rows. */
async function openFiles(page, title, firstRow) {
  await cardByTitle(page, title).getByRole("button", { name: /^Files of / }).click();
  await page.getByRole("button", { name: `Open ${firstRow}` }).waitFor();
  await page.waitForTimeout(400);
}

/** The board, once the guide has opened the FirstMate tab beside the first mate's chat. */
async function boardShown(page) {
  await page.getByRole("button", { name: "Bearings", exact: true }).waitFor({ timeout: 20_000 });
}

/** The fresh install's first page: bb's toast stack offers the guide on its own. */
async function toastShown(page) {
  const toast = page.locator("[data-sonner-toast]").filter({ hasText: "Start using FirstMate?" });
  await toast.waitFor({ timeout: 20_000 });
  return toast;
}

/** The setup dialog, from its Start button in the toast. */
async function openSetup(page, toast) {
  await toast.getByRole("button", { name: "Start", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByText("Step 1 of 3").waitFor();
  return dialog;
}

/** The guide's folder browser, opened from Browse… on the home step and listing the fake HOME. */
async function openBrowser(dialog) {
  await dialog.getByRole("button", { name: "Browse…" }).click();
  await dialog.getByRole("button", { name: "Documents", exact: true }).waitFor();
}

/**
 * Steps 1 and 2 as a new captain takes them: a new FirstMate folder made in the home folder with the
 * browser, the default model, the one machine.
 */
async function stepToStart(page, dialog, { pace = 0 } = {}) {
  await dialog.getByRole("textbox", { name: "Home folder" }).waitFor();
  await page.waitForTimeout(pace);
  await openBrowser(dialog);
  await page.waitForTimeout(pace);
  await dialog.getByRole("button", { name: /New folder/ }).click();
  await dialog.getByRole("textbox", { name: "New folder name" }).pressSequentially("FirstMate", { delay: 90 });
  await page.waitForTimeout(pace / 2);
  await dialog.getByRole("button", { name: "Create", exact: true }).click();
  await dialog.getByText("No folders here.").waitFor();
  await page.waitForTimeout(pace);
  await dialog.getByRole("button", { name: "Use this folder" }).click();
  const home = await dialog.getByRole("textbox", { name: "Home folder" }).inputValue();
  if (!home.endsWith("/FirstMate")) throw new Error(`the browser picked ${home}, not the new FirstMate folder`);
  await page.waitForTimeout(pace);
  await dialog.getByRole("button", { name: "Next" }).click();
  await dialog.getByText("Step 2 of 3").waitFor();
  await dialog.getByText("Studio Mac").waitFor();
  await page.waitForTimeout(pace);
  await dialog.getByRole("button", { name: "Next" }).click();
  await dialog.getByText("Step 3 of 3").waitFor();
}

export async function shoot(context) {
  if (process.env.FIRSTMATE_SHOTS !== "board") await shootGuide(context);
  await shootBoard(context);
}

async function shootGuide({ bb, seed, shots, VARIANTS }) {
  // The guide, step by step, as stills; cancelled at the last step, so the install still offers it.
  {
    const page = await shots.page(VARIANTS.desktopLight, "/");
    const toast = await toastShown(page);
    await page.waitForTimeout(600);
    await shots.still(page, "first-run-toast.png");
    const dialog = await openSetup(page, toast);
    await dialog.getByRole("textbox", { name: "Home folder" }).waitFor();
    await openBrowser(dialog);
    await page.waitForTimeout(400);
    await shots.still(page, "first-run-home.png");
    await dialog.getByRole("button", { name: "Next" }).click();
    await dialog.getByText("Studio Mac").waitFor();
    await page.waitForTimeout(800);
    await shots.still(page, "first-run-agent.png");
    await dialog.getByRole("button", { name: "Next" }).click();
    await dialog.getByText("Step 3 of 3").waitFor();
    await page.waitForTimeout(400);
    await shots.still(page, "first-run-start.png");
    await dialog.getByRole("button", { name: "Back" }).click();
    await dialog.getByRole("button", { name: "Back" }).click();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await shots.closePage(page);
  }

  // The demo: from the toast to the first mate greeting the captain beside the board. The last frame is
  // also the end state's still.
  let guideMate = null;
  await shots.video(
    "first-run-demo",
    { ...VARIANTS.desktopLight, viewport: { width: 1280, height: 800 } },
    async (page) => {
      const toast = await toastShown(page);
      await page.waitForTimeout(1800);
      const dialog = await openSetup(page, toast);
      await stepToStart(page, dialog, { pace: 1400 });
      await page.waitForTimeout(1600);
      await dialog.getByRole("button", { name: "Start the first mate" }).click();
      await page.getByText("Welcome aboard, captain!").first().waitFor({ timeout: 30_000 });
      await boardShown(page);
      await page.getByText("Which one should I work on first?").first().waitFor({ timeout: 30_000 });
      // Only the first mate's chat and its board: no pane left over from the page the guide started on.
      if ((await page.getByPlaceholder("Ask anything.").count()) > 0) {
        throw new Error("the guide left an empty New thread pane beside the first mate");
      }
      await page.mouse.move(2, 798);
      await page.waitForTimeout(3500);
      await shots.still(page, "first-run-aboard.png");
      guideMate = new URL(page.url()).pathname;
    },
    { formats: ["gif"] },
  );
  console.log(`  the guide's first mate was shown at ${guideMate}`);

  // The guide is done: its first mate goes, and the board's voyage gets its own.
  const { mate } = seed.rpc(PLUGIN, "fleet.load", {});
  if (!mate) throw new Error("the guide started no first mate");
  seed.rpc(PLUGIN, "mate.release", {});
  bb.cli(["thread", "archive", mate.threadId]);
}

async function shootBoard({ bb, seed, shots, VARIANTS }) {
  const mateId = await sailVoyage({ bb, seed });
  const wide = (variant) => ({ ...variant, viewport: { width: 1440, height: 960 } });

  // The board beside the first mate's chat: suggestions, then the cards waiting on the captain.
  for (const [variant, file] of [
    [wide(VARIANTS.desktopLight), "board-light.png"],
    [wide(VARIANTS.desktopDark), "board-dark.png"],
  ]) {
    const page = await openBoard(shots, variant, mateId, "calls");
    await shots.still(page, file);
    await shots.closePage(page);
  }

  // A worker's card, opened, with its controls in the menu.
  for (const [variant, file] of [
    [wide(VARIANTS.desktopLight), "crew-light.png"],
    [wide(VARIANTS.desktopDark), "crew-dark.png"],
  ]) {
    const page = await openBoard(shots, variant, mateId, "worker");
    await page.getByRole("button", { name: "Worker of date-library: more actions" }).click();
    await page.getByRole("menuitem", { name: "Relaunch" }).waitFor();
    await page.waitForTimeout(400);
    await shots.still(page, file, { around: [cardByTitle(page, "Upgrade the date library to version 4"), page.locator("[role=menu]")], pad: 16 });
    await shots.closePage(page);
  }

  // A landed task, opened: its links, files and archived thread.
  for (const [variant, file] of [
    [wide(VARIANTS.desktopLight), "landed-light.png"],
    [wide(VARIANTS.desktopDark), "landed-dark.png"],
  ]) {
    const page = await openBoard(shots, variant, mateId, "landed");
    await cardByTitle(page, LANDED_CREW.title).scrollIntoViewIfNeeded();
    await page.waitForTimeout(400);
    await shots.still(page, file, { around: [shelf(page, "Landed")], pad: 16 });
    await shots.closePage(page);
  }

  // The demo: what waits on the captain alone, a worker's card opened with its menu, a fold, and a landed task.
  await shots.video(
    "board-demo",
    { ...wide(VARIANTS.desktopLight), viewport: { width: 1440, height: 900 } },
    async (page) => {
      await showBoard(page, { viewport: { width: 1440, height: 900 } }, mateId, "calls");
      await page.waitForTimeout(1500);
      await page.getByRole("button", { name: /^For you: / }).click();
      await page.waitForTimeout(1800);
      await page.getByRole("button", { name: /^All: / }).click();
      await page.waitForTimeout(900);
      await cardByTitle(page, "Upgrade the date library to version 4").getByRole("button").first().click();
      await page.waitForTimeout(1500);
      await page.getByRole("button", { name: "Worker of date-library: more actions" }).click();
      await page.waitForTimeout(1800);
      await page.keyboard.press("Escape");
      await shelf(page, WEB).getByRole("button", { name: new RegExp(`^${WEB}`) }).click();
      await page.waitForTimeout(1800);
      await page.getByRole("button", { name: /^Landed/ }).click();
      await page.waitForTimeout(900);
      await cardByTitle(page, LANDED_CREW.title).getByRole("button").first().click();
      await page.getByRole("button", { name: /archived/ }).waitFor();
      await cardByTitle(page, LANDED_CREW.title).scrollIntoViewIfNeeded();
      await page.waitForTimeout(3000);
    },
    { formats: ["gif"], gifWidth: 800, fps: 10 },
  );

  // A card's Files: the list beside its card, then a report open in bb's preview.
  for (const [variant, file] of [
    [wide(VARIANTS.desktopLight), "files-light.png"],
    [wide(VARIANTS.desktopDark), "files-dark.png"],
  ]) {
    const page = await openBoard(shots, variant, mateId, "calls");
    await openFiles(page, LOGIN_CARD, "data/login-redirect/report.md");
    await shots.still(page, file, { around: [cardByTitle(page, LOGIN_CARD), page.locator("[data-radix-popper-content-wrapper]")], pad: 16 });
    if (file === "files-light.png") {
      await page.getByRole("button", { name: "Open data/login-redirect/report.md" }).click();
      await page.getByText("Desktop, Chrome").last().waitFor({ timeout: 20_000 });
      await page.mouse.move(2, (variant.viewport.height ?? 800) - 2);
      await page.waitForTimeout(800);
      await shots.still(page, "files-preview-light.png");
    }
    await shots.closePage(page);
  }

  // At phone width the list is a sheet over the board.
  {
    const page = await openBoard(shots, VARIANTS.phoneLight, mateId, "calls");
    await openFiles(page, LOGIN_CARD, "data/login-redirect/report.md");
    await page.waitForTimeout(600);
    await shots.still(page, "files-phone-light.png");
    await shots.closePage(page);
  }

  // The demo: the Files list, the first mate's instructions unfolded, a report and a screenshot opened in bb.
  await shots.video(
    "files-demo",
    { ...wide(VARIANTS.desktopLight), viewport: { width: 1440, height: 900 } },
    async (page) => {
      await showBoard(page, { viewport: { width: 1440, height: 900 } }, mateId, "calls");
      await page.waitForTimeout(1500);
      await openFiles(page, LOGIN_CARD, "data/login-redirect/report.md");
      await page.waitForTimeout(1800);
      await page.getByRole("button", { name: "The first mate's instructions (2)" }).click();
      await page.waitForTimeout(1800);
      await page.getByRole("button", { name: "Open data/login-redirect/report.md" }).click();
      await page.getByText("Desktop, Chrome").last().waitFor({ timeout: 20_000 });
      await page.waitForTimeout(3000);
      // Back to the board's tab, and the phone screenshot from the same list.
      // The panel's tab strip comes after the chat's own "FirstMate" folder chip in the page.
      await page.getByText("FirstMate", { exact: true }).last().click();
      await openFiles(page, LOGIN_CARD, "data/login-redirect/screens/signed-in.png");
      await page.waitForTimeout(1200);
      await page.getByRole("button", { name: "Open data/login-redirect/screens/signed-in.png" }).click();
      await page.locator("img[alt*='signed-in']").last().waitFor({ timeout: 20_000 });
      await page.waitForTimeout(3000);
    },
    { formats: ["gif"], gifWidth: 800, fps: 10 },
  );

  // At phone width the board takes the screen over the chat.
  for (const [variant, file] of [
    [VARIANTS.phoneLight, "board-phone-light.png"],
    [VARIANTS.phoneDark, "board-phone-dark.png"],
  ]) {
    const page = await openBoard(shots, variant, mateId, "calls");
    await shots.still(page, file);
    await shots.closePage(page);
  }

  // A crewmate's own thread: the row under its header, with its task, column and last word.
  const loginCrew = seed.rpc(PLUGIN, "fleet.load", {}).cards.find((card) => card.crew !== null && card.title === LOGIN_CARD)?.crew?.threadId;
  if (!loginCrew) throw new Error(`no crewmate on "${LOGIN_CARD}"`);
  const crewRow = async (page) => {
    const row = page.getByLabel("FirstMate crewmate");
    await row.waitFor({ timeout: 20_000 });
    await row.getByText(/^Needs a decision: /).waitFor({ timeout: 20_000 });
    await page.mouse.move(2, 2);
    await page.waitForTimeout(800);
    return row;
  };
  for (const [variant, file] of [
    [wide(VARIANTS.desktopLight), "crew-header-light.png"],
    [wide(VARIANTS.desktopDark), "crew-header-dark.png"],
  ]) {
    const page = await shots.page(variant, `/threads/${loginCrew}`);
    const row = await crewRow(page);
    await shots.still(page, file, { around: [row], pad: 56 });
    await shots.closePage(page);
  }

  // The demo: from the crewmate's row, Board goes to the first mate with the board open beside it.
  await shots.video(
    "crew-header-demo",
    { ...wide(VARIANTS.desktopLight), viewport: { width: 1440, height: 900 } },
    async (page) => {
      await keepView(page, "calls");
      await page.goto(new URL(`/threads/${loginCrew}`, page.url()).href, { waitUntil: "networkidle" });
      const row = await crewRow(page);
      await page.waitForTimeout(2500);
      await row.getByRole("button", { name: "Board" }).click();
      await boardShown(page);
      await page.getByRole("button", { name: /^Merge: send/ }).waitFor({ timeout: 20_000 });
      await page.mouse.move(2, 898);
      await page.waitForTimeout(3500);
    },
    { formats: ["gif"], gifWidth: 800, fps: 10 },
  );

  // Last, as it adds to the first mate's chat: a catch-up's summary, and its offer above the message box.
  const ended = seed.events(mateId, THREAD_EVENTS.turnEnded).length;
  bb.cli([PLUGIN, "catchup"]);
  seed.cliAs(mateId, [PLUGIN, "offer-questions", "2"]);
  seed.release("catchup");
  await seed.waitForEvent(mateId, THREAD_EVENTS.turnEnded, ended + 1);
  for (const [variant, file] of [
    [wide(VARIANTS.desktopLight), "catchup-light.png"],
    [wide(VARIANTS.desktopDark), "catchup-dark.png"],
  ]) {
    const page = await openBoard(shots, variant, mateId, "calls");
    const offer = page.getByRole("group", { name: /^Ready for \d+ questions/ });
    await offer.waitFor({ timeout: 20_000 });
    await page.waitForTimeout(600);
    await shots.still(page, file, { around: [page.getByText("Catchup, please.", { exact: true }).last(), offer, page.locator("form").filter({ has: page.locator("[contenteditable=true]") }).first()], pad: 24 });
    await shots.closePage(page);
  }
}
