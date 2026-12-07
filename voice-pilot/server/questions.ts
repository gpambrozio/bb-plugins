/**
 * bb's pending interactions as the voice reads and answers them. bb has three that a voice can act on:
 *
 * - **A provider's question** (`user_question`: Claude Code's own AskUserQuestion, say), answered with
 *   `threads.interactions.resolve({ resolution: { kind: "user_answer", answers } })`.
 * - **A question from bb's Ask User Question plugin** (a plugin form, `origin.pluginId` and `rendererId`
 *   `ask-user-question`, the questions in `payload.data`), answered with `threads.interactions.respond({
 *   value: { answers } })`: the same `answers` shape, read from bb 0.50's bundled plugin.
 * - **An approval** (a command, a file change, a permission, a plan, a tool), decided with
 *   `resolve({ resolution: { decision: "deny" } })`: read aloud, and denied by voice on your word, never approved
 *   (`APPROVE_IN_BB`).
 *
 * Anything else (another plugin's form, a provider's custom request) is read by its title only, and you
 * answer it in bb. Nothing here trusts the model: an option is one of the question's own, picked by its
 * number or its label, and a free-text answer is your words from the transcript.
 *
 * The shapes are parsed here with zod from what bb answers, rather than typed from the SDK, so a field bb
 * renames makes a question unreadable (and said so) instead of answered wrongly.
 */
import { z } from "zod";


export const ASK_USER_QUESTION_PLUGIN = "ask-user-question";

/** One option as the voice says it: numbered from 1. */
export interface SpokenOption {
  n: number;
  label: string;
  description: string | null;
  /** What bb is sent for it. */
  value: string;
}

export interface SpokenQuestion {
  id: string;
  prompt: string;
  header: string | null;
  multiSelect: boolean;
  allowFreeText: boolean;
  required: boolean;
  options: SpokenOption[];
}

export type Decision = "allow_once" | "allow_for_session" | "deny";

export type Pending =
  | { kind: "question"; via: "provider" | "plugin"; interactionId: string; threadId: string; questions: SpokenQuestion[] }
  | {
      kind: "approval";
      interactionId: string;
      threadId: string;
      /** What it asks to do, in plain words. */
      what: string;
      /** What bb's subject is: `command`, `file_change`, `permission_grant`, `plan`, `tool_use`. */
      subject: string;
      /** What it asks, as bb gives it: the command, the path it may write, the permissions, the plan, what a tool does. */
      detail: string | null;
      /** Where it runs: a command's working directory; null when bb gives none. */
      place: string | null;
      reason: string | null;
      /** Whether bb offers to deny it: the one decision the voice may send. */
      canDeny: boolean;
    }
  | { kind: "other"; interactionId: string; threadId: string; title: string };

const OptionSchema = z.object({ value: z.string(), label: z.string(), description: z.string().optional() });
const QuestionSchema = z.object({
  id: z.string(),
  prompt: z.string(),
  shortLabel: z.string().optional(),
  multiSelect: z.boolean().optional(),
  allowFreeText: z.boolean().optional(),
  required: z.boolean().optional(),
  options: z.array(OptionSchema).optional(),
});
const QuestionsSchema = z.object({ questions: z.array(QuestionSchema).min(1) });

const Base = z.object({ id: z.string(), threadId: z.string(), status: z.string() });
const ProviderQuestion = Base.extend({ payload: z.object({ kind: z.literal("user_question") }).and(QuestionsSchema) });
const PluginForm = Base.extend({
  origin: z.object({ kind: z.literal("plugin"), pluginId: z.string(), rendererId: z.string() }),
  payload: z.object({ kind: z.literal("plugin"), title: z.string(), data: z.unknown() }),
});
const Approval = Base.extend({
  payload: z.object({
    kind: z.literal("approval"),
    availableDecisions: z.array(z.string()),
    reason: z.string().nullable().optional(),
    subject: z.record(z.string(), z.unknown()).and(z.object({ kind: z.string() })),
  }),
});
const Titled = Base.extend({ payload: z.object({ title: z.string().optional(), kind: z.string() }) });

/** Text cut for speech: one line, at most `max` characters. */
export function spoken(text: string, max: number): string {
  const line = text.replace(/\s+/gu, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}

function questionsOf(data: z.infer<typeof QuestionsSchema>): SpokenQuestion[] {
  return data.questions.map((question) => ({
    id: question.id,
    prompt: spoken(question.prompt, 400),
    header: question.shortLabel === undefined ? null : spoken(question.shortLabel, 60),
    multiSelect: question.multiSelect ?? false,
    allowFreeText: question.allowFreeText ?? false,
    required: question.required ?? true,
    options: (question.options ?? []).map((option, index) => ({
      n: index + 1,
      label: spoken(option.label, 120),
      description: option.description === undefined ? null : spoken(option.description, 200),
      value: option.value,
    })),
  }));
}

/**
 * What the voice says of every approval: approving is done in bb's own approval screen, never by voice. A yes by
 * voice once approved what the listener could not tell apart by ear: `git add src/*.ts` from `git add src/ *.ts`, a
 * plan's `git add .` from `git add`, an edit from an edit of another file (astra review passes 5 to 7, findings 2,
 * 33 and 34). The voice reads what it asks and may deny it.
 */
export const APPROVE_IN_BB = "Approving it is done in bb's own approval screen, not by voice.";

/** The longest detail read aloud of an approval: read only to be denied, so a longer one is cut, and says so. */
export const DETAIL_VOICE_MAX = 400;

const PermissionsSchema = z.object({
  fileSystem: z.object({ read: z.array(z.string()), write: z.array(z.string()) }).nullable().optional(),
  network: z.object({ enabled: z.boolean().nullable() }).nullable().optional(),
});

/** Permissions in plain words ("read /a; write /b and /c; network access"); null when there are none, or unreadable. */
function scopeText(permissions: unknown): string | null {
  const parsed = PermissionsSchema.safeParse(permissions);
  if (!parsed.success) return null;
  const { fileSystem, network } = parsed.data;
  const text = [
    fileSystem !== null && fileSystem !== undefined && fileSystem.read.length > 0 ? `read ${fileSystem.read.join(" and ")}` : null,
    fileSystem !== null && fileSystem !== undefined && fileSystem.write.length > 0 ? `write ${fileSystem.write.join(" and ")}` : null,
    network?.enabled === true ? "network access" : null,
  ]
    .filter((part) => part !== null)
    .join("; ");
  return text === "" ? null : text;
}

/** What `subject` asks, in plain words, with its detail and where it runs when bb gives them. */
function approvalWhat(subject: Record<string, unknown>): { what: string; detail: string | null; place: string | null } {
  const text = (key: string) => (typeof subject[key] === "string" && (subject[key] as string).trim() !== "" ? (subject[key] as string) : null);
  switch (subject.kind) {
    case "command":
      // Where it runs, read with it: "npm run migrate" is not the same request in staging and in production (astra
      // review pass 4, finding 27).
      return { what: "run a command", detail: text("command"), place: text("cwd") };
    case "file_change": {
      const scope = text("writeScope");
      return { what: "change files", detail: scope === null ? null : `write ${scope}`, place: null };
    }
    case "permission_grant":
      return { what: `get more permissions${text("toolName") === null ? "" : ` for ${text("toolName")}`}`, detail: scopeText(subject.permissions), place: null };
    case "plan":
      return { what: "go ahead with its plan", detail: text("plan"), place: null };
    case "tool_use": {
      const presentation = subject.presentation as { detail?: unknown } | undefined;
      return { what: `use the tool ${text("tool") ?? "it names"}`, detail: typeof presentation?.detail === "string" && presentation.detail.trim() !== "" ? presentation.detail : null, place: null };
    }
    default:
      return { what: "do something bb asks you to approve", detail: null, place: null };
  }
}

/** One of bb's pending interactions as the voice handles it; null when it is no longer pending. */
/** Whether bb's pending interactions (`interactions`, as it gives them) still include `interactionId`. */
export function stillPending(interactions: readonly unknown[], interactionId: string): boolean {
  return interactions.some((interaction) => {
    const base = Base.safeParse(interaction);
    return base.success && base.data.id === interactionId && base.data.status === "pending";
  });
}

export function parsePending(interaction: unknown): Pending | null {
  const base = Base.safeParse(interaction);
  if (!base.success || base.data.status !== "pending") return null;
  const { id: interactionId, threadId } = base.data;
  const question = ProviderQuestion.safeParse(interaction);
  if (question.success) return { kind: "question", via: "provider", interactionId, threadId, questions: questionsOf(question.data.payload) };
  const form = PluginForm.safeParse(interaction);
  if (form.success) {
    const asked = form.data.origin.pluginId === ASK_USER_QUESTION_PLUGIN ? QuestionsSchema.safeParse(form.data.payload.data) : null;
    if (asked?.success === true) return { kind: "question", via: "plugin", interactionId, threadId, questions: questionsOf(asked.data) };
    return { kind: "other", interactionId, threadId, title: spoken(form.data.payload.title, 200) };
  }
  const approval = Approval.safeParse(interaction);
  if (approval.success) {
    const { subject, availableDecisions, reason } = approval.data.payload;
    const { what, detail, place } = approvalWhat(subject);
    return {
      kind: "approval",
      interactionId,
      threadId,
      subject: typeof subject.kind === "string" ? subject.kind : "unknown",
      what,
      detail: detail === null ? null : spoken(detail, DETAIL_VOICE_MAX),
      place: place === null ? null : spoken(place, 200),
      reason: reason === null || reason === undefined ? null : spoken(reason, 300),
      canDeny: availableDecisions.includes("deny"),
    };
  }
  const titled = Titled.safeParse(interaction);
  return { kind: "other", interactionId, threadId, title: titled.success ? spoken(titled.data.payload.title ?? titled.data.payload.kind, 200) : "a request" };
}

/** What the voice reads aloud of one pending interaction, in a thread named `thread`. */
export function readAloud(pending: Pending, thread: string, done: ReadonlySet<string> = new Set()): string {
  switch (pending.kind) {
    case "question": {
      // Several questions are asked one at a time, in order: only the next one is read, so the words that answer
      // it are said to it alone (astra review pass 4, finding 25).
      const next = nextQuestion(pending.questions, done);
      return next === null ? "Every question in it has an answer." : questionAloud(pending.questions, next);
    }
    case "approval": {
      const bare = (text: string) => text.replace(/[\s.!?:;,]+$/u, "");
      const where = pending.place === null ? "" : ` in ${pending.place}`;
      const detail = pending.detail === null ? "" : `: ${bare(pending.detail)}`;
      const reason = pending.reason === null ? "" : ` Its reason: ${bare(pending.reason)}.`;
      const deny = pending.canDeny ? " You can deny it here." : "";
      return `${thread} asks to ${pending.what}${where}${detail}.${reason} ${APPROVE_IN_BB}${deny}`;
    }
    case "other":
      return `${thread} is waiting on "${pending.title}", which cannot be answered by voice. Answer it in bb.`;
  }
}

/** The question answered next: the first in order with no answer yet and not skipped (`done`); null for none. */
export function nextQuestion(questions: readonly SpokenQuestion[], done: ReadonlySet<string>): SpokenQuestion | null {
  return questions.find((question) => !done.has(question.id)) ?? null;
}

/** One question as read aloud, numbered "Question 2 of 3" in a form of several. */
export function questionAloud(questions: readonly SpokenQuestion[], question: SpokenQuestion): string {
  const index = questions.indexOf(question);
  const head = questions.length > 1 ? `Question ${index + 1} of ${questions.length}: ` : "";
  const options = question.options.map((option) => `${option.n}. ${option.label}${option.description === null ? "" : ` (${option.description})`}`).join("; ");
  const how = [
    question.options.length === 0 ? null : question.multiSelect ? "You may pick more than one." : "Pick one.",
    question.allowFreeText ? (question.options.length === 0 ? "Answer in your own words." : "Or answer in your own words.") : null,
    questions.length > 1 && !question.required ? "You may skip it." : null,
  ].filter((part) => part !== null);
  return `${head}${question.prompt}${options === "" ? "" : ` Options: ${options}.`} ${how.join(" ")}`.trim();
}

/** How the model names its pick of one question: option numbers or labels, and/or your own words. */
export interface Pick {
  /** The question's number (1-based) or id; the only question when there is one. */
  question?: number | string;
  options?: (number | string)[];
  /** Answer with what you said since the question was read, word for word. */
  useSpokenWords?: boolean;
  /** Leave this question unanswered, as the user asked: only an optional one in a form of several. */
  skip?: boolean;
}

export type Answers = Record<string, { selected: string[]; freeText?: string }>;

/** The labels compared: case, spacing and a trailing "(Recommended)" ignored. */
function labelKey(label: string): string {
  return label
    .replace(/\(recommended\)\s*$/iu, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .toLowerCase();
}

function findOption(question: SpokenQuestion, pick: number | string): SpokenOption | null {
  const n = typeof pick === "number" ? pick : /^\s*\d+\s*$/u.test(pick) ? Number(pick) : null;
  if (n !== null) return question.options.find((option) => option.n === n) ?? null;
  const key = labelKey(String(pick));
  return question.options.find((option) => labelKey(option.label) === key) ?? null;
}

const CARDINALS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
const ORDINALS = ["", "first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth"];
/** Words of a label too common to tell an option by. */
const COMMON = new Set("a an and as at be by for in is it of on or the to use with this that my your".split(" "));

/**
 * Whether the user's `said` words name `option` of `question`: its number ("2", "the second", "number two",
 * or "two" alone), its whole label, or a word of its label that no other option has ("Postgres").
 */
export function optionNamed(said: string, option: SpokenOption, question: SpokenQuestion): boolean {
  const heard = labelKey(said);
  const tokens = heard.split(" ");
  const n = option.n;
  if (tokens.includes(String(n)) || tokens.includes(ORDINALS[n] ?? "-")) return true;
  const cardinal = CARDINALS[n] ?? "-";
  if (heard === cardinal || heard.includes(`number ${cardinal}`) || heard.includes(`option ${cardinal}`)) return true;
  const key = labelKey(option.label);
  if (key !== "" && ` ${heard} `.includes(` ${key} `)) return true;
  const others = new Set(question.options.filter((other) => other !== option).flatMap((other) => labelKey(other.label).split(" ")));
  return key.split(" ").some((word) => word.length >= 2 && !COMMON.has(word) && !others.has(word) && tokens.includes(word));
}

/**
 * Words that make an answer something other than a plain choice: a negation, asking about the options, or
 * offering alternatives or a hedge ("Postgres, or maybe SQLite" once picked both of a multi-select, astra review
 * pass 3). "Postgres and SQLite" is a plain choice of both.
 */
const NOT_A_CHOICE = new Set(
  (
    "no nope not don dont never neither nor instead rather except without what which how why difference between compare versus vs better explain " +
    "or either maybe perhaps probably possibly guess unsure might dunno whichever"
  ).split(" "),
);

/**
 * Why `heard` is not a plain choice of `chosen` for `question`, or null when it is. Naming an option is not
 * choosing it: a question ("What is the difference between Postgres and SQLite?"), a negation ("not Postgres"),
 * or words that name an option not picked as well are asked again (astra review pass 2, finding 4).
 */
export function notAChoice(heard: string, question: SpokenQuestion, chosen: readonly SpokenOption[]): string | null {
  const quoted = `("${spoken(heard, 200)}")`;
  if (heard.includes("?")) return `The user asked something ${quoted} rather than choosing. Answer them, then ask which option they want.`;
  const labels = new Set(question.options.flatMap((option) => labelKey(option.label).split(" ")));
  if (labelKey(heard).split(" ").some((word) => NOT_A_CHOICE.has(word) && !labels.has(word))) {
    return `The user's words ${quoted} are not a plain choice: they ask about the options, offer alternatives, hedge, or say which not to take. Ask them which option they want.`;
  }
  const named = question.options.filter((option) => optionNamed(heard, option, question));
  const extra = named.filter((option) => !chosen.includes(option));
  if (extra.length > 0) {
    return `The user's words ${quoted} also name ${extra.map((option) => `option ${option.n}, ${option.label}`).join(" and ")}. Ask them which option they want.`;
  }
  return null;
}

/**
 * Whole utterances that ask to leave a question unanswered, once filler words are set aside ("Okay, skip it,
 * please."). Matched whole, never found inside other words: "Don't skip it" once skipped the question (astra review
 * pass 6, finding 29).
 */
const SKIP_UTTERANCES = new Set([
  "skip",
  "skip it",
  "skip that",
  "skip this",
  "skip that one",
  "skip this one",
  "skip the question",
  "skip that question",
  "skip this question",
  "pass",
  "leave it blank",
  "leave that blank",
  "leave it empty",
]);
/** Words that may come before a skip and change nothing. */
const SKIP_LEAD = new Set("ok okay yeah yes sure um uh hmm so well just please let s lets you can".split(" "));
/** Words that may come after it and change nothing. */
const SKIP_TAIL = new Set("please thanks thank you for now".split(" "));

/**
 * Why `heard` is not a plain request to skip `question`, or null when it is: the whole utterance, filler aside, is
 * one of `SKIP_UTTERANCES`, and names none of its options. A clarifying question once skipped an optional question
 * on the model's word (astra review pass 5, finding 29), and so did "Don't skip it" (pass 6), and "None" said to a
 * question that offers None (pass 7): a word as plain as "none" or "nothing" is no request to skip.
 */
export function notASkip(heard: string, question: SpokenQuestion): string | null {
  const quoted = `("${spoken(heard, 200)}")`;
  const words = labelKey(heard).split(" ").filter((word) => word !== "");
  let from = 0;
  let to = words.length;
  while (from < to && SKIP_LEAD.has(words[from] ?? "")) from += 1;
  while (to > from && SKIP_TAIL.has(words[to - 1] ?? "")) to -= 1;
  const core = words.slice(from, to).join(" ");
  if (heard.includes("?") || !SKIP_UTTERANCES.has(core) || question.options.some((option) => optionNamed(heard, option, question))) {
    return `The user's words ${quoted} are not a plain request to skip "${spoken(question.prompt, 120)}". Ask them whether to skip it, or what their answer is.`;
  }
  return null;
}

export function findQuestion(questions: readonly SpokenQuestion[], ref: number | string | undefined): SpokenQuestion | null {
  if (ref === undefined) return questions.length === 1 ? (questions[0] ?? null) : null;
  if (typeof ref === "number" || /^\s*\d+\s*$/u.test(ref)) return questions[Number(ref) - 1] ?? null;
  return questions.find((question) => question.id === ref) ?? null;
}

/**
 * The answers so far: `prior` (from earlier calls for the same interaction) with `picks` added, and `words` (what
 * you said since the question was read, or since the last answer saved for it) as the one free-text answer; or
 * why not, as a sentence for the model. `open` lists the required questions still unanswered: nothing is sent
 * until it is empty. `said` is what the voice says back, every answer so far in question order.
 *
 * One free-text answer per call: a transcript span has no boundary between two answers, so "Call it Atlas.
 * Next Friday." would otherwise go to both "Project name?" and "Target date?". Each is asked and answered in
 * turn, and kept until the last one is.
 */
export function buildAnswers(
  questions: readonly SpokenQuestion[],
  picks: readonly Pick[],
  words: string | null,
  prior: Answers = {},
  /** The user's words this answer was given in: when set, every option picked must be one they named. */
  heard?: string,
): { ok: true; answers: Answers; said: string; open: SpokenQuestion[] } | { ok: false; error: string; askAgain?: true } {
  if (picks.filter((pick) => pick.useSpokenWords === true).length > 1) {
    return {
      ok: false,
      error: "Only one question at a time can take the user's own words. Ask the first, call answer_question with its answer alone, then ask the next.",
    };
  }
  const answers: Answers = { ...prior };
  const now = new Set<string>();
  for (const pick of picks) {
    const question = findQuestion(questions, pick.question);
    if (question === null) return { ok: false, error: `There is no question ${String(pick.question ?? "")}; there are ${questions.length}. Name it by number.` };
    if (now.has(question.id)) return { ok: false, error: `Question ${questions.indexOf(question) + 1} is picked twice.` };
    now.add(question.id);
    const chosen: SpokenOption[] = [];
    for (const ref of pick.options ?? []) {
      const option = findOption(question, ref);
      if (option === null) return { ok: false, error: `"${String(ref)}" is not one of the options of "${question.prompt}". Read the options again.` };
      if (heard !== undefined && !optionNamed(heard, option, question)) {
        return { ok: false, error: `The user's words since it was read ("${spoken(heard, 200)}") do not name option ${option.n}, ${option.label}. Ask them which option they mean.`, askAgain: true };
      }
      if (!chosen.includes(option)) chosen.push(option);
    }
    if (chosen.length > 1 && !question.multiSelect) return { ok: false, error: `"${question.prompt}" takes one option only.` };
    if (heard !== undefined && chosen.length > 0) {
      const problem = notAChoice(heard, question, chosen);
      if (problem !== null) return { ok: false, error: problem, askAgain: true };
    }
    let freeText: string | undefined;
    if (pick.useSpokenWords === true) {
      if (!question.allowFreeText) return { ok: false, error: `"${question.prompt}" takes one of its options, not your own words.` };
      if (words === null) return { ok: false, error: "There are no words of the user's since the question was read. Ask them to say their answer." };
      freeText = words;
    }
    if (chosen.length === 0 && freeText === undefined) return { ok: false, error: `Pick an option for "${question.prompt}", or answer it with the user's own words.` };
    answers[question.id] = { selected: chosen.map((option) => option.value), ...(freeText === undefined ? {} : { freeText }) };
  }
  const said = questions.flatMap((question, index) => {
    const answer = answers[question.id];
    if (answer === undefined) return [];
    const labels = question.options
      .filter((option) => answer.selected.includes(option.value))
      .map((option) => option.label)
      .join(" and ");
    const text = answer.freeText === undefined ? labels : labels === "" ? `"${answer.freeText}"` : `${labels}, with "${answer.freeText}"`;
    return [questions.length > 1 ? `${index + 1}: ${text}` : text];
  });
  const open = questions.filter((question) => question.required && answers[question.id] === undefined);
  return { ok: true, answers, said: said.join("; "), open };
}
