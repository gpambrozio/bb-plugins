// C-3: a thread named by its topic ("the payments one"). The words are looked for in the titles here and
// in what the threads said by bb's own search; the voice gets the best few and uses one or asks which.
import type { ThreadRow } from "./bb-reads";
import { spokenThread, stateWords } from "./briefing";
import type { Handles } from "./handles";

/** How many matches the voice is given. */
export const FIND_MAX = 5;

/** Words of a request that say nothing of the topic. English only. */
const SMALL_WORDS = new Set(["a", "an", "the", "one", "ones", "thread", "threads", "that", "this", "about", "for", "of", "in", "on", "to", "and", "with", "my"]);

/** The words of a text, in lower case and without accents. */
function wordsOf(text: string): string[] {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

/** The shortest word that can stand for a longer one, and how much longer that one can be. */
const STEM_MIN = 4;
const ENDING_MAX = 2;

/**
 * Whether two words are the same, or one is the other with a short ending, as "payment" and "payments".
 * A short word that only begins a longer one is another word: "for" is not "format", "fix" not "fixtures".
 */
function sameWord(a: string, b: string): boolean {
  if (a === b) return true;
  const [stem, longer] = a.length < b.length ? [a, b] : [b, a];
  return stem.length >= STEM_MIN && longer.length - stem.length <= ENDING_MAX && longer.startsWith(stem);
}

/**
 * The threads among `rows` that match `query`, best first, as text for the voice: a title with every word,
 * then `searched` (the ids bb's search found, best first), then a title with some of the words. An id in
 * `searched` that is not among the rows (an archived or hidden thread) is not found. Only a thread that is
 * given gets a handle.
 */
export function findThreads(rows: ThreadRow[], searched: string[], query: string, handles: Handles): string {
  const all = wordsOf(query);
  const topic = all.filter((word) => !SMALL_WORDS.has(word));
  const wanted = topic.length > 0 ? topic : all;
  // A title's small words say nothing of its topic either. They count only when small words are all that was asked.
  const titleWords = (title: string): string[] => (topic.length > 0 ? wordsOf(title).filter((word) => !SMALL_WORDS.has(word)) : wordsOf(title));
  const scored = rows
    .map((row) => {
      const title = titleWords(row.title);
      return { row, score: wanted.filter((word) => title.some((each) => sameWord(each, word))).length };
    })
    .filter((each) => each.score > 0)
    .sort((a, b) => b.score - a.score || b.row.updatedAt - a.row.updatedAt);
  const byId = new Map(rows.map((row) => [row.id, row]));
  const found = new Set<ThreadRow>([
    ...scored.filter((each) => each.score === wanted.length).map((each) => each.row),
    ...searched.flatMap((id) => byId.get(id) ?? []),
    ...scored.map((each) => each.row),
  ]);
  if (found.size === 0) return "No thread matches that.";
  const best = [...found].slice(0, FIND_MAX);
  const lines = best.map((row) => `${handles.thread(row.id)}: ${spokenThread(row)}, ${stateWords(row)}.`);
  if (found.size === 1) return ["1 thread matches.", ...lines].join("\n");
  const count = found.size > FIND_MAX ? `The best ${FIND_MAX} of ${found.size} threads that match` : `${found.size} threads match`;
  return [`${count}, best first. If it is not clear which one the user means, ask which.`, ...lines].join("\n");
}
