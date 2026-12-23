import { describe, expect, it } from "vitest";

import { answerOffer, offerQuestions, putOfferAway, requestCatchup, shownOffer } from "./catchup";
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

  it("sends nothing while the captain's Yes waits its turn or its questions are being asked", async () => {
    const { threads, deps } = await setup();
    const yes = await message(TEMPLATES.catchupYes);
    threads.setTexts("thr_mate", { queued: [yes] });
    expect(await requestCatchup(deps)).toBe("already");
    threads.setTexts("thr_mate", { answering: [yes] });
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

  it("is as short as Bearings", async () => {
    expect((await setup()).text).toBe("Catchup, please.");
  });

  it("puts away the offer of the catch-up before it", async () => {
    const { threads, store, deps } = await setup();
    await offerQuestions(deps, 3);
    threads.runTurn("thr_mate", Date.now());
    await requestCatchup(deps);
    expect(await store.questionOffer()).toBeNull();
  });
});

describe("the offer of questions", () => {
  /** An offer of three questions, made in a turn that has ended. */
  async function offered() {
    const kit = await setup();
    await offerQuestions(kit.deps, 3);
    kit.threads.runTurn("thr_mate", Date.now());
    const offer = (await shownOffer(kit.deps, "thr_mate"))!;
    return { ...kit, offer, yes: await message(TEMPLATES.catchupYes) };
  }

  it("shows only once the turn that made it has ended, and only on the first mate's thread", async () => {
    const { threads, deps } = await setup();
    threads.runTurn("thr_mate", Date.now() - 60_000);
    await offerQuestions(deps, 3);
    expect(await shownOffer(deps, "thr_mate")).toBeNull();
    threads.runTurn("thr_mate", Date.now());
    expect(await shownOffer(deps, "thr_mate")).toMatchObject({ count: 3 });
    expect(await shownOffer(deps, "thr_other")).toBeNull();
  });

  it("stays while the crew's messages start turns of their own", async () => {
    const { threads, deps, offer } = await offered();
    threads.setStatus("thr_mate", "active");
    threads.startTurn("thr_mate", Date.now());
    expect(await shownOffer(deps, "thr_mate")).toEqual(offer);
  });

  it("does not follow a restart to the new first mate, nor stay with the old one", async () => {
    const { store, deps } = await offered();
    await store.setMateThreadId("thr_next");
    expect(await shownOffer(deps, "thr_mate")).toBeNull();
    expect(await shownOffer(deps, "thr_next")).toBeNull();
  });

  it("Yes has the first mate ask, once from two windows", async () => {
    const { threads, deps, offer, yes } = await offered();
    const both = await Promise.allSettled([answerOffer(deps, offer.id, true), answerOffer(deps, offer.id, true)]);
    expect(both.map((result) => result.status)).toEqual(["fulfilled", "rejected"]);
    expect(threads.sent).toEqual([{ id: "thr_mate", text: yes, mode: "auto" }]);
    expect(await shownOffer(deps, "thr_mate")).toBeNull();
  });

  it("No puts it away and sends nothing", async () => {
    const { threads, deps, offer } = await offered();
    await answerOffer(deps, offer.id, false);
    await answerOffer(deps, offer.id, false);
    expect(threads.sent).toEqual([]);
    expect(await shownOffer(deps, "thr_mate")).toBeNull();
  });

  it("keeps it when bb refuses the Yes", async () => {
    const { threads, deps, offer } = await offered();
    threads.failNext("send", new Error("HTTP 409: Thread is stopping"));
    await expect(answerOffer(deps, offer.id, true)).rejects.toThrow("Thread is stopping");
    expect(await shownOffer(deps, "thr_mate")).toEqual(offer);
  });

  it("goes when the captain writes something else, but not while its summary is still being written", async () => {
    const { threads, deps } = await setup();
    await offerQuestions(deps, 2);
    expect(await putOfferAway(deps, "thr_mate")).toBe(false);
    threads.runTurn("thr_mate", Date.now());
    expect(await putOfferAway(deps, "thr_mate")).toBe(true);
    expect(await shownOffer(deps, "thr_mate")).toBeNull();
  });
});