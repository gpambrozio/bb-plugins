import { describe, expect, it } from "vitest";

import { DETAIL_VOICE_MAX, buildAnswers, notAChoice, parsePending, readAloud, type SpokenQuestion } from "./questions";
import { commandApproval, providerQuestion } from "./testing/fakes";

/** A question from bb's Ask User Question plugin, as bb 0.50 lists it (a plugin form). */
function pluginQuestion(threadId: string) {
  return {
    id: "int_p1",
    threadId,
    status: "pending",
    origin: { kind: "plugin", pluginId: "ask-user-question", rendererId: "ask-user-question" },
    payload: {
      kind: "plugin",
      title: "Approach",
      data: {
        questions: [
          {
            id: "q0",
            prompt: "Which approach?",
            shortLabel: "Approach",
            multiSelect: true,
            allowFreeText: true,
            options: [
              { value: "q0o0", label: "Rewrite it", description: "Start over" },
              { value: "q0o1", label: "Patch it", description: "Smallest change" },
              { value: "q0o2", label: "Leave it", description: "Do nothing" },
            ],
          },
        ],
      },
    },
  };
}

describe("parsePending", () => {
  it("reads a provider's question with its options", () => {
    const pending = parsePending(providerQuestion("thr_a"));
    expect(pending).toMatchObject({ kind: "question", via: "provider", interactionId: "int_q1", threadId: "thr_a" });
    if (pending?.kind !== "question") throw new Error("not a question");
    expect(pending.questions[0]?.options.map((option) => [option.n, option.label, option.value])).toEqual([
      [1, "Postgres (Recommended)", "q0o0"],
      [2, "SQLite", "q0o1"],
    ]);
  });

  it("reads bb's Ask User Question plugin form as a question, answered through respond", () => {
    expect(parsePending(pluginQuestion("thr_a"))).toMatchObject({ kind: "question", via: "plugin", interactionId: "int_p1" });
  });

  it("reads another plugin's form by its title only", () => {
    const form = { ...pluginQuestion("thr_a"), origin: { kind: "plugin", pluginId: "other", rendererId: "x" } };
    expect(parsePending(form)).toEqual({ kind: "other", interactionId: "int_p1", threadId: "thr_a", title: "Approach" });
  });

  it("reads an approval with what it asks, where it runs and whether it can be denied", () => {
    expect(parsePending(commandApproval("thr_a", "int_a1", ["deny", "allow_once"]))).toEqual({
      kind: "approval",
      interactionId: "int_a1",
      threadId: "thr_a",
      subject: "command",
      what: "run a command",
      detail: "npm test",
      place: "/w",
      reason: "To run the tests",
      canDeny: true,
    });
    expect(parsePending(commandApproval("thr_a", "int_a1", ["allow_once"]))).toMatchObject({ canDeny: false });
  });

  // Review pass 3: "get more permissions" was read for a request that named the paths it may write.
  it("reads the permissions and the files a change may write", () => {
    const approval = (subject: Record<string, unknown>) => ({
      id: "int_a1",
      threadId: "thr_a",
      status: "pending",
      payload: { kind: "approval", availableDecisions: ["allow_once", "allow_for_session", "deny"], reason: null, subject: { itemId: "i1", ...subject } },
    });
    const permissions = { fileSystem: { read: ["/src"], write: ["/src/out", "/tmp/cache"] }, network: { enabled: true } };
    expect(parsePending(approval({ kind: "permission_grant", toolName: "Bash", permissions }))).toMatchObject({
      what: "get more permissions for Bash",
      detail: "read /src; write /src/out and /tmp/cache; network access",
    });
    expect(parsePending(approval({ kind: "file_change", writeScope: "/src/app" }))).toMatchObject({ what: "change files", detail: "write /src/app" });
    // Claude Code's edits name no write scope (astra review pass 7, finding 34): read as what they are.
    expect(parsePending(approval({ kind: "file_change", writeScope: null }))).toMatchObject({ what: "change files", detail: null });
    expect(parsePending(approval({ kind: "browser_takeover" }))).toMatchObject({ what: "do something bb asks you to approve", detail: null, canDeny: true });
  });

  it("reads a plan approval, and cuts a detail too long to read, saying so", () => {
    const plan = { ...commandApproval("thr_a"), payload: { kind: "approval", availableDecisions: ["allow_once", "deny"], reason: null, subject: { kind: "plan", plan: "1. Do it.\n2. Ship it.", planFilePath: null, itemId: "i" } } };
    expect(parsePending(plan)).toMatchObject({ kind: "approval", what: "go ahead with its plan", detail: "1. Do it. 2. Ship it." });
    const long = parsePending(commandApproval("thr_a", "int_a1", undefined, `printf ${"a".repeat(DETAIL_VOICE_MAX)}`));
    expect(long?.kind === "approval" ? long.detail : null).toMatch(/…$/u);
    expect(long?.kind === "approval" ? long.detail?.length : 0).toBe(DETAIL_VOICE_MAX);
  });

  it("skips an interaction that is no longer pending, and anything unreadable", () => {
    expect(parsePending({ ...providerQuestion("thr_a"), status: "resolved" })).toBeNull();
    expect(parsePending({ nonsense: true })).toBeNull();
  });
});

describe("readAloud", () => {
  it("numbers the options and says how to answer", () => {
    const pending = parsePending(providerQuestion("thr_a"));
    if (pending === null) throw new Error("none");
    expect(readAloud(pending, '"Fix it"')).toBe(
      "Which database should it use? Options: 1. Postgres (Recommended) (The one already in use); 2. SQLite. Pick one. Or answer in your own words.",
    );
  });

  // Astra review passes 5 to 7, findings 2, 33 and 34: what a yes by voice approved could not be told apart by ear
  // (`git add src/*.ts` and `git add src/ *.ts`, a plan's `git add .`, an edit of one file or another). Every
  // approval is read, approving it is bb's, and the voice may deny it.
  it("reads every approval as approved in bb, and deniable here when bb offers it", () => {
    const approval = (subject: Record<string, unknown>, decisions = ["allow_once", "allow_for_session", "deny"]) => ({
      id: "int_a1",
      threadId: "thr_a",
      status: "pending",
      payload: { kind: "approval", availableDecisions: decisions, reason: null, subject: { itemId: "i1", ...subject } },
    });
    const read = (interaction: unknown) => {
      const pending = parsePending(interaction);
      if (pending === null) throw new Error("none");
      return readAloud(pending, '"Fix it"');
    };
    expect(read(commandApproval("thr_a"))).toBe(
      '"Fix it" asks to run a command in /w: npm test. Its reason: To run the tests. Approving it is done in bb\'s own approval screen, not by voice. You can deny it here.',
    );
    expect(read(approval({ kind: "plan", plan: "Run `git add .` before committing." }))).toBe(
      '"Fix it" asks to go ahead with its plan: Run `git add .` before committing. Approving it is done in bb\'s own approval screen, not by voice. You can deny it here.',
    );
    expect(read(approval({ kind: "file_change", writeScope: null }))).toBe('"Fix it" asks to change files. Approving it is done in bb\'s own approval screen, not by voice. You can deny it here.');
    expect(read(approval({ kind: "tool_use", tool: "shell", presentation: { detail: "git add src/ *.ts" } }, ["allow_once"]))).toBe(
      '"Fix it" asks to use the tool shell: git add src/ *.ts. Approving it is done in bb\'s own approval screen, not by voice.',
    );
  });
});

describe("buildAnswers", () => {
  const single = (parsePending(providerQuestion("thr_a")) as { questions: SpokenQuestion[] }).questions;
  const multi = (parsePending(pluginQuestion("thr_a")) as { questions: SpokenQuestion[] }).questions;

  it("takes an option by its number or its label, without the (Recommended)", () => {
    expect(buildAnswers(single, [{ options: [2] }], null)).toEqual({ ok: true, answers: { q0: { selected: ["q0o1"] } }, said: "SQLite", open: [] });
    expect(buildAnswers(single, [{ options: ["postgres"] }], null)).toMatchObject({ answers: { q0: { selected: ["q0o0"] } } });
    expect(buildAnswers(single, [{ options: ["2"] }], null)).toMatchObject({ answers: { q0: { selected: ["q0o1"] } } });
  });

  it("refuses an option the question does not have", () => {
    expect(buildAnswers(single, [{ options: ["MySQL"] }], null)).toMatchObject({ ok: false });
    expect(buildAnswers(single, [{ options: [3] }], null)).toMatchObject({ ok: false });
  });

  it("refuses two options for a single choice, and takes them for a multiple one", () => {
    expect(buildAnswers(single, [{ options: [1, 2] }], null)).toMatchObject({ ok: false });
    expect(buildAnswers(multi, [{ options: [1, "patch it"] }], null)).toEqual({ ok: true, answers: { q0: { selected: ["q0o0", "q0o1"] } }, said: "Rewrite it and Patch it", open: [] });
  });

  it("answers in the user's own words only from the transcript, never the model's", () => {
    expect(buildAnswers(single, [{ useSpokenWords: true }], "Use whatever the staging box has.")).toEqual({
      ok: true,
      answers: { q0: { selected: [], freeText: "Use whatever the staging box has." } },
      said: '"Use whatever the staging box has."',
      open: [],
    });
    expect(buildAnswers(single, [{ useSpokenWords: true }], null)).toMatchObject({ ok: false });
  });

  it("refuses own words where the question takes only its options", () => {
    const strict = single.map((question) => ({ ...question, allowFreeText: false }));
    expect(buildAnswers(strict, [{ useSpokenWords: true }], "anything")).toMatchObject({ ok: false });
  });

  it("says which required questions are still open, and needs an answer for each pick", () => {
    const two = [...single, { ...single[0], id: "q1", prompt: "And the cache?" } as SpokenQuestion];
    expect(buildAnswers(two, [{ question: 1, options: [1] }], null)).toMatchObject({ ok: true, open: [two[1]] });
    expect(buildAnswers(two, [{ question: 1, options: [1] }, { question: 2, options: [2] }], null)).toMatchObject({ ok: true, said: "1: Postgres (Recommended); 2: SQLite", open: [] });
    expect(buildAnswers(single, [{}], null)).toMatchObject({ ok: false });
    expect(buildAnswers(two, [{ options: [1] }], null)).toMatchObject({ ok: false });
  });

  it("takes one question's own words per call, and adds each answer to those kept", () => {
    const free = (id: string, prompt: string): SpokenQuestion => ({ id, prompt, header: null, multiSelect: false, allowFreeText: true, required: true, options: [] });
    const two = [free("name", "Project name?"), free("date", "Target date?")];
    // One span of words cannot be split between two answers.
    expect(buildAnswers(two, [{ question: 1, useSpokenWords: true }, { question: 2, useSpokenWords: true }], "Call it Atlas. Next Friday.")).toMatchObject({
      ok: false,
      error: expect.stringContaining("one question at a time"),
    });
    const first = buildAnswers(two, [{ question: 1, useSpokenWords: true }], "Call it Atlas.");
    expect(first).toMatchObject({ ok: true, answers: { name: { selected: [], freeText: "Call it Atlas." } }, open: [two[1]] });
    if (!first.ok) throw new Error(first.error);
    expect(buildAnswers(two, [{ question: 2, useSpokenWords: true }], "Next Friday.", first.answers)).toEqual({
      ok: true,
      answers: { name: { selected: [], freeText: "Call it Atlas." }, date: { selected: [], freeText: "Next Friday." } },
      said: '1: "Call it Atlas."; 2: "Next Friday."',
      open: [],
    });
  });
});

describe("notAChoice", () => {
  const question: SpokenQuestion = {
    id: "q",
    prompt: "Ship it now?",
    header: null,
    multiSelect: false,
    allowFreeText: false,
    required: true,
    options: [
      { n: 1, value: "y", label: "Yes", description: null },
      { n: 2, value: "n", label: "No", description: null },
    ],
  };
  const [yes, no] = question.options;

  it("takes an option whose label is a negation word when it is the one said", () => {
    expect(notAChoice("No.", question, no === undefined ? [] : [no])).toBeNull();
    expect(notAChoice("Yes, ship it.", question, yes === undefined ? [] : [yes])).toBeNull();
  });

  it("refuses a question, a negation, and words naming the other option too", () => {
    expect(notAChoice("Which is safer?", question, yes === undefined ? [] : [yes])).toMatch(/asked something/u);
    expect(notAChoice("never mind, I don't know", question, yes === undefined ? [] : [yes])).toMatch(/not a plain choice/u);
    expect(notAChoice("yes or no, I can't decide", question, yes === undefined ? [] : [yes])).toMatch(/not a plain choice/u);
    expect(notAChoice("Yes. No.", question, yes === undefined ? [] : [yes])).toMatch(/also name option 2, No/u);
  });
});
