import { describe, expect, it } from "vitest";

import { COMMAND_VOICE_MAX, PLAN_VOICE_MAX, buildAnswers, notAChoice, parsePending, readAloud, type SpokenQuestion } from "./questions";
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

  it("reads an approval with the decisions it offers, in bb's order", () => {
    expect(parsePending(commandApproval("thr_a", "int_a1", ["deny", "allow_once"]))).toEqual({
      kind: "approval",
      interactionId: "int_a1",
      threadId: "thr_a",
      subject: "command",
      what: "run a command",
      detail: "npm test",
      place: "slash w",
      fingerprint: expect.stringContaining('"cwd":"/w"'),
      sessionScope: null,
      reason: "To run the tests",
      decisions: ["deny"],
      inBb: "A command is approved only in bb's own approval screen, never by voice.",
    });
  });

  // Review pass 3: "get more permissions" was read back for a request that named the paths it may write.
  it("reads back the permissions, the files and what a session-long approval also grants", () => {
    const approval = (subject: Record<string, unknown>) => ({
      id: "int_a1",
      threadId: "thr_a",
      status: "pending",
      payload: { kind: "approval", availableDecisions: ["allow_once", "allow_for_session", "deny"], reason: null, subject: { itemId: "i1", ...subject } },
    });
    const permissions = { fileSystem: { read: ["/src"], write: ["/src/out", "/tmp/cache"] }, network: { enabled: true } };
    expect(parsePending(approval({ kind: "permission_grant", toolName: "Bash", permissions }))).toMatchObject({
      what: "get more permissions for Bash",
      // Each path quoted, so where one ends and the next starts is heard.
      detail: "read quote slash src unquote; write quote slash src slash out unquote and quote slash tmp slash cache unquote; network access",
      inBb: null,
    });
    expect(parsePending(approval({ kind: "file_change", writeScope: "/src/app", sessionGrant: { fileSystem: { read: [], write: ["/"] }, network: null } }))).toMatchObject({
      detail: "write quote slash src slash app unquote",
      sessionScope: "write quote slash unquote",
      decisions: ["allow_once", "allow_for_session", "deny"],
    });
    const pending = parsePending(approval({ kind: "file_change", writeScope: "/src/app", sessionGrant: { fileSystem: { read: [], write: ["/"] }, network: null } }));
    expect(pending === null ? "" : readAloud(pending, "It")).toContain("approve it for the rest of the session, which also lets it write quote slash unquote");
    // Too long to say whole, unreadable, or of a kind the voice cannot describe: approved in bb, never by voice.
    const many = { fileSystem: { read: [], write: Array.from({ length: 60 }, (_, i) => `/data/folder-${i}`) }, network: null };
    for (const subject of [{ kind: "permission_grant", toolName: null, permissions: many }, { kind: "permission_grant", toolName: null, permissions: { fileSystem: "everything" } }, { kind: "browser_takeover" }]) {
      expect(parsePending(approval(subject))).toMatchObject({ decisions: ["deny"], inBb: expect.stringContaining("Approve it in bb") });
    }
    // A session-long approval whose grant is too long to say is not offered by voice; once still is.
    expect(parsePending(approval({ kind: "file_change", writeScope: "/src", sessionGrant: many }))).toMatchObject({ decisions: ["allow_once", "deny"] });
  });

  // Astra review pass 6, finding 2: what a listener cannot hear (a space inside a path, heard as the gap between two;
  // a line break or a run of spaces in what a tool would do; code laid out over lines in a plan) is approved in bb.
  it("sends to bb what has a boundary a listener cannot hear", () => {
    const approval = (subject: Record<string, unknown>) => ({
      id: "int_a1",
      threadId: "thr_a",
      status: "pending",
      payload: { kind: "approval", availableDecisions: ["allow_once", "allow_for_session", "deny"], reason: null, subject: { itemId: "i1", ...subject } },
    });
    const spaced = { fileSystem: { read: [], write: ["/w/my src"] }, network: null };
    for (const subject of [
      { kind: "file_change", writeScope: "/w/my src" },
      { kind: "permission_grant", toolName: null, permissions: spaced },
      { kind: "tool_use", tool: "shell", presentation: { detail: "rm -rf build\nnpm ci" } },
      { kind: "tool_use", tool: "shell", presentation: { detail: "echo 'a  b'" } },
      { kind: "plan", plan: "1. Run:\n```\nrm -rf build\nnpm ci\n```" },
    ]) {
      expect(parsePending(approval(subject)), JSON.stringify(subject)).toMatchObject({ decisions: ["deny"], detail: null, inBb: expect.stringContaining("Approve it in bb") });
    }
    // A session grant that cannot be said is not offered by voice; this once still is.
    expect(parsePending(approval({ kind: "file_change", writeScope: "/w/src", sessionGrant: spaced }))).toMatchObject({ decisions: ["allow_once", "deny"], sessionScope: null });
    // The same with nothing unheard is said, each path quoted.
    expect(parsePending(approval({ kind: "tool_use", tool: "shell", presentation: { detail: "git add src/ *.ts" } }))).toMatchObject({
      detail: "git add quote src slash unquote quote star dot ts unquote",
      inBb: null,
    });
  });

  it("keeps a command whole, and reads one too long to read aloud whole without it, never cut", () => {
    const withCommand = (command: string) => commandApproval("thr_a", "int_a1", undefined, command);
    // The consequential part at the very end of the longest command the voice reads, with where it runs ("/w").
    const tail = "; rm -rf ./important-data";
    const longest = `printf ${"a".repeat(COMMAND_VOICE_MAX - "/w".length - "printf ".length - tail.length)}${tail}`;
    expect(longest.length + "/w".length).toBe(COMMAND_VOICE_MAX);
    expect(parsePending(withCommand(longest))).toMatchObject({
      detail: `printf ${"a".repeat(COMMAND_VOICE_MAX - "/w".length - "printf ".length - tail.length)} semicolon rm dash rf dot slash important dash data`,
      decisions: ["deny"],
    });
    // Every character but whitespace is said.
    expect(parsePending(withCommand("npm test \\\n  && git push"))).toMatchObject({ detail: "npm test backslash ampersand ampersand git push" });

    const long = `printf '%s\\n' ${Array.from({ length: 60 }, (_, i) => `arg${i}`).join(" ")}; rm -rf ./important-data`;
    expect(long.length).toBeGreaterThan(COMMAND_VOICE_MAX);
    const pending = parsePending(withCommand(long));
    expect(pending).toMatchObject({ kind: "approval", detail: null, decisions: ["deny"], inBb: expect.stringContaining("bb's own approval screen") });
    if (pending === null) throw new Error("none");
    const said = readAloud(pending, '"Fix it"');
    expect(said).toBe(
      `"Fix it" asks to run a command in slash w. Its reason: To run the tests. The command and where it runs are too long to read aloud in full (${long.length + 2} characters). A command is approved only in bb's own approval screen, never by voice. You can deny it here.`,
    );
    expect(said).not.toContain("printf");
  });

  // Astra review pass 2, finding 17: a long plan was clipped and could still be approved, its last steps unheard.
  it("sends a plan too long to read whole to bb, leaving only deny by voice", () => {
    const steps = Array.from({ length: 60 }, (_, index) => `${index + 1}. Step number ${index + 1}.`).join("\n");
    const plan = { ...commandApproval("thr_a"), payload: { kind: "approval", availableDecisions: ["allow_once", "allow_for_session", "deny"], reason: null, subject: { kind: "plan", plan: `${steps}\n61. Drop the production database.`, planFilePath: null, itemId: "i" } } };
    const parsed = parsePending(plan);
    expect(parsed).toMatchObject({ kind: "approval", detail: null, decisions: ["deny"] });
    expect(parsed?.kind === "approval" ? parsed.inBb : null).toMatch(/The plan is too long to read aloud in full .* Approve it in bb\./u);
    const fits = { ...plan, payload: { ...plan.payload, subject: { ...plan.payload.subject, plan: "x".repeat(PLAN_VOICE_MAX) } } };
    expect(parsePending(fits)).toMatchObject({ detail: "x".repeat(PLAN_VOICE_MAX), inBb: null });
  });

  it("reads a plan approval with the whole plan", () => {
    const plan = { ...commandApproval("thr_a"), payload: { kind: "approval", availableDecisions: ["allow_once", "deny"], reason: null, subject: { kind: "plan", plan: "1. Do it.\n2. Ship it.", planFilePath: null, itemId: "i" } } };
    expect(parsePending(plan)).toMatchObject({ kind: "approval", what: "go ahead with its plan", detail: "1. Do it. 2. Ship it." });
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

  it("says what an approval asks and the choices it offers", () => {
    const plan = { ...commandApproval("thr_a"), payload: { kind: "approval", availableDecisions: ["allow_once", "allow_for_session", "deny"], reason: null, subject: { kind: "plan", plan: "Ship it.", planFilePath: null, itemId: "i" } } };
    const planned = parsePending(plan);
    if (planned === null) throw new Error("none");
    expect(readAloud(planned, '"Fix it"')).toBe('"Fix it" asks to go ahead with its plan: Ship it. You can approve it this once, or approve it for the rest of the session, or deny it.');
  });

  // Astra review pass 6, finding 2: `git add src/*.ts` and `git add src/ *.ts` read back the same, and a yes approved
  // the broader one. A command is read, with where it runs, to be denied; approving it is bb's.
  it("reads a command with where it runs, and offers only to deny it", () => {
    const pending = parsePending(commandApproval("thr_a"));
    if (pending === null) throw new Error("none");
    expect(readAloud(pending, '"Fix it"')).toBe(
      '"Fix it" asks to run a command in slash w: npm test. Its reason: To run the tests. A command is approved only in bb\'s own approval screen, never by voice. You can deny it here.',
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
