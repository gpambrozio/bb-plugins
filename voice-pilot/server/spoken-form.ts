/**
 * The spoken form of what is read aloud for a yes: a path, a plan, a link (and a command, read only to be denied:
 * approving one is bb's, astra review pass 6, finding 2). A listener hears no punctuation and
 * no letter case, so "cp .env backup" read as "cp env backup" was once approved as the dotfile command, and a plan
 * ending in `../..` passed after the voice said `../` (astra review pass 5, finding 2). Every character that
 * carries meaning is said as a word ("dot", "slash", "dash"), and letter case as "capital" or "all caps", so the
 * read-back the voice must say word for word holds every character of what is sent.
 *
 * - `code`: every character counts (a command, a working directory, a link).
 * - `prose`: words stay as they are, with the punctuation that ends a sentence or a clause; a token with anything
 *   else in it (a path, a flag, a file name) is spelled as code, between "quote" and "unquote", so where it starts
 *   and ends is heard: spelled bare, `src/ *.ts` and `src/*.ts` read the same (astra review pass 6, finding 2).
 *   Markdown's own marks (headings, bullets, bold, backticks) are presentation and are left out first; a fenced
 *   code block, whose line breaks cannot be heard, has no spoken form.
 * - `spokenPath`: one path, quoted the same way; none when it has whitespace in it, which cannot be heard either.
 *
 * A text whose spoken form could be heard as another is not spoken at all (`ambiguous`), and its approval goes to
 * bb: a literal word "dot" (`echo dot` reads as `echo .`), or a character with no spoken name.
 */

/** Each character with meaning in a command, as it is said. */
const SYMBOLS: Readonly<Record<string, string>> = {
  ".": "dot",
  "/": "slash",
  "\\": "backslash",
  "-": "dash",
  _: "underscore",
  "~": "tilde",
  "*": "star",
  "|": "pipe",
  ">": "greater than",
  "<": "less than",
  "&": "ampersand",
  ";": "semicolon",
  ":": "colon",
  "=": "equals",
  $: "dollar",
  '"': "double quote",
  "'": "single quote",
  "`": "backtick",
  "(": "open paren",
  ")": "close paren",
  "[": "open bracket",
  "]": "close bracket",
  "{": "open brace",
  "}": "close brace",
  "#": "hash",
  "@": "at sign",
  "%": "percent",
  "+": "plus",
  "!": "bang",
  "?": "question mark",
  ",": "comma",
  "^": "caret",
};

/** Words a spoken form uses for a character or for case: one said literally could be heard as that character. */
const SPOKEN_WORDS = new Set(
  "dot slash backslash dash underscore tilde star pipe ampersand semicolon colon equals dollar backtick hash percent plus bang comma caret capital quote unquote".split(" "),
);
const SPOKEN_PHRASES = ["greater than", "less than", "double quote", "single quote", "open paren", "close paren", "open bracket", "close bracket", "open brace", "close brace", "at sign", "question mark", "all caps"];

const LETTERS_OR_DIGITS = /^[\p{L}\p{N}]+$/u;
/** A prose word: letters and digits, an apostrophe inside, opening quotes or parenthesis, closing ones and the punctuation that ends a clause. */
const PROSE_WORD = /^["“‘(]?[\p{L}\p{N}]+(?:['’][\p{L}]+)?["”’)]?[.,;:!?]?["”’)]?$/u;
/** A list number ("1." or "2)") or a dash between clauses. */
const PROSE_MARK = /^(?:\d+[.)]|[—–])$/u;

export type SpokenForm = { spoken: string } | { ambiguous: string };

/**
 * `run`, letters and digits only, with its letter case said: "capital", "all caps", or split where case turns;
 * null when it cannot be split into parts that can be said.
 */
function withCase(run: string): string | null {
  if (!/\p{Lu}/u.test(run)) return run;
  const letters = run.replace(/[^\p{L}]/gu, "");
  if (letters.length > 1 && !/\p{Ll}/u.test(letters)) return `all caps ${run.toLowerCase()}`;
  if (/^\p{Lu}[^\p{Lu}]*$/u.test(run)) return `capital ${run.toLowerCase()}`;
  // Mixed: split where case turns (useState → use, State; XMLHttp → XML, Http; 東京App → 東京, App) and say each
  // part. A part that does not split (once, an uppercase letter after an uncased one recursed for ever, astra review
  // pass 6, finding 32) has no spoken form.
  const parts = run.split(/(?<=[^\p{Lu}])(?=\p{Lu})|(?<=\p{Lu})(?=\p{Lu}\p{Ll})/u);
  if (parts.length < 2) return null;
  const said = parts.map((part) => withCase(part));
  return said.every((part) => part !== null) ? said.join(" ") : null;
}

/** One token, every character said; null when one has no spoken name. */
function spellToken(token: string): string | null {
  const words: string[] = [];
  for (const piece of token.match(/[\p{L}\p{N}]+|[^\p{L}\p{N}]/gu) ?? []) {
    if (LETTERS_OR_DIGITS.test(piece)) {
      const cased = withCase(piece);
      if (cased === null) return null;
      words.push(cased);
    } else {
      const name = SYMBOLS[piece];
      if (name === undefined) return null;
      words.push(name);
    }
  }
  return words.join(" ");
}

/** Markdown's presentation marks left out of a plan: headings, bullets, bold, and the backticks around code. */
function plain(text: string): string {
  return text
    .split(/(`[^`\n]*`)/u)
    .map((part, index) => {
      // Code stands apart from the text around it: `*.ts`. is the code `*.ts` and a full stop, not `*.ts.`.
      if (index % 2 === 1) return ` ${part.slice(1, -1)} `;
      return part
        .replace(/^[ \t]*#{1,6}[ \t]+/gmu, "")
        .replace(/^[ \t]*[-*+][ \t]+/gmu, "")
        .replace(/(\*\*|__)([^*_\s/](?:[^*_/\n]*[^*_\s/])?)\1/gu, "$2");
    })
    .join("");
}

/** The words of `text` as said, lowercased, with the literal words a spoken form could be heard as. */
function literalClash(text: string): string | null {
  const words = (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).join(" ");
  const single = words.split(" ").find((word) => SPOKEN_WORDS.has(word));
  if (single !== undefined) return single;
  return SPOKEN_PHRASES.find((phrase) => ` ${words} `.includes(` ${phrase} `)) ?? null;
}

/** The spoken form of `text`, or why it has none that is unambiguous. */
export function spokenForm(text: string, mode: "code" | "prose"): SpokenForm {
  if (mode === "prose") {
    // Code laid out over lines, or with runs of spaces, cannot be heard as it is (astra review pass 6, finding 2).
    if (/^[ \t]*(?:```|~~~)/mu.test(text) || /(?:^|\n[ \t]*\n)(?: {4}|\t)[ \t]*\S/u.test(text)) return { ambiguous: "it has a code block, whose line breaks cannot be heard" };
    if (/`[^`\n]*(?: {2}|\t)[^`\n]*`/u.test(text)) return { ambiguous: "it has code with a run of spaces in it, which cannot be heard" };
    // "quote" and "unquote" mark where spelled code starts and ends: said as words, any text could pass for code.
    const delimiter = (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).find((word) => word === "quote" || word === "unquote");
    if (delimiter !== undefined) return { ambiguous: `it has the word "${delimiter}", which marks where spelled code starts or ends` };
  }
  const source = mode === "prose" ? plain(text) : text;
  const tokens = source.split(/\s+/u).filter((token) => token !== "");
  let spelled = false;
  const out: string[] = [];
  for (const token of tokens) {
    if (mode === "prose" && /^[.,;:!?]$/u.test(token) && out.length > 0) {
      // A pause after code (its backticks gone): punctuation of the sentence, said with the word before it.
      out[out.length - 1] += token;
      continue;
    }
    if (mode === "prose" && (PROSE_WORD.test(token) || PROSE_MARK.test(token))) {
      // A word keeps its punctuation (it is only a pause); its case is not a matter of meaning in prose.
      out.push(token);
      continue;
    }
    const said = spellToken(token);
    if (said === null) return { ambiguous: `"${token}" has a character the voice has no name for` };
    if (said !== token) spelled = true;
    out.push(mode === "prose" && said !== token ? `quote ${said} unquote` : said);
  }
  // In code every word counts; in prose, a literal "dot" only matters beside something spelled.
  if (mode === "code" || spelled) {
    const clash = literalClash(source);
    if (clash !== null) return { ambiguous: `it has the word "${clash}", which could be heard as the character it names` };
  }
  return { spoken: out.join(" ") };
}

/**
 * One path as said, between "quote" and "unquote" (`quote slash w slash src unquote`), so a list of them is heard
 * path by path; null when it has whitespace in it or no unambiguous spoken form.
 */
export function spokenPath(path: string): string | null {
  if (path === "" || /\s/u.test(path)) return null;
  const form = spokenForm(path, "code");
  return "spoken" in form ? `quote ${form.spoken} unquote` : null;
}
