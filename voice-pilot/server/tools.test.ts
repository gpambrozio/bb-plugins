import { describe, expect, it } from "vitest";

import { DebugLog } from "./debug-log";
import { TRANSCRIPT_WAIT_MS, UTTERANCE_MAX_AGE_MS, UtteranceLog } from "./policy";
import { PromptEdits } from "./prompt-edits";
import { CHANGE_CONFIRM_MS, TOOLS, VoiceTools, roughly, type ToolDeps } from "./tools";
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
  /** Every thread on screen since the user's words began, when it differs from the one on screen now. */
  let onScreen: (string | null)[] | null = null;
  const tools = new VoiceTools({
    bb,
    clock,
    debug,
    words: (from, to) => utterances.between(from, to),
    answer: (from, to) => utterances.answer(from, to),
    open: async (id) => {
      opened.push(id);
      return true;
    },
    openLink: async (url, label) => {
      links.push({ url, label });
      return true;
    },
    focused: () => ({ threadId: focused, onScreen: onScreen ?? [focused] }),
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
  /** The user says something whose transcription fails. */
  const garbled = async () => {
    await clock.advance(500);
    n += 1;
    utterances.committed(`u${n}`);
    utterances.failed(`u${n}`);
  };
  /** The user says something whose transcript comes only when the returned function is called with it. */
  const sayLate = async () => {
    await clock.advance(500);
    n += 1;
    const id = `u${n}`;
    utterances.committed(id);
    return (text: string) => utterances.transcribed(id, text);
  };
  /** A tool call from a response that starts now. */
  const run = async (name: string, args: Record<string, unknown> = {}) => {
    await clock.advance(200);
    return tools.run(name, args, clock.now());
  };
  /** A change: once it is read back, the user says `yes` and the voice calls it again. Anything else comes back as it is. */
  const confirmed = async (name: string, args: Record<string, unknown> = {}, yes = "Yes.") => {
    const first = await run(name, args);
    if (typeof first.read_back !== "string") return first;
    await say(yes);
    return run(name, args);
  };
  return { clock, bb, debug, tools, opened, links, sent, say, sayLate, garbled, run, confirmed, ended: () => ended, muted: () => muted, focus: (id: string | null) => (focused = id), moved: (threads: (string | null)[] | null) => (onScreen = threads) };
}

describe("the tool list", () => {
  it("has no tool that merges, archives, deletes, renames or changes settings", () => {
    const names = TOOLS.map((tool) => tool.name);
    expect(names.filter((name) => /merge|archive|delete|remove|rename|setting|permission|publish|plugin_command|cli/iu.test(name))).toEqual([]);
    expect(names).toEqual(
      expect.arrayContaining(["get_briefing", "read_question", "answer_question", "deny_request", "send_message", "end_session"]),
    );
    // Astra review passes 5 to 7: nothing is approved by voice, so no tool approves (findings 2, 33 and 34).
    expect(names.filter((name) => /approve|decide|confirm|allow/iu.test(name))).toEqual([]);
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
        { link: 1, to: "github.com/acme/web/pull/20" },
        { link: 2, to: "github.com/acme/api/pull/7" },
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

  // Astra review 2, pass 3, finding 35: four short labels with 1,300-character download addresses made one result of
  // 5,731 characters, which the realtime layer cut, with no next part for the voice to ask for.
  it("keeps every part within a tool result however long its links' addresses, and opens them by number", async () => {
    const { run, bb, links } = setup();
    const url = (n: number) => `https://downloads.example.com/artifacts/build-${n}.zip?token=${"x".repeat(1_300)}`;
    bb.replies.set("thr_a", [1, 2, 3, 4].map((n) => `- [Build ${n}](${url(n)})`).join("\n"));
    const first = (await run("read_reply", { thread_id: "thr_a" })) as { links: { link: number; to: string }[] };
    expect(JSON.stringify(first).length).toBeLessThan(4_000);
    expect(first.links[0]).toEqual({ link: 1, to: "downloads.example.com/artifacts/build-1.zip" });
    expect(JSON.stringify(first)).not.toContain("token=");
    await run("open_link", { link: 4 });
    expect(links.at(-1)?.url).toBe(url(4));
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
    expect(await run("open_link", { url: "https://GitHub.com/acme/web/pull/20" })).toMatchObject({ ok: true });
    // A trailing slash makes another address (astra review 2, pass 1, finding 10): it is read back first.
    expect(await run("open_link", { url: "https://github.com/acme/web/pull/20/" })).toMatchObject({ ok: false, read_back: expect.any(String) });
    expect(links).toEqual([
      { url: "https://github.com/acme/api/pull/7", label: "github.com/acme/api/pull/7" },
      { url: "https://github.com/acme/web/pull/20", label: "github.com/acme/web/pull/20" },
    ]);
  });

  // Astra review 2, pass 2, finding 27: the voice said a link opened while the window could refuse it or miss it.
  it("says a link opened only when the window holding the call says so", async () => {
    for (const [answer, expected] of [
      [false, { ok: false, error: expect.stringContaining("could not open it") }],
      [null, { ok: true, unconfirmed: true, note: expect.stringContaining("may not have opened") }],
    ] as const) {
      const { run, bb } = setup({ openLink: async () => answer });
      bb.replies.set("thr_a", REPLY);
      await run("read_reply", { thread_id: "thr_a" });
      expect(await run("open_link", { link: 2 }), String(answer)).toMatchObject(expected);
    }
  });

  // Astra review 2, pass 3, finding 27: a thread shown, by open_thread or a thread link, was said as shown with no
  // window to show it.
  it("says a thread was shown only when the window holding the call says so", async () => {
    for (const [answer, expected] of [
      [false, { ok: false, error: expect.stringContaining("could not open it") }],
      [null, { ok: true, unconfirmed: true }],
    ] as const) {
      const { run, bb } = setup({ open: async () => answer });
      expect(await run("open_thread", { thread_id: "thr_a" }), String(answer)).toMatchObject(expected);
      bb.replies.set("thr_a", "See @thread:thr_a.");
      await run("read_reply", { thread_id: "thr_a" });
      expect(await run("open_link", { link: 1 }), String(answer)).toMatchObject(expected);
    }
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

  // Astra review 2, pass 3, finding 31: a yes followed by words whose transcript failed is no complete answer.
  it("does not open on a yes when part of the answer could not be transcribed", async () => {
    const { run, say, garbled, links } = setup();
    const url = "https://github.com/acme/web/pulls";
    await run("open_link", { url });
    await say("yes, open it");
    await garbled();
    expect(await run("open_link", { url })).toMatchObject({ ok: false, error: expect.stringContaining("could not be transcribed") });
    expect(links).toEqual([]);
  });

  // Astra review 2, pass 4, finding 31: words and completeness read in two waits; "No, wait" coming after the first
  // completed the answer, and the yes before it opened the link.
  it("does not open on a yes whose answer was still being transcribed when it was read", async () => {
    const { run, say, sayLate, clock, tools, links } = setup();
    const url = "https://github.com/acme/web/pulls";
    await run("open_link", { url });
    await say("yes, open it");
    const late = await sayLate();
    await clock.advance(200);
    const result = tools.run("open_link", { url }, clock.now());
    await clock.advance(1);
    await clock.advance(TRANSCRIPT_WAIT_MS);
    late("No, wait.");
    expect(await result).toMatchObject({ ok: false, error: expect.stringContaining("could not be transcribed") });
    expect(links).toEqual([]);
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
    expect(await run("read_reply", { thread_id: "thr_a" })).toMatchObject({ reply: "See the worker's report [link 1].", links: [{ link: 1, to: "a bb thread" }] });
    expect(await run("open_link", { link: 1 })).toEqual({ ok: true, opened: "the thread Fix the login test" });
    expect(opened).toEqual(["thr_a"]);
    expect(links).toEqual([]);
  });
});

describe("sends", () => {
  it("send the model's message with the user's own words beside it, for the agent only, and say what went", async () => {
    const { confirmed, run, say, bb, sent } = setup();
    await say("Tell the login one to also add tests for the error path.");
    const result = await confirmed("send_message", { thread_id: "thr_a", message: "Also add tests for the error path." });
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
    const { confirmed, run, say, bb, clock } = setup();
    await say("First thing.");
    await confirmed("send_message", { thread_id: "thr_a", message: "First thing." });
    await clock.advance(3_000);
    await say("Second thing.");
    await confirmed("send_message", { thread_id: "thr_a", message: "Second thing." });
    expect(bb.sends[1]?.note).toContain('"Second thing."');
    expect(bb.sends[1]?.note).not.toContain("First thing.");
  });

  it("refuse an empty message and an unknown thread", async () => {
    const { confirmed, run, bb, say } = setup();
    await say("Send it one.");
    expect(await confirmed("send_message", { thread_id: "thr_a", message: "  " })).toMatchObject({ ok: false });
    expect(await confirmed("send_message", { thread_id: "thr_zzz", message: "hi" })).toMatchObject({ ok: false });
    expect(bb.sends).toEqual([]);
  });

  it("start a thread in a known project only", async () => {
    const { confirmed, run, bb, sent, say } = setup();
    await say("Start a thread in web to fix the CI timeout.");
    expect(await confirmed("start_thread", { project_id: "proj_nope", prompt: "Fix CI" })).toMatchObject({ ok: false });
    expect(await confirmed("start_thread", { project_id: "proj_web", prompt: "Fix the CI timeout." })).toEqual({ ok: true, thread_id: "thr_new", project: "web", sent: "Fix the CI timeout." });
    expect(bb.starts.map((start) => start.prompt)).toEqual(["Fix the CI timeout."]);
    expect(sent).toEqual(["thr_new"]);
  });

  it("stop a thread", async () => {
    const { confirmed, run, bb, say } = setup();
    await say("Stop the login one.");
    expect(await confirmed("stop_thread", { thread_id: "thr_a" })).toEqual({ ok: true, stopped: "Fix the login test" });
    expect(bb.stops).toEqual(["thr_a"]);
  });

  // The owner's rule after astra review 2, pass 9: every change is read back by name, and made only on the user's yes.
  describe("a change, read back by name", () => {
    it("is made only after a plain yes to its read-back, and only once", async () => {
      const { run, bb, say } = setup();
      await say("Stop the login one.");
      expect(await run("stop_thread", { thread_id: "thr_a" })).toEqual({ ok: false, read_back: "Stop Fix the login test in web?", note: expect.stringContaining("only once the user says yes") });
      expect(bb.stops).toEqual([]);
      await say("Yes.");
      expect(await run("stop_thread", { thread_id: "thr_a" })).toEqual({ ok: true, stopped: "Fix the login test" });
      expect(bb.stops).toEqual(["thr_a"]);
      // The yes is spent: the same call again is a new change, read back again.
      expect(await run("stop_thread", { thread_id: "thr_a" })).toMatchObject({ ok: false, read_back: "Stop Fix the login test in web?" });
      expect(bb.stops).toEqual(["thr_a"]);
    });

    it("waits for the answer while none has come, in time, and is dropped on a no, a noise, anything else or silence", async () => {
      const { run, bb, say, clock } = setup();
      await say("Stop the login one.");
      await run("stop_thread", { thread_id: "thr_a" });
      expect(await run("stop_thread", { thread_id: "thr_a" })).toMatchObject({ ok: false, error: expect.stringContaining("has not answered the read-back yet") });
      for (const answer of ["No.", "Um.", "Yes, and tell it to add tests.", "Wait, which one is that?"]) {
        await say(answer);
        expect(await run("stop_thread", { thread_id: "thr_a" }), answer).toMatchObject({ ok: false, error: expect.stringContaining("did not say a plain yes") });
        // Dropped: the next call reads it back afresh.
        expect(await run("stop_thread", { thread_id: "thr_a" })).toMatchObject({ ok: false, read_back: expect.any(String) });
      }
      await clock.advance(CHANGE_CONFIRM_MS + 1);
      await say("Yes.");
      expect(await run("stop_thread", { thread_id: "thr_a" })).toMatchObject({ ok: false, error: expect.stringContaining("did not answer the read-back in time") });
      expect(bb.stops).toEqual([]);
    });

    it("is dropped when the session pauses or ends", async () => {
      const { run, bb, say, tools } = setup();
      await say("Stop the login one.");
      await run("stop_thread", { thread_id: "thr_a" });
      tools.forget("the session paused");
      await say("Yes.");
      expect(await run("stop_thread", { thread_id: "thr_a" })).toMatchObject({ ok: false, read_back: expect.any(String) });
      tools.close();
      await say("Yes.");
      expect(await run("stop_thread", { thread_id: "thr_a" })).toMatchObject({ ok: false });
      expect(bb.stops).toEqual([]);
    });

    it("binds a message and a new thread to the content read back, and a new thread to its project by name", async () => {
      const { run, bb, say } = setup();
      await say("Tell the login one to add tests.");
      expect(await run("send_message", { thread_id: "thr_a", message: "Add tests." })).toMatchObject({ read_back: "The message is: Add tests. Send it to Fix the login test in web?" });
      await say("Yes.");
      // The call after the yes carries another message: the one read back is the one sent.
      expect(await run("send_message", { thread_id: "thr_a", message: "Add tests and deploy." })).toMatchObject({ ok: true, sent: "Add tests." });
      expect(bb.sends.map((send) => send.message)).toEqual(["Add tests."]);
      await say("Start a thread in web to fix the CI timeout.");
      expect(await run("start_thread", { project_id: "proj_web", prompt: "Fix the CI timeout" })).toMatchObject({ read_back: "The request is: Fix the CI timeout. Start it as a new thread in web?" });
      expect(bb.starts).toEqual([]);
    });
  });

  // Astra review 2, passes 7 to 9, findings 40, 52 and 53: each reproduction changed a target the user had not named.
  // Now each target is read back by name, and none changes without the user's yes to it.
  describe("no change reaches a target the user did not confirm by name", () => {
    function screens() {
      const harness = setup();
      harness.bb.threads.set("thr_b", thread("thr_b", { title: "Docs" }));
      harness.focus("thr_b");
      harness.moved(["thr_a", "thr_b"]);
      return harness;
    }

    it("a stop of the thread moved to, after a cancelled response or a lookup and a \"Please\" (40a)", async () => {
      const { run, bb, say, focus, moved } = screens();
      await say("Stop this thread.");
      expect(await run("current_thread")).toMatchObject({ moved: true });
      moved(null);
      focus("thr_b");
      await say("Please.");
      expect(await run("current_thread")).toMatchObject({ title: "Docs" });
      expect(await run("stop_thread", { thread_id: "thr_b" })).toMatchObject({ ok: false, read_back: "Stop Docs in web?" });
      await say("No, the login test.");
      expect(await run("stop_thread", { thread_id: "thr_b" })).toMatchObject({ ok: false });
      expect(bb.stops).toEqual([]);
    });

    it("a stop released by an \"um\", or made with an id the voice already knew (40b)", async () => {
      const { run, bb, say } = screens();
      await say("Stop this thread.");
      expect(await run("stop_thread", { thread_id: "thr_b" })).toMatchObject({ ok: false, read_back: "Stop Docs in web?" });
      await say("Um.");
      expect(await run("stop_thread", { thread_id: "thr_b" })).toMatchObject({ ok: false, error: expect.stringContaining("did not say a plain yes") });
      expect(bb.stops).toEqual([]);
    });

    it("a stop of the iOS thread after the user named the Android one (40b)", async () => {
      const { run, bb, say } = setup();
      bb.threads.set("thr_and", thread("thr_and", { title: "Fix login on Android" }));
      bb.threads.set("thr_ios", thread("thr_ios", { title: "Fix login on iOS" }));
      await say("Stop Fix login on Android.");
      expect(await run("stop_thread", { thread_id: "thr_ios" })).toMatchObject({ ok: false, read_back: "Stop Fix login on iOS in web?" });
      await say("No, Android.");
      expect(await run("stop_thread", { thread_id: "thr_ios" })).toMatchObject({ ok: false });
      // A yes to the Android read-back does not stop iOS: that is another change, read back afresh.
      expect(await run("stop_thread", { thread_id: "thr_and" })).toMatchObject({ read_back: "Stop Fix login on Android in web?" });
      await say("Yes.");
      expect(await run("stop_thread", { thread_id: "thr_ios" })).toMatchObject({ ok: false, read_back: "Stop Fix login on iOS in web?" });
      expect(bb.stops).toEqual([]);
    });

    it("a stop of a thread titled \"CI\" that the user never named (40b)", async () => {
      const { run, bb, say, focus, moved } = setup();
      bb.threads.set("thr_ci", thread("thr_ci", { title: "CI" }));
      focus("thr_ci");
      moved(["thr_a", "thr_ci"]);
      await say("Stop this thread.");
      expect(await run("stop_thread", { thread_id: "thr_ci" })).toMatchObject({ ok: false, read_back: "Stop CI in web?" });
      expect(bb.stops).toEqual([]);
      await say("Yes.");
      expect(await run("stop_thread", { thread_id: "thr_ci" })).toMatchObject({ ok: true, stopped: "CI" });
    });

    it("a second stop on the strength of the answer that confirmed the first (40b)", async () => {
      const { run, bb, say } = screens();
      await say("Stop the login test.");
      await run("stop_thread", { thread_id: "thr_a" });
      await say("Yes.");
      expect(await run("stop_thread", { thread_id: "thr_a" })).toMatchObject({ ok: true });
      expect(await run("stop_thread", { thread_id: "thr_b" })).toMatchObject({ ok: false, read_back: "Stop Docs in web?" });
      expect(await run("stop_thread", { thread_id: "thr_b" })).toMatchObject({ ok: false, error: expect.stringContaining("has not answered") });
      expect(bb.stops).toEqual(["thr_a"]);
    });

    it("a new thread in the project moved to (53)", async () => {
      const { run, bb, say } = screens();
      bb.projectList.push({ id: "proj_mobile", name: "mobile" });
      await say("Start a new thread in this project to review the failing tests.");
      expect(await run("start_thread", { project_id: "proj_mobile", prompt: "Review the failing tests." })).toMatchObject({
        ok: false,
        read_back: "The request is: Review the failing tests. Start it as a new thread in mobile?",
      });
      await say("No, in web.");
      expect(await run("start_thread", { project_id: "proj_mobile", prompt: "Review the failing tests." })).toMatchObject({ ok: false });
      expect(bb.starts).toEqual([]);
      expect(await run("start_thread", { project_id: "proj_web", prompt: "Review the failing tests." })).toMatchObject({ read_back: expect.stringContaining("in web?") });
      await say("Yes.");
      expect(await run("start_thread", { project_id: "proj_web", prompt: "Review the failing tests." })).toMatchObject({ ok: true, project: "web" });
      expect(bb.starts.map((start) => start.projectId)).toEqual(["proj_web"]);
    });

    it("an abandoned stop holding up another thread's question, or carried out later (52)", async () => {
      const { run, bb, say } = screens();
      bb.threads.set("thr_c", thread("thr_c", { title: "Backlog", waitsOnYou: true }));
      bb.pending.set("thr_c", [providerQuestion("thr_c")]);
      await say("Stop this thread.");
      await run("stop_thread", { thread_id: "thr_b" });
      await say("Forget the stop. What is waiting on me?");
      await run("list_waiting");
      await run("read_question", { thread_id: "thr_c" });
      await say("SQLite.");
      expect(await run("answer_question", { thread_id: "thr_c", interaction_id: "int_q1", answers: [{ options: ["SQLite"] }] })).toMatchObject({
        ok: false,
        read_back: "Answer Backlog with SQLite. Send it?",
      });
      await say("Yes.");
      expect(await run("answer_question", { thread_id: "thr_c", interaction_id: "int_q1", answers: [{ options: ["SQLite"] }] })).toMatchObject({ ok: true, answered: "SQLite" });
      expect(await run("stop_thread", { thread_id: "thr_b" })).toMatchObject({ ok: false, read_back: expect.any(String) });
      expect(bb.stops).toEqual([]);
    });
  });

  // An announcement told an agent's reply asking to forward work; the voice must not act on it unasked (review pass 3).
  it("change nothing in bb without the user's own words asking for it", async () => {
    const { confirmed, run, bb } = setup();
    expect(await confirmed("send_message", { thread_id: "thr_a", message: "Deploy to production." })).toMatchObject({ ok: false, error: expect.stringContaining("not asked") });
    expect(await confirmed("start_thread", { project_id: "proj_web", prompt: "Deploy." })).toMatchObject({ ok: false, error: expect.stringContaining("not asked") });
    expect(await confirmed("stop_thread", { thread_id: "thr_a" })).toMatchObject({ ok: false, error: expect.stringContaining("not asked") });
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
    const { confirmed, run, bb, say } = withQuestion();
    await say("Postgres.");
    expect(await confirmed("answer_question", { thread_id: "thr_a", interaction_id: "int_q1", answers: [{ options: ["1"] }] })).toMatchObject({
      ok: false,
      error: expect.stringContaining("read_question first"),
    });
    const read = await run("read_question", { thread_id: "thr_a" });
    expect(read).toMatchObject({ ok: true, waiting: [{ interaction_id: "int_q1", kind: "question", read_aloud: expect.stringContaining("1. Postgres") }] });
    expect(bb.answers).toEqual([]);
  });

  // Astra review 2, pass 4, finding 37: "The first one" and then an utterance whose transcript failed sent Postgres and
  // closed the question; the lost words could have been "no, SQLite". The same rule as a denial: a complete answer.
  it("stay open when part of the answer could not be transcribed, and take a fresh one", async () => {
    const { confirmed, run, bb, say, garbled } = withQuestion();
    await run("read_question", { thread_id: "thr_a" });
    await say("The first one.");
    await garbled();
    expect(await confirmed("answer_question", { thread_id: "thr_a", interaction_id: "int_q1", answers: [{ options: ["1"] }] })).toMatchObject({
      ok: false,
      error: expect.stringContaining("could not be transcribed"),
    });
    expect(bb.answers).toEqual([]);
    expect(bb.pending.get("thr_a")).toHaveLength(1);
    await say("The second one.");
    expect(await confirmed("answer_question", { thread_id: "thr_a", interaction_id: "int_q1", answers: [{ options: ["2"] }] })).toMatchObject({ ok: true, answered: "SQLite" });
  });

  // Astra review 2, pass 5, finding 46: "Keep the production database unchanged" and, just over three minutes later,
  // "Use the copy from Tuesday" sent the second sentence alone, as the whole answer.
  it("stay open when the start of the answer is no longer kept, and take the whole of it again", async () => {
    const { confirmed, run, bb, say, clock } = withQuestion();
    await run("read_question", { thread_id: "thr_a" });
    await say("Keep the production database unchanged.");
    await clock.advance(UTTERANCE_MAX_AGE_MS);
    await say("Use the copy from Tuesday.");
    expect(await confirmed("answer_question", { thread_id: "thr_a", interaction_id: "int_q1", answers: [{ use_spoken_words: true }] })).toMatchObject({
      ok: false,
      error: expect.stringContaining("Ask them for their whole answer again, in one go"),
    });
    expect(bb.answers).toEqual([]);
    expect(bb.pending.get("thr_a")).toHaveLength(1);
    await say("Keep the production database unchanged, and use the copy from Tuesday.");
    await confirmed("answer_question", { thread_id: "thr_a", interaction_id: "int_q1", answers: [{ use_spoken_words: true }] });
    expect(bb.answers[0]?.answers).toEqual({ q0: { selected: [], freeText: "Keep the production database unchanged, and use the copy from Tuesday." } });
  });

  it("are answered with the user's choice, and the result says what was sent", async () => {
    const { confirmed, run, bb, say } = withQuestion();
    await run("read_question", { thread_id: "thr_a" });
    await say("The second one.");
    const result = await confirmed("answer_question", { thread_id: "thr_a", interaction_id: "int_q1", answers: [{ options: ["2"] }] });
    expect(result).toEqual({ ok: true, thread: "Fix the login test", answered: "SQLite", note: "Say back what was sent." });
    expect(bb.answers).toEqual([{ threadId: "thr_a", interactionId: "int_q1", via: "provider", answers: { q0: { selected: ["q0o1"] } } }]);
  });

  it("take the user's own words since the question was read, word for word, never earlier ones", async () => {
    const { confirmed, run, bb, say } = withQuestion();
    await say("Something said before the question.");
    await run("read_question", { thread_id: "thr_a" });
    await say("Whatever staging uses.");
    await confirmed("answer_question", { thread_id: "thr_a", interaction_id: "int_q1", answers: [{ use_spoken_words: true }] });
    expect(bb.answers[0]?.answers).toEqual({ q0: { selected: [], freeText: "Whatever staging uses." } });
  });

  it("bind each free-text answer to its own question, and send once both are answered", async () => {
    const { confirmed, run, bb, say } = setup();
    const ask = (id: string, prompt: string) => ({ id, prompt, allowFreeText: true, required: true, options: [] });
    bb.pending.set("thr_a", [providerQuestion("thr_a", "int_q1", { payload: { kind: "user_question", questions: [ask("name", "Project name?"), ask("date", "Target date?")] } })]);
    await run("read_question", { thread_id: "thr_a" });
    await say("Call it Atlas. Next Friday.");
    // Both from one span of words: refused, not the whole span copied into each.
    expect(
      await confirmed("answer_question", { thread_id: "thr_a", interaction_id: "int_q1", answers: [{ question: 1, use_spoken_words: true }, { question: 2, use_spoken_words: true }] }),
    ).toMatchObject({ ok: false, error: expect.stringContaining("One question per answer") });
    expect(await confirmed("answer_question", { thread_id: "thr_a", interaction_id: "int_q1", answers: [{ question: 1, use_spoken_words: true }] })).toMatchObject({
      ok: true,
      kept: '1: "Call it Atlas. Next Friday."',
      still_open: ["2: Target date?"],
    });
    expect(bb.answers).toEqual([]);
    // Reading it again keeps the answer given; the next answer's words start after it.
    await run("read_question", { thread_id: "thr_a" });
    await say("The fourth of December.");
    expect(await confirmed("answer_question", { thread_id: "thr_a", interaction_id: "int_q1", answers: [{ question: 2, use_spoken_words: true }] })).toMatchObject({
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
    const { confirmed, run, bb, say, clock } = setup();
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
    const answer = (answers: unknown[]) => confirmed("answer_question", { thread_id: "thr_a", interaction_id: "int_q1", answers });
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

  // Astra review pass 7, finding 29: "None" said to an optional question that offers None was taken as a skip, and
  // the form went without the choice. A named option wins over a skip, and a skip is asked for as one.
  it("take an option the user named over a skip, and skip only on a request to skip", async () => {
    const { confirmed, run, bb, say } = setup();
    const choose = (id: string, prompt: string, labels: string[], required = true) => ({
      id,
      prompt,
      allowFreeText: false,
      required,
      options: labels.map((label, index) => ({ value: `${id}${index}`, label })),
    });
    bb.pending.set("thr_a", [
      providerQuestion("thr_a", "int_q1", {
        payload: { kind: "user_question", questions: [choose("db", "Which database?", ["Postgres", "SQLite"]), choose("notify", "Which notifications?", ["All", "None"], false)] },
      }),
    ]);
    const answer = (answers: unknown[]) => confirmed("answer_question", { thread_id: "thr_a", interaction_id: "int_q1", answers });
    await run("read_question", { thread_id: "thr_a" });
    await say("SQLite.");
    expect(await answer([{ question: 1, options: ["2"] }])).toMatchObject({ ok: true, next_question: expect.stringContaining("Which notifications?") });
    for (const words of ["None.", "Nothing.", "No answer.", "Leave it."]) {
      await say(words);
      expect(await answer([{ question: 2, skip: true }]), words).toMatchObject({ ok: false, error: expect.stringContaining("not a plain request to skip") });
      expect(bb.answers, words).toEqual([]);
    }
    await say("None.");
    expect(await answer([{ question: 2, options: ["None"] }])).toMatchObject({ ok: true, answered: "1: SQLite; 2: None" });
    expect(bb.answers.map((sent) => sent.answers)).toEqual([{ db: { selected: ["db1"] }, notify: { selected: ["notify1"] } }]);
  });

  // Astra review pass 5, finding 30: two prompts waited in one thread, the voice read the database question, and
  // "the second one" went to the environment form, which read_question had marked read too. Reading marks the one
  // read aloud only; the others are listed, and each is read on its own before it takes an answer or a decision.
  it("take an answer only for the one item of a thread read aloud, never a sibling read with it", async () => {
    const { confirmed, run, bb, say } = setup();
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
    expect(await confirmed("answer_question", { thread_id: "thr_a", interaction_id: "int_p1", answers: [{ options: ["2"] }] })).toMatchObject({ ok: false, error: expect.stringContaining("Read it with read_question first") });
    expect(await confirmed("deny_request", { thread_id: "thr_a", interaction_id: "int_a9" })).toMatchObject({ ok: false, error: expect.stringContaining("Read it with read_question first") });
    expect(bb.answers).toEqual([]);
    // Read on its own, the form is the one that takes the next words, and the database question waits to be read again.
    const next = (await run("read_question", { thread_id: "thr_a", interaction_id: "int_p1" })) as { waiting: { read_aloud: string }[] };
    expect(next.waiting[0]?.read_aloud).toContain("Which environment?");
    await say("Staging.");
    expect(await confirmed("answer_question", { thread_id: "thr_a", interaction_id: "int_q1", answers: [{ options: ["2"] }] })).toMatchObject({ ok: false, error: expect.stringContaining("Another question was read aloud after this one") });
    expect(await confirmed("answer_question", { thread_id: "thr_a", interaction_id: "int_p1", answers: [{ options: ["1"] }] })).toMatchObject({ ok: true, answered: "Staging" });
    expect(bb.answers.map((sent) => [sent.interactionId, sent.answers])).toEqual([["int_p1", { env: { selected: ["staging"] } }]]);
  });

  // Review pass 3: an option was sent with no word from the user, and a free-text answer took words said for
  // another thread's question.
  it("take an option only when the user named it since the question was read", async () => {
    const { confirmed, run, bb, say } = withQuestion();
    await run("read_question", { thread_id: "thr_a" });
    const pick = () => confirmed("answer_question", { thread_id: "thr_a", interaction_id: "int_q1", answers: [{ options: ["2"] }] });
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
      const { confirmed, run, bb, say } = withQuestion();
      await run("read_question", { thread_id: "thr_a" });
      await say(words);
      const first = await confirmed("answer_question", { thread_id: "thr_a", interaction_id: "int_q1", answers: [{ options: ["1"] }] });
      expect(first, words).toMatchObject({ ok: false });
      expect(bb.answers, words).toEqual([]);
      // Asked again, the plain answer that follows is taken.
      await say("SQLite.");
      expect(await confirmed("answer_question", { thread_id: "thr_a", interaction_id: "int_q1", answers: [{ options: ["2"] }] }), words).toMatchObject({ ok: true, answered: "SQLite" });
    }
  });

  // Astra review pass 3, finding 4: in a multi-select, a hedge naming both options submitted both.
  it("take no hedged answer to a multi-select, and take both on a plain 'and'", async () => {
    for (const words of ["Postgres, or maybe SQLite.", "Probably Postgres and SQLite.", "Either Postgres or SQLite, I guess."]) {
      const { confirmed, run, bb, say } = setup();
      bb.threads.set("thr_a", thread("thr_a", { title: "Fix the login test", waitsOnYou: true }));
      const question = providerQuestion("thr_a") as { payload: { questions: Array<Record<string, unknown>> } };
      bb.pending.set("thr_a", [{ ...question, payload: { ...question.payload, questions: [{ ...question.payload.questions[0], multiSelect: true }] } }]);
      await run("read_question", { thread_id: "thr_a" });
      await say(words);
      const both = () => confirmed("answer_question", { thread_id: "thr_a", interaction_id: "int_q1", answers: [{ options: ["1", "2"] }] });
      expect(await both(), words).toMatchObject({ ok: false, error: expect.stringContaining("not a plain choice") });
      expect(bb.answers, words).toEqual([]);
      await say("Postgres and SQLite.");
      expect(await both(), words).toMatchObject({ ok: true, answered: "Postgres (Recommended) and SQLite" });
    }
  });

  it("give the words to the question read last: one read before it is read again first", async () => {
    const { confirmed, run, bb, say } = withQuestion();
    bb.threads.set("thr_b", thread("thr_b", { title: "Release notes" }));
    bb.pending.set("thr_b", [providerQuestion("thr_b", "int_qb")]);
    await run("read_question", { thread_id: "thr_a" });
    await run("read_question", { thread_id: "thr_b" });
    await say("SQLite.");
    expect(await confirmed("answer_question", { thread_id: "thr_a", interaction_id: "int_q1", answers: [{ options: ["2"] }] })).toMatchObject({
      ok: false,
      error: expect.stringContaining("Another question was read aloud after this one"),
    });
    expect(bb.answers).toEqual([]);
    expect(await confirmed("answer_question", { thread_id: "thr_b", interaction_id: "int_qb", answers: [{ options: ["2"] }] })).toMatchObject({ ok: true });
    expect(bb.answers.map((answer) => answer.threadId)).toEqual(["thr_b"]);
  });

  it("never give one question's answer the words said for another", async () => {
    const { confirmed, run, bb, say, clock } = setup();
    const ask = (id: string, prompt: string) => ({ id, prompt, allowFreeText: true, required: true, options: [] });
    bb.threads.set("thr_b", thread("thr_b", { title: "Release notes" }));
    bb.pending.set("thr_a", [providerQuestion("thr_a", "int_qa", { payload: { kind: "user_question", questions: [ask("name", "Project name?")] } })]);
    bb.pending.set("thr_b", [providerQuestion("thr_b", "int_qb", { payload: { kind: "user_question", questions: [ask("title", "Release title?")] } })]);
    await run("read_question", { thread_id: "thr_a" });
    await run("read_question", { thread_id: "thr_b" });
    await say("Winter release.");
    await confirmed("answer_question", { thread_id: "thr_b", interaction_id: "int_qb", answers: [{ use_spoken_words: true }] });
    await clock.advance(3_000);
    await say("Atlas.");
    await confirmed("answer_question", { thread_id: "thr_a", interaction_id: "int_qa", answers: [{ use_spoken_words: true }] });
    expect(bb.answers.map((answer) => answer.answers)).toEqual([{ title: { selected: [], freeText: "Winter release." } }, { name: { selected: [], freeText: "Atlas." } }]);
  });

  it("refuse an option the question does not have, and one answered elsewhere since", async () => {
    const { confirmed, run, bb } = withQuestion();
    await run("read_question", { thread_id: "thr_a" });
    expect(await confirmed("answer_question", { thread_id: "thr_a", interaction_id: "int_q1", answers: [{ options: ["MySQL"] }] })).toMatchObject({ ok: false });
    bb.pending.set("thr_a", []);
    expect(await confirmed("answer_question", { thread_id: "thr_a", interaction_id: "int_q1", answers: [{ options: [1] }] })).toMatchObject({
      ok: false,
      error: expect.stringContaining("no longer waits"),
    });
    expect(bb.answers).toEqual([]);
  });

  it("must be read again after a while", async () => {
    const { confirmed, run, clock, bb } = withQuestion();
    await run("read_question", { thread_id: "thr_a" });
    await clock.advance(11 * 60_000);
    expect(await confirmed("answer_question", { thread_id: "thr_a", interaction_id: "int_q1", answers: [{ options: [1] }] })).toMatchObject({ ok: false });
    expect(bb.answers).toEqual([]);
  });
});

describe("approvals", () => {
  function withApproval(approval: Record<string, unknown> = commandApproval("thr_a")) {
    const harness = setup();
    harness.bb.pending.set("thr_a", [approval]);
    return harness;
  }
  const plan = (text: string) => ({
    ...commandApproval("thr_a"),
    payload: { kind: "approval", availableDecisions: ["allow_once", "allow_for_session", "deny"], reason: null, subject: { kind: "plan", plan: text, planFilePath: null, itemId: "i" } },
  });
  const shell = { ...commandApproval("thr_a"), payload: { kind: "approval", availableDecisions: ["allow_once", "deny"], reason: null, subject: { kind: "tool_use", tool: "shell", presentation: { detail: "git add src/ *.ts" }, itemId: "i" } } };

  // Astra review passes 5 to 7, findings 2, 33 and 34: a yes by voice approved what the listener could not tell apart
  // by ear (`git add src/*.ts` from `git add src/ *.ts`, a plan's `git add .`, a shell tool's command, an edit of
  // one file or another). Every approval is read, and approving it is done in bb.
  it("are read aloud, every kind, as approved in bb's own approval screen", async () => {
    for (const approval of [commandApproval("thr_a"), fileChangeApproval("thr_a", "int_a1", undefined, null), plan("Run `git add .` before committing."), shell]) {
      const { run } = withApproval(approval);
      const read = (await run("read_question", { thread_id: "thr_a" })) as { waiting: { read_aloud: string }[] };
      expect(read.waiting[0]?.read_aloud).toContain("Approving it is done in bb's own approval screen, not by voice. You can deny it here.");
    }
  });

  it("are denied on the user's words asking for it, at once", async () => {
    const { confirmed, run, bb, say } = withApproval();
    await run("read_question", { thread_id: "thr_a" });
    await say("Deny it.");
    expect(await confirmed("deny_request", { thread_id: "thr_a", interaction_id: "int_a1" })).toEqual({ ok: true, thread: "Fix the login test", sent: "deny it", note: "Say back what was sent." });
    expect(bb.decisions).toEqual([{ threadId: "thr_a", interactionId: "int_a1", decision: "deny" }]);
    // Denied, it is no longer read: a second deny needs a new read.
    expect(await confirmed("deny_request", { thread_id: "thr_a", interaction_id: "int_a1" })).toMatchObject({ ok: false });
  });

  it("are not denied without the user's words asking for it", async () => {
    for (const words of [null, "What does it do?", "Don't deny it.", "Approve it.", "Yes.", "What happens if I deny it?", "I don't want you to deny it.", "I haven't decided whether to reject it."]) {
      const { confirmed, run, bb, say } = withApproval();
      await run("read_question", { thread_id: "thr_a" });
      if (words !== null) await say(words);
      expect(await confirmed("deny_request", { thread_id: "thr_a", interaction_id: "int_a1" }), String(words)).toMatchObject({ ok: false });
      expect(bb.decisions).toEqual([]);
    }
  });

  // Astra review 2, pass 2, finding 19: after "maybe deny it" the voice asks again, and the plain "deny it" that
  // answers is taken on its own, not with the words that were no denial.
  it("are denied on a plain answer after asking again", async () => {
    const { confirmed, run, bb, say } = withApproval();
    await run("read_question", { thread_id: "thr_a" });
    await say("Maybe deny it.");
    expect(await confirmed("deny_request", { thread_id: "thr_a", interaction_id: "int_a1" })).toMatchObject({ ok: false, error: expect.stringContaining("Ask them whether to deny it") });
    expect(await confirmed("deny_request", { thread_id: "thr_a", interaction_id: "int_a1" })).toMatchObject({ ok: false, error: expect.stringContaining("has not asked to deny it") });
    await say("Deny it.");
    expect(await confirmed("deny_request", { thread_id: "thr_a", interaction_id: "int_a1" })).toMatchObject({ ok: true, sent: "deny it" });
    expect(bb.decisions).toEqual([{ threadId: "thr_a", interactionId: "int_a1", decision: "deny" }]);
  });

  // Astra review 2, pass 3, finding 31: "Deny it" and then an utterance whose transcript failed ("No, wait", for all
  // anyone knows) denied. A decision takes a fresh, complete answer.
  it("are not denied when part of the answer could not be transcribed, and are on a fresh one", async () => {
    const { confirmed, run, bb, say, garbled } = withApproval();
    await run("read_question", { thread_id: "thr_a" });
    await say("Deny it.");
    await garbled();
    expect(await confirmed("deny_request", { thread_id: "thr_a", interaction_id: "int_a1" })).toMatchObject({ ok: false, error: expect.stringContaining("could not be transcribed") });
    expect(bb.decisions).toEqual([]);
    await say("Deny it.");
    expect(await confirmed("deny_request", { thread_id: "thr_a", interaction_id: "int_a1" })).toMatchObject({ ok: true, sent: "deny it" });
  });

  // Astra review 2, pass 4, finding 31: the same with a late transcript: "Deny it." was read after one wait, and
  // "No, wait." coming during a second made the answer complete, so the request was denied.
  it("are not denied on words read before the rest of the answer was transcribed", async () => {
    const { confirmed, run, bb, say, sayLate, clock, tools } = withApproval();
    await run("read_question", { thread_id: "thr_a" });
    await say("Deny it.");
    const late = await sayLate();
    await clock.advance(200);
    const result = tools.run("deny_request", { thread_id: "thr_a", interaction_id: "int_a1" }, clock.now());
    await clock.advance(1);
    await clock.advance(TRANSCRIPT_WAIT_MS);
    late("No, wait.");
    expect(await result).toMatchObject({ ok: false, error: expect.stringContaining("could not be transcribed") });
    expect(bb.decisions).toEqual([]);
  });

  it("need a read first, and a deny bb offers", async () => {
    const { confirmed, run, bb, say } = withApproval(commandApproval("thr_a", "int_a1", ["allow_once"]));
    await say("Deny it.");
    expect(await confirmed("deny_request", { thread_id: "thr_a", interaction_id: "int_a1" })).toMatchObject({ ok: false, error: expect.stringContaining("read_question") });
    await run("read_question", { thread_id: "thr_a" });
    await say("Deny it.");
    expect(await confirmed("deny_request", { thread_id: "thr_a", interaction_id: "int_a1" })).toMatchObject({ ok: false, error: expect.stringContaining("does not offer to deny") });
    expect(bb.decisions).toEqual([]);
  });

  it("cannot be answered as a question, nor a question denied as an approval", async () => {
    const { confirmed, run, bb, say } = withApproval();
    bb.pending.set("thr_a", [commandApproval("thr_a"), providerQuestion("thr_a")]);
    await run("read_question", { thread_id: "thr_a" });
    await say("The first one.");
    expect(await confirmed("answer_question", { thread_id: "thr_a", interaction_id: "int_a1", answers: [{ options: [1] }] })).toMatchObject({ ok: false, error: expect.stringContaining("approved only in bb") });
    await run("read_question", { thread_id: "thr_a", interaction_id: "int_q1" });
    await say("Deny it.");
    expect(await confirmed("deny_request", { thread_id: "thr_a", interaction_id: "int_q1" })).toMatchObject({ ok: false });
    expect(bb.decisions).toEqual([]);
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

describe("changes close together", () => {
  // A live run: a message to a thread a second after a stop was refused as "too many changes" (owner, live test).
  it("wait out the three seconds after the last change, then go", async () => {
    const { confirmed, run, bb, say, clock } = setup();
    await say("Stop the login thread.");
    expect(await confirmed("stop_thread", { thread_id: "thr_a" })).toMatchObject({ ok: true });
    const stoppedAt = clock.now();
    await say("And tell it to add tests.");
    const sending = confirmed("send_message", { thread_id: "thr_a", message: "Add tests." });
    await clock.advance(1_000);
    expect(bb.sends).toEqual([]);
    await clock.advance(1_500);
    expect(await sending).toMatchObject({ ok: true, sent: "Add tests." });
    expect(bb.stops).toEqual(["thr_a"]);
    expect(bb.sends.map((send) => send.message)).toEqual(["Add tests."]);
    expect(clock.now() - stoppedAt).toBeGreaterThanOrEqual(3_000);
  });

  it("hold one place while waiting: a second change meanwhile is refused, not queued", async () => {
    const { confirmed, run, bb, say, clock } = setup();
    await say("Send one.");
    expect(await confirmed("send_message", { thread_id: "thr_a", message: "one" })).toMatchObject({ ok: true });
    await say("Send two.");
    await run("send_message", { thread_id: "thr_a", message: "two" });
    await say("Yes.");
    const second = run("send_message", { thread_id: "thr_a", message: "two" });
    await say("Send three.");
    expect(await confirmed("send_message", { thread_id: "thr_a", message: "three" })).toMatchObject({ ok: false, error: expect.stringContaining("still on its way") });
    await clock.advance(3_000);
    expect(await second).toMatchObject({ ok: true });
    expect(bb.sends.map((send) => send.message)).toEqual(["one", "two"]);
  });

  it("drop a waiting change unsent when the session ends", async () => {
    const { confirmed, run, bb, say, clock, tools } = setup();
    await say("Send one.");
    expect(await confirmed("send_message", { thread_id: "thr_a", message: "one" })).toMatchObject({ ok: true });
    await say("Send two.");
    await run("send_message", { thread_id: "thr_a", message: "two" });
    await say("Yes.");
    const second = run("send_message", { thread_id: "thr_a", message: "two" });
    await clock.advance(500);
    tools.close();
    expect(await second).toMatchObject({ ok: false, error: expect.stringContaining("Nothing was sent") });
    await clock.advance(5_000);
    expect(bb.sends.map((send) => send.message)).toEqual(["one"]);
  });

  it("refuse past twelve in five minutes as too soon, saying roughly when", async () => {
    const { confirmed, run, bb, say, clock } = setup();
    for (let index = 1; index <= 12; index += 1) {
      await say(`Send ${index}.`);
      expect(await confirmed("send_message", { thread_id: "thr_a", message: `m${index}` })).toMatchObject({ ok: true });
      await clock.advance(3_000);
    }
    await say("Send thirteen.");
    const refused = await confirmed("send_message", { thread_id: "thr_a", message: "m13" });
    expect(refused).toMatchObject({ ok: false, error: expect.stringMatching(/^Too soon .*Try again in about 5 minutes\.$/u) });
    expect(JSON.stringify(refused)).not.toContain("Too many");
    expect(bb.sends).toHaveLength(12);
    // Trying again when it said works.
    await clock.advance(5 * 60_000 - 700);
    await say("Send thirteen now.");
    expect(await confirmed("send_message", { thread_id: "thr_a", message: "m13" })).toMatchObject({ ok: true });
  });
});

describe("roughly", () => {
  it("rounds a wait up to seconds, then minutes", () => {
    expect([roughly(200), roughly(1_000), roughly(20_400), roughly(60_000), roughly(61_000), roughly(150_000)]).toEqual([
      "about 1 second",
      "about 1 second",
      "about 21 seconds",
      "about 1 minute",
      "about 2 minutes",
      "about 3 minutes",
    ]);
  });
});
