// A live run of Voice Pilot without a microphone, by hand: never part of `npm test`.
//
//   npm run live -- --out <folder>                       # only what holds no session (--no-live says the same)
//   npm run live -- --out <folder> --live --short-only   # and the short session, a few seconds of voice time
//   npm run live -- --out <folder> --live                # two sessions, about two minutes of voice time
//   npm run live -- --out <folder> --live --echo         # and the echo try, some twenty seconds more
//   npm run live -- --out <folder> --live --actions      # and the actions session, some four minutes more
//   npm run live -- --out <folder> --live --actions-only # the actions session alone, to save voice time
//   npm run live -- --out <folder> --live --actions-only --yes-rounds 0 # without the six rounds of the yes count
//
// A run holds no session unless it is given --live (--call, as older notes say it): voice time is spent only
// when it is asked for.
//
// It needs a Node that runs TypeScript as it is (22.18 or later), macOS (`say`), bb.app in /Applications, ffmpeg
// on the PATH (or VP_LIVE_FFMPEG), and the headless Chromium that playwright-core expects
// (`npx playwright-core install chromium-headless-shell`, or VP_LIVE_CHROMIUM).
//
// It starts a throwaway bb of its own (tools/shots/lib/devbb.mjs: its own data folder, ports and home; never the
// bb of whoever runs it), seeds two scripted threads, installs codex-realtime and voice-pilot from this
// repository, and drives the Voice page in headless Chromium with a microphone that is a Web Audio stream
// (fake-microphone.ts). Clips come from macOS `say`.
//
// The sound of a session passes through the bb server, so the page sees none of what the voice service sends.
// What was heard and said is read from the session's log, through the throwaway bb's command line, while the
// session lasts (session-log.ts); what was held, resumed and cut is counted from the sound socket's own words as
// they pass (wire-watch.ts), never its address, which carries the session's ticket.
//
// In order:
// 1. With codex-realtime's list set by the run itself to one without voice-pilot (whatever its default is), and
//    the sign-in not linked yet: Talk on the Voice page, in a thread's header and from the command palette. Each
//    must reach the server, be refused, and show the server's sentence on the card. Then the recording is
//    rehearsed, with clips and no session: its sound must be in step with its picture, the tape must hear what
//    the page plays through Web Audio, and the made-up echo must reach the microphone. None of this can cost
//    anything.
// 2. A short session for the card's own buttons: Mute, Unmute, End. When it fails, the long one is not held.
// 3. The session that is recorded: Talk, the greeting, "What's going on?", a spoken "Um." over the answer to a second
//    question (the voice must pause and go on), "What did the first one say?" with "Stop." over its answer (the
//    voice must be cut), "Goodbye.". The page's video has no sound, so both sides are taped in the page and
//    joined to it with ffmpeg.
// 4. With --actions, the actions session, recorded as actions.mp4 (with --actions-only it is the only session
//    held: neither the short nor the recorded one comes before it). A thread is renamed on "Yes." after its
//    read-back and a message is sent to it on "Yes, send it."; a read-back answered "Um." twice and one answered
//    "No." change nothing; then the yes count: six read-backs, pin and unpin in turn, each answered with a plain
//    "Yes.", and with "Yes, pin it." when the voice asks again; "Goodbye.". Every read-back is compared with the
//    wording the product requirements give (actions.ts), an answer is said only once the read-back has sounded
//    to its end, and what bb then holds (the title, the message, the pin) is read through the throwaway bb's
//    command line, before the answer and after it.
// 5. With --echo, a short session in which the microphone hears a tenth of what the page plays: the greeting,
//    eight seconds, End. It is a measurement: the run says what the log made of it, and asserts only that the
//    session ended and nothing was left open.
// 6. The session logs, read through the throwaway bb's command line, and what they told: the voice time of each
//    session and in all, the words of every "Heard" entry, the holds that resumed and the replies cut; for the
//    actions session every read-back as it was proposed beside the one expected, what each answer was written
//    down as, and the yes count: of the plain "Yes." said, how many were taken at once, how many needed the
//    longer answer, and how many were lost.
//
// **It spends voice time on the ChatGPT sign-in of whoever runs it.** codex-realtime reads the Codex sign-in
// file. The throwaway bb has a home of its own, so that file is linked into it (never copied, never read here,
// never printed) right before the first session and not earlier, once every agent provider is off but the two
// tools/shots keeps (the scripted one, and Claude Code, whose `claude` there is a stub), and the link is removed
// when the run ends. Every session is ended in a `finally`, a session is ended by the script when it lasts
// longer than --max-session-seconds (the actions session: --max-actions-seconds, 300 unless it is given), and
// the sessions' times are added to voice-time.json in --out, a session the run was stopped in included.
//
// Whatever happens, the throwaway bb is stopped and its folder removed, and the run says whether the sign-in
// file is as it was (its size and the time it was last written; never what is in it).
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { type Browser, type Locator, type Page, chromium } from "playwright-core";

import { type Answer, type ReadBack, type ThreadNow, type YesTally, compared, messagesIn, readBack, sameWords, sentMessage, threadNow, visibleTexts, yesTally } from "./actions.ts";
import { sessionsAsked } from "./calls.ts";
import { type LivePage, type SoundStart, fakeMicrophone } from "./fake-microphone.ts";
import { type LogEntry, type LoggedSession, type Match, type Told, askedAgain, carriedOut, firstAfter, heard, inLatinLetters, notConfirmed, paused, proposed, said, sessionSince, toldBy, writtenDown, yes } from "./session-log.ts";
import { type SoundTally, type SoundWord, isSoundSocket, lastSounded, soundTally, soundWord, talkAnswer, withoutTickets } from "./wire-watch.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN = resolve(HERE, "..");
const REPO = resolve(PLUGIN, "..");
const SHOTS = join(REPO, "tools", "shots", "lib");

const { values } = parseArgs({
  options: {
    /** The throwaway bb's folder. Short: it holds sockets. */
    root: { type: "string", default: process.env.VP_LIVE_ROOT ?? join(tmpdir(), "vpl1") },
    "server-port": { type: "string", default: process.env.VP_LIVE_SERVER_PORT ?? "47246" },
    "daemon-port": { type: "string", default: process.env.VP_LIVE_DAEMON_PORT ?? "47247" },
    /** Where the recording, the log, the screenshots and the tally go. */
    out: { type: "string", default: process.env.VP_LIVE_OUT ?? join(tmpdir(), "vp-live") },
    /** Hold the sessions. Without it the run stops before the first one. */
    live: { type: "boolean", default: false },
    /** --live, as older notes say it. */
    call: { type: "boolean", default: false },
    /** Stop before any session is held: what a run does anyway, said out loud. */
    "no-live": { type: "boolean", default: false },
    /** With --live: stop after the short session, before the recorded one. */
    "short-only": { type: "boolean", default: false },
    /** With --live: one more short session at the end, in which the microphone hears a little of what the page plays. */
    echo: { type: "boolean", default: false },
    /** With --live: the actions session, after the recorded one. */
    actions: { type: "boolean", default: false },
    /** With --live: the actions session and neither the short nor the recorded one. */
    "actions-only": { type: "boolean", default: false },
    /** The longest a session may last before the script ends it. */
    "max-session-seconds": { type: "string", default: "180" },
    /** The same for the actions session, which is the longest. */
    "max-actions-seconds": { type: "string", default: "300" },
    /** How many read-backs the actions session's yes count answers with a plain "Yes.", after its other steps. */
    "yes-rounds": { type: "string", default: "6" },
  },
});
/** Which sessions this run holds. Asked here, before anything is started. */
const ASKED = sessionsAsked(values);
const OUT = resolve(values.out);
/** A flag that is a number of seconds above zero, in milliseconds. */
function secondsOf(flag: "max-session-seconds" | "max-actions-seconds"): number {
  const ms = Number(values[flag]) * 1000;
  if (!Number.isFinite(ms) || ms <= 0) throw new Error(`--${flag} must be a number of seconds above zero.`);
  return ms;
}
const MAX_SESSION_MS = secondsOf("max-session-seconds");
const MAX_ACTIONS_MS = secondsOf("max-actions-seconds");
const FFMPEG = process.env.VP_LIVE_FFMPEG ?? "ffmpeg";

// --- tools/shots, which is plain JavaScript: what this script uses of it, typed here -------------------------

interface DevBbConfig {
  root: string;
  data: string;
  home: string;
  url: string;
}
interface DevBb {
  cfg: DevBbConfig;
  start(options?: { log?: (line: string) => void }): Promise<string>;
  stop(options?: { log?: (line: string) => void }): Promise<void>;
  cli(args: string[]): string;
  cliJson(args: string[]): unknown;
}
interface Seeder {
  renameMachine(): string;
  scriptedProvider(turns: unknown[]): Promise<void>;
  project(name: string, files: Record<string, string>): { id: string; path: string };
  installPlugin(dir: string): void;
  thread(a: { projectId: string; title: string; prompt: string; until?: string; permissionMode?: string }): Promise<{ id: string }>;
  rpc(pluginId: string, method: string, input?: unknown): unknown;
}
interface ShotsLib {
  devbb: { DevBb: new (cfg: DevBbConfig) => DevBb; devBbConfig(env: Record<string, string | undefined>): DevBbConfig };
  seed: { Seeder: new (bb: DevBb, options: { log: (line: string) => void }) => Seeder; THREAD_EVENTS: { interaction: string }; KEPT_PROVIDERS: string[] };
  browser: { SEND_ROUTES: RegExp };
  privacy: { denyList(): string[]; assertPagePrivate(page: Page, terms: string[], what: string): Promise<void> };
}

async function shotsLib(): Promise<ShotsLib> {
  const load = (name: string): Promise<unknown> => import(pathToFileURL(join(SHOTS, name)).href);
  const [devbb, seed, browser, privacy] = await Promise.all([load("devbb.mjs"), load("seed.mjs"), load("browser.mjs"), load("privacy.mjs")]);
  return { devbb, seed, browser, privacy } as ShotsLib;
}

// --- What the scripted threads say ------------------------------------------------------------------------

const PULL_REQUESTS = [
  "I went through the open pull requests.",
  "",
  "```ui",
  'Table(["Pull request", "State"], [["[Fix the cart total](https://example.com/acme/web/pull/21)", "ready to merge"], ["[Update the changelog](https://example.com/acme/web/pull/22)", "needs your review"]])',
  "```",
  "",
  "Two are open: one is ready, and one needs you.",
].join("\n");

const TURNS = [
  { match: "pull requests", reply: PULL_REQUESTS },
  { match: "deploy", reply: "The site is built. I need to run the deploy script before I can go on.", permission: { title: "Run deploy.sh --prod", kind: "execute", command: "./deploy.sh --prod" } },
];

const SAID = { first: "What's going on?", again: "What's happening now?", second: "What did the first one say?", stop: "Stop.", bye: "Goodbye." };

/** The seeded project, the thread in it that the actions session acts on, and the title it gives that thread. */
const PROJECT = "Acme Web";
const SEEDED_TITLE = "Review the pull requests";
const NEW_TITLE = "Launch plan";
/** The message the actions session has sent, as the read-back is expected to hold it. */
const MESSAGE = "Add tests";

/** What the actions session says into the microphone. */
const ACTION_WORDS = {
  rename: `Rename the review thread to ${NEW_TITLE}.`,
  tell: `Tell the ${NEW_TITLE} thread to add tests.`,
  pin: `Pin the ${NEW_TITLE} thread.`,
  unpin: `Unpin the ${NEW_TITLE} thread.`,
  markRead: `Mark the ${NEW_TITLE} thread as read.`,
  yes: "Yes.",
  yesRename: "Yes, rename it.",
  yesSend: "Yes, send it.",
  yesPin: "Yes, pin it.",
  yesUnpin: "Yes, unpin it.",
  um: "Um.",
  no: "No.",
  noLonger: "No, cancel that.",
  bye: "Goodbye.",
} as const;
type ActionWord = keyof typeof ACTION_WORDS;
type ActionClips = Record<ActionWord, string>;
/** How many read-backs the yes count answers with a plain "Yes.": fewer save voice time, none leaves the count to the rename's yes. */
const YES_ROUNDS = Number(values["yes-rounds"]);
if (!Number.isInteger(YES_ROUNDS) || YES_ROUNDS < 0) throw new Error("--yes-rounds must be a whole number, zero or more.");

// --- Small things -----------------------------------------------------------------------------------------

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));
const say = (line: string): void => console.log(line);

async function until<T>(what: string, ms: number, check: () => T | null | undefined | false | Promise<T | null | undefined | false>): Promise<T> {
  const started = Date.now();
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() - started > ms) throw new Error(`Timed out after ${ms / 1000} s waiting for ${what}.`);
    await sleep(250);
  }
}

/** What a plugin's RPC answered, whichever way bb's command line wraps it. */
function answerOf(raw: unknown): unknown {
  return typeof raw === "object" && raw !== null && "result" in raw ? (raw as { result: unknown }).result : raw;
}

/** The size of a file and when it was last written: enough to tell that nothing wrote to it. Its content is never read. */
function stampOf(path: string): { size: number; mtimeMs: number } | null {
  if (!existsSync(path)) return null;
  const { size, mtimeMs } = statSync(path);
  return { size, mtimeMs };
}

/** Where the Codex sign-in of whoever runs this is kept: the place codex-realtime itself reads on their own bb. */
function signInFile(): string {
  const codexHome = process.env.CODEX_HOME?.trim();
  return join(codexHome ? codexHome : join(homedir(), ".codex"), "auth.json");
}

/** A text with anything shaped like a credential or a sound socket's ticket taken out, for what is kept of another program's log. */
function withoutCredentials(text: string): string {
  return withoutTickets(text).replace(/\b(Bearer)\s+[A-Za-z0-9._~+/=-]+/giu, "$1 [redacted]").replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/gu, "[jwt]");
}

// --- Clips ------------------------------------------------------------------------------------------------

const CLIP_RATE = 24_000;

/** A sentence spoken by macOS, as a WAV in base64. */
function spoken(text: string, dir: string): string {
  const path = join(dir, "clip.wav");
  execFileSync("say", ["-o", path, `--data-format=LEI16@${CLIP_RATE}`, text]);
  return readFileSync(path).toString("base64");
}

/** How far into the cough its first burst begins. */
const COUGH_ONSET_MS = 20;

/**
 * A cough: two short bursts of dull noise, each loud at once and gone in a tenth of a second. It is no word, and
 * what the voice service makes of it is what the run is there to see. The same samples every time.
 */
function cough(): string {
  const bursts = [
    { at: COUGH_ONSET_MS / 1000, level: 0.7, decay: 0.045 },
    { at: 0.27, level: 0.5, decay: 0.035 },
  ];
  const length = Math.round(CLIP_RATE * 0.5);
  const pcm = Buffer.alloc(length * 2);
  let seed = 0x2f6e2b1;
  const random = (): number => {
    seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0;
    return seed / 0x8000_0000 - 1;
  };
  let dull = 0;
  for (let i = 0; i < length; i += 1) {
    const t = i / CLIP_RATE;
    // One-pole low-pass: a cough is mostly below a few kilohertz.
    dull += 0.25 * (random() - dull);
    let envelope = 0;
    for (const burst of bursts) if (t >= burst.at) envelope += burst.level * Math.exp(-(t - burst.at) / burst.decay);
    pcm.writeInt16LE(Math.round(Math.max(-1, Math.min(1, dull * 2 * envelope)) * 32_767), i * 2);
  }
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVEfmt ", 8, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(CLIP_RATE, 24);
  header.writeUInt32LE(CLIP_RATE * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]).toString("base64");
}

interface Clips {
  first: string;
  again: string;
  second: string;
  stop: string;
  bye: string;
  cough: string;
  /** A filler: the service hears it as speech and writes it down as no word at all. */
  um: string;
}

// --- The page ---------------------------------------------------------------------------------------------

const inPage = <T>(page: Page, read: (live: LivePage) => T | Promise<T>): Promise<T> =>
  page.evaluate(`(${read.toString()})(window.__live)`) as Promise<T>;

const starts = (page: Page): Promise<SoundStart[]> => inPage(page, (live) => live.starts);

/** Plays a clip into the microphone and waits until it has been played. */
async function play(page: Page, base64Wav: string, label: string): Promise<void> {
  const seconds = await page.evaluate((clip) => (window as unknown as { __live: LivePage }).__live.speak(clip), base64Wav);
  await sleep(seconds * 1000 + 300);
  say(`  into the microphone: ${label}`);
}

/** The loudest the page's own playing gets over the next `ms`, between 0 and 1: what the tape hears of it. */
function loudest(page: Page, ms: number): Promise<number> {
  return page.evaluate(async (span) => {
    const live = (window as unknown as { __live: LivePage }).__live;
    let peak = 0;
    for (const end = Date.now() + span; Date.now() < end; ) {
      peak = Math.max(peak, live.level());
      await new Promise((next) => setTimeout(next, 20));
    }
    return peak;
  }, ms);
}

const voicePage = (url: string): string => new URL("/plugins/voice-pilot/voice", url).href;
/** The Voice page's own part for the session: its state line and its controls. */
const sessionPart = (page: Page): Locator => page.getByRole("region", { name: "Voice session" });
const stateLine = (page: Page): Locator => sessionPart(page).getByTestId("state");
/** The card in bb's own stack of toasts, by what it says. */
const card = (page: Page, title: string | RegExp): Locator => page.locator("[data-sonner-toast]").filter({ hasText: title });
const LIVE_CARD = /Voice Pilot · (Listening|Speaking|Hearing you)/u;
const SPEAKING = "Voice Pilot · Speaking";
const isSpeaking = async (page: Page): Promise<boolean> => (await stateLine(page).innerText().catch(() => "")).includes(SPEAKING);

/**
 * Waits until the page has not said Speaking for `still` milliseconds, two seconds unless told. Only for a reply
 * that has begun to sound, and not while it is held: the page says Listening before a reply as well, and during
 * a pause.
 */
async function quiet(page: Page, ms = 60_000, still = 2_000): Promise<void> {
  let since: number | null = null;
  await until("the voice to finish", ms, async () => {
    since = (await isSpeaking(page)) ? null : (since ?? Date.now());
    return since !== null && Date.now() - since > still;
  });
}

/** The Talks that reached the server from a page, and what each was answered: counted from the page's own requests. */
function watchTalks(page: Page): { asked(): number; answers: string[] } {
  let asked = 0;
  const answers: string[] = [];
  const isStart = (url: string, body: string | null): boolean => url.includes("session.start") || (body !== null && body.includes("session.start"));
  page.on("request", (request) => {
    if (request.method() === "POST" && isStart(request.url(), request.postData())) asked += 1;
  });
  page.on("response", (response) => {
    const request = response.request();
    if (request.method() !== "POST" || !isStart(request.url(), request.postData())) return;
    void response.text().then(
      (text) => answers.push(talkAnswer(response.status(), text)),
      () => answers.push(`${response.status()}`),
    );
  });
  return { asked: () => asked, answers };
}

/**
 * The words of a page's sound socket as they pass, with the time each did: the server's (ready, end, hold, resume,
 * cut) and the window's reports of what it played, of which a reply's first "playing" is kept and not the ten a
 * second after it. The socket's address is looked at and never kept: it holds the ticket.
 */
function watchSound(page: Page): SoundWord[] {
  const words: SoundWord[] = [];
  const keep =
    (from: SoundWord["from"]) =>
    ({ payload }: { payload: string | Buffer }): void => {
      const word = typeof payload === "string" ? soundWord(from, payload, Date.now()) : null;
      if (word === null) return;
      if (word.word === "playing" && words.some((kept) => kept.word === "playing" && kept.reply === word.reply)) return;
      words.push(word);
    };
  page.on("websocket", (socket) => {
    if (!isSoundSocket(socket.url())) return;
    socket.on("framereceived", keep("server"));
    socket.on("framesent", keep("window"));
  });
  return words;
}

// --- The session's log ------------------------------------------------------------------------------------

const loggedSessions = (seed: Seeder): LoggedSession[] => answerOf(seed.rpc("voice-pilot", "log.sessions", {})) as LoggedSession[];
const loggedEntries = (seed: Seeder, sessionId: string): LogEntry[] => answerOf(seed.rpc("voice-pilot", "log.entries", { sessionId })) as LogEntry[];

/** The log of the session one Talk became, read through the throwaway bb's command line while the session lasts. */
interface Reading {
  /** The session's id, once the log has it. */
  id(): string | null;
  entries(): Promise<LogEntry[]>;
  /** The number of the newest entry: what comes after it is new. */
  mark(): Promise<number>;
  /** Waits for the first entry after `afterSeq` that matches. Throws when none came within `ms`. */
  wait(what: string, ms: number, match: Match, afterSeq?: number): Promise<LogEntry>;
}

/** `known` are the sessions the log held before the tap on Talk: the session read is the one that is new since. */
function reading(seed: Seeder, known: string[]): Reading {
  let id: string | null = null;
  const entries = async (): Promise<LogEntry[]> => {
    id ??= (await until("the session's log to begin", 30_000, () => sessionSince(loggedSessions(seed), known))).id;
    return loggedEntries(seed, id);
  };
  return {
    id: () => id,
    entries,
    mark: async () => (await entries()).at(-1)?.seq ?? 0,
    wait: (what, ms, match, afterSeq = 0) => until(what, ms, async () => firstAfter(await entries(), afterSeq, match)),
  };
}

/** What the server still holds of a session, in words; null when nothing: no session that is not over, and no log without an end. */
function leftOpen(seed: Seeder): string | null {
  const view = answerOf(seed.rpc("voice-pilot", "session.view", {})) as { phase?: { kind?: string } } | null;
  if (view !== null && view.phase?.kind !== "ended") return `the server holds a session that is ${view.phase?.kind ?? "of no kind this script knows"}`;
  const open = loggedSessions(seed).filter((each) => each.endedAt === null);
  return open.length === 0 ? null : `${open.length} logged session(s) without an end`;
}

/** `leftOpen`, asked for up to five seconds: the server ends a session a moment after its window let go of it. */
async function stillOpen(seed: Seeder): Promise<string | null> {
  const giveUpAt = Date.now() + 5_000;
  for (;;) {
    let open: string | null;
    try {
      open = leftOpen(seed);
    } catch (error) {
      open = `not known: ${String(error).split("\n")[0]}`;
    }
    if (open === null || Date.now() > giveUpAt) return open;
    await sleep(500);
  }
}

// --- Sessions --------------------------------------------------------------------------------------------

interface SessionTime {
  what: string;
  startedAt: string;
  endedAt: string;
  seconds: number;
}

/** A session this run held, and what was learnt of it once it was over. */
interface Held {
  what: string;
  /** Its id in the log; null when the log never had it. */
  id: string | null;
  /** Its voice time: from the tap on Talk until the page held it no longer. */
  seconds: number | null;
  /** What its log told; null when the log could not be read. */
  told: Told | null;
  /** Its sound socket's words, counted. */
  sound: SoundTally;
}

/** The session under way, from the tap on Talk until it has been counted. */
let underWay: { what: string; startedAt: number } | null = null;

/**
 * Adds the session under way, if there is one, to `times` as over now, and resolves with its time. A session is
 * counted once, by whichever comes first: its own end, or the end of a run that was stopped while it lasted.
 */
function countSession(times: SessionTime[]): SessionTime | null {
  if (underWay === null) return null;
  const { what, startedAt } = underWay;
  underWay = null;
  const endedAt = Date.now();
  const time = { what, startedAt: new Date(startedAt).toISOString(), endedAt: new Date(endedAt).toISOString(), seconds: Math.round((endedAt - startedAt) / 100) / 10 };
  times.push(time);
  return time;
}

/**
 * What a session's conversation is given: when Talk was tapped, the session's log, its sound socket's words as
 * they pass, and a signal that the session is over. A conversation that was given up goes on running until
 * its next step fails, so one that would do more than fail then looks at the signal.
 */
type Conversation = (startedAt: number, log: Reading, sound: SoundWord[], over: AbortSignal) => Promise<void>;

/**
 * One session, from the tap on Talk until the page no longer holds it. `conversation` is given up when the
 * session lasts longer than `limitMs`, and at once when the page shows an ending other than `ending`, or a Talk that failed:
 * a session that is over must not be waited on. Whatever happens, the session is ended before this returns, and
 * what was learnt of it is kept in `held`.
 */
async function session(stage: Stage, page: Page, what: string, ending: string, conversation: Conversation, limitMs = MAX_SESSION_MS): Promise<Held> {
  const known = loggedSessions(stage.seed).map((each) => each.id);
  const log = reading(stage.seed, known);
  const sound = watchSound(page);
  const over = new AbortController();
  const startedAt = Date.now();
  let tooLong: ReturnType<typeof setTimeout> | undefined;
  let watching = true;
  /** Rejects once the page's state line says something a session under way never says. */
  const overByItself = async (): Promise<void> => {
    while (watching) {
      await sleep(250);
      const state = await stateLine(page).innerText().catch(() => "");
      if (watching && state !== "" && !state.startsWith("Voice Pilot · ") && state.trim() !== `Voice ended: ${ending}.`) throw new Error(`The session "${what}" was over by itself: the page says "${state.trim()}".`);
    }
  };
  try {
    underWay = { what, startedAt };
    await sessionPart(page).getByRole("button", { name: "Talk", exact: true }).click();
    const talked = conversation(startedAt, log, sound, over.signal);
    // Given up below when something else ends the wait: what it throws afterwards is nobody's to catch.
    talked.catch(() => undefined);
    await Promise.race([
      talked,
      overByItself(),
      new Promise<never>((_resolve, reject) => {
        tooLong = setTimeout(() => reject(new Error(`The session "${what}" lasted longer than ${limitMs / 1000} s and was ended.`)), limitMs);
      }),
    ]);
  } finally {
    watching = false;
    clearTimeout(tooLong);
    over.abort();
    // Never leave a session running: End, if the page still offers it, and then wait until it holds nothing.
    const end = sessionPart(page).getByRole("button", { name: "End", exact: true });
    if (await end.isVisible().catch(() => false)) await end.click({ timeout: 3_000 }).catch(() => undefined);
    await until("the page to hold no session", 15_000, async () => !(await end.isVisible().catch(() => false))).catch((error: unknown) => say(`  ${String(error)}`));
    const time = countSession(times);
    const open = await stillOpen(stage.seed);
    check({ what: `${what}: nothing is left open once it is over`, ok: open === null, seen: open ?? "the server holds no session, and every logged session has its end" });
    // Whether the conversation went well or not: what the log and the sound socket say of the session, now that it is over.
    const told = await log.entries().then(toldBy, (error: unknown) => {
      say(`  the log of "${what}" was not read: ${String(error).split("\n")[0]}`);
      return null;
    });
    held.push({ what, id: log.id(), seconds: time?.seconds ?? null, told, sound: soundTally(sound) });
  }
  return held[held.length - 1];
}

/** Adds this run's sessions to the tally in --out, which counts every run's (an earlier run's file calls them calls). */
function tally(times: SessionTime[]): { sessions: SessionTime[]; totalSeconds: number } {
  const path = join(OUT, "voice-time.json");
  const kept = existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as { sessions?: SessionTime[]; calls?: SessionTime[] }) : {};
  const sessions = [...(kept.sessions ?? kept.calls ?? []), ...times];
  const all = { sessions, totalSeconds: Math.round(sessions.reduce((sum, each) => sum + each.seconds, 0) * 10) / 10 };
  writeFileSync(path, `${JSON.stringify(all, null, 2)}\n`);
  return all;
}

// --- The recording ----------------------------------------------------------------------------------------

function ffmpeg(args: string[]): string {
  return execFileSync(FFMPEG, ["-hide_banner", "-y", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

/**
 * Joins the page's video and the tape of the page's sound into one MP4 (H.264, AAC), from `from` to `to`
 * (epoch milliseconds). Both begin at the same moment: `from`, or when the later of the two began, since
 * neither has anything from before its own start. Throws unless the file has both and its sound is not silence.
 */
function mux(a: { video: string; videoStartedAt: number; audio: string; audioStartedAt: number; from: number; to: number; into: string }): string {
  const start = Math.max(a.from, a.videoStartedAt, a.audioStartedAt);
  const seconds = (ms: number): string => (ms / 1000).toFixed(3);
  ffmpeg([
    "-loglevel", "error",
    "-ss", seconds(start - a.videoStartedAt), "-i", a.video,
    "-ss", seconds(start - a.audioStartedAt), "-i", a.audio,
    "-t", seconds(a.to - start),
    "-map", "0:v:0", "-map", "1:a:0",
    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2",
    "-c:a", "aac", "-b:a", "128k",
    "-movflags", "+faststart",
    a.into,
  ]);
  // ffmpeg says what it read, and how loud it was, on stderr.
  const told = spawnText(FFMPEG, ["-hide_banner", "-i", a.into, "-map", "0:a:0", "-af", "volumedetect", "-f", "null", "-"]);
  const hasVideo = /Stream #0:\d+.*Video: h264/u.test(told);
  const hasAudio = /Stream #0:\d+.*Audio: aac/u.test(told);
  const loudest = Number(/max_volume: (-?[\d.]+) dB/u.exec(told)?.[1] ?? Number.NaN);
  const mean = Number(/mean_volume: (-?[\d.]+) dB/u.exec(told)?.[1] ?? Number.NaN);
  if (!hasVideo || !hasAudio) throw new Error(`The recording lacks a stream: video ${hasVideo}, sound ${hasAudio}.`);
  if (!(loudest > -30)) throw new Error(`The recording's sound is silent: its loudest moment is ${loudest} dB.`);
  return `H.264 video and AAC sound; loudest ${loudest} dB, mean ${mean} dB`;
}

/** What ffmpeg decodes a file to, as bytes. */
function decoded(file: string, args: string[]): Buffer {
  return execFileSync(FFMPEG, ["-hide_banner", "-loglevel", "error", "-i", file, ...args, "-"], { stdio: ["ignore", "pipe", "pipe"], maxBuffer: 512 * 1024 * 1024 });
}

/**
 * When a video's picture first goes black, in seconds from its start; null when it never does, or begins black
 * (then nothing can be told from it).
 */
function pictureGoesBlackAt(file: string): number | null {
  const size = { width: 16, height: 10, perSecond: 25 };
  const gray = decoded(file, ["-map", "0:v:0", "-vf", `fps=${size.perSecond},scale=${size.width}:${size.height},format=gray`, "-f", "rawvideo"]);
  const pixels = size.width * size.height;
  // Of 255, over the whole picture: bb's pages are light, and a clap covers all of one.
  const black = (frame: number): boolean => gray.subarray(frame * pixels, (frame + 1) * pixels).reduce((sum, pixel) => sum + pixel, 0) / pixels < 40;
  if (gray.length < pixels || black(0)) return null;
  for (let frame = 1; (frame + 1) * pixels <= gray.length; frame += 1) if (black(frame)) return frame / size.perSecond;
  return null;
}

/** When a recording's sound first rises above a tenth of full scale, in seconds from its start; null when it never does. */
function soundBeginsAt(file: string): number | null {
  const rate = 8_000;
  const pcm = decoded(file, ["-map", "0:a:0", "-ac", "1", "-ar", String(rate), "-f", "s16le"]);
  for (let sample = 0; (sample + 1) * 2 <= pcm.length; sample += 1) {
    if (Math.abs(pcm.readInt16LE(sample * 2)) > 3_277) return sample / rate;
  }
  return null;
}

/** How far a recording's sound may be from its picture. */
const IN_STEP_MS = 150;

/** A clap: when the page went black, when a clip was started just after (if one was), and when the black was gone. Epoch milliseconds, by the page's clock. */
interface Clap {
  shownAt: number;
  soundAt: number | null;
  goneAt: number;
}

/**
 * Whether a recording's sound is in step with its picture, told from a clap in it: the sound must begin as long
 * after the picture goes black as the clip was started after the page went black.
 */
function inStep(file: string, name: string, clap: { shownAt: number; soundAt: number; clipOnsetMs: number }): Check {
  const what = `${name}: the sound is in step with the picture, within ${IN_STEP_MS} ms`;
  const black = pictureGoesBlackAt(file);
  const sound = soundBeginsAt(file);
  if (black === null || sound === null) return { what, ok: false, seen: `the picture ${black === null ? "does not go black after its start" : `goes black at ${black.toFixed(2)} s`}, the sound ${sound === null ? "never begins" : `begins at ${sound.toFixed(2)} s`}` };
  const between = clap.soundAt - clap.shownAt + clap.clipOnsetMs;
  const off = Math.round((sound - black) * 1000 - between);
  return {
    what,
    ok: Math.abs(off) <= IN_STEP_MS,
    seen: `the picture goes black at ${black.toFixed(2)} s and the sound begins at ${sound.toFixed(2)} s; the page had ${between} ms between them, so the sound is ${Math.abs(off)} ms ${off < 0 ? "early" : "late"}`,
  };
}

/** A command's stdout and stderr together. */
function spawnText(file: string, args: string[]): string {
  try {
    return execFileSync("/bin/sh", ["-c", '"$0" "$@" 2>&1', file, ...args], { encoding: "utf8" });
  } catch (error) {
    return String((error as { stdout?: unknown }).stdout ?? "");
  }
}

// --- The run ----------------------------------------------------------------------------------------------

interface Check {
  what: string;
  ok: boolean;
  seen: string;
}

const report: Record<string, unknown> = { startedAt: new Date().toISOString() };
const checks: Check[] = [];
report.checks = checks;
const check = (...made: Check[]): void => {
  for (const each of made) {
    checks.push(each);
    say(`  ${each.ok ? "ok  " : "FAIL"} ${each.what}: ${each.seen}`);
  }
};
const times: SessionTime[] = [];
/** Every session this run held, in order. */
const held: Held[] = [];
report.sessions = held;
const VIEWPORT = { width: 1280, height: 800 };
const oneLine = (text: string): string => text.replace(/\s+/gu, " ").trim();
const talkButton = (page: Page): Locator => sessionPart(page).getByRole("button", { name: "Talk", exact: true });

/** What the steps below share: the browser, the throwaway bb's address, folder and command line, and tools/shots' guards for a page. */
interface Stage {
  browser: Browser;
  bb: DevBb;
  seed: Seeder;
  url: string;
  root: string;
  lib: ShotsLib;
}

/** A page of the throwaway bb with the fake microphone, on the Voice page. */
async function openPage(stage: Stage, options: Parameters<Browser["newContext"]>[0] = {}): Promise<Page> {
  const context = await stage.browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 2, ...options });
  // As tools/shots does: nothing in the browser may send a message or start a thread.
  await context.route(stage.lib.browser.SEND_ROUTES, (route) => (route.request().method() === "GET" ? route.continue() : route.abort("blockedbyclient")));
  await context.addInitScript(fakeMicrophone);
  const page = await context.newPage();
  page.on("console", (message) => {
    if (message.text().includes("[voice-pilot]")) say(`  page console: ${withoutTickets(message.text())}`);
  });
  await page.goto(voicePage(stage.url), { waitUntil: "networkidle" });
  await talkButton(page).waitFor({ timeout: 30_000 });
  return page;
}

/**
 * Talk from one of its three places while the sign-in is refused: it must reach the server, start the sound
 * inside the tap, and show the server's sentence. No session is held.
 */
async function refusedTalk(page: Page, where: string, tap: () => Promise<void>): Promise<void> {
  const talks = watchTalks(page);
  const before = (await starts(page)).length;
  await tap();
  const reached = await until(`${where}: the Talk to be answered`, 20_000, () => talks.answers.length > 0).then(
    () => true,
    () => false,
  );
  check({ what: `${where}: Talk reaches the server`, ok: reached, seen: `${talks.asked()} asked; answered: ${talks.answers.join(" | ") || "nothing"}` });
  // SE-1: the sound context is made, or told to run, while the page still has the tap to show for it.
  const sound = (await starts(page)).slice(before);
  check({
    what: `${where}: the sound is started inside the tap`,
    ok: sound.length > 0 && sound[0].inTap && sound.every((entry) => entry.refused === null),
    seen: JSON.stringify(sound.map(({ how, rate, inTap, refused }) => ({ how, rate, inTap, refused }))),
  });
  const refused = card(page, /does not let Voice Pilot use the ChatGPT sign-in/u).first();
  const shown = await refused.waitFor({ timeout: 10_000 }).then(
    () => true,
    () => false,
  );
  const text = shown ? oneLine(await refused.innerText()) : "no card with the server's sentence";
  check({ what: `${where}: the card shows the server's sentence, with Talk`, ok: shown && (await refused.getByRole("button", { name: "Talk", exact: true }).isVisible()), seen: text });
}

/**
 * 1. This run has set codex-realtime's list without voice-pilot, and has not linked the sign-in yet, so no Talk
 * becomes a session.
 */
async function refusedTalks(stage: Stage, threadId: string): Promise<void> {
  if (signInLinked) throw new Error("The sign-in is linked already: Talk is tapped to be refused only before that, when nothing could make it a session.");
  say("Talk while the sign-in is refused (no session is held):");
  const page = await openPage(stage);
  try {
    check({ what: "the Voice page loads with Talk", ok: true, seen: oneLine(await stateLine(page).innerText()) });
    await refusedTalk(page, "Voice page", () => talkButton(page).click());
    await shoot(stage, page, "refused.png");

    const thread = new URL(`/threads/${threadId}`, stage.url).href;
    await page.goto(thread, { waitUntil: "networkidle" });
    const header = page.getByRole("button", { name: "Talk", exact: true }).first();
    const drawn = await header.waitFor({ timeout: 15_000 }).then(
      () => true,
      () => false,
    );
    check({ what: "a thread's header has Talk", ok: drawn, seen: drawn ? "a Talk button" : "no button named Talk" });
    if (drawn) await refusedTalk(page, "thread header", () => header.click());
    await shoot(stage, page, "header.png");

    // A fresh load, so that the card is this Talk's own.
    await page.goto(thread, { waitUntil: "networkidle" });
    await page.keyboard.press("Meta+Shift+p");
    await page.keyboard.type("Voice Pilot", { delay: 30 });
    const listed = await page
      .getByText("Voice Pilot: talk or end")
      .first()
      .waitFor({ timeout: 10_000 })
      .then(
        () => true,
        () => false,
      );
    check({ what: "the command palette lists the command", ok: listed, seen: listed ? "Voice Pilot: talk or end" : "not listed" });
    if (listed) await refusedTalk(page, "command palette", () => page.keyboard.press("Enter"));
    await shoot(stage, page, "palette.png");
  } finally {
    await page.context().close();
  }
}

/**
 * 2. The card's own buttons, in a short session. It comes first: when the voice service refuses the session, or
 * the card never goes live, this throws and the recorded session is not held.
 */
async function shortSession(stage: Stage): Promise<void> {
  say("The card's buttons, in a short session:");
  const page = await openPage(stage);
  const seen: Record<string, unknown> = {};
  report.shortSession = seen;
  const any = card(page, /Voice Pilot · /u).first();
  const button = (name: string): Locator => any.getByRole("button", { name, exact: true });
  try {
    await session(stage, page, "the card's buttons", "ended by you", async (t0, _log, sound) => {
      const live = card(page, LIVE_CARD).first();
      await live.waitFor({ timeout: 30_000 });
      seen.liveAfterMs = Date.now() - t0;
      // The greeting comes by itself; the window's first report of playing it is waited for, so that the session
      // says something of it, and then the page must be heard playing it where the tape listens.
      await until("the greeting's sound", 20_000, () => sound.some((word) => word.from === "window" && word.word === "playing"));
      seen.greetingSoundAfterMs = Date.now() - t0;
      const level = await loudest(page, 1_000);
      check({ what: "the tape hears the greeting where the page plays it", ok: level > 0.01, seen: `loudest ${level.toFixed(3)} of full scale over a second` });
      check({ what: "the live card is a toast with Mute and End", ok: (await button("Mute").isVisible()) && (await button("End").isVisible()), seen: oneLine(await any.innerText()) });
      await button("Mute").click();
      const muted = card(page, "Voice Pilot · Muted").first();
      await muted.waitFor({ timeout: 10_000 });
      check({ what: "Mute on the card: it says Muted and offers Unmute", ok: await button("Unmute").isVisible(), seen: oneLine(await muted.innerText()) });
      await button("Unmute").click();
      await live.waitFor({ timeout: 10_000 });
      await button("End").click();
      const ended = card(page, "Voice ended: ended by you.").first();
      const inPlace = await ended.waitFor({ timeout: 10_000 }).then(
        () => true,
        () => false,
      );
      check({
        what: "End on the card: the ended card appears in its place, with Talk",
        ok: inPlace && (await ended.getByRole("button", { name: "Talk", exact: true }).isVisible()),
        seen: inPlace ? oneLine(await ended.innerText()) : "no ended card",
      });
    });
  } finally {
    seen.state = await stateLine(page).innerText().catch(() => null);
    seen.hookFaults = await inPage(page, (live) => live.faults).catch(() => null);
    // However the session went: what the page and the card said at its end, once the page has read the log again.
    await sleep(1_500);
    await shoot(stage, page, "short-session.png").catch((error: unknown) => say(`  short-session.png was not taken: ${String(error)}`));
    await page.context().close();
  }
}

/**
 * A take: a page whose video is recorded while both sides of its sound are taped. When `act` is through, the
 * two are joined into `name` in --out, unless the page showed something private while it was recorded. Resolves
 * with the file, or with null when none was kept.
 *
 * The tape says when it began; the page's video does not, and it begins some tenths of a second after the page
 * was asked for. So every take opens with a clap without sound, and where that black shows in the video tells
 * when the video began. The file begins once the black is gone.
 */
async function take(stage: Stage, name: string, act: (page: Page) => Promise<void>): Promise<string | null> {
  const deny = stage.lib.privacy.denyList();
  const page = await openPage(stage, { deviceScaleFactor: 1, recordVideo: { dir: join(stage.root, "video"), size: VIEWPORT } });
  const audioStartedAt = await page.evaluate(() => (window as unknown as { __live: LivePage }).__live.tape.start());
  const opening = await clap(page, null);
  // A few frames after the black was taken away: the file does not open on it.
  const from = opening.goneAt + 300;
  const leaks: unknown[] = [];
  const gate = setInterval(() => void stage.lib.privacy.assertPagePrivate(page, deny, name).catch((error: unknown) => leaks.push(error)), 1_000);
  let kept: string | null = null;
  try {
    // The file opens on the page at rest, a second and a half before anything is done to it.
    await sleep(from + 1_500 - Date.now());
    await act(page);
  } finally {
    const to = Date.now();
    clearInterval(gate);
    const tape = await page.evaluate(() => (window as unknown as { __live: LivePage }).__live.tape.stop()).catch(() => null);
    const video = page.video();
    await page.context().close();
    if (leaks.length > 0) {
      check({ what: `${name}: nothing private on the recorded page (it is not kept otherwise)`, ok: false, seen: String(leaks[0]) });
    } else if (tape === null || video === null) {
      check({ what: `${name}: the page's video and the tape of its sound`, ok: false, seen: `video ${video !== null}, tape ${tape !== null}` });
    } else {
      const webm = join(stage.root, `${name}.page.webm`);
      const sound = join(stage.root, `${name}.sound.webm`);
      await video.saveAs(webm);
      writeFileSync(sound, Buffer.from(tape.base64, "base64"));
      const joined = await Promise.resolve()
        .then(() => {
          const blackAt = pictureGoesBlackAt(webm);
          if (blackAt === null) throw new Error("The page's video does not show the clap it opens with, so nothing says when the video began.");
          return mux({ video: webm, videoStartedAt: opening.shownAt - blackAt * 1000, audio: sound, audioStartedAt, from, to, into: join(OUT, name) });
        })
        .then(
          (told) => ({ ok: true, seen: told }),
          (error: unknown) => ({ ok: false, seen: String(error) }),
        );
      check({ what: `${name}: picture and sound in one file`, ...joined });
      if (joined.ok) kept = join(OUT, name);
    }
  }
  return kept;
}

/** A screenshot into --out, of the page or of one part of it, unless it would show something private. */
async function shoot(stage: Stage, page: Page, name: string, part?: Locator): Promise<void> {
  await stage.lib.privacy.assertPagePrivate(page, stage.lib.privacy.denyList(), name);
  await (part ?? page).screenshot({ path: join(OUT, name) });
}

/**
 * A clap, as on a film set: the page goes black for half a second, and `clip`, when there is one, is played into
 * the microphone as soon as the black has been drawn. Resolves once the black is gone.
 */
function clap(page: Page, clip: string | null): Promise<Clap> {
  return page.evaluate(async (base64Wav) => {
    const black = document.createElement("div");
    black.style.cssText = "position:fixed;inset:0;z-index:2147483647;background:#000";
    document.body.append(black);
    // Two frames on, the black one has been drawn.
    await new Promise((drawn) => requestAnimationFrame(() => requestAnimationFrame(drawn)));
    const shownAt = Date.now();
    let soundAt: number | null = null;
    if (base64Wav !== null) {
      await (window as unknown as { __live: LivePage }).__live.speak(base64Wav);
      soundAt = Date.now();
    }
    await new Promise((over) => setTimeout(over, 500));
    black.remove();
    await new Promise((drawn) => requestAnimationFrame(() => requestAnimationFrame(drawn)));
    return { shownAt, soundAt, goneAt: Date.now() };
  }, clip);
}

/** How loud the rehearsal's beep is played, and how loud its made-up echo is asked to be, of full scale. */
const BEEP_LEVEL = 0.5;
const ECHO_REHEARSED = 0.2;
/** How loud the microphone hears the page in the echo try: a loudspeaker a little way from it. */
const ECHO_TRIED = 0.1;

/**
 * A beep the page plays itself, through Web Audio of its own as the plugin plays a reply, and what the fake
 * microphone's two paths carried of it: `played` is what reached the tape, `heard` what reached the microphone
 * with the echo set to `echo`. Both are peaks of full scale. The echo is off again afterwards.
 */
function beep(page: Page, echo: number): Promise<{ played: number; heard: number }> {
  return page.evaluate(
    async ({ echo, level }) => {
      const live = (window as unknown as { __live: LivePage }).__live;
      const context = new AudioContext();
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      try {
        const meter = context.createAnalyser();
        meter.fftSize = 2048;
        context.createMediaStreamSource(stream).connect(meter);
        const tone = context.createOscillator();
        const volume = context.createGain();
        volume.gain.value = level;
        tone.connect(volume).connect(context.destination);
        live.echo(echo);
        tone.start();
        const metered = new Float32Array(meter.fftSize);
        let played = 0;
        let heard = 0;
        for (const end = Date.now() + 600; Date.now() < end; ) {
          await new Promise((next) => setTimeout(next, 20));
          played = Math.max(played, live.level());
          meter.getFloatTimeDomainData(metered);
          heard = metered.reduce((peak, sample) => Math.max(peak, Math.abs(sample)), heard);
        }
        tone.stop();
        return { played, heard };
      } finally {
        live.echo(0);
        for (const track of stream.getTracks()) track.stop();
        await context.close();
      }
    },
    { echo, level: BEEP_LEVEL },
  );
}

/**
 * The recording itself, rehearsed where it costs nothing: a take of the Voice page with a clap and a clip played
 * into the microphone, and no session. A run that cannot record, whose sound is out of step with its picture,
 * whose tape is deaf to what a page plays through Web Audio, or whose made-up echo does not reach the
 * microphone, is found out here, before any voice time is spent.
 */
async function rehearsal(stage: Stage, clips: Clips): Promise<void> {
  say("The recording, rehearsed without a session:");
  const seen: { clap?: Clap; dry?: { played: number; heard: number }; echoed?: { played: number; heard: number }; faults?: string[] } = {};
  report.rehearsal = seen;
  const file = await take(stage, "rehearsal.mp4", async (page) => {
    // With the take's own second and a half, the clap comes late enough for a sound that runs ahead of its
    // picture to be heard as such, not cut off.
    await sleep(1_000);
    seen.clap = await clap(page, clips.cough);
    say("  a clap: the page goes black, and a cough into the microphone");
    await sleep(1_000);
    await play(page, clips.first, SAID.first);
    await sleep(1_000);
    seen.dry = await beep(page, 0);
    await sleep(300);
    seen.echoed = await beep(page, ECHO_REHEARSED);
    say("  two beeps played by the page itself: one without an echo, one with");
    seen.faults = await inPage(page, (live) => live.faults);
    await sleep(700);
  });
  const { shownAt, soundAt } = seen.clap ?? { shownAt: null, soundAt: null };
  if (file !== null && shownAt !== null && soundAt !== null) check(inStep(file, "rehearsal.mp4", { shownAt, soundAt, clipOnsetMs: COUGH_ONSET_MS }));
  const { dry, echoed, faults } = seen;
  if (dry === undefined || echoed === undefined || faults === undefined) return check({ what: "rehearsal: the beeps the page plays itself", ok: false, seen: "the rehearsal did not get as far as them" });
  const peak = (level: number): string => level.toFixed(3);
  const expected = BEEP_LEVEL * ECHO_REHEARSED;
  check(
    { what: "rehearsal: the tape hears what the page plays through Web Audio", ok: dry.played > BEEP_LEVEL / 4, seen: `a beep played at ${BEEP_LEVEL} reached the tape at ${peak(dry.played)}` },
    { what: "rehearsal: without an echo the microphone hears nothing of what the page plays", ok: dry.heard < 0.02, seen: `the microphone's loudest was ${peak(dry.heard)}` },
    {
      what: `rehearsal: a made-up echo of ${ECHO_REHEARSED} reaches the microphone about that loud`,
      ok: echoed.heard > expected / 2 && echoed.heard < expected * 2,
      seen: `a beep played at ${BEEP_LEVEL} reached the microphone at ${peak(echoed.heard)}; ${peak(expected)} was asked for`,
    },
    { what: "rehearsal: the page's hooks for the tape had nothing go wrong", ok: faults.length === 0, seen: faults.join(" | ") || "nothing" },
  );
}

/** A question into the microphone, and what the log then says of it: the words it was heard as, and the answer's. */
async function ask(page: Page, log: Reading, clip: string, label: string): Promise<{ heard: LogEntry; answer: LogEntry }> {
  const mark = await log.mark();
  await play(page, clip, label);
  const words = await log.wait(`"${label}" to be heard`, 20_000, heard, mark);
  const answer = await log.wait(`an answer to "${label}"`, 45_000, said, words.seq);
  say(`  heard as ${JSON.stringify(words.text)}; the voice: ${JSON.stringify(answer.text)}`);
  return { heard: words, answer };
}

/**
 * Starts a clip into the microphone over the voice. Resolves with whether the card said Speaking when the clip
 * began, and how many milliseconds later it no longer did, by the page's own clock; null when it still said so
 * after `ms`.
 */
function talkOver(page: Page, base64Wav: string, ms: number): Promise<{ speaking: boolean; leftAfterMs: number | null }> {
  return page.evaluate(
    async ({ clip, limit, title }) => {
      const says = (): boolean => Array.from(document.querySelectorAll("[data-sonner-toast]")).some((toast) => (toast.textContent ?? "").includes(title));
      await (window as unknown as { __live: LivePage }).__live.speak(clip);
      const at = performance.now();
      const speaking = says();
      while (performance.now() - at < limit) {
        if (!says()) return { speaking, leftAfterMs: Math.round(performance.now() - at) };
        await new Promise((next) => setTimeout(next, 20));
      }
      return { speaking, leftAfterMs: null };
    },
    { clip: base64Wav, limit: ms, title: SPEAKING },
  );
}

/** How long after "Stop." begins the card may still say Speaking. */
const STOP_WITHIN_MS = 1_500;

/**
 * 3. The session that is recorded, as recording.mp4: the greeting, a question, a spoken "Um." over the answer to a
 * second one, a third question with "Stop." over its answer, and a goodbye. Every step waits on the session's
 * log, with a limit, and what the run saw is in its report. A step the service took another way than expected is
 * a failed check and not the end of the conversation, as long as the session can go on.
 */
/**
 * Waits until the answer to what was heard at `afterSeq` is being said. The voice often says a sentence before
 * it looks something up, so the answer is what it says after the lookup; when it looks nothing up, whatever it says.
 */
async function answerSounding(page: Page, log: Reading, afterSeq: number): Promise<void> {
  const lookedUp = await log.wait("a lookup", 20_000, (entry) => entry.kind === "lookup", afterSeq).catch(() => null);
  if (lookedUp !== null) await log.wait("the answer after the lookup", 25_000, said, lookedUp.seq).catch(() => null);
  await card(page, SPEAKING).first().waitFor({ timeout: 45_000 });
}

async function recordedSession(stage: Stage, clips: Clips): Promise<void> {
  say("The recorded session:");
  const seen: Record<string, unknown> = {};
  report.recordedSession = seen;
  await take(stage, "recording.mp4", async (page) => {
    try {
      const whole = await session(stage, page, "the recorded session", "ended by voice", async (t0, log, sound) => {
        await card(page, LIVE_CARD).first().waitFor({ timeout: 30_000 });
        seen.liveAfterMs = Date.now() - t0;
        // The greeting comes by itself: nothing has been played into the microphone yet.
        const greeting = await log.wait("the greeting", 30_000, said);
        await quiet(page);
        seen.greeting = greeting.text;
        say(`  the voice: ${JSON.stringify(greeting.text)}`);
        await shoot(stage, page, "card.png", card(page, /Voice Pilot · /u).first());

        const first = await ask(page, log, clips.first, SAID.first);
        await quiet(page);
        seen.first = { heard: first.heard.text, answer: first.answer.text };

        // A filler while the voice answers ("Um."; the run of 2026-12-31 showed that the service does not take the
        // made-up cough for speech at all): the voice pauses, the service writes down no word, and the answer goes
        // on to its end.
        const againMark = await log.mark();
        await play(page, clips.again, SAID.again);
        const again = await log.wait(`"${SAID.again}" to be heard`, 20_000, heard, againMark);
        await answerSounding(page, log, again.seq);
        await sleep(1_200);
        const beforeCough = soundTally(sound);
        const speakingAtCough = await isSpeaking(page);
        await play(page, clips.um, "um, over the answer");
        // Either of the two verdicts on the cough, or none within the limit: all three are things to report.
        const verdict = await log.wait("a verdict on the cough", 15_000, (entry) => paused(entry) || heard(entry), again.seq).catch(() => null);
        await quiet(page);
        const afterCough = soundTally(sound);
        seen.cough = { speakingAtCough, verdict: verdict === null ? null : { title: verdict.title, text: verdict.text }, before: beforeCough, after: afterCough };
        check({
          what: "a filler over an answer pauses the voice, and the answer goes on to its end",
          ok:
            speakingAtCough &&
            verdict !== null &&
            paused(verdict) &&
            afterCough.resumed > beforeCough.resumed &&
            afterCough.cut === beforeCough.cut &&
            afterCough.playedToTheEnd > beforeCough.playedToTheEnd,
          seen: `${speakingAtCough ? "the voice was speaking" : "the voice was NOT speaking when the filler came"}; the log: ${verdict === null ? "no entry for it within 15 s" : `"${verdict.title}" ${JSON.stringify(verdict.text)}`}; the sound socket went from ${JSON.stringify(beforeCough)} to ${JSON.stringify(afterCough)}`,
        });

        // "Stop." over the next answer: the voice is silent at once, and the answer is cut.
        const secondMark = await log.mark();
        await play(page, clips.second, SAID.second);
        const second = await log.wait(`"${SAID.second}" to be heard`, 20_000, heard, secondMark);
        await answerSounding(page, log, second.seq);
        await sleep(1_000);
        const beforeStop = soundTally(sound);
        const over = await talkOver(page, clips.stop, 5_000);
        say(`  into the microphone, over the answer: ${SAID.stop}`);
        const stop = await log.wait(`"${SAID.stop}" to be heard`, 20_000, heard, second.seq).catch(() => null);
        // What the voice says to that, if anything, before the goodbye.
        if (stop !== null) await log.wait("an answer to the stop", 15_000, said, stop.seq).catch(() => null);
        await quiet(page);
        const afterStop = soundTally(sound);
        seen.stop = { ...over, heard: stop?.text ?? null, before: beforeStop, after: afterStop };
        check(
          {
            what: `"${SAID.stop}" over an answer: the card leaves Speaking within ${STOP_WITHIN_MS / 1000} s of the word's beginning`,
            ok: over.speaking && over.leftAfterMs !== null && over.leftAfterMs <= STOP_WITHIN_MS,
            seen: !over.speaking ? "the voice was NOT speaking when the word began" : over.leftAfterMs === null ? "it still said Speaking after 5 s" : `after ${over.leftAfterMs} ms`,
          },
          {
            what: `"${SAID.stop}" over an answer: the log has Heard with the word, and the answer was cut`,
            ok: stop !== null && /stop/iu.test(stop.text ?? "") && afterStop.cut > beforeStop.cut,
            seen: `heard as ${stop === null ? "nothing within 20 s" : JSON.stringify(stop.text)}; the sound socket went from ${JSON.stringify(beforeStop)} to ${JSON.stringify(afterStop)}`,
          },
        );

        await play(page, clips.bye, SAID.bye);
        await stateLine(page).filter({ hasText: "Voice ended: ended by voice." }).waitFor({ timeout: 40_000 });
      });
      const ended = card(page, "Voice ended: ended by voice.").first();
      check({ what: "after the goodbye the card says why the session ended, in place", ok: await ended.isVisible(), seen: oneLine(await ended.innerText().catch(() => "no such card")) });
      const told = whole.told;
      const written = (told?.heard ?? []).filter((text): text is string => text !== null);
      check(
        { what: "the recorded session's log ends as ended by voice", ok: told?.ending === "ended by voice", seen: told === null ? "the log was not read" : String(told.ending) },
        {
          what: "the session had a hold that resumed and a reply that was cut",
          ok: told !== null && told.paused.length >= 1 && whole.sound.resumed >= 1 && whole.sound.cut >= 1,
          seen: `${told?.paused.length ?? "unknown"} pause(s) for a sound that was not speech in the log; the sound socket: ${JSON.stringify(whole.sound)}`,
        },
        {
          // The session asks for English (D4): the service writes down in the letters of the language it took the words for.
          what: "every word heard is written in Latin letters, as the language asked for is",
          ok: written.length > 0 && written.every(inLatinLetters),
          seen: JSON.stringify(told?.heard ?? null),
        },
      );
      // Long enough for the page to have read the finished log.
      await sleep(3_000);
      await shoot(stage, page, "page.png");
    } finally {
      seen.state = await stateLine(page).innerText().catch(() => null);
      seen.starts = await starts(page).catch(() => []);
      seen.hookFaults = await inPage(page, (live) => live.faults).catch(() => null);
    }
  });
}

/** One read-back of the actions session: what was asked for, what was proposed, how it was answered, and what became of it. */
interface ActionStep {
  what: string;
  /** The request's words into the microphone, and what each saying of them was heard as. */
  asked: string;
  heardAs: (string | null)[];
  /** What the voice said to a request it proposed nothing for. */
  saidInstead: string[];
  readBack: ReadBack;
  /** The voice's own words for the read-back, as the service wrote them down; null when the log has none. */
  saidAs: string | null;
  /** How the sound of the read-back (the last one, when it was read twice) came to its end, by the sound socket; null when nothing was proposed. */
  sounded: string | null;
  answers: Answer[];
  /** The log's "Done" or "Not done" with its sentence; null when nothing was carried out. */
  done: { title: string; text: string | null } | null;
}

/** What the actions session leaves in the report, filled in as it goes: a session that is ended early has told what it got to. */
interface Acted {
  [more: string]: unknown;
  steps: ActionStep[];
  yes: YesTally | null;
}
let acted: Acted | null = null;

/** What the steps of the actions session share. */
interface Talking {
  stage: Stage;
  page: Page;
  log: Reading;
  sound: SoundWord[];
  clips: ActionClips;
  steps: ActionStep[];
  /** Aborted once the session is over: a step still running then says nothing more of it. */
  over: AbortSignal;
}

/** The thread as the throwaway bb holds it now, read through its command line. */
const threadHeld = (stage: Stage, threadId: string): ThreadNow => threadNow(stage.bb.cliJson(["thread", "show", threadId, "--json"]));

/** The messages a thread was sent, and those that wait in its queue, as the throwaway bb's command line prints them. */
function messagesOf(stage: Stage, threadId: string): string[] {
  const sent = messagesIn(stage.bb.cliJson(["thread", "log", threadId, "--json", "--all"]));
  return [...sent, ...visibleTexts(stage.bb.cliJson(["thread", "queue", "list", threadId, "--json"]))];
}

const pinTold = (thread: ThreadNow): string => (thread.pinned === null ? "bb's command line does not say whether the thread is pinned" : thread.pinned ? "the thread is pinned" : "the thread is not pinned");

/** A step's answers and what became of them, in a line. */
function answersTold(step: ActionStep): string {
  const answers = step.answers.map((each) => `${JSON.stringify(each.said)} was written down as ${each.writtenAs === null ? "nothing" : `${JSON.stringify(each.writtenAs.text)} ("${each.writtenAs.title}")`}: ${each.outcome}`);
  const done = step.done === null ? "nothing was carried out" : `"${step.done.title}" ${JSON.stringify(step.done.text)}`;
  return [...(answers.length === 0 ? ["no answer was said"] : answers), done].join("; ");
}

const yesTold = (tally: YesTally): string =>
  `of ${tally.said} plain "${ACTION_WORDS.yes}" said after a read-back, ${tally.takenAtOnce} taken at once, ${tally.neededLonger} only with the longer answer, ${tally.lost} lost; written down as ${JSON.stringify(tally.writtenAs)}, of which ${tally.writtenAsYes} the word yes alone`;

/**
 * How long the card must have left Speaking before a reply whose words the log already has counts as said out.
 * The service writes a reply's words down once it has made all of it, and by then the window is playing it, so
 * this has no silence before the sound to sit out, only the time the card takes to follow. Half of `quiet`'s
 * own two seconds: the session has some twenty such waits, and three hundred seconds for all it does.
 */
const SAID_OUT_MS = 1_000;

/** Waits until the voice has said what it says after the entry numbered `afterSeq`, if anything, and is silent. */
async function saidOut(t: Talking, afterSeq: number): Promise<void> {
  const words = await t.log.wait("the voice's next words", 8_000, said, afterSeq).catch(() => null);
  await quiet(t.page, 40_000, words === null ? undefined : SAID_OUT_MS);
}

/**
 * Asks for an action, and waits until its read-back was proposed and has sounded to its end. The request is said
 * a second time when the first brought no proposal: a voice that read what a thread said on the way may not
 * propose in that request, and one that asked back gets the same words for an answer. A proposal for anything
 * but what was expected is answered with a no. Resolves with the step, and with whether its read-back now waits
 * for an answer.
 */
async function readBackFor(t: Talking, what: string, word: ActionWord, expected: string): Promise<{ step: ActionStep; waiting: boolean }> {
  const step: ActionStep = { what, asked: ACTION_WORDS[word], heardAs: [], saidInstead: [], readBack: compared(expected, null), saidAs: null, sounded: null, answers: [], done: null };
  t.steps.push(step);
  let entry: LogEntry | null = null;
  for (let time = 1; time <= 2 && entry === null; time += 1) {
    const mark = await t.log.mark();
    await play(t.page, t.clips[word], step.asked);
    const words = await t.log.wait(`"${step.asked}" to be heard`, 15_000, heard, mark).catch(() => null);
    step.heardAs.push(words?.text ?? null);
    if (words !== null) entry = await t.log.wait("a proposal", 20_000, proposed, mark).catch(() => null);
    if (entry === null) {
      await saidOut(t, mark);
      step.saidInstead.push(...(await t.log.entries()).filter((each) => each.seq > mark && said(each)).map((each) => each.text ?? ""));
    }
  }
  let dropped: LogEntry | null = null;
  if (entry !== null) {
    step.readBack = compared(expected, entry.text);
    // The read-back is a reply of its own. The service has written its words down long before the window has
    // played them, so the answer waits for the card to leave Speaking, and the sound socket says how it ended.
    step.saidAs = (await t.log.wait("the read-back to be said", 20_000, said, entry.seq).catch(() => null))?.text ?? null;
    await quiet(t.page, 40_000, step.saidAs === null ? undefined : SAID_OUT_MS);
    step.sounded = lastSounded(t.sound)?.how ?? "nothing was played";
    dropped = firstAfter(await t.log.entries(), entry.seq, notConfirmed);
  }
  t.over.throwIfAborted();
  const { proposed: was, same, exact } = step.readBack;
  check({
    what: `${what}: the read-back proposed is the one expected, and it sounded to its end`,
    ok: same && step.sounded === "ended" && dropped === null,
    seen:
      was === null
        ? `nothing was proposed (expected ${JSON.stringify(expected)}); ${JSON.stringify(step.asked)} was heard as ${JSON.stringify(step.heardAs)}, and the voice said ${JSON.stringify(step.saidInstead)}`
        : `${JSON.stringify(was)}${exact ? ", letter for letter" : `, where ${JSON.stringify(expected)} was expected`}; the voice said it as ${JSON.stringify(step.saidAs)}; its sound: ${step.sounded}; asked for ${step.heardAs.length} time(s), heard as ${JSON.stringify(step.heardAs)}${dropped === null ? "" : `; dropped before any answer: ${JSON.stringify(dropped.text)}`}`,
  });
  if (entry === null || dropped !== null) return { step, waiting: false };
  if (!same) {
    // Not what was asked for: a no, so that nothing is carried out and nothing waits when the next step begins.
    await answer(t, step, "no");
    return { step, waiting: false };
  }
  return { step, waiting: true };
}

/**
 * Says an answer to the read-back that waits, and reads from the log how it was written down and what became
 * of it. Resolves once the voice has said what it says to it: the outcome, the read-back again, or whatever it
 * says to a proposal that was dropped.
 */
async function answer(t: Talking, step: ActionStep, word: ActionWord): Promise<Answer> {
  const mark = await t.log.mark();
  await play(t.page, t.clips[word], ACTION_WORDS[word]);
  // A read-back waits thirty seconds for its answer: by then the log has said what became of this one, or of the silence.
  const became = await t.log.wait(`what became of "${ACTION_WORDS[word]}"`, 35_000, (entry) => yes(entry) || carriedOut(entry) || askedAgain(entry) || notConfirmed(entry), mark).catch(() => null);
  const written = firstAfter(await t.log.entries(), mark, writtenDown);
  t.over.throwIfAborted();
  const given: Answer = {
    said: ACTION_WORDS[word],
    writtenAs: written === null ? null : { title: written.title, text: written.text },
    outcome: became === null ? "nothing" : askedAgain(became) ? "asked again" : notConfirmed(became) ? "not confirmed" : "taken",
  };
  step.answers.push(given);
  say(`  ${JSON.stringify(given.said)} was written down as ${given.writtenAs === null ? "nothing" : `${JSON.stringify(given.writtenAs.text)} ("${given.writtenAs.title}")`}: ${given.outcome}`);
  if (given.outcome === "taken") {
    const done = await t.log.wait("the action's outcome", 20_000, carriedOut, mark).catch(() => null);
    step.done = done === null ? null : { title: done.title, text: done.text };
    await saidOut(t, done?.seq ?? mark);
  } else if (given.outcome === "asked again") {
    // The question and the read-back again are one reply, whose words are in the log already: the next answer
    // counts only once it has sounded to its end.
    await quiet(t.page, 40_000, SAID_OUT_MS);
    step.sounded = lastSounded(t.sound)?.how ?? "nothing was played";
  } else if (became !== null) {
    await saidOut(t, became.seq);
  }
  return given;
}

/** Answers the read-back that waits with `first`, and with `longer` when the voice asks again. Resolves with whether the action was carried out. */
async function confirmed(t: Talking, step: ActionStep, first: ActionWord, longer: ActionWord): Promise<boolean> {
  const given = await answer(t, step, first);
  if (given.outcome !== "asked again") return given.outcome === "taken";
  return (await answer(t, step, longer)).outcome === "taken";
}

/**
 * One step of the actions session. What it throws is a failed check and not the end of the session, since no
 * step needs the one before it to have gone well: each reads what the thread is from bb first. Once the session
 * is over nothing more is tried.
 */
async function attempt(t: Talking, what: string, run: () => Promise<void>): Promise<void> {
  t.over.throwIfAborted();
  try {
    await run();
  } catch (error) {
    if (t.over.aborted) throw error;
    check({ what: `${what}: the step ran to its end`, ok: false, seen: oneLine(String(error)) });
    // Whatever the voice is in the middle of is let out before the next step speaks. A voice that never falls silent ends the session.
    await quiet(t.page, 40_000);
  }
}

/**
 * 4. The actions session, recorded as actions.mp4: a rename and a message, each carried out on a yes after its
 * read-back; a read-back answered with a filler twice, and one answered with a no, after which nothing may have
 * changed; then the yes count. Every step waits on the session's log, with limits, and reads what the thread is
 * from the throwaway bb's command line, before the answer and after it.
 */
async function actionsSession(stage: Stage, clips: ActionClips, threadId: string): Promise<void> {
  say("The actions session:");
  const steps: ActionStep[] = [];
  const seen: Acted = { steps, yes: null };
  acted = seen;
  report.actionsSession = seen;
  const thread = (): ThreadNow => threadHeld(stage, threadId);
  /** The thread's title as bb has it, which is how a read-back names it. */
  const titleOf = (held: ThreadNow): string => held.title ?? NEW_TITLE;
  try {
    await take(stage, "actions.mp4", async (page) => {
      try {
        const whole = await session(
          stage,
          page,
          "the actions session",
          "ended by voice",
          async (t0, log, sound, over) => {
            const t: Talking = { stage, page, log, sound, clips, steps, over };
            await card(page, LIVE_CARD).first().waitFor({ timeout: 30_000 });
            seen.liveAfterMs = Date.now() - t0;
            const greeting = await log.wait("the greeting", 30_000, said);
            await quiet(page);
            seen.greeting = greeting.text;
            say(`  the voice: ${JSON.stringify(greeting.text)}`);

            await attempt(t, "rename", async () => {
              const before = thread();
              check({ what: "the thread the actions are asked of has its seeded title", ok: before.title === SEEDED_TITLE, seen: JSON.stringify(before) });
              const { step, waiting } = await readBackFor(t, "rename", "rename", readBack.rename(before.title ?? SEEDED_TITLE, PROJECT, NEW_TITLE));
              if (!waiting) return;
              const atYes = thread();
              const taken = await confirmed(t, step, "yes", "yesRename");
              const after = thread();
              check({
                what: "rename: a yes after the read-back gives the thread its new title, and nothing did before it",
                ok: taken && step.done?.title === "Done" && sameWords(after.title ?? "", NEW_TITLE) && atYes.title === before.title,
                seen: `the title was ${JSON.stringify(atYes.title)} right before the yes and is ${JSON.stringify(after.title)} now; ${answersTold(step)}`,
              });
            });

            await attempt(t, "send", async () => {
              const { step, waiting } = await readBackFor(t, "send", "tell", readBack.send(MESSAGE, titleOf(thread()), PROJECT));
              if (!waiting) return;
              // The message as the voice model worded it, capitals and full stop included: that is what must arrive.
              const message = sentMessage(step.readBack.proposed) ?? MESSAGE;
              const arrived = (): string | null => messagesOf(stage, threadId).find((text) => sameWords(text, message)) ?? null;
              const early = arrived();
              const taken = await confirmed(t, step, "yesSend", "yesSend");
              const got = taken ? await until("the message to be in the thread", 10_000, arrived).catch(() => null) : arrived();
              check({
                what: `send: "${ACTION_WORDS.yesSend}" after the read-back sends the message that was read back, and nothing did before it`,
                ok: taken && step.done?.title === "Done" && /^(Sent to|Queued for) /u.test(step.done.text ?? "") && got !== null && early === null,
                seen: `the read-back held the message ${JSON.stringify(message)}; right before the yes the thread had ${early === null ? "no such message" : JSON.stringify(early)}, and now it has ${got === null ? "none" : JSON.stringify(got)}; ${answersTold(step)}`,
              });
            });

            await attempt(t, "a filler for an answer", async () => {
              const { step, waiting } = await readBackFor(t, "pin, answered with a filler twice", "pin", readBack.pin(titleOf(thread()), PROJECT));
              if (!waiting) return;
              const first = await answer(t, step, "um");
              check({
                what: `"${ACTION_WORDS.um}" for an answer: the voice asks again and reads the action back once more, to its end`,
                ok: first.outcome === "asked again" && step.sounded === "ended",
                seen: `${answersTold(step)}; the sound of what the voice said then: ${step.sounded}`,
              });
              // Anything else has ended the proposal already, whichever way.
              if (first.outcome !== "asked again") return;
              const second = await answer(t, step, "um");
              const now = thread();
              check({ what: `"${ACTION_WORDS.um}" a second time: not confirmed, and the thread is not pinned`, ok: second.outcome === "not confirmed" && now.pinned === false, seen: `${answersTold(step)}; ${pinTold(now)}` });
            });

            await attempt(t, "a no for an answer", async () => {
              const { step, waiting } = await readBackFor(t, "mark read, answered with a no", "markRead", readBack.markRead(titleOf(thread()), PROJECT));
              if (!waiting) return;
              const before = thread();
              const short = await answer(t, step, "no");
              // Written down in another spelling ("Ne."), a no is one very short word nobody can tell from a yes: the voice asks again.
              const given = short.outcome === "asked again" ? await answer(t, step, "noLonger") : short;
              const after = thread();
              check({
                what: `"${ACTION_WORDS.no}" for an answer, said at more length if the voice asks again: not confirmed, and the thread is as it was`,
                ok: given.outcome === "not confirmed" && JSON.stringify(after) === JSON.stringify(before),
                seen: `${answersTold(step)}; the thread was ${JSON.stringify(before)} right before the answer and is ${JSON.stringify(after)} now`,
              });
            });

            for (let round = 1; round <= YES_ROUNDS; round += 1) {
              const name = `yes count ${round} of ${YES_ROUNDS}`;
              await attempt(t, name, async () => {
                // Pin and unpin in turn, by what the thread is: a round that changed nothing is followed by the same request.
                const before = thread();
                const pin = before.pinned !== true;
                const { step, waiting } = await readBackFor(t, `${name}: ${pin ? "pin" : "unpin"}`, pin ? "pin" : "unpin", (pin ? readBack.pin : readBack.unpin)(titleOf(before), PROJECT));
                if (!waiting) return;
                const taken = await confirmed(t, step, "yes", pin ? "yesPin" : "yesUnpin");
                const now = thread();
                check({
                  what: `${name}: the thread is ${pin ? "pinned" : "unpinned"} when a yes was taken, and as it was when none was`,
                  ok: now.pinned === (taken ? pin : !pin) && (!taken || step.done?.title === "Done"),
                  seen: `${answersTold(step)}; ${pinTold(now)}`,
                });
              });
            }

            await play(page, clips.bye, ACTION_WORDS.bye);
            await stateLine(page).filter({ hasText: "Voice ended: ended by voice." }).waitFor({ timeout: 40_000 });
          },
          MAX_ACTIONS_MS,
        );
        const ended = card(page, "Voice ended: ended by voice.").first();
        check(
          { what: "the actions session: after the goodbye the card says why the session ended", ok: await ended.isVisible(), seen: oneLine(await ended.innerText().catch(() => "no such card")) },
          { what: "the actions session's log ends as ended by voice", ok: whole.told?.ending === "ended by voice", seen: whole.told === null ? "the log was not read" : String(whole.told.ending) },
        );
        // Long enough for the page to have read the finished log.
        await sleep(3_000);
        await shoot(stage, page, "actions-page.png");
      } finally {
        seen.state = await stateLine(page).innerText().catch(() => null);
        seen.hookFaults = await inPage(page, (live) => live.faults).catch(() => null);
      }
    });
  } finally {
    // However far the session got: the count of the yeses it did say.
    const tally = yesTally(steps, ACTION_WORDS.yes);
    seen.yes = tally;
    seen.thread = await Promise.resolve()
      .then(thread)
      .catch((error: unknown) => `not read: ${oneLine(String(error))}`);
    check({ what: `the yes count: a plain "${ACTION_WORDS.yes}" was said after a read-back, and none was lost`, ok: tally.said > 0 && tally.lost === 0, seen: yesTold(tally) });
  }
}

/** What the actions session came to, a line for each read-back: the one proposed beside the one expected, each answer as it was written down, and the yes count. */
function actionsSummary(): void {
  if (acted === null) return;
  say("What the actions session came to:");
  for (const step of acted.steps) {
    const { expected, proposed: was, same, exact } = step.readBack;
    const readBackTold =
      was === null ? `nothing was proposed, where ${JSON.stringify(expected)} was expected` : exact ? `the read-back ${JSON.stringify(was)}, as expected` : `the read-back ${JSON.stringify(was)}, ${same ? "the same words as, but not letter for letter," : "NOT"} the expected ${JSON.stringify(expected)}`;
    say(`  ${step.what}: ${JSON.stringify(step.asked)} was heard as ${JSON.stringify(step.heardAs)}; ${readBackTold}; ${answersTold(step)}`);
  }
  say(`  the yes count: ${acted.yes === null ? "not counted" : yesTold(acted.yes)}`);
}

/**
 * 5. The echo try: a short session in which the microphone hears a little of what the page plays, as beside a
 * loudspeaker. The greeting plays, eight seconds pass, End. It is a measurement of what the voice makes of its
 * own sound, with made-up sound: the run reports it as it is, and asserts only that the session ended and
 * nothing was left open (which `session` checks for every session).
 */
async function echoTry(stage: Stage): Promise<void> {
  say(`The echo try: the microphone hears what the page plays, at ${ECHO_TRIED} of its loudness:`);
  const page = await openPage(stage);
  const seen: Record<string, unknown> = { echo: ECHO_TRIED };
  report.echoTry = seen;
  try {
    await page.evaluate((gain) => (window as unknown as { __live: LivePage }).__live.echo(gain), ECHO_TRIED);
    const over = await session(stage, page, "the echo try", "ended by you", async (_t0, _log, sound) => {
      await card(page, LIVE_CARD).first().waitFor({ timeout: 30_000 });
      // The greeting, however often its own echo pauses it: until the window played it out or it was cut.
      const outcome = await until("the greeting to be played out or cut", 40_000, () => sound.find((word) => (word.from === "window" && word.word === "ended") || (word.from === "server" && word.word === "cut"))).catch(() => null);
      seen.greeting = outcome === null ? "neither played out nor cut within 40 s" : outcome.word === "ended" ? "played to its end" : "cut";
      await sleep(8_000);
      await sessionPart(page).getByRole("button", { name: "End", exact: true }).click();
      await stateLine(page).filter({ hasText: "Voice ended: ended by you." }).waitFor({ timeout: 10_000 });
    });
    const told = over.told;
    seen.pauses = told?.paused ?? null;
    seen.heard = told?.heard ?? null;
    seen.greetingSaid = told === null ? null : told.said.length > 0;
    seen.sound = over.sound;
    say(
      told === null
        ? "  the echo try's log was not read"
        : `  the echo try: the greeting was ${String(seen.greeting)}; its "Said" entry is ${told.said.length > 0 ? "there" : "NOT there"}; ${told.paused.length} pause(s) for a sound that was not speech ${JSON.stringify(told.paused)}; ${told.heard.length} "Heard" entr${told.heard.length === 1 ? "y" : "ies"} ${JSON.stringify(told.heard)}; the sound socket: ${JSON.stringify(over.sound)}`,
    );
    check({ what: "the echo try: the session ended", ok: told?.ending === "ended by you", seen: told === null ? "the log was not read" : String(told.ending) });
  } finally {
    seen.hookFaults = await inPage(page, (live) => live.faults).catch(() => null);
    await page.context().close();
  }
}

mkdirSync(OUT, { recursive: true });
const signIn = signInFile();
const signInBefore = stampOf(signIn);
const lib = await shotsLib();
const cfg = lib.devbb.devBbConfig({ ...process.env, SHOTS_ROOT: values.root, SHOTS_SERVER_PORT: values["server-port"], SHOTS_DAEMON_PORT: values["daemon-port"] });
const bb = new lib.devbb.DevBb(cfg);
const signInLink = join(cfg.home, ".codex", "auth.json");
/** Whether this run linked the sign-in into the throwaway bb's home. */
let signInLinked = false;
/** Whether the command line this script uses was seen to talk to the bb this run started. */
let ours = false;
let browser: Browser | null = null;
let failed: unknown = null;
let stopping: Promise<void> | null = null;

/** What each session of this run came to, a line for each: its voice time, its ending, what was heard, the holds and the cuts. */
function summary(): void {
  say("What the sessions came to:");
  for (const each of held) {
    const { told, sound } = each;
    const time = each.seconds === null ? "its time was not counted" : `${each.seconds} s`;
    const actions = told === null || told.proposed.length === 0 ? "" : `; ${told.proposed.length} read-back(s) proposed, ${told.yes.length} yes(es) taken ${JSON.stringify(told.yes)}, ${told.done.length} action(s) answered by bb ${JSON.stringify(told.done)}, ${told.notConfirmed.length} not confirmed ${JSON.stringify(told.notConfirmed)}`;
    const log = told === null ? "its log was not read" : `ended: ${told.ending ?? "no ending in the log"}; heard ${JSON.stringify(told.heard)}; ${told.paused.length} pause(s) for a sound that was not speech; ${told.errors.length} error(s) ${JSON.stringify(told.errors)}${actions}`;
    say(`  ${each.what}: ${time}; ${log}; the sound socket: ${sound.replies} replies sounded, ${sound.playedToTheEnd} played to their end, ${sound.holds} hold(s) of which ${sound.resumed} resumed, ${sound.cut} cut`);
  }
  actionsSummary();
}

/** codex-realtime's list as this run sets it before any Talk is tapped: without voice-pilot, whatever its default is. */
const REFUSING = ["voice-mode"];

/**
 * Sets codex-realtime's list of the plugins that may use the sign-in, and reads back what the throwaway bb then
 * holds. Throws unless that is the list asked for and nothing else: a tap on Talk is only as safe as this setting.
 */
function allowOnly(ids: string[]): void {
  bb.cli(["plugin", "config", "codex-realtime", "set", "allowedPlugins", ids.join(", ")]);
  const held = (bb.cliJson(["plugin", "config", "codex-realtime", "--json"]) as { values?: { allowedPlugins?: unknown } }).values?.allowedPlugins;
  // Read as codex-realtime reads it: ids separated by commas or white space.
  const listed = typeof held === "string" ? held.split(/[\s,]+/u).filter((id) => id !== "") : null;
  const took = listed !== null && listed.length === ids.length && ids.every((id) => listed.includes(id));
  if (!took) throw new Error(`codex-realtime's list of plugins that may use the sign-in was set to "${ids.join(", ")}" and reads ${JSON.stringify(held)}. No Talk was tapped after that.`);
  check({ what: `codex-realtime's list is set by this run and read back: ${ids.includes("voice-pilot") ? "with" : "without"} voice-pilot`, ok: true, seen: String(held) });
}

/** The agent providers the throwaway bb has on beside the scripted ones. */
function looseProviders(): string[] {
  const providers = (bb.cliJson(["provider", "list", "--json"]) as { id: string }[]).map((provider) => provider.id);
  return providers.filter((id) => !lib.seed.KEPT_PROVIDERS.includes(id));
}

/**
 * Links (never copies) the sign-in into the throwaway bb's home, right before the first session. Only into a bb
 * where no agent provider could use it: an agent's own command line would find the same file, and one that
 * refreshed the sign-in would write through the link.
 */
function linkSignIn(): void {
  const loose = looseProviders();
  if (loose.length > 0) throw new Error(`The throwaway bb has agent providers on: ${loose.join(", ")}. The sign-in was not linked.`);
  mkdirSync(dirname(signInLink), { recursive: true });
  symlinkSync(signIn, signInLink);
  signInLinked = true;
  if (!lstatSync(signInLink).isSymbolicLink()) throw new Error("The sign-in was not linked as a link.");
}

/**
 * The end of every run, however it ends: the browser, the tally, the plugins' log, the link to the sign-in, the
 * throwaway bb and its folder, and whether the sign-in file is as it was. Done once, and each step whatever
 * became of the one before it.
 */
function teardown(): Promise<void> {
  stopping ??= (async () => {
    /** One step of the end. When it fails, that is said and kept as the run's failure, and the next step runs. */
    const step = async (what: string, run: () => unknown): Promise<void> => {
      try {
        await run();
      } catch (error) {
        failed ??= error;
        say(`At the end of the run, ${what} failed: ${String(error)}`);
      }
    };
    await browser?.close().catch(() => undefined);
    await step("counting the voice time", () => {
      // A run stopped in the middle of a session: it ended with the browser, and its own end has not counted it.
      countSession(times);
      if (times.length === 0) return;
      const all = tally(times);
      const here = Math.round(times.reduce((sum, each) => sum + each.seconds, 0) * 10) / 10;
      report.voiceTime = { sessions: times, seconds: here, everyRunSeconds: all.totalSeconds };
      const each = times.map((time) => time.what + " " + time.seconds + " s").join(", ");
      say(`voice time: ${each}; ${here} s in this run; ${all.totalSeconds} s over every run counted in ${join(OUT, "voice-time.json")}`);
    });
    await step("keeping the plugins' logs", () => {
      // Only from the bb this run started: the command line asks whichever bb holds the port.
      if (!ours) return say("the plugins' logs: not read, since this run has no throwaway bb of its own to ask");
      // What the plugins said in the throwaway bb's own log, which goes with its folder.
      const said = ["voice-pilot", "codex-realtime"].map((id) => {
        try {
          return `== ${id} ==\n${bb.cli(["plugin", "logs", id])}`;
        } catch (error) {
          return `== ${id} ==\n(not read: ${String(error).split("\n")[0]})`;
        }
      });
      writeFileSync(join(OUT, "plugin-logs.txt"), `${withoutCredentials(said.join("\n"))}\n`);
    });
    // The link first, by itself: then nothing of the sign-in is in the folder that is removed.
    await step("removing the link to the sign-in", () => rmSync(signInLink, { force: true }));
    await step("stopping the throwaway bb", () => bb.stop({ log: say }));
    await step("looking at the sign-in file", () => {
      const untouched = JSON.stringify(stampOf(signIn)) === JSON.stringify(signInBefore);
      report.signIn = { linked: signInLinked, untouched };
      say(`the sign-in file: ${signInLinked ? "linked for this run" : "never linked"}; ${signInBefore === null ? "there was none" : untouched ? "as it was (same size, same time of last writing)" : "CHANGED during the run"}`);
      if (!untouched) failed ??= new Error("The sign-in file changed during the run.");
    });
    await step("writing the report", () => {
      report.failed = failed === null ? null : failed instanceof Error ? failed.message : String(failed);
      report.endedAt = new Date().toISOString();
      writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
    });
  })();
  return stopping;
}
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  process.once(signal, () => {
    failed ??= new Error(`Stopped by ${signal}.`);
    void teardown().finally(() => process.exit(130));
  });
}

try {
  report.bb = await bb.start({ log: say });
  // Before anything is installed: the command line this script uses must be talking to the bb it started.
  const status = bb.cli(["status"]);
  if (!status.includes(cfg.data)) throw new Error(`The throwaway bb's command line does not name its data folder ${cfg.data}; nothing was installed. It said:\n${status}`);
  ours = true;

  const seed = new lib.seed.Seeder(bb, { log: say });
  seed.renameMachine();
  await seed.scriptedProvider(TURNS);
  const project = seed.project(PROJECT, { "README.md": `# ${PROJECT}\n` });
  const finished = await seed.thread({ projectId: project.id, title: SEEDED_TITLE, prompt: "Review the open pull requests." });
  await seed.thread({ projectId: project.id, title: "Deploy the site", prompt: "Deploy the site.", until: lib.seed.THREAD_EVENTS.interaction, permissionMode: "accept-edits" });

  // What would stop the run at its first session is found out now, before the minutes that come first. The
  // sign-in itself is linked only then (linkSignIn).
  const loose = looseProviders();
  if (loose.length > 0) throw new Error(`The throwaway bb still has agent providers on: ${loose.join(", ")}. The sign-in could not be linked.`);
  if (ASKED.which !== "none" && signInBefore === null) throw new Error("There is no Codex sign-in to link, so no session can be held. Run `codex login`, or leave --live out.");

  seed.installPlugin(join(REPO, "codex-realtime"));
  seed.installPlugin(PLUGIN);

  browser = await chromium.launch({
    ...(process.env.VP_LIVE_CHROMIUM ? { executablePath: process.env.VP_LIVE_CHROMIUM } : {}),
    args: ["--autoplay-policy=no-user-gesture-required"],
    // The signals are this script's to answer: it has a bb to stop.
    handleSIGINT: false,
    handleSIGTERM: false,
    handleSIGHUP: false,
  });
  const stage: Stage = { browser, bb, seed, url: cfg.url, root: cfg.root, lib };

  const clipDir = join(cfg.root, "clips");
  mkdirSync(clipDir, { recursive: true });
  const clips: Clips = {
    first: spoken(SAID.first, clipDir),
    again: spoken(SAID.again, clipDir),
    second: spoken(SAID.second, clipDir),
    stop: spoken(SAID.stop, clipDir),
    bye: spoken(SAID.bye, clipDir),
    cough: cough(),
    um: spoken("Um.", clipDir),
  };
  const actionClips = ASKED.actions ? (Object.fromEntries(Object.entries(ACTION_WORDS).map(([word, text]) => [word, spoken(text, clipDir)])) as ActionClips) : null;

  // Whatever codex-realtime's default list is, this run's is its own, and it is in place before the first tap.
  allowOnly(REFUSING);
  await refusedTalks(stage, finished.id);
  await rehearsal(stage, clips);
  if (ASKED.which === "none") {
    say("No --live: stopping before the first session.");
  } else {
    // From here on a Talk is a session: the sign-in and voice-pilot's place on the list come only now.
    linkSignIn();
    allowOnly([...REFUSING, "voice-pilot"]);
    try {
      if (ASKED.which === "actions") {
        say("--actions-only: neither the short nor the recorded session is held.");
      } else {
        await shortSession(stage);
        if (ASKED.which === "short") say("--short-only: stopping before the recorded session.");
        else await recordedSession(stage, clips);
      }
      if (actionClips !== null) await actionsSession(stage, actionClips, finished.id);
      if (ASKED.echo) await echoTry(stage);
    } finally {
      // 6. The logs of whatever sessions there were, as the command line reads them, and what they told.
      try {
        const logs = loggedSessions(seed).map((each) => ({ ...each, entries: loggedEntries(seed, each.id) }));
        writeFileSync(join(OUT, "live-log.json"), `${JSON.stringify(logs, null, 2)}\n`);
        say(JSON.stringify(logs, null, 2));
      } finally {
        summary();
      }
    }
  }
} catch (error) {
  // A signal's reason, or an earlier failure, is the one the report keeps.
  failed ??= error;
  say(`FAILED: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
} finally {
  await teardown();
}
const failedChecks = checks.filter((each) => !each.ok);
if (failedChecks.length > 0) say(`${failedChecks.length} of ${checks.length} checks failed.`);
process.exit(failed === null && failedChecks.length === 0 ? 0 : 1);
