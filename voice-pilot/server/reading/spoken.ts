// The rules for other people's text (a title, a project's name, a reply) on its way to the voice. Such
// text is never read for meaning: it is only scrubbed, put on one line, cut, and quoted.

const BB_ID = /\b(?:thr|proj|pint)_[A-Za-z0-9]+/g;
/** An address, without the punctuation of the sentence it ends. */
const ADDRESS = /\bhttps?:\/\/[^\s"'<>]*[^\s"'<>.,;:!?)\]]/g;
/** A path from the root or the home folder, of two parts or more: `/a/b`, `~/a/b.txt`. Not `and/or`. */
const PATH = /(?<![\w.])~?\/(?:[\w.@+-]+\/)+(?:[\w.@+-]*[\w@+-])?/g;

/** `text` with a word in place of each bb id, address and path, which are never said aloud (P-8). */
export function scrub(text: string): string {
  return text.replace(ADDRESS, "a link").replace(PATH, "a path").replace(BB_ID, "an id");
}

/**
 * Untrusted text made fit to quote in a sentence: scrubbed, on one line with no control characters, and
 * with no double quote to end the quotation.
 */
export function plain(text: string): string {
  return scrub(text)
    .replaceAll('"', "'")
    .replace(/[\s\p{Cc}]+/gu, " ")
    .trim();
}

/** `end`, or one less when a cut there would go through the two halves of one character, an emoji for one. */
export function wholeCharacter(text: string, end: number): number {
  const last = text.charCodeAt(end - 1);
  return last >= 0xd800 && last <= 0xdbff ? end - 1 : end;
}

/** `text` when it fits, else its beginning up to the last whole word that fits, and "…". */
export function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  const space = text.lastIndexOf(" ", max);
  // A word break in the first half would lose most of what fits: cut inside the word instead.
  const end = wholeCharacter(text, space >= max / 2 ? space : max);
  return `${text.slice(0, end)}…`;
}

/** The beginning of a text, plain, for quoting. A reply can be very long, so only its start is looked at. */
export function excerpt(text: string, max: number): string {
  const window = max * 10;
  const start = plain(text.slice(0, window));
  return text.length > window && start.length <= max ? `${start}…` : cut(start, max);
}

/** `text` in quotation marks, as someone else's words. It cannot close them itself. */
export function quoted(text: string): string {
  return `"${text.replaceAll('"', "'")}"`;
}
