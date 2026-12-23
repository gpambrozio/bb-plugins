import { describe, expect, it, vi } from "vitest";

import { answerOffer, askIfDue, captainWrote, offerQuestions, requestCatchup, shownOffer } from "./catchup";
import { withMateLock, type MateDeps } from "./mate";
import { RELAY_PREFIX } from "./relay";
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
    expect(await requestCatchup(deps)).toEqual({ outcome: "asked", asks: false });
    expect(threads.sent).toEqual([{ id: "thr_mate", text, mode: "auto" }]);
  });

  it("sends nothing while one waits in the queue", async () => {
    const { threads, deps, text } = await setup();
    threads.setTexts("thr_mate", { queued: ["Ship it.", text] });
    expect(await requestCatchup(deps)).toEqual({ outcome: "already", asks: false });
    expect(threads.sent).toEqual([]);
  });

  it("sends nothing while one is being answered, and again once it is done", async () => {
    const { threads, deps, text } = await setup();
    threads.setTexts("thr_mate", { answering: [text, "And hurry."] });
    expect(await requestCatchup(deps)).toEqual({ outcome: "already", asks: false });
    threads.setTexts("thr_mate", {});
    expect(await requestCatchup(deps)).toEqual({ outcome: "asked", asks: false });
    expect(threads.sent).toHaveLength(1);
  });

  it("sends nothing while the captain's Yes waits its turn or its questions are being asked", async () => {
    const { threads, deps } = await setup();
    const yes = await message(TEMPLATES.catchupYes);
    threads.setTexts("thr_mate", { queued: [yes] });
    expect(await requestCatchup(deps)).toEqual({ outcome: "already", asks: false });
    threads.setTexts("thr_mate", { answering: [yes] });
    expect(await requestCatchup(deps)).toEqual({ outcome: "already", asks: false });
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
    expect(await Promise.all([requestCatchup(deps), requestCatchup(deps)])).toMatchObject([{ outcome: "asked" }, { outcome: "already" }]);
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
    await expect(requestCatchup(deps, { lockWaitMs: 10 })).rejects.toThrow("Try again in a moment");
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
    await offerQuestions(deps, "thr_mate", 3);
    threads.runTurn("thr_mate", Date.now());
    await requestCatchup(deps);
    expect(await store.questionOffer()).toBeNull();
  });
});

describe("the offer of questions", () => {
  /** An offer of three questions, made in a turn that has ended. */
  async function offered() {
    const kit = await setup();
    await offerQuestions(kit.deps, "thr_mate", 3);
    kit.threads.runTurn("thr_mate", Date.now());
    const offer = (await shownOffer(kit.deps, "thr_mate"))!;
    return { ...kit, offer, yes: await message(TEMPLATES.catchupYes) };
  }

  it("shows only once the turn that made it has ended, and only on the first mate's thread", async () => {
    const { threads, deps } = await setup();
    threads.runTurn("thr_mate", Date.now() - 60_000);
    await offerQuestions(deps, "thr_mate", 3);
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

  it("a Yes left open in a window never reaches another first mate, nor does a count that waited for the lock", async () => {
    const { threads, store, deps, offer } = await offered();
    threads.add({ id: "thr_next" });
    let finish!: () => void;
    const replacing = withMateLock(async () => {
      await new Promise<void>((resolve) => (finish = resolve));
      await store.setMateThreadId("thr_next");
    });
    const waiting = Promise.allSettled([answerOffer(deps, offer.id, true), offerQuestions(deps, "thr_mate", 3)]);
    await new Promise((resolve) => setTimeout(resolve, 5));
    finish();
    await replacing;
    expect((await waiting).map((result) => result.status)).toEqual(["rejected", "rejected"]);
    expect(threads.sent).toEqual([]);
    expect(await store.questionOffer()).toBeNull();
  });

  it("belongs to the run that made it: none after that run was cut short, whatever later runs do", async () => {
    const { threads, deps } = await setup();
    await offerQuestions(deps, "thr_mate", 3);
    threads.cutTurnShort("thr_mate", Date.now());
    expect(await shownOffer(deps, "thr_mate")).toBeNull();
    threads.runTurn("thr_mate", Date.now());
    expect(await shownOffer(deps, "thr_mate")).toBeNull();

    const kept = await offered();
    kept.threads.cutTurnShort("thr_mate", Date.now());
    expect(await shownOffer(kept.deps, "thr_mate")).toEqual(kept.offer);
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
    await offerQuestions(deps, "thr_mate", 2);
    await captainWrote(deps);
    threads.runTurn("thr_mate", Date.now());
    expect(await shownOffer(deps, "thr_mate")).toMatchObject({ count: 2 });
    await captainWrote(deps);
    expect(await shownOffer(deps, "thr_mate")).toBeNull();
  });
});

describe("a catch-up asked for with --ask", () => {
  /** One whose first mate has offered three questions; its turn is still going. */
  async function asking() {
    const kit = await setup();
    const yes = await message(TEMPLATES.catchupYes);
    expect(await requestCatchup(kit.deps, { ask: true })).toEqual({ outcome: "asked", asks: true });
    await offerQuestions(kit.deps, "thr_mate", 3);
    kit.threads.sent.length = 0;
    return { ...kit, yes, asked: { id: "thr_mate", text: yes, mode: "now" } };
  }

  it("has the first mate ask by itself, once, when the summary is written, and never shows the buttons", async () => {
    const { threads, deps, asked } = await asking();
    await askIfDue(deps);
    expect(threads.sent).toEqual([]);
    threads.runTurn("thr_mate", Date.now());
    expect(await shownOffer(deps, "thr_mate")).toBeNull();
    await askIfDue(deps);
    await askIfDue(deps);
    expect(threads.sent).toEqual([asked]);
    expect(await shownOffer(deps, "thr_mate")).toBeNull();
  });

  it("asks nothing when nothing is pending, and does not pass --ask on to the next catch-up", async () => {
    const { threads, deps } = await setup();
    await requestCatchup(deps, { ask: true });
    threads.runTurn("thr_mate", Date.now());
    await askIfDue(deps);
    expect(threads.sent).toHaveLength(1);
    await requestCatchup(deps);
    await offerQuestions(deps, "thr_mate", 1);
    threads.runTurn("thr_mate", Date.now());
    await askIfDue(deps);
    expect(threads.sent).toHaveLength(2);
    expect(await shownOffer(deps, "thr_mate")).toMatchObject({ count: 1 });
  });

  it("lets the crew's messages go first, waiting or being dealt with", async () => {
    const { threads, deps, asked } = await asking();
    threads.runTurn("thr_mate", Date.now());
    threads.setTexts("thr_mate", { queued: ["[bb system] a crewmate completed"] });
    await askIfDue(deps);
    // Asked again before the crew's message goes: still the same catch-up.
    expect(await requestCatchup(deps, { ask: true })).toEqual({ outcome: "already", asks: true });
    expect(threads.sent).toEqual([]);
    threads.setTexts("thr_mate", { answering: ["[bb system] a crewmate completed"] });
    threads.setStatus("thr_mate", "active");
    await askIfDue(deps);
    expect(threads.sent).toEqual([]);
    expect(await requestCatchup(deps)).toEqual({ outcome: "already", asks: true });
    threads.setTexts("thr_mate", {});
    threads.setStatus("thr_mate", "idle");
    await askIfDue(deps);
    expect(threads.sent).toEqual([asked]);
  });

  it.each(["before", "after"])("asks nothing by itself when the captain writes %s the summary is done", async (when) => {
    const { threads, deps } = await asking();
    if (when === "before") await captainWrote(deps);
    threads.runTurn("thr_mate", Date.now());
    if (when === "after") await captainWrote(deps);
    await askIfDue(deps);
    expect(threads.sent).toEqual([]);
    expect(await shownOffer(deps, "thr_mate")).toMatchObject({ count: 3 });
    // The buttons then go as any do.
    await captainWrote(deps);
    expect(await shownOffer(deps, "thr_mate")).toBeNull();
  });

  it("asks nothing when the summary's turn was stopped, nor after a later turn", async () => {
    const { threads, deps } = await asking();
    threads.cutTurnShort("thr_mate", Date.now());
    await askIfDue(deps);
    threads.runTurn("thr_mate", Date.now());
    await askIfDue(deps);
    expect(threads.sent).toEqual([]);
  });

  it("never blocks the next catch-up when its Yes was missed", async () => {
    const { threads, deps } = await asking();
    threads.runTurn("thr_mate", Date.now());
    // Still active: only a background task keeps its turn open, so it is answering nothing.
    threads.setStatus("thr_mate", "active");
    expect(await requestCatchup(deps)).toEqual({ outcome: "asked", asks: false });
  });

  it("falls back to the buttons when bb refuses", async () => {
    const refused = await asking();
    refused.threads.runTurn("thr_mate", Date.now());
    refused.threads.failNext("sendNow", new Error("HTTP 502"));
    await expect(askIfDue(refused.deps)).rejects.toThrow("HTTP 502");
    expect(await shownOffer(refused.deps, "thr_mate")).toMatchObject({ count: 3 });
  });

  it("leaves no Yes in bb's queue: held back by a limit, the captain gets the buttons", async () => {
    const { threads, deps } = await asking();
    threads.runTurn("thr_mate", Date.now());
    threads.holdsSends = true;
    await askIfDue(deps);
    expect(threads.sent).toEqual([]);
    expect(await shownOffer(deps, "thr_mate")).toMatchObject({ count: 3 });
  });

  it("asks nothing when the captain starts a turn between the check and the send", async () => {
    const { threads, deps } = await asking();
    threads.runTurn("thr_mate", Date.now());
    const release = threads.hold("sendNow");
    const asked = askIfDue(deps);
    await vi.waitFor(() => expect(threads.callsTo("sendNow")).toHaveLength(1));
    threads.setStatus("thr_mate", "active");
    const wrote = captainWrote(deps);
    release();
    await Promise.all([asked, wrote]);
    threads.setStatus("thr_mate", "idle");
    await askIfDue(deps);
    expect(threads.sent).toEqual([]);
    expect(await shownOffer(deps, "thr_mate")).toMatchObject({ count: 3 });
  });

  it.each(["message", "answer"] as const)("shows the buttons when the log has a later %s the plugin never heard of", async (kind) => {
    const { threads, deps } = await asking();
    threads.runTurn("thr_mate", Date.now());
    threads.say("thr_mate", { at: Date.now(), kind, text: "Sans", full: "Sans", byPlugin: false });
    await askIfDue(deps);
    expect(threads.sent).toEqual([]);
    expect(await shownOffer(deps, "thr_mate")).toMatchObject({ count: 3 });
  });

  it("shows the buttons when it cannot tell whether the captain spoke, and asks past what is not theirs", async () => {
    const unsure = await asking();
    unsure.threads.runTurn("thr_mate", Date.now());
    unsure.threads.failNext("listWords", new Error("bb is unreachable"));
    await expect(askIfDue(unsure.deps)).rejects.toThrow("bb is unreachable");
    expect(unsure.threads.sent).toEqual([]);
    expect(await shownOffer(unsure.deps, "thr_mate")).toMatchObject({ count: 3 });

    const { threads, deps, asked, text } = await asking();
    const at = Date.now();
    threads.runTurn("thr_mate", at);
    const relayed = `${RELAY_PREFIX}, from no thread (a terminal or a script):\n\nhi`;
    threads.say("thr_mate", { at: at - 60_000, kind: "message", text: "Ship it.", full: "Ship it.", byPlugin: false }, { at, kind: "message", text, full: text, byPlugin: true }, { at, kind: "message", text: relayed, full: relayed, byPlugin: true });
    await askIfDue(deps);
    expect(threads.sent).toEqual([asked]);
  });

  it.each(["before", "after"])("applies to one already under way, %s its offer is made", async (when) => {
    const { threads, deps, text } = await setup();
    await requestCatchup(deps);
    threads.setTexts("thr_mate", { answering: [text] });
    if (when === "after") await offerQuestions(deps, "thr_mate", 2);
    expect(await requestCatchup(deps, { ask: true })).toEqual({ outcome: "already", asks: true });
    if (when === "before") await offerQuestions(deps, "thr_mate", 2);
    threads.setTexts("thr_mate", {});
    threads.runTurn("thr_mate", Date.now());
    await askIfDue(deps);
    expect(threads.sent.map((sent) => sent.text)).toEqual([text, await message(TEMPLATES.catchupYes)]);
  });

  it("changes nothing once the questions are being asked", async () => {
    const { threads, deps } = await setup();
    threads.setTexts("thr_mate", { answering: [await message(TEMPLATES.catchupYes)] });
    expect(await requestCatchup(deps, { ask: true })).toEqual({ outcome: "already", asks: false });
  });
});