/**
 * The debug log: everything that happened with the voice agent since the user last tapped Talk, in order
 * and timed, for the debug view (`app/debug.tsx`) the owner tunes the loop with. The standing instructions
 * and the session the call was made with, every item put in the call's conversation, what the user said
 * and what the voice said (the transcripts), tool calls and their answers, each message sent to a thread as
 * it went, each question read and answered, announcements, interruptions, errors and the session's
 * own events, and each run of the owner's voice hook on their machine (never its output).
 *
 * - **Local only.** The live session's log is in this server's memory, and each entry is also written to the
 *   plugin's own SQLite on this machine (`debug-store.ts`), which keeps the last five sessions across reloads,
 *   restarts and updates. Both are read through client-only RPCs (`debug.log`, `debug.sessions`: bb's app, or
 *   its command line on this bb, never another plugin); nothing here is published or put in the plugin log.
 * - **No credential.** Every text passes through `scrub` (the token's patterns from `redact`, API keys and
 *   other token shapes, secret-named fields and URL parameters) before it is kept. The token itself never
 *   reaches the session, so it cannot reach the log.
 * - **Bounded.** At most `DEBUG_MAX_ENTRIES` entries of at most `DEBUG_MAX_TEXT` characters each, and at most
 *   `DEBUG_MAX_SESSION_CHARS` characters in all; past either cap the oldest entries go, apart from the
 *   briefings.
 */
import { z } from "zod";

import { redact } from "./openai-call";
import type { DebugSessionInfo, DebugSink } from "./debug-store";

export const DEBUG_MAX_ENTRIES = 2_000;
export const DEBUG_MAX_TEXT = 24_000;
/** A session's titles and texts together: about a megabyte, so five kept sessions stay a few megabytes. */
export const DEBUG_MAX_SESSION_CHARS = 1_000_000;
/** Entries per page: the view reads again at once while `more` says there are others. */
export const DEBUG_PAGE_ENTRIES = 200;

/** What an entry is about; the view colours and filters by it. */
export const DEBUG_KINDS = [
  "session",
  "briefing",
  "context",
  "heard",
  "said",
  "tool-call",
  "tool-result",
  "to-thread",
  "question",
  "link",
  "announce",
  "interrupted",
  "turn",
  "hook",
  "error",
] as const;
export type DebugKind = (typeof DEBUG_KINDS)[number];

export interface DebugEntry {
  seq: number;
  /** Epoch milliseconds. */
  at: number;
  kind: DebugKind;
  title: string;
  text?: string;
}

export interface DebugPage {
  /** The session the log is of; null before the first Talk since the plugin loaded. */
  sessionId: string | null;
  startedAt: number | null;
  /** Entries after the `afterSeq` asked for, oldest first, at most `DEBUG_PAGE_ENTRIES`. */
  entries: DebugEntry[];
  /** More entries follow the last one here. */
  more: boolean;
  /** How many entries the cap has dropped so far. */
  dropped: number;
  /**
   * The oldest seq still kept, of the briefings and of the other entries: the cap drops each kind oldest first,
   * so a reader drops anything older it still shows (`app/debug-view.ts`, `mergePage`). Past the last seq when
   * none of that kind is kept.
   */
  keptFrom: KeptFrom;
  /** The session is still going here, so its log can grow. */
  live: boolean;
}

export interface KeptFrom {
  briefing: number;
  other: number;
}

/** `KeptFrom` for the entries kept, `next` (the seq after the last) for a kind with none. */
export function keptFrom(kept: readonly Pick<DebugEntry, "seq" | "kind">[], next: number): KeptFrom {
  const from: KeptFrom = { briefing: next, other: next };
  for (const entry of kept) {
    const key = entry.kind === "briefing" ? "briefing" : "other";
    from[key] = Math.min(from[key], entry.seq);
  }
  return from;
}

/** A field or variable whose name says it holds a secret. */
const SECRET_NAME = String.raw`[A-Za-z0-9_-]*(?:api[_-]?key|apikey|token|secret|password|passwd|credential|authorization|cookie)[A-Za-z0-9_-]*`;
/** The same, as a whole key of structured data: its value goes whatever it holds (astra review pass 5, finding 26). */
const SECRET_KEY = new RegExp(String.raw`^${SECRET_NAME}$`, "iu");

/** A quoted value, in double or single quotes, escapes kept inside. */
const QUOTED = String.raw`(?:"(?:[^"\\\n]|\\.)*"|'[^'\n]*')`;
/** A value in escaped quotes, as it reads once printed inside a JSON string: `\"…\"`. */
const ESCAPED_QUOTED = String.raw`\\"(?:[^"\\]|\\[^"])*?\\"`;

/**
 * A header that carries a credential whatever its scheme: `Authorization`, `Proxy-Authorization`, `Cookie`,
 * `Set-Cookie`, and `X-…-Token`/`-Key`/`-Secret`/`-Auth` and `Api-Key`, written `Name: value` or `Name=value`.
 */
const CREDENTIAL_HEADER_NAME = String.raw`(?:proxy-)?authorization|(?:set-)?cookie|x-[a-z0-9-]*(?:token|key|secret|auth)[a-z0-9-]*|api-key`;
/**
 * Such a header inside quotes (`-H "Cookie: …"`, or escaped `\"Cookie: …\"`): its value runs to the closing quote,
 * so what follows the quotes stays.
 */
const QUOTED_CREDENTIAL_HEADER = new RegExp(String.raw`(\\?["'])(${CREDENTIAL_HEADER_NAME})(\s*[:=]\s*)(?:(?!\1)[^\r\n])+`, "giu");
/**
 * Such a header anywhere else: its value runs to the end of the line, quotes and all (a quoted `Set-Cookie`
 * value once ended the match at its first quote, astra review pass 5, finding 26), or to an escaped line break
 * (`\n` inside a JSON string).
 */
const CREDENTIAL_HEADER = new RegExp(String.raw`(?<![\w"'\\-])(${CREDENTIAL_HEADER_NAME})(\s*[:=]\s*)(?:[^\r\n\\]|\\(?![nr]))+`, "giu");

const RECORD_NAME_TEXT = String.raw`"(?:name|key|header|field)"\s*:\s*"(?:${SECRET_NAME}|${CREDENTIAL_HEADER_NAME})"`;
const RECORD_VALUE_TEXT = String.raw`"(?:value|values|content)"\s*:\s*`;
const SECRET_RECORD_NAME_FIRST = new RegExp(String.raw`(${RECORD_NAME_TEXT}\s*,\s*${RECORD_VALUE_TEXT})"(?:[^"\\]|\\.)*"`, "giu");
const SECRET_RECORD_VALUE_FIRST = new RegExp(String.raw`(${RECORD_VALUE_TEXT})"(?:[^"\\]|\\.)*"(\s*,\s*${RECORD_NAME_TEXT})`, "giu");

/**
 * Removes anything credential-shaped: bearer headers, JWTs, `ek_` secrets, OpenAI, GitHub, Slack, AWS and
 * Google keys, and the values of secret-named JSON fields, `NAME=value` and `NAME: value` assignments (quoted
 * or not, or in escaped quotes: `PASSWORD="…"` once passed untouched, review pass 3, and `password: value` and a
 * JSON-escaped one in astra pass 3), `--name value` options and URL parameters.
 */
export function scrub(text: string): string {
  return redact(text)
    .replace(/\bsk-[A-Za-z0-9_-]{12,}/gu, "sk-[redacted]")
    .replace(/\b(gh[pousr]_|github_pat_)[A-Za-z0-9_]{20,}/gu, "$1[redacted]")
    .replace(/\b(xox[abprs]-)[A-Za-z0-9-]{10,}/gu, "$1[redacted]")
    .replace(/\b(AKIA|ASIA)[0-9A-Z]{16}\b/gu, "$1[redacted]")
    .replace(/\bAIza[0-9A-Za-z_-]{35}/gu, "AIza[redacted]")
    .replace(new RegExp(String.raw`("${SECRET_NAME}"\s*:\s*)"(?:[^"\\]|\\.)*"`, "giu"), '$1"[redacted]"')
    // A header record printed as text, its name before or after its value: `"name": "Cookie", "value": "…"`.
    .replace(SECRET_RECORD_NAME_FIRST, '$1"[redacted]"')
    .replace(SECRET_RECORD_VALUE_FIRST, '$1"[redacted]"$2')
    .replace(new RegExp(String.raw`([?&]${SECRET_NAME}=)[^&#\s"']+`, "giu"), "$1[redacted]")
    .replace(new RegExp(String.raw`\b(${SECRET_NAME}\s*[=:]\s*)(?:${ESCAPED_QUOTED}|${QUOTED})`, "giu"), "$1[redacted]")
    .replace(new RegExp(String.raw`(--${SECRET_NAME}[=\s]+)(?:${ESCAPED_QUOTED}|${QUOTED}|[^\s"']+)`, "giu"), "$1[redacted]")
    .replace(new RegExp(String.raw`\b(${SECRET_NAME}\s*=\s*)(?!\[redacted\])[^\s"'&\\]+`, "giu"), "$1[redacted]")
    // `password: value`, as YAML and config files write it unquoted (astra review pass 3, finding 10).
    .replace(new RegExp(String.raw`\b(${SECRET_NAME}\s*:\s*)(?!\[redacted\]|["'\\]|(?:Bearer|Basic|Token)\s)[^\s"'&,;\\]+`, "giu"), "$1[redacted]")
    // A credential header's whole value, whatever its scheme or case (`Authorization: Basic …` once reached the
    // kept log, astra review pass 4, finding 26): to the end of its line, or of its quotes.
    .replace(QUOTED_CREDENTIAL_HEADER, "$1$2$3[redacted]")
    .replace(CREDENTIAL_HEADER, "$1$2[redacted]")
    // The other ways a Basic credential is written: a URL's `user:password@`, and curl's `-u user:password`.
    .replace(/\b([a-z][a-z0-9+.-]*:\/\/[^\s/?#@:"'<>]+:)[^\s/?#@"'<>]+@/giu, "$1[redacted]@")
    .replace(/((?:^|\s)(?:-u|--user|--proxy-user)(?:\s+|=))(?:"[^"\n]*"|'[^'\n]*'|[^\s"']+)/gmu, "$1[redacted]");
}


/** The most JSON values looked for in one text: each try reads to its closing bracket. */
const EMBEDDED_TRIES = 200;

/**
 * Where the JSON value starting at `text[start]` (a `{` or a `[`) ends, by its brackets outside its strings; -1 when
 * it does not close.
 */
function jsonEnd(text: string, start: number): number {
  let depth = 0;
  let quoted = false;
  for (let i = start; i < text.length; i += 1) {
    const char = text[i];
    if (quoted) {
      if (char === "\\") i += 1;
      else if (char === '"') quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === "{" || char === "[") depth += 1;
    else if (char === "}" || char === "]") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/**
 * `text` with each JSON object or array in it (a capture pasted in a reply, say) scrubbed as data, the way a JSON
 * text is: a record's value goes with its credential name, and a cookie list whole. Read as text only, a request's
 * cookie list kept its session value when the reply sat as a string in a tool's answer (astra review pass 7, finding
 * 26).
 */
function scrubEmbedded(text: string): string {
  let out = "";
  let from = 0;
  let at = text.search(/[{[]/u);
  for (let tries = 0; at !== -1 && tries < EMBEDDED_TRIES; tries += 1) {
    const end = jsonEnd(text, at);
    const parsed = end === -1 ? null : parseJson(text.slice(at, end + 1));
    let resume = at + 1;
    if (typeof parsed === "object" && parsed !== null) {
      out += text.slice(from, at) + JSON.stringify(scrubDeep(parsed), null, text.slice(at, end + 1).includes("\n") ? 2 : undefined);
      from = end + 1;
      resume = end + 1;
    }
    const next = text.slice(resume).search(/[{[]/u);
    at = next === -1 ? -1 : resume + next;
  }
  return out + text.slice(from);
}

/** `text` parsed as JSON; null when it is not. */
function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** `value` with every string in it scrubbed, keys included, and everything under a secret-named key redacted. */
function scrubDeep(value: unknown): unknown {
  if (typeof value === "string") return scrub(scrubEmbedded(value));
  if (Array.isArray(value)) return value.map(scrubDeep);
  if (typeof value === "object" && value !== null) {
    // A header record (`{ name: "Cookie", value: "…" }`, as a browser's network capture lists headers and cookies):
    // its value goes when its name is a credential's (astra review pass 6, finding 26).
    const secretRecord = isSecretRecord(value as Record<string, unknown>);
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [scrub(key), SECRET_KEY.test(key) || CREDENTIAL_KEY.test(key) || (secretRecord && RECORD_VALUE.test(key)) ? redactAll(item) : scrubDeep(item)]),
    );
  }
  return value;
}

/** The keys a name/value record keeps its name and its value under. */
const RECORD_NAME = /^(?:name|key|header|field)$/iu;
const RECORD_VALUE = /^(?:value|values|content)$/iu;

/** Whether `record` is a name/value pair whose name is a secret's or a credential header's. */
function isSecretRecord(record: Record<string, unknown>): boolean {
  return Object.entries(record).some(([key, name]) => RECORD_NAME.test(key) && typeof name === "string" && (SECRET_KEY.test(name.trim()) || CREDENTIAL_KEY.test(name.trim())));
}

const CREDENTIAL_KEY = new RegExp(String.raw`^(?:${CREDENTIAL_HEADER_NAME})$`, "iu");

/**
 * Every value in `value` replaced, whatever its JSON type: what a secret-named key holds, a list of cookies or a
 * nested object alike. A number goes too: a numeric `password` or PIN once came through verbatim (astra review 2,
 * pass 1, finding 7). Only null, which holds nothing, stays.
 */
function redactAll(value: unknown): unknown {
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") return "[redacted]";
  if (Array.isArray(value)) return value.map(redactAll);
  if (typeof value === "object" && value !== null) return Object.fromEntries(Object.entries(value).map(([key, item]) => [scrub(key), redactAll(item)]));
  return value;
}

/**
 * `text` scrubbed. A JSON text (a tool's answer, its arguments) is scrubbed string by string before it is
 * printed again: once printed, a quoted value's quotes are escaped (`PASSWORD=\"…\"`), which the text rules
 * do not read as quotes, and one such value once reached the kept log (astra review pass 2, finding 10).
 */
export function scrubText(text: string): string {
  const trimmed = text.trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      return scrub(JSON.stringify(scrubDeep(JSON.parse(trimmed)), null, 2));
    } catch {
      // Not JSON: scrubbed as text.
    }
  }
  return scrub(scrubEmbedded(text));
}

export class DebugLog {
  private readonly entries: DebugEntry[] = [];
  private seq = 0;
  private dropped = 0;
  private chars = 0;
  private live = true;
  private ended: number | null = null;

  constructor(
    readonly sessionId: string,
    readonly startedAt: number,
    private readonly now: () => number,
    /** Where each entry is also written, to outlive this server; none in most tests. */
    private readonly sink: DebugSink | null = null,
    private readonly place: string | null = null,
  ) {
    sink?.begin(sessionId, startedAt, place);
  }

  get isLive(): boolean {
    return this.live;
  }

  /** This session as the view's list shows it. */
  info(): DebugSessionInfo & { live: boolean } {
    return {
      id: this.sessionId,
      startedAt: this.startedAt,
      lastAt: this.entries.at(-1)?.at ?? this.startedAt,
      endedAt: this.ended,
      place: this.place,
      entries: this.entries.length,
      live: this.live,
    };
  }

  add(kind: DebugKind, title: string, text?: string): void {
    this.seq += 1;
    // A title is scrubbed as a text is, JSON in it included, before it is cut: a free-text answer in a title once kept a
    // numeric password its text had lost (astra review 2, pass 2, finding 7).
    const entry: DebugEntry = { seq: this.seq, at: this.now(), kind, title: scrub(scrubEmbedded(title)).slice(0, 300) };
    if (text !== undefined && text !== "") {
      const clean = scrubText(text);
      entry.text = clean.length > DEBUG_MAX_TEXT ? `${clean.slice(0, DEBUG_MAX_TEXT)}… (${clean.length - DEBUG_MAX_TEXT} more characters cut)` : clean;
    }
    this.entries.push(entry);
    this.chars += size(entry);
    this.sink?.append(this.sessionId, entry);
    while (this.entries.length > 1 && (this.entries.length > DEBUG_MAX_ENTRIES || this.chars > DEBUG_MAX_SESSION_CHARS)) {
      const oldest = this.entries.findIndex((item) => item.kind !== "briefing");
      const [gone] = this.entries.splice(oldest === -1 ? 0 : oldest, 1);
      if (gone === undefined) break;
      this.chars -= size(gone);
      this.dropped += 1;
      this.sink?.drop(this.sessionId, gone.seq, this.dropped);
    }
  }

  /** The session ended: the log stops growing. */
  end(): void {
    if (!this.live) return;
    this.live = false;
    this.ended = this.now();
    this.sink?.end(this.sessionId, this.ended);
  }

  page(afterSeq: number): DebugPage {
    const after = this.entries.filter((entry) => entry.seq > afterSeq);
    return {
      sessionId: this.sessionId,
      startedAt: this.startedAt,
      entries: after.slice(0, DEBUG_PAGE_ENTRIES),
      more: after.length > DEBUG_PAGE_ENTRIES,
      dropped: this.dropped,
      keptFrom: keptFrom(this.entries, this.seq + 1),
      live: this.live,
    };
  }
}

function size(entry: DebugEntry): number {
  return entry.title.length + (entry.text?.length ?? 0);
}

export const DebugPageSchema = z.object({
  sessionId: z.string().nullable(),
  startedAt: z.number().nullable(),
  entries: z.array(z.object({ seq: z.number(), at: z.number(), kind: z.enum(DEBUG_KINDS), title: z.string(), text: z.string().optional() })),
  more: z.boolean(),
  dropped: z.number(),
  keptFrom: z.object({ briefing: z.number(), other: z.number() }),
  live: z.boolean(),
});

export const DebugSessionsSchema = z.object({
  sessions: z.array(
    z.object({
      id: z.string(),
      startedAt: z.number(),
      lastAt: z.number(),
      endedAt: z.number().nullable(),
      place: z.string().nullable(),
      entries: z.number(),
      live: z.boolean(),
    }),
  ),
});

/** The page before any session. */
export const EMPTY_DEBUG_PAGE: DebugPage = { sessionId: null, startedAt: null, entries: [], more: false, dropped: 0, keptFrom: { briefing: 0, other: 0 }, live: false };
