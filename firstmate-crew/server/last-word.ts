/**
 * `bb firstmate-crew last-word`: the last thing the captain said to the first mate, which a catch-up starts from
 * (charter section 11). bb's log marks every message a plugin sends as the user's, so what is not the captain's
 * is told by its words; and bb lists only open questions, so the answered ones are read from the log too.
 */
import { RELAY_PREFIX } from "./relay";
import { resolveMate, type MateDeps } from "./mate";
import type { Words } from "./ports";
import { TEMPLATES, message } from "./templates";

/** The longest quote of the captain's words, in characters. */
const QUOTE_MAX = 200;

/** Whether the words are the captain's, and not a catch-up's own: that must not hide an answer they never saw. */
async function captainsWords(): Promise<(words: Words) => boolean> {
  const [request, yes, missed] = await Promise.all([message(TEMPLATES.catchup), message(TEMPLATES.catchupYes), message(TEMPLATES.restartMissed)]);
  const missedStart = missed.slice(0, missed.indexOf("{{crew}}")).trim();
  return ({ kind, text, byPlugin }) => {
    if (kind === "answer") return true;
    const said = text.trim();
    if (said === "" || said === request || said === yes || /^\/(compact|clear)$/.test(said)) return false;
    return !byPlugin || !(said.startsWith(RELAY_PREFIX) || said.startsWith(missedStart) || /^<firstmate-watch/m.test(said));
  };
}

/** The first mate's thread and those of the first mates before it, newest first, by the recorded restarts. */
async function lineage(deps: MateDeps, mateId: string): Promise<string[]> {
  const before = new Map((await deps.store.recentSuccessions()).map(({ from, to }) => [to, from]));
  const threads = [mateId];
  for (let from = before.get(mateId); from !== undefined && !threads.includes(from); from = before.get(from)) threads.push(from);
  return threads;
}

/** One line on the captain's last word, or on there being none. */
export async function lastWord(deps: MateDeps): Promise<string> {
  const mate = await resolveMate(deps);
  if (mate === null) throw new Error("No first mate aboard.");
  const accept = await captainsWords();
  for (const threadId of await lineage(deps, mate.id)) {
    const words = await deps.threads.findWords(threadId, accept);
    if (words === null) continue;
    const line = words.text.replace(/\s+/g, " ").trim();
    const quote = line.length <= QUOTE_MAX ? line : `${line.slice(0, QUOTE_MAX - 1).trimEnd()}…`;
    const where = threadId === mate.id ? "" : ` in the first mate's thread before this one (${threadId})`;
    return `${new Date(words.at).toISOString()} the captain ${words.kind === "answer" ? "answered" : "wrote"}${where}: ${quote}`;
  }
  return "No word of the captain's was found in this thread or the first mates' before it.";
}
