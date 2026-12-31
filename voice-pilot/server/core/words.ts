// Rules over written words: what is noise, what is a plain yes, what is the voice's own sound come back, and
// when a sentence was said word for word. Each is a fixed rule on the transcript, never the model's judgement.

/** Sounds a transcriber writes for a breath, a cough or a noise rather than words. */
const FILLER = /^(?:[uäö]+h*m+|[uaoäöe]+h+|e+h+m+|e+u+h+|h+m+|m+|m+-?h+m+|e+r+|h+u+h+|shh+|tsk)$/iu;

/**
 * Whether a transcript is only noise: nothing, punctuation, or filler sounds ("um", "hmm"), so the turn it
 * ended is not answered. Any real word counts as speech.
 */
export function isNoise(text: string): boolean {
  const words = text
    .toLowerCase()
    .split(/[^\p{L}\p{N}'-]+/u)
    .map((word) => word.replace(/^['-]+|['-]+$/gu, ""))
    .filter((word) => word !== "");
  return words.every((word) => FILLER.test(word));
}

/** A text's words, lower-cased, with punctuation and spacing aside. */
function wordsIn(text: string): string[] {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/['’]/g, "")
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word !== "");
}

/** A text with case, punctuation and spacing aside: what must be equal for a sentence to count as said word for word. */
export function plain(text: string): string {
  return wordsIn(text).join("");
}

/** CF-3: the words that are a yes, in English only. A spelling from another language or script is never added. */
const YES = [["yes"], ["yeah"], ["yep"], ["yup"], ["okay"], ["ok"], ["sure"], ["go", "ahead"], ["do", "it"]];
/** The question mark as the service may write it, in any script. Listed: `\p{Po}` holds the full stop and the comma too. */
const QUESTION = /[?？؟¿]/u;

/**
 * CF-3: whether the words are a plain yes and nothing else: one of the words for yes, or several of them,
 * alone or followed by the action's own verb with "it", or by "do it" ("yes, send it", "go ahead and send
 * it", "go ahead and do it"). "Please" adds nothing wherever it stands, and a filler sound before the yes is a
 * breath ("um, yes"). A question is not a yes, and neither is a yes with anything more attached.
 */
export function isPlainYes(text: string, verb: string): boolean {
  return !QUESTION.test(text) && yesWords(wordsIn(text), verb);
}

/** The same, over words: no mark is left in them to make a question. */
function yesWords(words: string[], verb: string): boolean {
  let rest = words.filter((word) => word !== "please");
  while (rest.length > 0 && FILLER.test(rest[0])) rest = rest.slice(1);
  const leading = (): string[] | undefined => YES.find((phrase) => phrase.every((word, at) => rest[at] === word));
  let said = 0;
  for (let phrase = leading(); phrase !== undefined; phrase = leading()) {
    rest = rest.slice(phrase.length);
    said += 1;
  }
  if (said === 0) return false;
  if (rest.length === 0) return true;
  const tail = (rest[0] === "and" ? rest.slice(1) : rest).join(" ");
  return tail === "do it" || tail === [...wordsIn(verb), "it"].join(" ");
}

/** Whether a read-back's last one, two or three words are themselves a plain yes: its echo could then pass for one. */
export function endsInYes(readBack: string, verb: string): boolean {
  const words = wordsIn(readBack);
  return [1, 2, 3].some((count) => isPlainYes(words.slice(-count).join(" "), verb));
}

/**
 * Whether what was heard is a run of what the voice said: every heard word, in order and with none between,
 * case and punctuation aside. That is the voice's own sound come back through the microphone.
 */
export function isOwnWords(heard: string, said: string): boolean {
  const run = wordsIn(heard);
  const all = wordsIn(said);
  return run.length > 0 && all.some((_, from) => run.every((word, at) => all[from + at] === word));
}

/**
 * Whether what was heard is the end of what the voice said: a run of its words that ends at its last word.
 * Once a reply's sound has ended, nothing else of it can still be coming back.
 */
export function isOwnEnd(heard: string, said: string): boolean {
  const run = wordsIn(heard);
  const all = wordsIn(said);
  const from = all.length - run.length;
  return run.length > 0 && from >= 0 && run.every((word, at) => all[from + at] === word);
}

/** Whether a text holds a letter of the English alphabet at all: a yes written in another script holds none. */
export function hasEnglishLetter(text: string): boolean {
  return /[a-z]/i.test(text);
}
