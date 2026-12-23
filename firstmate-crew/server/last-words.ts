/**
 * What the captain said to the first mate, for a catch-up to know where to start (charter section 11,
 * `bb firstmate-crew last-words`) and whether they spoke since they asked for one (`catchup.ts`). bb's log marks
 * every message a plugin sends as the user's, so FirstMate's own that are not the captain's are told by their
 * words; and bb lists only open questions, so the answered ones are read from the log too.
 */
import type { MateDeps } from "./mate";
import type { Words } from "./ports";
import { RELAY_PREFIX } from "./relay";
import { readTemplate, TEMPLATES, message, withoutNotes, type TemplatePath } from "./templates";

/** How many of the captain's words are listed, unless asked for more. */
export const LAST_WORDS = 5;
/** The longest quote of the captain's words, in characters. */
const QUOTE_MAX = 200;

/** How a template's messages start, up to its first placeholder. */
async function opening(path: TemplatePath): Promise<string> {
  return withoutNotes(await readTemplate(path)).split("{{")[0]!.trim();
}

/**
 * Whether words are the captain's. The fixed request and Yes of a catch-up are not, whoever sent them. One asked
 * for in the captain's own words is: only a reader can tell those, so the first mate does.
 */
export async function captainsWords(): Promise<(words: Words) => boolean> {
  const [request, yes] = await Promise.all([message(TEMPLATES.catchup), message(TEMPLATES.catchupYes)]);
  const notices = [RELAY_PREFIX, ...(await Promise.all([opening(TEMPLATES.restartMissed), opening(TEMPLATES.restartRetired)]))];
  return ({ kind, text, full, byPlugin }) => {
    if (kind === "answer") return true;
    const said = text.trim();
    if (said === "" || said === request || said === yes || /^\/(compact|clear)$/.test(said)) return false;
    return !byPlugin || !(notices.some((notice) => said.startsWith(notice)) || /^<firstmate-watch/m.test(full));
  };
}

/** A first mate's thread, and when it handed over to the next (epoch milliseconds); null for the one aboard. */
interface Tenure {
  threadId: string;
  until: number | null;
}

/** The first mate's thread and those of the first mates before it, newest first, by the recorded restarts. */
async function lineage(deps: MateDeps, mateId: string): Promise<Tenure[]> {
  const before = new Map((await deps.store.recentSuccessions()).map((succession) => [succession.to, succession]));
  const tenures: Tenure[] = [{ threadId: mateId, until: null }];
  for (let last = before.get(mateId); last !== undefined; last = before.get(last.from)) {
    const { from, at } = last;
    if (tenures.some(({ threadId }) => threadId === from)) break;
    tenures.push({ threadId: from, until: at });
  }
  return tenures;
}

/**
 * The captain's last `count` words, one line each, newest first: from the thread of the first mate `mateId`, then
 * those before it, each up to its hand-over; one bb no longer has is passed over. Refused when another first
 * mate took over meanwhile, whose chat they could then be.
 */
export async function lastWords(deps: MateDeps, mateId: string, count: number = LAST_WORDS): Promise<string[]> {
  const accept = await captainsWords();
  const lines: string[] = [];
  for (const { threadId, until } of await lineage(deps, mateId)) {
    if (lines.length >= count) break;
    const words = await deps.threads.listWords(threadId, accept, { limit: count - lines.length, ...(until === null ? {} : { until }) });
    if (words === null) {
      if (until === null) throw new Error("bb no longer has this thread.");
      continue;
    }
    lines.push(...words.map((one) => lineOf(one, threadId === mateId ? null : threadId)));
  }
  if ((await deps.store.mateThreadId()) !== mateId) throw new Error("You are no longer the first mate.");
  return lines;
}

/** One line for some words; `before` is the thread of the earlier first mate they were said to, or null. */
function lineOf(words: Words, before: string | null): string {
  const line = words.text.replace(/\s+/g, " ").trim();
  const quote = line.length <= QUOTE_MAX ? line : `${line.slice(0, QUOTE_MAX - 1).trimEnd()}…`;
  const where = before === null ? "" : `, to the first mate before you (${before})`;
  return `${new Date(words.at).toISOString()} ${words.kind === "answer" ? "answered" : "wrote"}${where}: ${quote}`;
}