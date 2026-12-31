// C-4: a thread's reply in full, for the voice: everything rich.ts makes of it (prose, every row of a table,
// steps, links as numbers, code only as its beginning), with no id, path or address left in it (P-8), in parts
// that each fit one answer of a tool.
import type { Handles } from "./handles";
import { readableReply } from "./rich";
import { scrub } from "./spoken";

/** The most characters in a part. */
export const PART_MAX = 3500;
/**
 * The most a part takes as the content of a JSON string, where a quote, a backslash or a line end takes two
 * characters and a control character six. A tool's answer is JSON with a limit of its own; this leaves it room
 * for what it puts around the part.
 */
export const PART_JSON_MAX = 3800;
/** How much of a reply is read. Nobody listens to more, and it bounds the work a reply can ask of the server. */
export const REPLY_MAX = 100_000;

const REST_LEFT_OUT = "(The reply goes on from here. It is too long to read whole, so the rest was left out.)";

function jsonLength(text: string): number {
  return JSON.stringify(text).length - 2;
}

/** `end`, or one less when a cut there would go through the two halves of one character, an emoji for one. */
function wholeCharacter(text: string, end: number): number {
  const last = text.charCodeAt(end - 1);
  return last >= 0xd800 && last <= 0xdbff ? end - 1 : end;
}

/** How many characters of `text`, from its start, fit one part. Six hundred always do. */
function fitting(text: string): number {
  const most = Math.min(text.length, PART_MAX);
  if (jsonLength(text.slice(0, most)) <= PART_JSON_MAX) return most;
  // Between a length that fits and one that does not, halved until they are neighbours.
  let fits = 0;
  let tooLong = most;
  while (tooLong - fits > 1) {
    const middle = Math.floor((fits + tooLong) / 2);
    if (jsonLength(text.slice(0, middle)) <= PART_JSON_MAX) fits = middle;
    else tooLong = middle;
  }
  return fits;
}

/** `text` in parts that each fit, cut at a line's end where there is one, else between words. */
function inParts(text: string): string[] {
  const out: string[] = [];
  let rest = text;
  for (let room = fitting(rest); room < rest.length; room = fitting(rest)) {
    let cut = rest.lastIndexOf("\n", room);
    // A break in the first half would leave most of the part empty: cut later, inside the line or the word.
    if (cut < room / 2) cut = rest.lastIndexOf(" ", room);
    if (cut < room / 2) cut = wholeCharacter(rest, room);
    const part = rest.slice(0, cut).trimEnd();
    if (part !== "") out.push(part);
    rest = rest.slice(cut).trimStart();
  }
  if (rest !== "") out.push(rest);
  return out;
}

/**
 * The reply `text` (Markdown, as the thread's agent wrote it) as the parts the voice is given one at a time:
 * each at most PART_MAX characters and PART_JSON_MAX as JSON. `handles` are the session's, so a link has the
 * same number in every part and every reply. A reply with nothing to read has no parts; one longer than
 * REPLY_MAX is read that far, and its last part says that the rest was left out (C-10).
 */
export function replyParts(text: string, handles: Handles): string[] {
  const whole = text.length <= REPLY_MAX;
  const read = scrub(readableReply(whole ? text : text.slice(0, wholeCharacter(text, REPLY_MAX)), handles));
  return inParts(whole ? read : `${read}\n\n${REST_LEFT_OUT}`);
}
