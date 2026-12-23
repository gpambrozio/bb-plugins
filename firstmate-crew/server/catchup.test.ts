import { describe, expect, it } from "vitest";

import { queueCatchupQuestions, requestCatchup } from "./catchup";
import { withMateLock, type MateDeps } from "./mate";
import { defaultSettings } from "./settings";
import { TEMPLATES, message } from "./templates";
import { fakeLog, fakeProjects, fakeThreads, memoryStore } from "./testing/fakes";

async function setup() {
  const threads = fakeThreads();
  const store = memoryStore();
  const deps: MateDeps = { threads, projects: fakeProjects([]), store, settings: async () => defaultSettings(), log: fakeLog() };
  threads.add({ id: "thr_mate", title: "First mate" });
  await store.setMateThreadId("thr_mate");
  return { threads, store, deps, text: await message(TEMPLATES.catchup) };
}

describe("requestCatchup", () => {
  it("sends the one fixed request, joining a turn under way", async () => {
    const { threads, deps, text } = await setup();
    threads.setStatus("thr_mate", "active");
    threads.setTexts("thr_mate", { queued: ["Ship it."], answering: ["Bearings, please."] });
    expect(await requestCatchup(deps)).toBe("asked");
    expect(threads.sent).toEqual([{ id: "thr_mate", text, mode: "auto" }]);
  });

  it("sends nothing while one waits in the queue", async () => {
    const { threads, deps, text } = await setup();
    threads.setTexts("thr_mate", { queued: ["Ship it.", text] });
    expect(await requestCatchup(deps)).toBe("already");
    expect(threads.sent).toEqual([]);
  });

  it("sends nothing while one is being answered, and again once it is done", async () => {
    const { threads, deps, text } = await setup();
    threads.setTexts("thr_mate", { answering: [text, "And hurry."] });
    expect(await requestCatchup(deps)).toBe("already");
    threads.setTexts("thr_mate", {});
    expect(await requestCatchup(deps)).toBe("asked");
    expect(threads.sent).toHaveLength(1);
  });

  it("sends nothing while a catch-up's questions wait their turn or are being asked", async () => {
    const { threads, deps } = await setup();
    const questions = await message(TEMPLATES.catchupQuestions);
    threads.setTexts("thr_mate", { queued: [questions] });
    expect(await requestCatchup(deps)).toBe("already");
    threads.setTexts("thr_mate", { answering: [questions] });
    expect(await requestCatchup(deps)).toBe("already");
    expect(threads.sent).toEqual([]);
  });

  it("two at once, from the button and the command, send one", async () => {
    const { threads, deps, text } = await setup();
    const send = threads.send.bind(threads);
    threads.send = async (id, sent, mode) => {
      const result = await send(id, sent, mode);
      threads.setTexts(id, { answering: [text] });
      return result;
    };
    expect(await Promise.all([requestCatchup(deps), requestCatchup(deps)])).toEqual(["asked", "already"]);
    expect(threads.sent).toHaveLength(1);
  });

  it("sends nothing when bb cannot say whether one is out", async () => {
    const { threads, deps } = await setup();
    threads.failNext("textsBeingAnswered", new Error("bb is unreachable"));
    await expect(requestCatchup(deps)).rejects.toThrow("bb is unreachable");
    expect(threads.sent).toEqual([]);
  });

  it("gives up on a long restart, and does not send afterwards", async () => {
    const { threads, deps } = await setup();
    let finish!: () => void;
    const restart = withMateLock(() => new Promise<void>((resolve) => (finish = resolve)));
    await expect(requestCatchup(deps, 10)).rejects.toThrow("Try again in a moment");
    finish();
    await restart;
    await withMateLock(async () => undefined);
    expect(threads.sent).toEqual([]);
  });

  // What a first mate on an older charter, which calls Bearings "a catch-up", still has to understand.
  it("asks in words that need no charter", async () => {
    const { text } = await setup();
    for (const words of ["new since my last message to you", "not counting this request or earlier ones", "This is not bearings", "run `bb firstmate-crew catchup-questions` first", "ended your turn with the summary"]) {
      expect(text).toContain(words);
    }
  });
});

describe("queueCatchupQuestions", () => {
  it("queues the call behind the turn under way, once", async () => {
    const { threads, deps } = await setup();
    const questions = await message(TEMPLATES.catchupQuestions);
    threads.setStatus("thr_mate", "active");
    await queueCatchupQuestions(deps);
    expect(threads.sent).toEqual([{ id: "thr_mate", text: questions, mode: "queue-if-active" }]);
    threads.setTexts("thr_mate", { queued: [questions] });
    await queueCatchupQuestions(deps);
    expect(threads.sent).toHaveLength(1);
  });
});
