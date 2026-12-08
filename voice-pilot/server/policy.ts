/**
 * What the voice model may make happen, enforced here rather than trusted from the model.
 *
 * - **Your words come from the transcript, never from the model.** The call's input transcription is kept
 *   in memory, in the order the audio was committed (`UtteranceLog`). A free-text answer to a question is
 *   what you said after the question was read aloud, word for word; a message or a new thread carries the
 *   words of your request (`requestStart` in `tools.ts`), word for word, as a note for the agent beside the
 *   model's wording.
 * - **A yes is yours.** A link the model wrote opens only once you have said yes after hearing it read back
 *   (`saidYes`), checked on your transcript, not on the model's say-so. An approval is never given by voice; a
 *   deny is sent only on your words asking for one (`askedToDeny`).
 * - **One send at a time,** and rate limits on sends, so a confused model cannot flood a thread. A change that
 *   comes within three seconds of the last waits out the gap, holding the one place; past twelve in five minutes
 *   it is refused as too soon.
 */
import type { Clock } from "./ports";

export interface Utterance {
  itemId: string;
  /** When the audio was committed: the order things were said in. */
  committedAt: number;
  /** The transcript; null until transcription completes. */
  text: string | null;
  /** Its transcription failed: words may have been said that no transcript holds. */
  failed?: true;
}

/** How long a read of your words waits for a committed utterance's transcript. */
export const TRANSCRIPT_WAIT_MS = 5_000;
/** How old an utterance may be and still count. */
export const UTTERANCE_MAX_AGE_MS = 3 * 60_000;
/** Utterances kept, for answers, notes and a renewal's recap. */
const KEPT = 40;
/** The most of your words one read returns; the oldest segments go first. */
export const MAX_WORDS_CHARS = 4_000;

/**
 * What the user said in a span (`UtteranceLog.answer`): `complete` when every word of it is in `words`. `lost` when
 * some were said but are no longer kept: older than `UTTERANCE_MAX_AGE_MS`, pushed out of the last `KEPT`
 * utterances, or past `MAX_WORDS_CHARS`. Such an answer is not complete either.
 */
export interface Answer {
  words: string | null;
  complete: boolean;
  lost: boolean;
}

/** Transcripts joined in order, kept to `MAX_WORDS_CHARS` (the oldest dropped first); null for nothing. */
function joined(texts: readonly string[]): { text: string | null; cut: boolean } {
  const said = texts.filter((text) => text !== "");
  const kept: string[] = [];
  let length = -1;
  for (const text of said.reverse()) {
    if (length + 1 + text.length > MAX_WORDS_CHARS) break;
    kept.unshift(text);
    length += 1 + text.length;
  }
  return { text: kept.length === 0 ? null : kept.join(" "), cut: kept.length < said.length };
}

/** Whether an utterance may hold words: one with a transcript of silence holds none. */
function spoke(item: Utterance): boolean {
  return item.text !== "" || item.failed === true;
}

export class UtteranceLog {
  private readonly items: Utterance[] = [];
  private waiters: (() => void)[] = [];
  /** When the newest utterance that may have held words and was pushed out of the `KEPT` was committed. */
  private droppedAt = Number.NEGATIVE_INFINITY;

  constructor(private readonly clock: Clock) {}

  committed(itemId: string): void {
    if (this.items.some((item) => item.itemId === itemId)) return;
    this.items.push({ itemId, committedAt: this.clock.now(), text: null });
    const dropped = this.items.length > KEPT ? this.items.shift() : undefined;
    if (dropped !== undefined && spoke(dropped)) this.droppedAt = Math.max(this.droppedAt, dropped.committedAt);
  }

  transcribed(itemId: string, text: string): void {
    if (!this.items.some((entry) => entry.itemId === itemId)) this.committed(itemId);
    const item = this.items.find((entry) => entry.itemId === itemId);
    if (item !== undefined) item.text = text.trim();
    this.wake();
  }

  /** Whether the utterance was committed and its transcript has not come yet. */
  awaiting(itemId: string): boolean {
    return this.items.some((entry) => entry.itemId === itemId && entry.text === null);
  }

  /** A transcription that failed counts as empty, so nothing waits on it, and is marked: it is no silence. */
  failed(itemId: string): void {
    this.transcribed(itemId, "");
    const item = this.items.find((entry) => entry.itemId === itemId);
    if (item !== undefined) item.failed = true;
  }

  /**
   * The user's answer after `from` and by `to`: their words (as `between`) and whether every utterance in that span
   * was transcribed, read together once, after one wait of at most `TRANSCRIPT_WAIT_MS`. `complete` is false when a
   * transcript failed or had not come by then. Every decision taken on the user's words (a denial, a yes to a
   * read-back, a question's answer) acts only on a complete one: "Deny it" and then an utterance whose transcript
   * failed ("No, wait", for all anyone knows) once denied (astra review 2, pass 3, finding 31), and words and
   * completeness read in two waits once let a late "No, wait" complete the earlier words (pass 4, finding 31).
   * Words no longer kept (`lost`) make it incomplete too: "Keep the production database unchanged" and, over three
   * minutes later, "Use the copy from Tuesday" once answered a question with the second alone (pass 5, finding 46).
   */
  async answer(from: number, to: number): Promise<Answer> {
    await this.until(() => this.within(from, to).every((item) => item.text !== null), TRANSCRIPT_WAIT_MS);
    const now = this.clock.now();
    const spanned = this.items.filter((item) => item.committedAt > from && item.committedAt <= to);
    const items = spanned.filter((item) => now - item.committedAt <= UTTERANCE_MAX_AGE_MS);
    const { text, cut } = joined(items.map((item) => item.text ?? ""));
    const lost = cut || spanned.some((item) => !items.includes(item) && spoke(item)) || (this.droppedAt > from && this.droppedAt <= to);
    return { words: text, complete: !lost && items.every((item) => item.text !== null && item.failed !== true), lost };
  }

  private within(from: number, to: number): Utterance[] {
    const now = this.clock.now();
    return this.items.filter((item) => item.committedAt > from && item.committedAt <= to && now - item.committedAt <= UTTERANCE_MAX_AGE_MS);
  }

  /**
   * Everything you said after `from` and by `to`, word for word, joined in order; null when there is
   * nothing. Waits for transcripts still on their way. Keeps to `MAX_WORDS_CHARS`, dropping the oldest first.
   */
  async between(from: number, to: number): Promise<string | null> {
    return (await this.answer(from, to)).words;
  }

  /** When the first utterance after `from` and by `to` that may hold words was committed; null for none. */
  firstWordsAfter(from: number, to: number): number | null {
    const first = this.items.find((item) => item.committedAt > from && item.committedAt <= to && (item.text === null || item.failed === true || !isNoise(item.text)));
    return first?.committedAt ?? null;
  }

  /** When the last utterance committed by `to` was committed; null for none. */
  lastCommitBefore(to: number): number | null {
    const committed = this.items.filter((item) => item.committedAt <= to).map((item) => item.committedAt);
    return committed.length === 0 ? null : Math.max(...committed);
  }

  /** Every transcribed utterance, oldest first, for a renewal's recap. */
  transcripts(): { at: number; text: string }[] {
    return this.items.filter((item) => item.text !== null && item.text !== "").map((item) => ({ at: item.committedAt, text: item.text ?? "" }));
  }

  private wake(): void {
    const waiters = this.waiters;
    this.waiters = [];
    for (const waiter of waiters) waiter();
  }

  /** Resolves once `done()` holds, checked whenever a transcript lands, or after `ms` whatever it says. */
  private until(done: () => boolean, ms: number): Promise<void> {
    if (done()) return Promise.resolve();
    return new Promise((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        this.clock.clearTimeout(timer);
        resolve();
      };
      const timer = this.clock.setTimeout(finish, ms);
      const check = () => {
        if (settled) return;
        if (done()) finish();
        else this.waiters.push(check);
      };
      this.waiters.push(check);
    });
  }
}

/** Sounds a transcriber writes for a breath, a cough or a noise rather than words. */
const FILLER = /^(?:u+h+|u+m+|h+m+|m+|m+-?h+m+|a+h+|o+h+|e+r+|h+u+h+|shh+|tsk)$/iu;

/**
 * Whether a transcript is only noise: nothing, punctuation, or filler sounds ("um", "hmm"), so the turn it
 * ended is not answered. Any real word counts as speech.
 */
export function isNoise(text: string | null): boolean {
  if (text === null) return true;
  const words = text
    .toLowerCase()
    .split(/[^\p{L}\p{N}'-]+/u)
    .map((word) => word.replace(/^['-]+|['-]+$/gu, ""))
    .filter((word) => word !== "");
  return words.every((word) => FILLER.test(word));
}

const YES = /\b(yes|yeah|yep|yup|approve|approved|allow|allowed|confirm|confirmed|go ahead|do it|send it|open it|sure|ok|okay|correct|affirmative|absolutely|definitely)\b/iu;
const NO = /\b(no|nope|not|don't|dont|do not|cancel|stop|wait|hold on|deny|denied|never|negative)\b/iu;
/**
 * Every word a plain yes may hold: the yes words and the few that go with them ("yes, go ahead and do it,
 * please"). A word outside it ("what happens if I say yes") makes the words something other than a yes.
 */
const YES_ONLY = new Set(
  (
    "yes yeah yep yup ya yah approve approved allow allowed confirm confirmed sure ok okay correct affirmative absolutely definitely " +
    "go ahead do it send open please that's thats right fine alright all good sounds and then just so oh well thanks thank you"
  ).split(" "),
);
/** A plain yes is short. */
const YES_MAX_WORDS = 8;

/**
 * Whether `words` are a plain, standalone yes: a yes word, no no word, no question, and nothing but yes words
 * and the few that go with them. "yes, approve it" and "go ahead" pass; "no, don't approve it", "yes, but
 * wait", "not yet" and "what happens if I say yes?" do not. On your transcript only.
 */
export function saidYes(words: string | null): boolean {
  if (words === null) return false;
  const text = words.replace(/[’']/gu, "'").toLowerCase();
  if (text.includes("?") || !YES.test(text) || NO.test(text)) return false;
  const tokens = text.split(/[^\p{L}\p{N}']+/u).filter((word) => word !== "");
  return tokens.length <= YES_MAX_WORDS && tokens.every((word) => YES_ONLY.has(word));
}

/** The verbs of a denial, and what each may name. */
const DENY_VERBS = ["deny", "reject", "refuse", "decline", "block"];
const DENY_OBJECTS = ["", "it", "that", "this", "that one", "this one", "them", "the request", "that request", "this request", "the approval", "that approval", "this approval", "the command", "that command", "this command", "the permission"];
/** Whole sentences that ask to deny what was read, once filler is set aside ("Okay, deny it, please."). */
const DENY_UTTERANCES = new Set(
  DENY_VERBS.flatMap((verb) => DENY_OBJECTS.flatMap((object) => [verb, `please ${verb}`, `go ahead and ${verb}`, `you can ${verb}`].map((head) => `${head} ${object}`.trim()))),
);
/** Words that may come before a denial and change nothing. */
const DENY_LEAD = new Set("ok okay yeah yes sure um uh hmm so well just right alright fine then no nope".split(" "));
/** Words that may come after it and change nothing. */
const DENY_TAIL = new Set("please thanks thank you then now right now".split(" "));
/** Sentences that are only filler, around a denial: "Hmm. Okay. Deny it." */
const DENY_FILLER = new Set(["", ...DENY_LEAD, ...DENY_TAIL]);
/** Filler that says no: before a denial it changes nothing ("No. Deny it."), after one it takes it back. */
const DENY_RETRACT = new Set(["no", "nope"]);

/**
 * Whether `words` are a complete, affirmative instruction to deny what was read, and nothing else: every sentence
 * is a plain denial ("deny it", "reject that one", "okay, decline it, please") or filler, at least one is a denial,
 * and none is a question. "Don't deny it", "I haven't decided whether to reject it", "I don't want you to deny it",
 * "reject it if it touches main" and "what happens if I deny it?" are not (astra review 2, pass 1, finding 3): the
 * voice asks again. A no after a denial takes it back: "Reject it. No. No." is not one (pass 2, finding 3). On your
 * transcript only.
 */
export function askedToDeny(words: string | null): boolean {
  if (words === null) return false;
  const text = words.replace(/[’']/gu, "'").toLowerCase();
  if (text.includes("?")) return false;
  let denied = false;
  for (const sentence of text.split(/[.!;]+/u)) {
    const tokens = sentence
      .split(/[^\p{L}\p{N}']+/u)
      .map((word) => word.replace(/^'+|'+$/gu, ""))
      .filter((word) => word !== "");
    let from = 0;
    let to = tokens.length;
    while (from < to && DENY_LEAD.has(tokens[from] ?? "")) from += 1;
    while (to > from && DENY_TAIL.has(tokens[to - 1] ?? "")) to -= 1;
    const core = tokens.slice(from, to).join(" ");
    if (DENY_UTTERANCES.has(core)) denied = true;
    else if (!DENY_FILLER.has(core)) return false;
    else if (denied && tokens.some((word) => DENY_RETRACT.has(word))) return false;
  }
  return denied;
}

/** At most `limit` uses in any `windowMs`. */
export class RateLimit {
  private readonly uses: number[] = [];

  constructor(
    private readonly clock: Clock,
    private readonly limit: number,
    private readonly windowMs: number,
  ) {}

  /** Records a use and answers true, or answers false and records nothing. */
  take(): boolean {
    if (this.waitMs() > 0) return false;
    this.uses.push(this.clock.now());
    return true;
  }

  /** How long until `take` would answer true: 0 when it would now. */
  waitMs(): number {
    const now = this.clock.now();
    while (this.uses.length > 0 && now - (this.uses[0] ?? 0) >= this.windowMs) this.uses.shift();
    if (this.uses.length < this.limit) return 0;
    return (this.uses[this.uses.length - this.limit] ?? now) + this.windowMs - now;
  }
}

/** One send at a time: a second while one is out is refused, never queued. */
export class SendGate {
  private busy = false;

  async run<T>(work: () => Promise<T>): Promise<{ ok: true; value: T } | { ok: false }> {
    if (this.busy) return { ok: false };
    this.busy = true;
    try {
      return { ok: true, value: await work() };
    } finally {
      this.busy = false;
    }
  }
}
