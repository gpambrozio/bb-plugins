// The action catalog (ACT-3): the direct actions the voice can propose, as data. Each entry says what a proposal
// of it must name; beside the entries stand each one's read-back in the PRD's words (CF-2), the limits on its
// text, and the search the voice model looks an action up with. Nothing here acts, and nothing changes an entry.
import { cut, plain } from "../reading/spoken";
import type { ActionId, CatalogEntry } from "./types";

/** CF-1: the most characters of a message or of a new thread's request. */
export const TEXT_MAX = 4000;
/** The most characters of a new title, which is one line. */
export const TITLE_MAX = 200;
/** A project's name is cut for speech where the briefing cuts it. */
const PROJECT_NAME_MAX = 40;

function entry(id: ActionId, name: string, description: string, needs: CatalogEntry["needs"], verb: string): CatalogEntry {
  // ACT-5: frozen, so that no code that is handed an entry can make it another kind or loosen what it needs.
  return Object.freeze({ id, name, description, kind: "direct", needs: Object.freeze(needs), verb });
}

const ON_THREAD = { thread: true, project: false, text: "none" } as const;

export const CATALOG: readonly CatalogEntry[] = Object.freeze([
  entry("send", "Send a message", "Sends a message to a thread's agent. It waits for a running turn to end where bb lets it.", { ...ON_THREAD, text: "message" }, "send"),
  entry("start", "Start a thread", "Starts a new thread in a project, with the project's defaults and the request as its first message.", { thread: false, project: true, text: "request" }, "start"),
  entry("stop", "Stop a thread", "Stops the thread's work.", { ...ON_THREAD }, "stop"),
  entry("rename", "Rename a thread", "Gives a thread a new title.", { ...ON_THREAD, text: "title" }, "rename"),
  entry("pin", "Pin a thread", "Pins a thread to the top of the list.", { ...ON_THREAD }, "pin"),
  entry("unpin", "Unpin a thread", "Takes a thread's pin away.", { ...ON_THREAD }, "unpin"),
  entry("mark_read", "Mark a thread as read", "Marks a thread as read.", { ...ON_THREAD }, "mark"),
  entry("mark_unread", "Mark a thread as unread", "Marks a thread as unread.", { ...ON_THREAD }, "mark"),
]);

/** The entry of that id, as the voice model wrote it; null for anything that is not in the catalog. */
export function entryOf(id: string): CatalogEntry | null {
  const wanted = id.trim().toLowerCase();
  return CATALOG.find((each) => each.id === wanted) ?? null;
}

/** A project as a sentence names it: its name made plain and cut, as the briefing says it. */
export function spokenProject(name: string): string {
  const project = plain(name);
  return project === "" ? "an unnamed project" : cut(project, PROJECT_NAME_MAX);
}

/** The text as the end of a sentence: whole, with a full stop only where it does not end one itself. */
export function asSentence(text: string): string {
  return /[.!?…]$/.test(text) ? text : `${text}.`;
}

/** What a read-back names: the thread and the project as they are said, and the text whole. */
export interface ReadBackOf {
  thread: string | null;
  project: string;
  text: string | null;
}

const READ_BACKS: Record<ActionId, (of: ReadBackOf) => string> = {
  send: (of) => `The message is: ${asSentence(of.text ?? "")} Send it to ${of.thread} in ${of.project}?`,
  start: (of) => `The request is: ${asSentence(of.text ?? "")} Start it as a new thread in ${of.project}?`,
  stop: (of) => `Stop ${of.thread} in ${of.project}?`,
  rename: (of) => `Rename ${of.thread} in ${of.project} to ${of.text}?`,
  pin: (of) => `Pin ${of.thread} in ${of.project}?`,
  unpin: (of) => `Unpin ${of.thread} in ${of.project}?`,
  mark_read: (of) => `Mark ${of.thread} in ${of.project} as read?`,
  mark_unread: (of) => `Mark ${of.thread} in ${of.project} as unread?`,
};

/** CF-2: the read-back of an action, word for word. It is the last thing said before the user's yes. */
export function readBack(action: ActionId, of: ReadBackOf): string {
  return READ_BACKS[action](of);
}

/** Whatever ends a line: the two line breaks, the next-line control, and the line and paragraph separators. */
const LINE_END = /[\r\n\u{85}\u{2028}\u{2029}]/u;
/** Characters nobody hears: those that only control and those that only format (a bidi override, a zero-width space). */
const UNSAID = /[\p{Cc}\p{Cf}]/u;
/** The same, but for the line break and the tab, which a message may hold. */
const UNSAID_IN_LINES = /(?![\r\n\t])[\p{Cc}\p{Cf}]/u;

/**
 * CF-1: why a proposal's text cannot be taken, as a sentence for the voice; null when it can. The yes is to what
 * was heard, and the read-back is compared with what was said by its letters and digits alone. So a text must
 * hold some, and nothing that is written and never said.
 */
export function textRefusal(needs: CatalogEntry["needs"]["text"], text: string): string | null {
  if (needs === "none") return null;
  const title = needs === "title";
  if (text === "") return title ? "That needs the new title." : `That needs the words of the ${needs}.`;
  if (text.length > (title ? TITLE_MAX : TEXT_MAX)) return title ? "That title is too long: the most is 200 characters." : `That ${needs} is too long: the most is 4,000 characters.`;
  // What is written is what was read (ACT-6), and a title is read as one line.
  if (title && LINE_END.test(text)) return "A title is one line.";
  if ((title ? UNSAID : UNSAID_IN_LINES).test(text)) return `That ${needs} holds a character that cannot be said aloud: word it in plain text.`;
  return /[\p{L}\p{N}]/u.test(text) ? null : `That ${needs} has no letter or digit in it, so there is nothing to read back.`;
}

/** What a request for each action sounds like. A stem, so that "renaming" and "renamed" are found too. */
const ASKED_AS: Record<ActionId, RegExp> = {
  send: /\b(?:send|tell|messag|say|ask|repl)/i,
  start: /\b(?:start|new thread|creat|spawn|kick off)/i,
  stop: /\b(?:stop|halt|interrupt|cancel)/i,
  rename: /\b(?:renam|retitl|title|call it)/i,
  pin: /\bpin/i,
  unpin: /\bunpin|\bremove (?:the|its|that) pin/i,
  mark_read: /\b(?:mark|read|seen)\b/i,
  mark_unread: /\b(?:mark|unread|unseen)\b/i,
};

/** ACT-2: what only an agent with the tools can do. Stems again; they are no call to bb, only words to hear. */
const AGENTS_ONLY = /\b(?:archiv|delet|merg|approv|grant|ship|releas|deploy)/i;

/** What the voice model is told when it looked for an action that only an agent can do. */
export const HAND_OVER_LATER =
  "Archiving, deleting, merging, approving, shipping, releasing and deploying are done by an agent with the tools for it, never by the voice. Handing such a request over to an agent comes in a later version: if that is what the user asked for, tell them it cannot be done by voice yet.";

/**
 * ACT-4: the entries a request is about, in the catalog's order. `later` says that it names what is handed
 * over to an agent, which this version cannot do yet. Both can be true: the words may be a thread's title
 * ("rename the release thread"), and nothing here reads them for more than that. It changes nothing.
 */
export function findActions(query: string): { entries: CatalogEntry[]; later: boolean } {
  return { entries: CATALOG.filter((each) => ASKED_AS[each.id].test(query)), later: AGENTS_ONLY.test(query) };
}

/** How an entry is proposed, for the voice model: what the propose tool must be given. */
export function howToPropose(each: CatalogEntry): string {
  const target = each.needs.thread ? "the thread's handle" : "the project's name";
  const text = { none: "", message: " and the message as text", request: " and the request as text", title: " and the new title as text" }[each.needs.text];
  return `Propose it as "${each.id}" with ${target}${text}.`;
}
