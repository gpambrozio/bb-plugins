// Credentials taken out of a text before the session log keeps it (D-3): bearer headers, JWTs, the keys of
// the services people paste most, the values of fields and variables named like a secret, cookies, and a
// password written into an address or a command. The log holds what was heard and said and what went wrong,
// and any of it may quote a credential someone read out or an error that echoes one.
//
// `scrub` reads a text as text. `scrubText` is what the log uses: it reads JSON as data first, since a quoted
// value's quotes are escaped once JSON is printed and the text rules no longer see them.
import { redact } from "../service/wire";

/**
 * How much of a name is read on either side of the word that marks it. Names are short; without a limit, a
 * long run of letters and hyphens is read again from each of its characters, and a few thousand characters of
 * it take the server seconds. A name with more than this around its marking word is not read as a secret's.
 */
const NAME_ROOM = 40;
const NAME_REST = String.raw`[A-Za-z0-9_-]{0,${NAME_ROOM}}`;
/** A field or variable whose name says it holds a secret. */
const SECRET_NAME = String.raw`${NAME_REST}(?:api[_-]?key|apikey|token|secret|password|passwd|credential|authorization|cookie)${NAME_REST}`;
/** The same, as a whole key of structured data: its value goes whatever it holds. */
const SECRET_KEY = new RegExp(String.raw`^${SECRET_NAME}$`, "iu");

/** A quoted value, in double or single quotes, escapes kept inside. */
const QUOTED = String.raw`(?:"(?:[^"\\\n]|\\.)*"|'[^'\n]*')`;
/** A value in escaped quotes, as it reads once printed inside a JSON string: `\"…\"`. */
const ESCAPED_QUOTED = String.raw`\\"(?:[^"\\]|\\[^"])*?\\"`;

/**
 * A header that carries a credential whatever its scheme: `Authorization`, `Proxy-Authorization`, `Cookie`,
 * `Set-Cookie`, and `X-…-Token`/`-Key`/`-Secret`/`-Auth` and `Api-Key`, written `Name: value` or `Name=value`.
 */
const CREDENTIAL_HEADER_NAME = String.raw`(?:proxy-)?authorization|(?:set-)?cookie|x-[a-z0-9-]{0,${NAME_ROOM}}(?:token|key|secret|auth)[a-z0-9-]{0,${NAME_ROOM}}|api-key`;
/**
 * Such a header inside quotes (`-H "Cookie: …"`, or escaped `\"Cookie: …\"`): its value runs to the closing quote,
 * so what follows the quotes stays.
 */
const QUOTED_CREDENTIAL_HEADER = new RegExp(String.raw`(\\?["'])(${CREDENTIAL_HEADER_NAME})(\s*[:=]\s*)(?:(?!\1)[^\r\n])+`, "giu");
/**
 * Such a header anywhere else: its value runs to the end of the line, quotes and all (a quoted `Set-Cookie`
 * value must not end the match at its first quote), or to an escaped line break (`\n` inside a JSON string).
 */
const CREDENTIAL_HEADER = new RegExp(String.raw`(?<![\w"'\\-])(${CREDENTIAL_HEADER_NAME})(\s*[:=]\s*)(?:[^\r\n\\]|\\(?![nr]))+`, "giu");

const RECORD_NAME_TEXT = String.raw`"(?:name|key|header|field)"\s*:\s*"(?:${SECRET_NAME}|${CREDENTIAL_HEADER_NAME})"`;
const RECORD_VALUE_TEXT = String.raw`"(?:value|values|content)"\s*:\s*`;
const SECRET_RECORD_NAME_FIRST = new RegExp(String.raw`(${RECORD_NAME_TEXT}\s*,\s*${RECORD_VALUE_TEXT})"(?:[^"\\]|\\.)*"`, "giu");
const SECRET_RECORD_VALUE_FIRST = new RegExp(String.raw`(${RECORD_VALUE_TEXT})"(?:[^"\\]|\\.)*"(\s*,\s*${RECORD_NAME_TEXT})`, "giu");

/**
 * Removes anything credential-shaped: bearer headers, JWTs, `ek_` secrets, OpenAI, GitHub, Slack, AWS and
 * Google keys, and the values of secret-named JSON fields, `NAME=value` and `NAME: value` assignments (quoted
 * or not, or in escaped quotes), `--name value` options and URL parameters.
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
    // `password: value`, as YAML and config files write it unquoted.
    .replace(new RegExp(String.raw`\b(${SECRET_NAME}\s*:\s*)(?!\[redacted\]|["'\\]|(?:Bearer|Basic|Token)\s)[^\s"'&,;\\]+`, "giu"), "$1[redacted]")
    // A credential header's whole value, whatever its scheme or case (`Authorization: Basic …` as much as a
    // bearer): to the end of its line, or of its quotes.
    .replace(QUOTED_CREDENTIAL_HEADER, "$1$2$3[redacted]")
    .replace(CREDENTIAL_HEADER, "$1$2[redacted]")
    // The other ways a Basic credential is written: a URL's `user:password@`, and curl's `-u user:password`.
    .replace(/\b([a-z][a-z0-9+.-]{0,20}:\/\/[^\s/?#@:"'<>]+:)[^\s/?#@"'<>]+@/giu, "$1[redacted]@")
    .replace(/((?:^|\s)(?:-u|--user|--proxy-user)(?:\s+|=))(?:"[^"\n]*"|'[^'\n]*'|[^\s"']+)/gmu, "$1[redacted]");
}


/** The most JSON values looked for in one text. */
const EMBEDDED_TRIES = 200;
/**
 * How many times over a text may be read in looking for them. Each try reads from its bracket to the one that
 * closes it, or to the end of the text when none does, so brackets that never close would otherwise have the
 * whole text read once for each.
 */
const EMBEDDED_READS = 8;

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

/** The place of the first `{` or `[` at or after `from`; -1 when there is none. */
function nextOpening(text: string, from: number): number {
  for (let i = from; i < text.length; i += 1) {
    if (text[i] === "{" || text[i] === "[") return i;
  }
  return -1;
}

/**
 * `text` with each JSON object or array in it (a capture pasted in a reply, say) scrubbed as data, the way a JSON
 * text is: a record's value goes with its credential name, and a cookie list whole. Read as text only, a request's
 * cookie list would keep its session value when the capture sits as a string inside other JSON. What is not
 * reached within the tries and the reading allowed stays text, for the text rules.
 */
function scrubEmbedded(text: string): string {
  let out = "";
  let from = 0;
  let room = EMBEDDED_READS * text.length;
  let at = nextOpening(text, 0);
  for (let tries = 0; at !== -1 && tries < EMBEDDED_TRIES && room > 0; tries += 1) {
    const end = jsonEnd(text, at);
    room -= (end === -1 ? text.length : end + 1) - at;
    const parsed = end === -1 ? null : parseJson(text.slice(at, end + 1));
    let resume = at + 1;
    if (typeof parsed === "object" && parsed !== null) {
      out += text.slice(from, at) + JSON.stringify(scrubDeep(parsed), null, text.slice(at, end + 1).includes("\n") ? 2 : undefined);
      from = end + 1;
      resume = end + 1;
    }
    at = nextOpening(text, resume);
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
    // its value goes when its name is a credential's.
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

/** Every string in `value` replaced: what a secret-named key holds, a list of cookies or a nested object alike. */
function redactAll(value: unknown): unknown {
  if (typeof value === "string") return "[redacted]";
  if (Array.isArray(value)) return value.map(redactAll);
  if (typeof value === "object" && value !== null) return Object.fromEntries(Object.entries(value).map(([key, item]) => [scrub(key), redactAll(item)]));
  return value;
}

/**
 * `text` scrubbed. A JSON text (a tool's answer, its arguments) is scrubbed string by string before it is
 * printed again: once printed, a quoted value's quotes are escaped (`PASSWORD=\"…\"`), which the text rules
 * do not read as quotes.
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
