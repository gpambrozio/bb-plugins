/**
 * bb's pending interactions as the voice reads and answers them. bb has three that a voice can act on:
 *
 * - **A provider's question** (`user_question`: Claude Code's own AskUserQuestion, say), answered with
 *   `threads.interactions.resolve({ resolution: { kind: "user_answer", answers } })`.
 * - **A question from bb's Ask User Question plugin** (a plugin form, `origin.pluginId` and `rendererId`
 *   `ask-user-question`, the questions in `payload.data`), answered with `threads.interactions.respond({
 *   value: { answers } })`: the same `answers` shape, read from bb 0.50's bundled plugin.
 * - **An approval** (a command, a file change, a permission, a plan, a tool), decided with
 *   `resolve({ resolution: { decision } })` from the decisions it offers — only after a read-back and your yes. A
 *   command is read aloud and may be denied by voice; approving one is bb's own approval screen's (`COMMAND_IN_BB`).
 *
 * Anything else (another plugin's form, a provider's custom request) is read by its title only, and you
 * answer it in bb. Nothing here trusts the model: an option is one of the question's own, picked by its
 * number or its label, and a free-text answer is your words from the transcript.
 *
 * The shapes are parsed here with zod from what bb answers, rather than typed from the SDK, so a field bb
 * renames makes a question unreadable (and said so) instead of answered wrongly.
 */
import { z } from "zod";

import { spokenForm, spokenPath, type SpokenForm } from "./spoken-form";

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
      /**
       * In its spoken form (`spoken-form.ts`): the command (always whole: see `COMMAND_VOICE_MAX`), the path it may
       * write, the permissions it asks for, the whole plan, what a tool would do; read back with the decision.
       */
      detail: string | null;
      /**
       * Where it runs: a command's working directory, read with it ("npm run migrate" is not the same request in
       * staging and in production, astra review pass 4, finding 27); null when bb gives none.
       */
      place: string | null;
      /**
       * bb's whole request, every field in a fixed order: compared before a decision is sent, so a change to any of
       * it since the read-back (the directory alone, say) is read back again rather than approved.
       */
      fingerprint: string;
      /** What approving it for the rest of its session also grants (bb's `sessionGrant`); null for nothing more. */
      sessionScope: string | null;
      reason: string | null;
      /** The decisions the voice may send: never an approval when `inBb` is set. */
      decisions: Decision[];
      /** Why only bb can approve it (a command too long to read aloud whole); null when the voice can. */
      inBb: string | null;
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

const DECISIONS: readonly Decision[] = ["allow_once", "allow_for_session", "deny"];

/**
 * The longest command the voice reads aloud. A longer one is never cut for speech: the cut-off part could be the
 * one that matters (`…; rm -rf ./data`). A command is never approved by voice anyway (see `COMMAND_IN_BB`).
 */
export const COMMAND_VOICE_MAX = 300;
/** The longest plan the voice reads out, whole, for an approval by voice; a longer one is approved in bb. */
export const PLAN_VOICE_MAX = 1_200;

/**
 * Why a command is never approved by voice. A shell command's meaning hangs on where its words start and end
 * (`git add src/*.ts` and `git add src/ *.ts` stage different files) and on its line breaks, which a listener
 * cannot hear: once both read back the same, and a yes approved the broader one (astra review pass 6, finding 2).
 * The voice reads it, with where it runs, and may deny it.
 */
export const COMMAND_IN_BB = "A command is approved only in bb's own approval screen, never by voice.";

const PermissionsSchema = z.object({
  fileSystem: z.object({ read: z.array(z.string()), write: z.array(z.string()) }).nullable().optional(),
  network: z.object({ enabled: z.boolean().nullable() }).nullable().optional(),
});

/**
 * Permissions as the voice says them, each path spelled and quoted (`spokenPath`): "read quote slash a unquote;
 * write quote slash b unquote and quote slash c unquote; network access". `said` is "" for none. `unclear` says
 * why they cannot be said so that a yes approves what was heard: unreadable, or a path with a space in it (heard
 * as two) or a character with no spoken name.
 */
export function scopeText(permissions: unknown): { said: string } | { unclear: string } {
  if (permissions === null || permissions === undefined) return { said: "" };
  const parsed = PermissionsSchema.safeParse(permissions);
  if (!parsed.success) return { unclear: "bb's request does not say plainly which permissions" };
  const { fileSystem, network } = parsed.data;
  const paths = [...(fileSystem?.read ?? []), ...(fileSystem?.write ?? [])];
  const unsaid = paths.find((path) => spokenPath(path) === null);
  if (unsaid !== undefined) return { unclear: `the path "${unsaid}" cannot be read aloud so that every character and where it ends are clear` };
  const list = (list: string[]) => list.map((path) => spokenPath(path)).join(" and ");
  return {
    said: [
      fileSystem !== null && fileSystem !== undefined && fileSystem.read.length > 0 ? `read ${list(fileSystem.read)}` : null,
      fileSystem !== null && fileSystem !== undefined && fileSystem.write.length > 0 ? `write ${list(fileSystem.write)}` : null,
      network?.enabled === true ? "network access" : null,
    ]
      .filter((part) => part !== null)
      .join("; "),
  };
}

/** Why a permission too long to say whole cannot be approved by voice. */
function tooLong(what: string, text: string): string {
  return `${what} is too long to read aloud in full (${text.length} characters), so it cannot be approved by voice. Approve it in bb.`;
}

/** Why a request that cannot be said unambiguously cannot be approved by voice. */
function unclearInBb(why: string): string {
  return `It cannot be read aloud so that every character is clear (${why}), so it cannot be approved by voice. Approve it in bb.`;
}

/** Whitespace a listener cannot hear: a line break, a tab, or a run of spaces. */
const UNHEARD_SPACE = /[^\S ]| {2}/u;

/**
 * What `subject` asks, in plain words, with its detail and its place already in their spoken forms
 * (`spoken-form.ts`): a command and its directory every character (read to be denied only), the paths a change may
 * write and the permissions it asks for spelled and quoted path by path, a plan and a tool's description as prose
 * with their code spelled and quoted. `inBb` says why a yes cannot be given by voice; the detail is still read when
 * it can be said.
 */
function approvalWhat(subject: Record<string, unknown>): { what: string; detail: string | null; inBb: string | null; place: string | null } {
  const text = (key: string) => (typeof subject[key] === "string" ? (subject[key] as string) : null);
  const said = (form: SpokenForm) => ("spoken" in form ? form.spoken : null);
  switch (subject.kind) {
    case "command": {
      const what = "run a command";
      const cwd = text("cwd")?.trim() ?? "";
      const place = cwd === "" ? null : said(spokenForm(cwd, "code"));
      const command = text("command");
      if (command === null) return { what, detail: null, place, inBb: `bb did not say which command it is. ${COMMAND_IN_BB}` };
      const whole = command.trim();
      if (whole.length + cwd.length > COMMAND_VOICE_MAX) {
        const which = cwd === "" ? "The command is" : "The command and where it runs are";
        return { what, detail: null, place, inBb: `${which} too long to read aloud in full (${whole.length + cwd.length} characters). ${COMMAND_IN_BB}` };
      }
      return { what, detail: said(spokenForm(whole, "code")), place, inBb: COMMAND_IN_BB };
    }
    case "file_change": {
      const what = "change files";
      const scope = text("writeScope");
      if (scope === null) return { what, detail: null, place: null, inBb: null };
      if (scope.length > COMMAND_VOICE_MAX) return { what, detail: null, place: null, inBb: tooLong("Where it may write", scope) };
      // One path, quoted: a space inside it would be heard as the gap between two (astra review pass 6, finding 2).
      const path = spokenPath(scope.trim());
      if (path === null) return { what, detail: null, place: null, inBb: unclearInBb(`the path "${scope}" has a space or a character with no spoken name`) };
      return { what, detail: `write ${path}`, place: null, inBb: null };
    }
    case "permission_grant": {
      const what = `get more permissions${text("toolName") === null ? "" : ` for ${text("toolName")}`}`;
      // The permissions are the point of the request: ones that cannot be said whole are approved in bb.
      const scope = scopeText(subject.permissions);
      if ("unclear" in scope) return { what, detail: null, place: null, inBb: `${scope.unclear[0]?.toUpperCase()}${scope.unclear.slice(1)}, so it cannot be approved by voice. Approve it in bb.` };
      if (scope.said.length > COMMAND_VOICE_MAX * 2) return { what, detail: null, place: null, inBb: tooLong("The list of permissions", scope.said) };
      return { what, detail: scope.said === "" ? null : scope.said, place: null, inBb: null };
    }
    case "plan": {
      // Read whole or not at all: a plan clipped for the voice could be approved with its last steps unheard
      // (astra review pass 2, finding 17). The confirmation compares this whole text.
      const what = "go ahead with its plan";
      const plan = text("plan");
      if (plan === null) return { what, detail: null, place: null, inBb: "bb did not say what the plan is, so it cannot be approved by voice. Approve it in bb." };
      const whole = plan.replace(/\s+/gu, " ").trim();
      if (whole.length > PLAN_VOICE_MAX) return { what, detail: null, place: null, inBb: tooLong("The plan", whole) };
      const form = spokenForm(plan, "prose");
      return "spoken" in form ? { what, detail: form.spoken, place: null, inBb: null } : { what, detail: null, place: null, inBb: unclearInBb(form.ambiguous) };
    }
    case "tool_use": {
      const what = `use the tool ${text("tool") ?? "it names"}`;
      const presentation = subject.presentation as { detail?: unknown } | undefined;
      const raw = typeof presentation?.detail === "string" ? presentation.detail.trim() : "";
      if (raw === "") return { what, detail: null, place: null, inBb: null };
      if (raw.length > COMMAND_VOICE_MAX) return { what, detail: null, place: null, inBb: tooLong("What the tool would do", raw) };
      // A tool's description can be a command in all but name: line breaks and runs of spaces in it are not heard.
      if (UNHEARD_SPACE.test(raw)) return { what, detail: null, place: null, inBb: unclearInBb("it has line breaks or runs of spaces, which cannot be heard") };
      const form = spokenForm(raw, "prose");
      return "spoken" in form ? { what, detail: form.spoken, place: null, inBb: null } : { what, detail: null, place: null, inBb: unclearInBb(form.ambiguous) };
    }
    default:
      // Nothing to read back faithfully: bb's own approval screen shows what it is.
      return { what: "do something bb asks you to approve", detail: null, place: null, inBb: "The voice cannot tell what this request would allow, so it cannot be approved by voice. Approve it in bb." };
  }
}

/** `value` as JSON with every object's keys sorted, so the same request always reads the same. */
export function canonicalJson(value: unknown): string {
  const sorted = (item: unknown): unknown => {
    if (Array.isArray(item)) return item.map(sorted);
    if (typeof item === "object" && item !== null) {
      return Object.fromEntries(Object.keys(item).sort().map((key) => [key, sorted((item as Record<string, unknown>)[key])]));
    }
    return item;
  };
  return JSON.stringify(sorted(value));
}

/** One of bb's pending interactions as the voice handles it; null when it is no longer pending. */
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
    const { subject } = approval.data.payload;
    // Read aloud and read back in its spoken form, every character that matters said as a word: one that cannot be
    // said unambiguously is approved in bb (astra review passes 5 and 6, finding 2).
    const { what, detail, place, inBb } = approvalWhat(subject);
    // What a session-long approval grants beyond this request: said with it, or that choice is not offered.
    const session = scopeText(subject.sessionGrant);
    const sessionScope = "said" in session && session.said !== "" ? session.said : null;
    const sessionOk = "said" in session && session.said.length <= COMMAND_VOICE_MAX * 2;
    const offered = DECISIONS.filter((decision) => approval.data.payload.availableDecisions.includes(decision) && (decision !== "allow_for_session" || sessionOk));
    const decisions = inBb === null ? offered : offered.filter((decision) => decision === "deny");
    const reason = approval.data.payload.reason ?? null;
    return { kind: "approval", interactionId, threadId, subject: subject.kind, what, detail, place, fingerprint: canonicalJson(subject), sessionScope, reason: reason === null ? null : spoken(reason, 300), decisions, inBb };
  }
  const titled = Titled.safeParse(interaction);
  return { kind: "other", interactionId, threadId, title: titled.success ? spoken(titled.data.payload.title ?? titled.data.payload.kind, 200) : "a request" };
}

export const DECISION_WORDS: Record<Decision, string> = {
  allow_once: "approve it this once",
  allow_for_session: "approve it for the rest of the session",
  deny: "deny it",
};

/**
 * "<thread> asks to <what> in <place>: <detail>." with the detail word for word, a full stop added only when it
 * ends in none: a plan's closing "../.." once lost a dot to tidying (astra review pass 4, finding 17).
 */
export function approvalSentence(pending: Extract<Pending, { kind: "approval" }>, thread: string): string {
  const where = pending.place === null ? "" : ` in ${pending.place}`;
  if (pending.detail === null) return `${thread} asks to ${pending.what}${where}.`;
  return `${thread} asks to ${pending.what}${where}: ${pending.detail}${/[.!?]$/u.test(pending.detail) ? "" : "."}`;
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
      const reason = pending.reason === null ? "" : ` Its reason: ${bare(pending.reason)}.`;
      const choices = pending.decisions
        .map((decision) => (decision === "allow_for_session" && pending.sessionScope !== null ? `${DECISION_WORDS[decision]}, which also lets it ${pending.sessionScope}` : DECISION_WORDS[decision]))
        .join(", or ");
      if (pending.inBb !== null) {
        const deny = pending.decisions.includes("deny") ? " You can deny it here." : "";
        return `${approvalSentence(pending, thread)}${reason} ${pending.inBb}${deny}`;
      }
      return `${approvalSentence(pending, thread)}${reason} You can ${choices}.`;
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
  "leave it",
  "leave that",
  "leave it blank",
  "leave that blank",
  "leave it empty",
  "no answer",
  "not needed",
  "none",
  "nothing",
]);
/** Words that may come before a skip and change nothing. */
const SKIP_LEAD = new Set("ok okay yeah yes sure um uh hmm so well just please let s lets you can".split(" "));
/** Words that may come after it and change nothing. */
const SKIP_TAIL = new Set("please thanks thank you for now".split(" "));

/**
 * Why `heard` is not a plain request to skip `question`, or null when it is: the whole utterance, filler aside, is
 * one of `SKIP_UTTERANCES`. A clarifying question once skipped an optional question on the model's word (astra
 * review pass 5, finding 29), and so did "Don't skip it" (pass 6).
 */
export function notASkip(heard: string, question: SpokenQuestion): string | null {
  const quoted = `("${spoken(heard, 200)}")`;
  const words = labelKey(heard).split(" ").filter((word) => word !== "");
  let from = 0;
  let to = words.length;
  while (from < to && SKIP_LEAD.has(words[from] ?? "")) from += 1;
  while (to > from && SKIP_TAIL.has(words[to - 1] ?? "")) to -= 1;
  const core = words.slice(from, to).join(" ");
  if (heard.includes("?") || !SKIP_UTTERANCES.has(core)) {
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
