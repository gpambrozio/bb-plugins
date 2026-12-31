/**
 * A thread's reply in full, as text the voice model can use: bb's ```ui blocks (cards, tables, metrics,
 * steps, …) flattened to lines and rows, other code blocks kept as their beginning and marked, and every
 * link numbered, so the model can name what is in a table and a link by its number, and never sees an address.
 *
 * A ```ui block is a small expression language: calls (`Card("Title", [ … ])`, `Table(headers, rows,
 * source: "…")`, `Metric(label, value, detail, tone: "good")`), arrays, `{ key: value }` objects and strings.
 * `parseUi` reads it; a block it cannot read is given as its raw text, so nothing in it is lost.
 */
import type { Handles } from "./handles";
import { threadLink } from "./links";

export type UiValue = string | number | boolean | null | UiValue[] | UiObject | UiCall;
export interface UiObject {
  kind: "object";
  entries: Record<string, UiValue>;
}
export interface UiCall {
  kind: "call";
  name: string;
  args: UiValue[];
  named: Record<string, UiValue>;
}

class Reader {
  private at = 0;

  constructor(private readonly text: string) {}

  private space(): void {
    for (;;) {
      while (this.at < this.text.length && /\s/u.test(this.text[this.at] ?? "")) this.at += 1;
      if (this.text.startsWith("//", this.at)) {
        const end = this.text.indexOf("\n", this.at);
        this.at = end === -1 ? this.text.length : end;
        continue;
      }
      return;
    }
  }

  private fail(what: string): never {
    throw new Error(`${what} at ${this.at}`);
  }

  private peek(): string {
    this.space();
    return this.text[this.at] ?? "";
  }

  private take(char: string): boolean {
    if (this.peek() !== char) return false;
    this.at += 1;
    return true;
  }

  private expect(char: string): void {
    if (!this.take(char)) this.fail(`expected ${char}`);
  }

  /** Values to the end of the text, separated by commas or new lines. */
  all(): UiValue[] {
    const out: UiValue[] = [];
    while (this.peek() !== "") {
      out.push(this.value());
      this.take(",");
    }
    return out;
  }

  private string(): string {
    const quote = this.text[this.at] as string;
    this.at += 1;
    let out = "";
    while (this.at < this.text.length) {
      const char = this.text[this.at] as string;
      this.at += 1;
      if (char === quote) return out;
      if (char !== "\\") {
        out += char;
        continue;
      }
      const next = this.text[this.at] ?? "";
      this.at += 1;
      if (next === "n") out += "\n";
      else if (next === "t") out += "\t";
      else if (next === "u" && /^[0-9a-fA-F]{4}$/u.test(this.text.slice(this.at, this.at + 4))) {
        out += String.fromCharCode(Number.parseInt(this.text.slice(this.at, this.at + 4), 16));
        this.at += 4;
      } else out += next;
    }
    return this.fail("unterminated string");
  }

  private word(): string {
    const match = /^[A-Za-z_$][\w$.-]*/u.exec(this.text.slice(this.at));
    if (match === null) this.fail("unexpected character");
    this.at += match[0].length;
    return match[0];
  }

  /** A `name:` ahead (an object key or a named argument), taken; null when there is none. */
  private key(): string | null {
    this.space();
    const start = this.at;
    let name: string;
    const char = this.text[this.at] ?? "";
    if (char === '"' || char === "'") name = this.string();
    else if (/[A-Za-z_$]/u.test(char)) name = this.word();
    else return null;
    if (this.take(":")) return name;
    this.at = start;
    return null;
  }

  value(): UiValue {
    const char = this.peek();
    if (char === '"' || char === "'" || char === "`") return this.string();
    if (char === "[") {
      this.at += 1;
      const items: UiValue[] = [];
      while (!this.take("]")) {
        if (this.peek() === "") this.fail("unterminated array");
        items.push(this.value());
        this.take(",");
      }
      return items;
    }
    if (char === "{") {
      this.at += 1;
      // No prototype: a key named "__proto__" is a key like any other.
      const entries = Object.create(null) as Record<string, UiValue>;
      while (!this.take("}")) {
        if (this.peek() === "") this.fail("unterminated object");
        const key = this.key();
        if (key === null) this.fail("expected a key");
        entries[key] = this.value();
        this.take(",");
      }
      return { kind: "object", entries };
    }
    const number = /^-?\d+(?:\.\d+)?/u.exec(this.text.slice(this.at));
    if (number !== null) {
      this.at += number[0].length;
      return Number(number[0]);
    }
    if (!/[A-Za-z_$]/u.test(char)) this.fail("unexpected character");
    const name = this.word();
    if (this.take("(")) {
      const call: UiCall = { kind: "call", name, args: [], named: Object.create(null) as Record<string, UiValue> };
      while (!this.take(")")) {
        if (this.peek() === "") this.fail("unterminated call");
        const key = this.key();
        if (key === null) call.args.push(this.value());
        else call.named[key] = this.value();
        this.take(",");
      }
      return call;
    }
    if (name === "true") return true;
    if (name === "false") return false;
    if (name === "null" || name === "undefined") return null;
    return name;
  }
}

/** The values a ```ui block holds, or null when it is not one this can read. */
export function parseUi(source: string): UiValue[] | null {
  try {
    return new Reader(source).all();
  } catch {
    return null;
  }
}

// --- Links ------------------------------------------------------------------------------------------

/** A link as the voice is given it. Its number is the session's (L-1), so it is the same in every reply. */
function ref(url: string, handles: Handles): string {
  return `[link ${handles.link(url)}]`;
}

/** How deep parentheses may nest inside an address and still be read as part of it. */
const PAREN_DEPTH = 6;

/**
 * Characters of `char` (a regex character class with no parentheses; `inner` inside parentheses) and parentheses
 * balanced inside them, nested up to `PAREN_DEPTH` deep: an OData `$filter=startswith(tolower(Name),'a')` once
 * ended at its first ")".
 */
function balancedRun(char: string, inner: string = char): string {
  let group = String.raw`\(${inner}*\)`;
  for (let depth = 1; depth < PAREN_DEPTH; depth += 1) group = String.raw`\((?:${inner}|${group})*\)`;
  return String.raw`(?:${char}|${group})`;
}

/**
 * A bare address in text: balanced parentheses stay in it (`Widget_(v2)`, nested ones too), an unbalanced ")" or
 * trailing punctuation does not ("(see https://x.org/a).").
 */
// Inside parentheses an apostrophe is part of the address (`startswith(tolower(Name),'a')`), and so is one between
// two of its characters (`/wiki/Flannery_O'Connor`); one with nothing of the address after it is a closing quote,
// so a link quoted in the text keeps its quotes out.
const URL_CHAR = "[^\\s<>\"'`()[\\]]";
const URL_IN_TEXT = new RegExp(String.raw`\bhttps?:\/\/${balancedRun(`(?:${URL_CHAR}|'(?=[^\\s<>"'\`()[\\].,;:!?]))`, "[^\\s<>\"`()[\\]]")}+`, "gu");
/**
 * A character of the text a link or an image is on: no bracket, or a pair of brackets with none inside. A text
 * that may hold any "[" is read to the end of the reply for every "[" that nothing closes.
 */
const LABEL_CHAR = String.raw`(?:[^\][]|\[[^\][]*\])`;
/** A Markdown link's destination and an image's: parentheses balanced inside, as CommonMark allows. */
const MD_DESTINATION = balancedRun(String.raw`[^()\s]`);
const MD_LINK = new RegExp(String.raw`\[(${LABEL_CHAR}+)\]\((https?:\/\/${MD_DESTINATION}+)(?:\s+"[^"]*")?\)`, "gu");
const MD_IMAGE = new RegExp(String.raw`!\[(${LABEL_CHAR}*)\]\(${balancedRun("[^()]")}*\)`, "gu");
const MD_THREAD_LINK = new RegExp(String.raw`\[(${LABEL_CHAR}+)\]\(@thread:(thr_[A-Za-z0-9]+)(?:#msg=(\d+))?\)`, "gu");
/** An address in angle brackets. */
const ANGLE_LINK = /<(https?:\/\/[^<>\s]+)>/gu;
/** Punctuation that ends a sentence, not the address before it. */
const URL_TRAIL = ".,;:!?";
const THREAD_MENTION = /@thread:(thr_[A-Za-z0-9]+)(?:#msg=(\d+))?/gu;

/** Plain text with its URLs and thread mentions replaced by numbered links. */
function linked(text: string, handles: Handles): string {
  return text
    .replace(URL_IN_TEXT, (match) => {
      // Counted back from the end. A pattern for "punctuation, then the end" reads a long run of it in the middle
      // of an address again from each of its characters.
      let end = match.length;
      while (URL_TRAIL.includes(match[end - 1] ?? "")) end -= 1;
      return `${ref(match.slice(0, end), handles)}${match.slice(end)}`;
    })
    .replace(THREAD_MENTION, (_match, id: string, msg: string | undefined) => `a thread ${ref(threadLink(id, msg), handles)}`);
}

// --- Flattening -------------------------------------------------------------------------------------

/** Most of one code block that is kept. */
const CODE_MAX = 600;

function scalar(value: UiValue, handles: Handles): string {
  if (value === null) return "";
  if (typeof value === "string") return linked(value.replace(/\s+/gu, " ").trim(), handles);
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return inline(value, handles);
}

/** A value on one line. */
function inline(value: UiValue, handles: Handles): string {
  if (value === null || typeof value !== "object") return scalar(value, handles);
  if (Array.isArray(value)) return value.map((item) => inline(item, handles)).filter((part) => part !== "").join("; ");
  if (value.kind === "object") return objectLine(value, handles);
  return lines(value, handles).join(" ");
}

const LEAD_KEYS = ["title", "label", "name", "text"];

function objectLine(value: UiObject, handles: Handles): string {
  const entries = Object.entries(value.entries).filter(([, entry]) => entry !== null && entry !== "");
  const lead = entries.find(([key]) => LEAD_KEYS.includes(key));
  const rest = entries.filter((entry) => entry !== lead);
  const head = lead === undefined ? "" : inline(lead[1], handles);
  const tail = rest.map(([key, entry]) => (key === "detail" || key === "description" ? inline(entry, handles) : `${key} ${inline(entry, handles)}`));
  if (head === "") return tail.join("; ");
  return tail.length === 0 ? head : `${head} (${tail.join("; ")})`;
}

function bullet(text: string): string {
  return `- ${text}`;
}

function table(call: UiCall, handles: Handles): string[] {
  const [headers, rows] = call.args;
  const heads = Array.isArray(headers) ? headers.map((head) => scalar(head, handles)) : [];
  const out: string[] = [];
  const title = call.named.title ?? (typeof headers === "string" ? headers : null);
  if (typeof title === "string") out.push(`${scalar(title, handles)}:`);
  const body = Array.isArray(rows) ? rows : Array.isArray(headers) && heads.length === 0 ? headers : [];
  body.forEach((row, index) => {
    const cells = Array.isArray(row) ? row : [row];
    const parts = cells
      .map((cell, column) => {
        const text = inline(cell, handles);
        if (text === "") return "";
        const head = heads[column] ?? "";
        return head === "" ? text : `${head}: ${text}`;
      })
      .filter((part) => part !== "");
    out.push(bullet(`Row ${index + 1}: ${parts.join("; ")}`));
  });
  return out;
}

/** Which named arguments are said after a call's own content. */
const TRAILING = ["source", "note", "caption", "footer"];

/** A call's lines: cards and rows give their children, tables a row per line, the rest one line each. */
function callLines(call: UiCall, handles: Handles): string[] {
  const name = call.name.replace(/^.*\./u, "");
  const out: string[] = [];
  const children = (value: UiValue | undefined): string[] => (value === undefined ? [] : lines(value, handles));
  switch (name) {
    case "Table":
      out.push(...table(call, handles));
      break;
    case "Metric":
    case "Stat":
    case "KPI": {
      const [label, value, detail] = call.args.map((arg) => inline(arg, handles));
      const tone = typeof call.named.tone === "string" ? call.named.tone : null;
      const extra = [detail, tone === null || tone === "neutral" ? undefined : tone].filter((part) => part !== undefined && part !== "");
      out.push(bullet(`${label ?? ""}: ${value ?? ""}${extra.length === 0 ? "" : ` (${extra.join("; ")})`}`));
      break;
    }
    case "Code": {
      const [code] = call.args;
      const language = typeof call.named.language === "string" ? call.named.language : null;
      out.push(...codeLines(typeof code === "string" ? code : inline(code ?? null, handles), language));
      break;
    }
    case "Link":
    case "Button": {
      const [label, target] = call.args;
      const url = typeof target === "string" ? target : typeof call.named.url === "string" ? call.named.url : typeof call.named.href === "string" ? call.named.href : null;
      const text = inline(label ?? null, handles);
      out.push(url !== null && /^https?:\/\//u.test(url) ? `${text} ${ref(url, handles)}` : text);
      break;
    }
    default: {
      // Cards, rows, columns, lists, steps, timelines and anything new: a title line, then the content.
      const [first, ...rest] = call.args;
      const nested = (value: UiValue) => Array.isArray(value) || (typeof value === "object" && value !== null);
      if (first !== undefined && !nested(first)) {
        const title = inline(first, handles);
        if (title !== "") out.push(name === "Card" || name === "Section" ? `${title}:` : `${name}: ${title}`);
        for (const arg of rest) out.push(...children(arg));
      } else for (const arg of call.args) out.push(...children(arg));
    }
  }
  for (const [key, value] of Object.entries(call.named)) {
    if (TRAILING.includes(key)) out.push(`(${key}: ${inline(value, handles)})`);
    else if (Array.isArray(value)) out.push(...children(value));
  }
  return out;
}

function lines(value: UiValue, handles: Handles): string[] {
  if (value === null) return [];
  if (Array.isArray(value)) return value.flatMap((item) => (typeof item === "object" && item !== null && !Array.isArray(item) && item.kind === "object" ? [bullet(objectLine(item, handles))] : lines(item, handles)));
  if (typeof value === "object") return value.kind === "object" ? [bullet(objectLine(value, handles))] : callLines(value, handles);
  const text = scalar(value, handles);
  return text === "" ? [] : [text];
}

function codeLines(code: string, language: string | null): string[] {
  const kept = code.length > CODE_MAX ? `${code.slice(0, CODE_MAX)}\n…(${code.length - CODE_MAX} more characters)` : code;
  return [`Code${language === null || language === "" ? "" : ` (${language})`}, not to be read aloud:`, kept];
}

/** A ```ui block as lines: its content when it parses, else its raw text (links still numbered). */
export function flattenUi(source: string, handles: Handles): string[] {
  const raw = (): string[] => ["(A card bb shows; its raw text:)", linked(source.trim(), handles)];
  const values = parseUi(source);
  if (values === null) return raw();
  try {
    return values.flatMap((value) => lines(value, handles));
  } catch (error) {
    // A block nested a few thousand deep parses, and then overflows the stack here, where a level takes more of
    // it. Nothing else is caught.
    if (error instanceof RangeError) return raw();
    throw error;
  }
}

// --- A whole reply ----------------------------------------------------------------------------------

/** `text` without its HTML comments. One that is never closed is kept. */
function withoutComments(text: string): string {
  let out = "";
  let at = 0;
  for (;;) {
    const start = text.indexOf("<!--", at);
    const end = start === -1 ? -1 : text.indexOf("-->", start + 4);
    if (end === -1) return out + text.slice(at);
    out += text.slice(at, start);
    at = end + 3;
  }
}

/** The start of a line that opens a code block: indentation, three or more backticks or tildes, and a language. */
const FENCE_OPENING = /([ \t]*)(`{3,}|~{3,})[ \t]*([\w+-]*)/y;

/**
 * Whether the line of `text` from `start` to `end` closes the code block that `fence` opened: the same fence,
 * after the opening's indentation or none, with only spaces after it.
 */
function closesFence(text: string, start: number, end: number, indent: string, fence: string): boolean {
  const from = indent !== "" && text.startsWith(indent, start) ? start + indent.length : start;
  if (!text.startsWith(fence, from)) return false;
  for (let at = from + fence.length; at < end; at += 1) {
    if (text[at] !== " " && text[at] !== "\t") return false;
  }
  return true;
}

/**
 * `text` with every fenced code block replaced by what `block` makes of its language and its body. A block
 * opens on a line that another line follows, and runs to the first later line that closes it, or to the end of
 * the text.
 *
 * It is read line by line. One pattern for a whole block read a long line of backticks, or a long word after a
 * fence, again for each of its characters when no line followed it.
 */
function replaceFences(text: string, block: (language: string, body: string) => string): string {
  const out: string[] = [];
  /** Where what is not yet in `out` starts, and where the line now looked at starts. */
  let kept = 0;
  let at = 0;
  for (;;) {
    const lineEnd = text.indexOf("\n", at);
    if (lineEnd === -1) break;
    FENCE_OPENING.lastIndex = at;
    const opening = FENCE_OPENING.exec(text);
    if (opening === null) {
      at = lineEnd + 1;
      continue;
    }
    const [, indent = "", fence = "", language = ""] = opening;
    const bodyStart = lineEnd + 1;
    let bodyEnd = text.length;
    let blockEnd = text.length;
    // From the first line after the opening: a block may be empty, and what follows it is not its body.
    for (let lineStart = bodyStart; ; ) {
      const next = text.indexOf("\n", lineStart);
      const end = next === -1 ? text.length : next;
      if (closesFence(text, lineStart, end, indent, fence)) {
        // The body ends before the line end in front of the closing line; an empty block has neither.
        bodyEnd = Math.max(bodyStart, lineStart - 1);
        blockEnd = end;
        break;
      }
      if (next === -1) break;
      lineStart = next + 1;
    }
    out.push(text.slice(kept, at), block(language, text.slice(bodyStart, bodyEnd)));
    kept = blockEnd;
    // The closing line's own end stays in the text; the next line is looked at.
    at = blockEnd < text.length ? blockEnd + 1 : blockEnd;
  }
  out.push(text.slice(kept));
  return out.join("");
}

/**
 * A reply in full, as text: ```ui blocks flattened, other code blocks kept as their beginning and marked,
 * Markdown links and bare URLs replaced by "[link N]", images by their alt text, emphasis marks dropped; lines
 * kept. `handles` are the session's, so a link keeps its number across reads.
 */
export function readableReply(markdown: string, handles: Handles): string {
  const blocks: string[] = [];
  const hold = (text: string) => {
    blocks.push(text);
    return `\u0000${blocks.length - 1}\u0000`;
  };
  // U+0000 marks where a held block goes back, so the reply itself may hold none: it could name a block of its
  // own, as often as it liked.
  let text = replaceFences(markdown.replace(/\u0000/gu, "").replace(/\r\n?/gu, "\n"), (language, body) =>
    hold(language.toLowerCase() === "ui" ? flattenUi(body, handles).join("\n") : codeLines(body.replace(/\n$/u, ""), language === "" ? null : language).join("\n")),
  );
  text = withoutComments(text)
    .replace(MD_IMAGE, (_all, alt: string) => (alt.trim() === "" ? "" : `(image: ${alt.trim()})`))
    .replace(MD_THREAD_LINK, (_all, label: string, id: string, msg: string | undefined) => `${label} ${ref(threadLink(id, msg), handles)}`)
    // A destination may hold balanced parentheses (`Widget_(v2)`, nested too), as CommonMark allows.
    .replace(MD_LINK, (_all, label: string, url: string) => `${label} ${ref(url, handles)}`)
    .replace(ANGLE_LINK, (_all, url: string) => ref(url, handles));
  return linked(text, handles)
    .replace(/(\*\*|__|~~)(.+?)\1/gu, "$2")
    .replace(/^\s{0,3}#{1,6}\s+/gmu, "")
    // Not a pattern for spaces before a line's end: it reads a long run of spaces again from each one of them.
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .replace(/\n{3,}/gu, "\n\n")
    .replace(/\u0000(\d+)\u0000/gu, (_all, index: string) => blocks[Number(index)] ?? "")
    .trim();
}
