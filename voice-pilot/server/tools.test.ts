import { describe, expect, it } from "vitest";

import { DebugLog } from "./debug-log";
import { UtteranceLog } from "./policy";
import { PromptEdits } from "./prompt-edits";
import { CONFIRM_WINDOW_MS, TOOLS, VoiceTools, type ToolDeps } from "./tools";
import { FakeBb, FakeClock, commandApproval, fileChangeApproval, providerQuestion, thread } from "./testing/fakes";

function setup(extra: Partial<ToolDeps> = {}) {
  const clock = new FakeClock();
  const bb = new FakeBb();
  const utterances = new UtteranceLog(clock);
  const debug = new DebugLog("vp_1", clock.now(), () => clock.now());
  const opened: string[] = [];
  const links: { url: string; label: string }[] = [];
  const sent: string[] = [];
  let ended = 0;
  let muted = 0;
  let focused: string | null = null;
  const tools = new VoiceTools({
    bb,
    clock,
    debug,
    words: (from, to) => utterances.between(from, to),
    open: (id) => opened.push(id),
    openLink: (url, label) => links.push({ url, label }),
    focused: () => focused,
    end: () => (ended += 1),
    mute: async () => {
      muted += 1;
      return true;
    },
    sent: (id) => sent.push(id),
    ...extra,
  });
  let n = 0;
  /** The user says `text`, a moment later. */
  const say = async (text: string) => {
    await clock.advance(500);
    n += 1;
    utterances.committed(`u${n}`);
    utterances.transcribed(`u${n}`, text);
  };
  /** A tool call from a response that starts now. */
  const run = async (name: string, args: Record<string, unknown> = {}) => {
    await clock.advance(200);
    return tools.run(name, args, clock.now());
  };
  return { clock, bb, debug, tools, opened, links, sent, say, run, ended: () => ended, muted: () => muted, focus: (id: string | null) => (focused = id) };
}

describe("the tool list", () => {
  it("has no tool that merges, archives, deletes, renames or changes settings", () => {
    const names = TOOLS.map((tool) => tool.name);
    expect(names.filter((name) => /merge|archive|delete|remove|rename|setting|permission|publish|plugin_command|cli/iu.test(name))).toEqual([]);
    expect(names).toEqual(
      expect.arrayContaining(["get_briefing", "read_question", "answer_question", "decide_request", "confirm_decision", "send_message", "end_session"]),
    );
  });
});

describe("reads", () => {
  it("give the whole briefing in one call, and a thread in depth", async () => {
    const { run } = setup();
    expect(await run("get_briefing")).toEqual({ ok: true, briefing: "Fix the login test (web): working." });
    expect(await run("get_thread", { thread_id: "thr_a" })).toEqual({ ok: true, thread: "Fix the login test: the agent said it is done." });
    expect(await run("get_thread", { thread_id: "thr_nope" })).toMatchObject({ ok: false });
    expect(await run("get_thread", { thread_id: "../etc" })).toMatchObject({ ok: false });
  });

  it("find threads by topic and name the one on screen", async () => {
    const { run, focus } = setup();
    expect(await run("find_threads", { query: "login" })).toMatchObject({ ok: true, threads: [{ thread_id: "thr_a", title: "Fix the login test", project: "web" }] });
    expect(await run("current_thread")).toEqual({ ok: true, note: "No thread is on the user's screen." });
    focus("thr_a");
    expect(await run("current_thread")).toMatchObject({ ok: true, title: "Fix the login test" });
  });

  it("open a thread in the window holding the call", async () => {
    const { run, opened } = setup();
    expect(await run("open_thread", { thread_id: "thr_a" })).toEqual({ ok: true, opened: "Fix the login test" });
    expect(await run("open_thread", { thread_id: "thr_missing" })).toMatchObject({ ok: false });
    expect(opened).toEqual(["thr_a"]);
  });
});

const REPLY = [
  "Two pull requests are ready.",
  "",
  "```ui",
  'Card("Ready to merge", [',
  '  Table(["PR", "What", "Next"], [',
  '    ["https://github.com/acme/web/pull/20", "Login: remember the device", "You: merge"],',
  '    ["https://github.com/acme/api/pull/7", "Rate limits per key", "The reviewer"]',
  "  ])",
  "])",
  "```",
].join("\n");

describe("read_reply", () => {
  it("gives everything in the latest reply, its table row by row, with the links numbered", async () => {
    const { run, bb } = setup();
    bb.replies.set("thr_a", REPLY);
    expect(await run("read_reply", { thread_id: "thr_a" })).toEqual({
      ok: true,
      thread: "Fix the login test",
      reply: [
        "Two pull requests are ready.",
        "",
        "Ready to merge:",
        "- Row 1: PR: [link 1]; What: Login: remember the device; Next: You: merge",
        "- Row 2: PR: [link 2]; What: Rate limits per key; Next: The reviewer",
      ].join("\n"),
      links: [
        { link: 1, url: "https://github.com/acme/web/pull/20" },
        { link: 2, url: "https://github.com/acme/api/pull/7" },
      ],
      note: expect.stringMatching(/never read URLs/u),
    });
  });

  it("gives a long reply in parts, each with its own links", async () => {
    const { run, bb } = setup();
    const lines = Array.from({ length: 120 }, (_, i) => `Line ${i + 1} of the report, about https://example.com/item/${i + 1} and nothing else.`);
    bb.replies.set("thr_a", lines.join("\n"));
    const first = await run("read_reply", { thread_id: "thr_a" });
    expect(first).toMatchObject({ ok: true, part: 1, parts: expect.any(Number) });
    expect(JSON.stringify(first).length).toBeLessThan(4_000);
    const second = (await run("read_reply", { thread_id: "thr_a", part: 2 })) as { reply: string; links: { link: number }[] };
    expect(second.reply).not.toContain("Line 1 ");
    expect(second.links.length).toBeGreaterThan(0);
    expect(second.links.every((link) => second.reply.includes(`[link ${link.link}]`))).toBe(true);
  });

  it("says when there is no reply, and refuses a thread that is not there", async () => {
    const { run } = setup();
    expect(await run("read_reply", { thread_id: "thr_a" })).toEqual({ ok: true, thread: "Fix the login test", note: "Its agent has not replied yet." });
    expect(await run("read_reply", { thread_id: "thr_nope" })).toMatchObject({ ok: false });
  });
});

describe("open_link", () => {
  it("opens a link read in this session by its number, and says what it opened", async () => {
    const { run, bb, links } = setup();
    bb.replies.set("thr_a", REPLY);
    await run("read_reply", { thread_id: "thr_a" });
    expect(await run("open_link", { link: 2 })).toMatchObject({ ok: true, opened: "github.com/acme/api/pull/7" });
    expect(await run("open_link", { url: "https://github.com/acme/web/pull/20/" })).toMatchObject({ ok: true });
    expect(links).toEqual([
      { url: "https://github.com/acme/api/pull/7", label: "github.com/acme/api/pull/7" },
      { url: "https://github.com/acme/web/pull/20", label: "github.com/acme/web/pull/20" },
    ]);
  });

  it("opens a URL the model wrote only after the user says yes to its read-back", async () => {
    const { run, say, links } = setup();
    const url = "https://github.com/acme/web/pulls";
    expect(await run("open_link", { url })).toMatchObject({ ok: false, read_back: "It is not a link from anything read in this session. Open https colon slash slash github dot com slash acme slash web slash pulls?" });
    expect(links).toEqual([]);
    await say("hmm, not sure");
    expect(await run("open_link", { url })).toMatchObject({ ok: false, read_back: expect.any(String) });
    expect(links).toEqual([]);
    await say("yes, open it");
    expect(await run("open_link", { url })).toMatchObject({ ok: true, opened: "github.com/acme/web/pulls" });
    expect(links).toEqual([{ url, label: "github.com/acme/web/pulls" }]);
  });

  // Astra review pass 6, finding 31: the read-back used the card's short label, so two addresses differing in scheme
  // and host read the same, and a long one was cut with an ellipsis. It reads the whole address.
  it("reads back the whole address of a link the voice wrote, scheme and host included, never cut", async () => {
    const { run } = setup();
    const secure = (await run("open_link", { url: "https://www.example.org/docs" })) as { read_back: string };
    const plain = (await run("open_link", { url: "http://example.org/docs" })) as { read_back: string };
    expect(secure.read_back).toBe("It is not a link from anything read in this session. Open https colon slash slash www dot example dot org slash docs?");
    expect(plain.read_back).toBe("It is not a link from anything read in this session. Open http colon slash slash example dot org slash docs?");
    const long = `https://example.org/${Array.from({ length: 12 }, (_, i) => `section${i}`).join("/")}`;
    const read = (await run("open_link", { url: long })) as { ok: boolean; read_back?: string };
    expect(read.read_back).toContain("section11?");
    expect(read.read_back).not.toContain("…");
  });

  it("takes the yes to a URL's read-back only once the read-back was heard to its end", async () => {
    let heard: { heardAt: number; until: number | null; said: string | null } | { cut: true } | null = null;
    const { run, say, links } = setup({ mark: () => "m", readBack: () => heard });
    const url = "https://github.com/acme/web/pulls";
    await run("open_link", { url });
    await say("Yes.");
    expect(await run("open_link", { url })).toMatchObject({ ok: false, error: expect.stringContaining("not been said to its end") });
    heard = { cut: true };
    expect(await run("open_link", { url })).toMatchObject({ ok: false, read_back: expect.any(String) });
    expect(links).toEqual([]);
  });

  it("refuses an unknown link number, a link that is not http(s), and one with a password in it", async () => {
    const { run, links } = setup();
    expect(await run("open_link", { link: 9 })).toMatchObject({ ok: false, error: expect.stringMatching(/no such link/u) });
    expect(await run("open_link", { url: "file:///etc/passwd" })).toMatchObject({ ok: false, error: expect.stringMatching(/http or https/u) });
    expect(await run("open_link", { url: "javascript:alert(1)" })).toMatchObject({ ok: false });
    expect(await run("open_link", { url: "https://user:secret@example.com/" })).toMatchObject({ ok: false, error: expect.stringMatching(/password/u) });
    expect(await run("open_link", {})).toMatchObject({ ok: false });
    expect(links).toEqual([]);
  });

  it("shows a thread link in bb, in the window holding the call", async () => {
    const { run, bb, opened, links } = setup();
    bb.replies.set("thr_a", "See [the worker's report](@thread:thr_a#msg=4).");
    expect(await run("read_reply", { thread_id: "thr_a" })).toMatchObject({ reply: "See the worker's report [link 1].", links: [{ link: 1, url: "bb:thread/thr_a#msg=4" }] });
    expect(await run("open_link", { link: 1 })).toEqual({ ok: true, opened: "the thread Fix the login test" });
    expect(opened).toEqual(["thr_a"]);
    expect(links).toEqual([]);
  });
});

describe("sends", () => {
  it("send the model's message with the user's own words beside it, for the agent only, and say what went", async () => {
    const { run, say, bb, sent } = setup();
    await say("Tell the login one to also add tests for the error path.");
    const result = await run("send_message", { thread_id: "thr_a", message: "Also add tests for the error path." });
    expect(result).toEqual({ ok: true, thread: "Fix the login test", sent: "Also add tests for the error path.", delivery: "sent" });
    expect(bb.sends).toHaveLength(1);
    expect(bb.sends[0]?.message).toBe("Also add tests for the error path.");
    expect(bb.sends[0]?.note).toContain('"Tell the login one to also add tests for the error path."');
    // The thread is told that it is the one the words name, not some other thread to message.
    expect(bb.sends[0]?.note).toContain('The user sent the message above to this thread ("Fix the login test") by voice');
    expect(bb.sends[0]?.note).toContain("where their words name a thread, they mean this one");
    expect(sent).toEqual(["thr_a"]);
  });

  it("carry in the next note only the words said since the last send", async () => {
    const { run, say, bb, clock } = setup();
    await say("First thing.");
    await run("send_message", { thread_id: "thr_a", message: "First thing." });
    await clock.advance(3_000);
    await say("Second thing.");
    await run("send_message", { thread_id: "thr_a", message: "Second thing." });
    expect(bb.sends[1]?.note).toContain('"Second thing."');
    expect(bb.sends[1]?.note).not.toContain("First thing.");
  });

  it("refuse an empty message, an unknown thread, and a burst", async () => {
    const { run, bb, say } = setup();
    await say("Send it one.");
    expect(await run("send_message", { thread_id: "thr_a", message: "  " })).toMatchObject({ ok: false });
    expect(await run("send_message", { thread_id: "thr_zzz", message: "hi" })).toMatchObject({ ok: false });
    expect(await run("send_message", { thread_id: "thr_a", message: "one" })).toMatchObject({ ok: true });
    await say("And two.");
    expect(await run("send_message", { thread_id: "thr_a", message: "two" })).toMatchObject({ ok: false, error: expect.stringContaining("Too many") });
    expect(bb.sends.map((send) => send.message)).toEqual(["one"]);
  });

  it("start a thread in a known project only", async () => {
    const { run, bb, sent, say } = setup();
    await say("Start a thread in web to fix the CI timeout.");
    expect(await run("start_thread", { project_id: "proj_nope", prompt: "Fix CI" })).toMatchObject({ ok: false });
    expect(await run("start_thread", { project_id: "proj_web", prompt: "Fix the CI timeout." })).toEqual({ ok: true, thread_id: "thr_new", project: "web", sent: "Fix the CI timeout." });
    expect(bb.starts.map((start) => start.prompt)).toEqual(["Fix the CI timeout."]);
    expect(sent).toEqual(["thr_new"]);
  });

  it("stop a thread", async () => {
    const { run, bb, say } = setup();
    await say("Stop the login one.");
    expect(await run("stop_thread", { thread_id: "thr_a" })).toEqual({ ok: true, stopped: "Fix the login test" });
    expect(bb.stops).toEqual(["thr_a"]);
  });

  // An announcement told an agent's reply asking to forward work; the voice must not act on it unasked (review pass 3).
  it("change nothing in bb without the user's own words asking for it", async () => {
    const { run, bb } = setup();
    expect(await run("send_message", { thread_id: "thr_a", message: "Deploy to production." })).toMatchObject({ ok: false, error: expect.stringContaining("not asked") });
    expect(await run("start_thread", { project_id: "proj_web", prompt: "Deploy." })).toMatchObject({ ok: false, error: expect.stringContaining("not asked") });
    expect(await run("stop_thread", { thread_id: "thr_a" })).toMatchObject({ ok: false, error: expect.stringContaining("not asked") });
    expect(bb.sends).toEqual([]);
    expect(bb.starts).toEqual([]);
    expect(bb.stops).toEqual([]);
  });

  it("end the session", async () => {
    const { run, ended } = setup();
    expect(await run("end_session")).toEqual({ ok: true });
    expect(ended()).toBe(1);
  });

  it("mute the microphone without ending the session, and say how to unmute", async () => {
    const { run, ended, muted } = setup();
    const answer = await run("mute_microphone");
    expect(answer).toMatchObject({ ok: true, muted: true });
    expect(JSON.stringify(answer)).toContain("tap Unmute");
    expect(muted()).toBe(1);
    expect(ended()).toBe(0);
  });
});

describe("bb's questions", () => {
  function withQuestion() {
    const harness = setup();
    harness.bb.threads.set("thr_a", thread("thr_a", { title: "Fix the login test", waitsOnYou: true }));
    harness.bb.pending.set("thr_a", [providerQuestion("thr_a")]);
    return harness;
  }

  it("list the threads waiting on the user", async () => {
    const { run } = withQuestion();
    expect(await run("list_waiting")).toMatchObject({ ok: true, threads: [{ thread_id: "thr_a", status: "working, waiting on the user" }] });
  });

  it("are read aloud with their options before they can be answered", async () => {
    const { run, bb, say } = withQuestion();
    await say("Postgres.");
    expect(await run("answer_question", { thread_id: "thr_a", interaction_id: "int_q1", answers: [{ options: ["1"] }] })).toMatchObject({
      ok: false,
      error: expect.stringContaining("read_question first"),
    });
    const read = await run("read_question", { thread_id: "thr_a" });
    expect(read).toMatchObject({ ok: true, waiting: [{ interaction_id: "int_q1", kind: "question", read_aloud: expect.stringContaining("1. Postgres") }] });
    expect(bb.answers).toEqual([]);
  });

  it("are answered with the user's choice, and the result says what was sent", async () => {
    const { run, bb, say } = withQuestion();
    await run("read_question", { thread_id: "thr_a" });
    await say("The second one.");
    const result = await run("answer_question", { thread_id: "thr_a", interaction_id: "int_q1", answers: [{ options: ["2"] }] });
    expect(result).toEqual({ ok: true, thread: "Fix the login test", answered: "SQLite", note: "Say back what was sent." });
    expect(bb.answers).toEqual([{ threadId: "thr_a", interactionId: "int_q1", via: "provider", answers: { q0: { selected: ["q0o1"] } } }]);
  });

  it("take the user's own words since the question was read, word for word, never earlier ones", async () => {
    const { run, bb, say } = withQuestion();
    await say("Something said before the question.");
    await run("read_question", { thread_id: "thr_a" });
    await say("Whatever staging uses.");
    await run("answer_question", { thread_id: "thr_a", interaction_id: "int_q1", answers: [{ use_spoken_words: true }] });
    expect(bb.answers[0]?.answers).toEqual({ q0: { selected: [], freeText: "Whatever staging uses." } });
  });

  it("bind each free-text answer to its own question, and send once both are answered", async () => {
    const { run, bb, say } = setup();
    const ask = (id: string, prompt: string) => ({ id, prompt, allowFreeText: true, required: true, options: [] });
    bb.pending.set("thr_a", [providerQuestion("thr_a", "int_q1", { payload: { kind: "user_question", questions: [ask("name", "Project name?"), ask("date", "Target date?")] } })]);
    await run("read_question", { thread_id: "thr_a" });
    await say("Call it Atlas. Next Friday.");
    // Both from one span of words: refused, not the whole span copied into each.
    expect(
      await run("answer_question", { thread_id: "thr_a", interaction_id: "int_q1", answers: [{ question: 1, use_spoken_words: true }, { question: 2, use_spoken_words: true }] }),
    ).toMatchObject({ ok: false, error: expect.stringContaining("One question per answer") });
    expect(await run("answer_question", { thread_id: "thr_a", interaction_id: "int_q1", answers: [{ question: 1, use_spoken_words: true }] })).toMatchObject({
      ok: true,
      kept: '1: "Call it Atlas. Next Friday."',
      still_open: ["2: Target date?"],
    });
    expect(bb.answers).toEqual([]);
    // Reading it again keeps the answer given; the next answer's words start after it.
    await run("read_question", { thread_id: "thr_a" });
    await say("The fourth of December.");
    expect(await run("answer_question", { thread_id: "thr_a", interaction_id: "int_q1", answers: [{ question: 2, use_spoken_words: true }] })).toMatchObject({
      ok: true,
      answered: '1: "Call it Atlas. Next Friday."; 2: "The fourth of December."',
    });
    expect(bb.answers).toEqual([
      {
        threadId: "thr_a",
        interactionId: "int_q1",
        via: "provider",
        answers: { name: { selected: [], freeText: "Call it Atlas. Next Friday." }, date: { selected: [], freeText: "The fourth of December." } },
      },
    ]);
  });

  // Astra review pass 4, finding 25: the voice asked which database, the user said "the second one", and option
  // 2 went to the unasked environment question too. A form of several is read and answered one question at a
  // time, in order: a call answers the question asked only, and the next takes words said after it.
  it("answer one question of several per utterance: the one asked, in order, never the next with the same words", async () => {
    const { run, bb, say, clock } = setup();
    const choose = (id: string, prompt: string, labels: string[], required = true) => ({
      id,
      prompt,
      allowFreeText: false,
      required,
      options: labels.map((label, index) => ({ value: `${id}${index}`, label })),
    });
    const form = (required: boolean) =>
      providerQuestion("thr_a", "int_q1", {
        payload: { kind: "user_question", questions: [choose("db", "Which database?", ["Postgres", "SQLite"]), choose("env", "Which environment?", ["Staging", "Production"], required)] },
      });
    bb.pending.set("thr_a", [form(true)]);
    const read = (await run("read_question", { thread_id: "thr_a" })) as { waiting: { read_aloud: string }[] };
    expect(read.waiting[0]?.read_aloud).toBe("Question 1 of 2: Which database? Options: 1. Postgres; 2. SQLite. Pick one.");
    await say("The second one.");
    const answer = (answers: unknown[]) => run("answer_question", { thread_id: "thr_a", interaction_id: "int_q1", answers });
    // Both questions from the one utterance: refused.
    expect(await answer([{ question: 1, options: ["2"] }, { question: 2, options: ["2"] }])).toMatchObject({ ok: false, error: expect.stringContaining("One question per answer") });
    // The unasked question alone: refused, and those words answer nothing now.
    expect(await answer([{ question: 2, options: ["2"] }])).toMatchObject({ ok: false, error: expect.stringContaining("Question 1 is next") });
    expect(await answer([{ question: 1, options: ["2"] }])).toMatchObject({ ok: false, error: expect.stringContaining("has not answered") });
    await say("The second one.");
    expect(await answer([{ question: 1, options: ["2"] }])).toMatchObject({
      ok: true,
      kept: "1: SQLite",
      next_question: "Question 2 of 2: Which environment? Options: 1. Staging; 2. Production. Pick one.",
    });
    // The same words do not answer the next question.
    expect(await answer([{ question: 2, options: ["2"] }])).toMatchObject({ ok: false, error: expect.stringContaining("has not answered") });
    expect(bb.answers).toEqual([]);
    // Read again, only the question still open is read.
    const again = (await run("read_question", { thread_id: "thr_a" })) as { waiting: { read_aloud: string }[] };
    expect(again.waiting[0]?.read_aloud).toContain("Question 2 of 2: Which environment?");
    expect(again.waiting[0]?.read_aloud).not.toContain("database");
    await say("Staging.");
    expect(await answer([{ question: 2, options: ["1"] }])).toMatchObject({ ok: true, answered: "1: SQLite; 2: Staging" });
    expect(bb.answers.map((sent) => sent.answers)).toEqual([{ db: { selected: ["db1"] }, env: { selected: ["env0"] } }]);

    // An optional question is asked too, and skipped only when the user says so; a required one cannot be.
    await clock.advance(60_000);
    bb.answers.length = 0;
    bb.pending.set("thr_a", [form(false)]);
    await run("read_question", { thread_id: "thr_a" });
    await say("Skip it.");
    expect(await answer([{ question: 1, skip: true }])).toMatchObject({ ok: false, error: expect.stringContaining("cannot be skipped") });
    await say("Postgres.");
    expect(await answer([{ question: 1, options: ["1"] }])).toMatchObject({ ok: true, next_question: expect.stringContaining("You may skip it.") });
    // Astra review pass 5, finding 29: a clarifying question was taken as a skip and sent the form. A skip takes
    // the user's plain word to skip; a question, a hedge, an option named or no skip word keeps the form open.
    // Astra review pass 6, finding 29: "Don't skip it" was a skip, found inside the words; a skip is the whole utterance.
    for (const words of ["What's the difference between staging and production?", "Maybe skip it, or staging.", "Skip it, staging is fine.", "Okay.", "Don't skip it.", "No, don't skip that one.", "I'd rather not skip it."]) {
      await say(words);
      expect(await answer([{ question: 2, skip: true }]), words).toMatchObject({ ok: false, error: expect.stringContaining("not a plain request to skip") });
      expect(bb.answers, words).toEqual([]);
    }
    await say("Okay, skip that one, please.");
    expect(await answer([{ question: 2, skip: true }])).toMatchObject({ ok: true, answered: "1: Postgres" });
    expect(bb.answers.map((sent) => sent.answers)).toEqual([{ db: { selected: ["db0"] } }]);
  });

  // Astra review pass 5, finding 30: two prompts waited in one thread, the voice read the database question, and
  // "the second one" went to the environment form, which read_question had marked read too. Reading marks the one
  // read aloud only; the others are listed, and each is read on its own before it takes an answer or a decision.
  it("take an answer only for the one item of a thread read aloud, never a sibling read with it", async () => {
    const { run, bb, say } = setup();
    const environment = {
      id: "int_p1",
      threadId: "thr_a",
      status: "pending",
      origin: { kind: "plugin", pluginId: "ask-user-question", rendererId: "ask-user-question" },
      payload: {
        kind: "plugin",
        title: "Environment",
        data: { questions: [{ id: "env", prompt: "Which environment?", options: [{ value: "staging", label: "Staging" }, { value: "production", label: "Production" }] }] },
      },
    };
    bb.pending.set("thr_a", [providerQuestion("thr_a"), environment, commandApproval("thr_a", "int_a9")]);
    const read = (await run("read_question", { thread_id: "thr_a" })) as { waiting: { interaction_id: string; read_aloud: string }[]; also_waiting: { interaction_id: string }[] };
    expect(read.waiting.map((item) => item.interaction_id)).toEqual(["int_q1"]);
    expect(read.waiting[0]?.read_aloud).toContain("Which database");
    expect(JSON.stringify(read.waiting)).not.toContain("environment");
    expect(read.also_waiting.map((item) => item.interaction_id)).toEqual(["int_p1", "int_a9"]);
    await say("The second one.");
    // The siblings were not read: neither takes an answer or a decision.
    expect(await run("answer_question", { thread_id: "thr_a", interaction_id: "int_p1", answers: [{ options: ["2"] }] })).toMatchObject({ ok: false, error: expect.stringContaining("Read it with read_question first") });
    expect(await run("decide_request", { thread_id: "thr_a", interaction_id: "int_a9", decision: "allow_once" })).toMatchObject({ ok: false, error: expect.stringContaining("Read it with read_question first") });
    expect(bb.answers).toEqual([]);
    // Read on its own, the form is the one that takes the next words, and the database question waits to be read again.
    const next = (await run("read_question", { thread_id: "thr_a", interaction_id: "int_p1" })) as { waiting: { read_aloud: string }[] };
    expect(next.waiting[0]?.read_aloud).toContain("Which environment?");
    await say("Staging.");
    expect(await run("answer_question", { thread_id: "thr_a", interaction_id: "int_q1", answers: [{ options: ["2"] }] })).toMatchObject({ ok: false, error: expect.stringContaining("Another question was read aloud after this one") });
    expect(await run("answer_question", { thread_id: "thr_a", interaction_id: "int_p1", answers: [{ options: ["1"] }] })).toMatchObject({ ok: true, answered: "Staging" });
    expect(bb.answers.map((sent) => [sent.interactionId, sent.answers])).toEqual([["int_p1", { env: { selected: ["staging"] } }]]);
  });

  // Review pass 3: an option was sent with no word from the user, and a free-text answer took words said for
  // another thread's question.
  it("take an option only when the user named it since the question was read", async () => {
    const { run, bb, say } = withQuestion();
    await run("read_question", { thread_id: "thr_a" });
    const pick = () => run("answer_question", { thread_id: "thr_a", interaction_id: "int_q1", answers: [{ options: ["2"] }] });
    expect(await pick()).toMatchObject({ ok: false, error: expect.stringContaining("has not answered") });
    await say("Hmm, Postgres I guess.");
    expect(await pick()).toMatchObject({ ok: false, error: expect.stringContaining("do not name option 2") });
    expect(bb.answers).toEqual([]);
    await say("Actually, SQLite.");
    expect(await pick()).toMatchObject({ ok: true, answered: "SQLite" });
  });

  // Astra review pass 2, finding 4: naming the options in a question counted as choosing one.
  it("take no option from a question about them, a negation, or words that name another option too", async () => {
    for (const words of ["What is the difference between Postgres and SQLite?", "what is the difference between postgres and sqlite", "Not Postgres.", "Postgres, or maybe SQLite"]) {
      const { run, bb, say } = withQuestion();
      await run("read_question", { thread_id: "thr_a" });
      await say(words);
      const first = await run("answer_question", { thread_id: "thr_a", interaction_id: "int_q1", answers: [{ options: ["1"] }] });
      expect(first, words).toMatchObject({ ok: false });
      expect(bb.answers, words).toEqual([]);
      // Asked again, the plain answer that follows is taken.
      await say("SQLite.");
      expect(await run("answer_question", { thread_id: "thr_a", interaction_id: "int_q1", answers: [{ options: ["2"] }] }), words).toMatchObject({ ok: true, answered: "SQLite" });
    }
  });

  // Astra review pass 3, finding 4: in a multi-select, a hedge naming both options submitted both.
  it("take no hedged answer to a multi-select, and take both on a plain 'and'", async () => {
    for (const words of ["Postgres, or maybe SQLite.", "Probably Postgres and SQLite.", "Either Postgres or SQLite, I guess."]) {
      const { run, bb, say } = setup();
      bb.threads.set("thr_a", thread("thr_a", { title: "Fix the login test", waitsOnYou: true }));
      const question = providerQuestion("thr_a") as { payload: { questions: Array<Record<string, unknown>> } };
      bb.pending.set("thr_a", [{ ...question, payload: { ...question.payload, questions: [{ ...question.payload.questions[0], multiSelect: true }] } }]);
      await run("read_question", { thread_id: "thr_a" });
      await say(words);
      const both = () => run("answer_question", { thread_id: "thr_a", interaction_id: "int_q1", answers: [{ options: ["1", "2"] }] });
      expect(await both(), words).toMatchObject({ ok: false, error: expect.stringContaining("not a plain choice") });
      expect(bb.answers, words).toEqual([]);
      await say("Postgres and SQLite.");
      expect(await both(), words).toMatchObject({ ok: true, answered: "Postgres (Recommended) and SQLite" });
    }
  });

  it("give the words to the question read last: one read before it is read again first", async () => {
    const { run, bb, say } = withQuestion();
    bb.threads.set("thr_b", thread("thr_b", { title: "Release notes" }));
    bb.pending.set("thr_b", [providerQuestion("thr_b", "int_qb")]);
    await run("read_question", { thread_id: "thr_a" });
    await run("read_question", { thread_id: "thr_b" });
    await say("SQLite.");
    expect(await run("answer_question", { thread_id: "thr_a", interaction_id: "int_q1", answers: [{ options: ["2"] }] })).toMatchObject({
      ok: false,
      error: expect.stringContaining("Another question was read aloud after this one"),
    });
    expect(bb.answers).toEqual([]);
    expect(await run("answer_question", { thread_id: "thr_b", interaction_id: "int_qb", answers: [{ options: ["2"] }] })).toMatchObject({ ok: true });
    expect(bb.answers.map((answer) => answer.threadId)).toEqual(["thr_b"]);
  });

  it("never give one question's answer the words said for another", async () => {
    const { run, bb, say, clock } = setup();
    const ask = (id: string, prompt: string) => ({ id, prompt, allowFreeText: true, required: true, options: [] });
    bb.threads.set("thr_b", thread("thr_b", { title: "Release notes" }));
    bb.pending.set("thr_a", [providerQuestion("thr_a", "int_qa", { payload: { kind: "user_question", questions: [ask("name", "Project name?")] } })]);
    bb.pending.set("thr_b", [providerQuestion("thr_b", "int_qb", { payload: { kind: "user_question", questions: [ask("title", "Release title?")] } })]);
    await run("read_question", { thread_id: "thr_a" });
    await run("read_question", { thread_id: "thr_b" });
    await say("Winter release.");
    await run("answer_question", { thread_id: "thr_b", interaction_id: "int_qb", answers: [{ use_spoken_words: true }] });
    await clock.advance(3_000);
    await say("Atlas.");
    await run("answer_question", { thread_id: "thr_a", interaction_id: "int_qa", answers: [{ use_spoken_words: true }] });
    expect(bb.answers.map((answer) => answer.answers)).toEqual([{ title: { selected: [], freeText: "Winter release." } }, { name: { selected: [], freeText: "Atlas." } }]);
  });

  it("refuse an option the question does not have, and one answered elsewhere since", async () => {
    const { run, bb } = withQuestion();
    await run("read_question", { thread_id: "thr_a" });
    expect(await run("answer_question", { thread_id: "thr_a", interaction_id: "int_q1", answers: [{ options: ["MySQL"] }] })).toMatchObject({ ok: false });
    bb.pending.set("thr_a", []);
    expect(await run("answer_question", { thread_id: "thr_a", interaction_id: "int_q1", answers: [{ options: [1] }] })).toMatchObject({
      ok: false,
      error: expect.stringContaining("no longer waits"),
    });
    expect(bb.answers).toEqual([]);
  });

  it("must be read again after a while", async () => {
    const { run, clock, bb } = withQuestion();
    await run("read_question", { thread_id: "thr_a" });
    await clock.advance(11 * 60_000);
    expect(await run("answer_question", { thread_id: "thr_a", interaction_id: "int_q1", answers: [{ options: [1] }] })).toMatchObject({ ok: false });
    expect(bb.answers).toEqual([]);
  });
});

describe("approvals", () => {
  function withApproval() {
    const harness = setup();
    harness.bb.pending.set("thr_a", [fileChangeApproval("thr_a")]);
    return harness;
  }

  it("are read back and sent only after the user says yes to the read-back", async () => {
    const { run, bb, say } = withApproval();
    await run("read_question", { thread_id: "thr_a" });
    await say("Approve it.");
    const prepared = await run("decide_request", { thread_id: "thr_a", interaction_id: "int_a1", decision: "allow_once" });
    expect(prepared).toMatchObject({ ok: true, read_back: '"Fix the login test" asks to change files: write quote slash w slash src unquote.\nApprove it, this once?' });
    // The "approve it" that led here was said before the read-back: it is no yes to it.
    expect(await run("confirm_decision")).toMatchObject({ ok: false });
    expect(bb.decisions).toEqual([]);
    await say("Yes.");
    expect(await run("confirm_decision")).toEqual({ ok: true, sent: "approve it this once", note: "Say back what was sent." });
    expect(bb.decisions).toEqual([{ threadId: "thr_a", interactionId: "int_a1", decision: "allow_once" }]);
  });

  // Astra review pass 2, finding 2: a link's read-back and an approval's had separate pending state, so a yes to
  // the link's read-back also approved the request read back before it.
  it("wait for one yes at a time: a link read back after it takes the approval's place", async () => {
    const { run, bb, say, links } = withApproval();
    await run("read_question", { thread_id: "thr_a" });
    await run("decide_request", { thread_id: "thr_a", interaction_id: "int_a1", decision: "allow_once" });
    const url = "https://github.com/acme/web/pulls";
    expect(await run("open_link", { url })).toMatchObject({ ok: false, read_back: expect.any(String) });
    await say("Yes.");
    expect(await run("confirm_decision")).toMatchObject({ ok: false, error: expect.stringContaining("nothing to confirm") });
    expect(bb.decisions).toEqual([]);
    expect(await run("open_link", { url })).toMatchObject({ ok: true });
    expect(links).toHaveLength(1);
  });

  it("drop a read-back waiting for its yes when another question is read", async () => {
    const { run, bb, say } = withApproval();
    await run("read_question", { thread_id: "thr_a" });
    await run("decide_request", { thread_id: "thr_a", interaction_id: "int_a1", decision: "allow_once" });
    await run("read_question", { thread_id: "thr_a" });
    await say("Yes.");
    expect(await run("confirm_decision")).toMatchObject({ ok: false, error: expect.stringContaining("nothing to confirm") });
    expect(bb.decisions).toEqual([]);
  });

  // Astra review pass 3, finding 17: a plan's final read-back named it only, so a plan whose reading was cut off,
  // or that changed since, was approved unheard.
  it("read a plan whole in the read-back the yes answers, as the plan is now", async () => {
    const { run, bb, say, clock } = setup();
    const plan = (text: string) => ({
      ...commandApproval("thr_a"),
      payload: { kind: "approval", availableDecisions: ["allow_once", "deny"], reason: null, subject: { kind: "plan", plan: text, planFilePath: null, itemId: "i" } },
    });
    bb.pending.set("thr_a", [plan("1. Add the test.\n2. Run it.")]);
    await run("read_question", { thread_id: "thr_a" });
    // The plan changes before the decision is read back.
    bb.pending.set("thr_a", [plan("1. Add the test.\n2. Run it.\n3. Drop the staging database.")]);
    await say("Approve it.");
    const prepared = await run("decide_request", { thread_id: "thr_a", interaction_id: "int_a1", decision: "allow_once" });
    expect(prepared).toMatchObject({
      ok: true,
      read_back: '"Fix the login test" asks to go ahead with its plan: 1. Add the test. 2. Run it. 3. Drop the staging database.\nApprove it, this once?',
    });
    await say("Yes.");
    expect(await run("confirm_decision")).toMatchObject({ ok: true });
    // A plan that changes again after its read-back is not sent.
    await clock.advance(60_000);
    bb.pending.set("thr_a", [plan("1. Add the test.")]);
    await run("read_question", { thread_id: "thr_a" });
    await run("decide_request", { thread_id: "thr_a", interaction_id: "int_a1", decision: "allow_once" });
    bb.pending.set("thr_a", [plan("1. Add the test.\n2. Push to main.")]);
    await say("Yes.");
    expect(await run("confirm_decision")).toMatchObject({ ok: false, error: expect.stringContaining("changed since it was read back") });
  });

  it("are not sent on a no, a maybe or silence", async () => {
    for (const words of ["No, wait.", "Yes, but not yet.", null]) {
      const { run, bb, say } = withApproval();
      await run("read_question", { thread_id: "thr_a" });
      await run("decide_request", { thread_id: "thr_a", interaction_id: "int_a1", decision: "allow_once" });
      if (words !== null) await say(words);
      expect(await run("confirm_decision")).toMatchObject({ ok: false });
      expect(bb.decisions).toEqual([]);
    }
  });

  it("offer only the decisions bb offers, and need a read first", async () => {
    const { run, bb } = setup();
    bb.pending.set("thr_a", [fileChangeApproval("thr_a", "int_a1", ["allow_once", "deny"])]);
    expect(await run("decide_request", { thread_id: "thr_a", interaction_id: "int_a1", decision: "allow_once" })).toMatchObject({ ok: false });
    await run("read_question", { thread_id: "thr_a" });
    expect(await run("decide_request", { thread_id: "thr_a", interaction_id: "int_a1", decision: "allow_for_session" })).toMatchObject({ ok: false });
    expect(await run("confirm_decision")).toMatchObject({ ok: false, error: expect.stringContaining("nothing to confirm") });
  });

  it("expire when the yes comes too late", async () => {
    const { run, bb, say, clock } = withApproval();
    await run("read_question", { thread_id: "thr_a" });
    await run("decide_request", { thread_id: "thr_a", interaction_id: "int_a1", decision: "deny" });
    await clock.advance(CONFIRM_WINDOW_MS + 1);
    await say("Yes.");
    expect(await run("confirm_decision")).toMatchObject({ ok: false });
    expect(bb.decisions).toEqual([]);
  });

  // Astra review pass 4, finding 17: tidying the plan's end turned a closing "../.." into "../", and the
  // question ran on in the plan's last sentence.
  it("read a plan back word for word, and ask in a sentence of its own", async () => {
    const { run, bb, say } = setup();
    const plan = "1. Build the bundle.\n2. Copy the generated files to ../..";
    bb.pending.set("thr_a", [
      { ...commandApproval("thr_a"), payload: { kind: "approval", availableDecisions: ["allow_once", "deny"], reason: null, subject: { kind: "plan", plan, planFilePath: null, itemId: "i" } } },
    ]);
    const read = (await run("read_question", { thread_id: "thr_a" })) as { waiting: { read_aloud: string }[] };
    expect(read.waiting[0]?.read_aloud).toContain("Copy the generated files to quote dot dot slash dot dot unquote.");
    await say("Approve it.");
    expect(await run("decide_request", { thread_id: "thr_a", interaction_id: "int_a1", decision: "allow_once" })).toMatchObject({
      read_back: '"Fix the login test" asks to go ahead with its plan: 1. Build the bundle. 2. Copy the generated files to quote dot dot slash dot dot unquote.\nApprove it, this once?',
    });
  });

  // Astra review pass 6, finding 2: `git add src/*.ts` and `git add src/ *.ts` read back the same, and a yes approved
  // the broader one; a command's line breaks cannot be heard either. A command is read, with where it runs (astra
  // review pass 4, finding 27), and may be denied by voice; approving it is bb's own approval screen's.
  it("read a command with where it runs, and take only a deny for it, never an approval", async () => {
    const { run, bb, say } = setup();
    bb.pending.set("thr_a", [commandApproval("thr_a", "int_a1", undefined, "git add src/ *.ts")]);
    const read = (await run("read_question", { thread_id: "thr_a" })) as { waiting: { read_aloud: string }[] };
    expect(read.waiting[0]?.read_aloud).toBe(
      '"Fix the login test" asks to run a command in slash w: git add src slash star dot ts. Its reason: To run the tests. A command is approved only in bb\'s own approval screen, never by voice. You can deny it here.',
    );
    await say("Approve it.");
    for (const decision of ["allow_once", "allow_for_session"]) {
      expect(await run("decide_request", { thread_id: "thr_a", interaction_id: "int_a1", decision })).toMatchObject({ ok: false, error: expect.stringContaining("bb's own approval screen") });
    }
    await say("Yes.");
    expect(await run("confirm_decision")).toMatchObject({ ok: false, error: expect.stringContaining("nothing to confirm") });
    expect(bb.decisions).toEqual([]);
    expect(await run("decide_request", { thread_id: "thr_a", interaction_id: "int_a1", decision: "deny" })).toMatchObject({
      ok: true,
      read_back: '"Fix the login test" asks to run a command in slash w: git add src slash star dot ts.\nDeny it?',
    });
    await say("Yes.");
    expect(await run("confirm_decision")).toMatchObject({ ok: true, sent: "deny it" });
    expect(bb.decisions).toEqual([{ threadId: "thr_a", interactionId: "int_a1", decision: "deny" }]);
  });

  it("read a command too long to read aloud whole without it, never cut, and take only a deny", async () => {
    const { run, bb, say } = setup();
    // Over 400 characters of harmless arguments, then the part that matters.
    const command = `printf '%s\\n' ${Array.from({ length: 70 }, (_, i) => `arg${i}`).join(" ")}; rm -rf ./important-data`;
    expect(command.length).toBeGreaterThan(400);
    bb.pending.set("thr_a", [commandApproval("thr_a", "int_a1", undefined, command)]);
    const read = await run("read_question", { thread_id: "thr_a" });
    const said = (read as { waiting: { read_aloud: string }[] }).waiting[0]?.read_aloud ?? "";
    expect(said).toContain("too long to read aloud in full");
    expect(said).not.toContain("printf");
    expect(await run("decide_request", { thread_id: "thr_a", interaction_id: "int_a1", decision: "allow_once" })).toMatchObject({ ok: false });
    // Denying it unheard is safe, and still takes a read-back and a yes.
    expect(await run("decide_request", { thread_id: "thr_a", interaction_id: "int_a1", decision: "deny" })).toMatchObject({
      ok: true,
      read_back: '"Fix the login test" asks to run a command in slash w.\nDeny it?',
    });
    await say("Yes.");
    expect(await run("confirm_decision")).toMatchObject({ ok: true, sent: "deny it" });
    expect(bb.decisions).toEqual([{ threadId: "thr_a", interactionId: "int_a1", decision: "deny" }]);
  });

  // Astra review pass 4, finding 27, and pass 6, finding 2: any change to bb's request since its read-back, in a
  // field read back or not, is read back again rather than sent; a path with a space is heard as two, so a change
  // that may write one is approved in bb.
  it("send nothing when the request changed since its read-back, and send a path with a space to bb", async () => {
    const { run, bb, say } = setup();
    bb.pending.set("thr_a", [fileChangeApproval("thr_a", "int_a1", undefined, "/srv/app/staging")]);
    await run("read_question", { thread_id: "thr_a" });
    await say("Approve it.");
    expect(await run("decide_request", { thread_id: "thr_a", interaction_id: "int_a1", decision: "allow_once" })).toMatchObject({
      read_back: '"Fix the login test" asks to change files: write quote slash srv slash app slash staging unquote.\nApprove it, this once?',
    });
    // A field the voice does not read changes.
    const changed = fileChangeApproval("thr_a", "int_a1", undefined, "/srv/app/staging") as { payload: { subject: Record<string, unknown> } };
    bb.pending.set("thr_a", [{ ...changed, payload: { ...changed.payload, subject: { ...changed.payload.subject, itemId: "i2" } } }]);
    await say("Yes.");
    expect(await run("confirm_decision")).toMatchObject({ ok: false, error: expect.stringContaining("changed since it was read back") });
    expect(bb.decisions).toEqual([]);

    bb.pending.set("thr_a", [fileChangeApproval("thr_a", "int_a1", undefined, "/srv/app/my staging")]);
    const read = (await run("read_question", { thread_id: "thr_a" })) as { waiting: { read_aloud: string }[] };
    expect(read.waiting[0]?.read_aloud).toContain("Approve it in bb.");
    expect(await run("decide_request", { thread_id: "thr_a", interaction_id: "int_a1", decision: "allow_once" })).toMatchObject({ ok: false, error: expect.stringContaining("Approve it in bb") });
  });

  it("read back the files a change may write and what approving for the session also grants, and send only that", async () => {
    const { run, bb, say } = setup();
    const change = (write: string[]) => ({
      id: "int_a1",
      threadId: "thr_a",
      status: "pending",
      payload: {
        kind: "approval",
        availableDecisions: ["allow_once", "allow_for_session", "deny"],
        reason: null,
        subject: { kind: "file_change", itemId: "i1", writeScope: "/w/src", sessionGrant: { fileSystem: { read: [], write }, network: null } },
      },
    });
    bb.pending.set("thr_a", [change(["/w"])]);
    await run("read_question", { thread_id: "thr_a" });
    expect(await run("decide_request", { thread_id: "thr_a", interaction_id: "int_a1", decision: "allow_for_session" })).toMatchObject({
      read_back: '"Fix the login test" asks to change files: write quote slash w slash src unquote.\nApprove it for the rest of its session, which also lets it write quote slash w unquote?',
    });
    // The grant widened after the read-back: not what the user heard.
    bb.pending.set("thr_a", [change(["/"])]);
    await say("Yes.");
    expect(await run("confirm_decision")).toMatchObject({ ok: false, error: expect.stringContaining("changed") });
    expect(bb.decisions).toEqual([]);
  });

  it("are not sent when the request changed after the read-back", async () => {
    const { run, bb, say } = withApproval();
    await run("read_question", { thread_id: "thr_a" });
    await run("decide_request", { thread_id: "thr_a", interaction_id: "int_a1", decision: "allow_once" });
    bb.pending.set("thr_a", [fileChangeApproval("thr_a", "int_a1", undefined, "/w")]);
    await say("Yes.");
    expect(await run("confirm_decision")).toMatchObject({ ok: false, error: expect.stringContaining("changed") });
    expect(bb.decisions).toEqual([]);
  });

  it("cannot be answered as a question, nor a question decided as an approval", async () => {
    const { run, bb } = withApproval();
    bb.pending.set("thr_a", [commandApproval("thr_a"), providerQuestion("thr_a")]);
    await run("read_question", { thread_id: "thr_a" });
    expect(await run("answer_question", { thread_id: "thr_a", interaction_id: "int_a1", answers: [{ options: [1] }] })).toMatchObject({ ok: false });
    expect(await run("decide_request", { thread_id: "thr_a", interaction_id: "int_q1", decision: "allow_once" })).toMatchObject({ ok: false });
  });
});

describe("an edit of the voice's own instructions", () => {
  const NOW = "You are Voice Pilot.\n\nStyle: speak briefly.";
  function staging() {
    const rows = new Map<string, unknown>();
    const writes: string[] = [];
    const prompts = new PromptEdits({
      kv: { get: async <T>(key: string) => rows.get(key) as T | undefined, set: async (key, value) => void rows.set(key, value), delete: async (key) => void rows.delete(key) },
      instructions: { get: async () => NOW, set: async (text) => void writes.push(text) },
      clock: { now: () => 5_000 },
      log: { info: () => undefined, warn: () => undefined },
      changed: () => undefined,
    });
    return { prompts, writes, ...setup({ stageInstructions: (request) => prompts.stage(request) }) };
  }

  it("is a tool, and its description says it is staged for review and reaches the next session only", () => {
    const tool = TOOLS.find((item) => item.name === "propose_instructions_edit");
    expect(tool?.description).toMatch(/never applied by you: it is staged/u);
    expect(tool?.description).toMatch(/from the next voice session, never this one/u);
  });

  it("stages the edit, never applies it, and tells the voice what to say", async () => {
    const { run, prompts, writes, debug } = staging();
    const result = await run("propose_instructions_edit", { summary: "Call the user Sam", changes: [{ find: "speak briefly.", replace: "speak briefly, and call the user Sam." }] });
    expect(result).toMatchObject({ ok: true, staged: true });
    expect(String(result.note)).toMatch(/staged, not applied.*Voice page.*next voice session, not this one/u);
    expect(result).not.toHaveProperty("replaced_edit");
    expect(writes).toEqual([]);
    expect((await prompts.staged())?.proposed).toBe("You are Voice Pilot.\n\nStyle: speak briefly, and call the user Sam.");
    expect(debug.page(0).entries.at(-1)?.title).toBe("Staged an instructions edit for review: Call the user Sam");
  });

  it("says when it replaced the edit that was waiting", async () => {
    const { run } = staging();
    await run("propose_instructions_edit", { summary: "First", text: `${NOW}\n\nOne.` });
    const second = await run("propose_instructions_edit", { summary: "Second", text: `${NOW}\n\nTwo.` });
    expect(second).toMatchObject({ ok: true, replaced_edit: "First" });
    expect(String(second.note)).toMatch(/replaced the edit that was waiting/u);
  });

  it("refuses both or neither of changes and text, a malformed change, and a quote that is not there", async () => {
    const { run, prompts } = staging();
    expect(await run("propose_instructions_edit", { summary: "x" })).toMatchObject({ ok: false, error: expect.stringMatching(/either changes or the whole new text/u) });
    expect(await run("propose_instructions_edit", { summary: "x", text: "a", changes: [] })).toMatchObject({ ok: false });
    expect(await run("propose_instructions_edit", { summary: "x", changes: [{ find: 3 }] })).toMatchObject({ ok: false, error: expect.stringMatching(/find and a replace/u) });
    expect(await run("propose_instructions_edit", { summary: "x", changes: [{ find: "missing", replace: "y" }] })).toMatchObject({ ok: false, error: expect.stringMatching(/not in the instructions/u) });
    await expect(prompts.staged()).resolves.toBeNull();
  });

  it("is refused where nothing can stage it", async () => {
    const { run } = setup();
    expect(await run("propose_instructions_edit", { summary: "x", text: "y" })).toMatchObject({ ok: false });
  });
});
