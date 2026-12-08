/**
 * Where each feedback card sits in its session thread (bb's `messageSeq`, bb 0.51, get-bb/bb#7954), so the
 * Learning tab's links open the thread at that message. The app reports it as it draws the card.
 */
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { describe, expect, it } from "vitest";

import { LearningApi } from "./api";
import { OfferEngine } from "./offers";
import { SessionService } from "./sessions";
import { FakePorts, flush, thread } from "./testing/fake-ports";
import { memoryStore, settingsWith } from "./testing/store";
import plugin from "../server";

const WORK = "thr_work";
const ASK = { type: "prediction" as const, question: "What does `mean([])` do?", files: [] };

async function setup() {
  const ports = new FakePorts();
  ports.threads.set(WORK, thread({ id: WORK }));
  const store = memoryStore();
  const settings = () => settingsWith({});
  const offers = new OfferEngine({ ports, store, settings });
  const sessions = new SessionService(ports, store, settings);
  const api = new LearningApi({ ports, store, offers, sessions, settings });
  const { threadId, sessionId } = await sessions.start({ sourceThreadId: WORK, topic: "Mean", trigger: "manual", refs: {}, offerId: null });
  /** Asks, answers, and records a verdict with feedback in `turnId`; answers the question's ordinal. */
  const question = async (turnId: string) => {
    const reply = sessions.ask(threadId, ASK, "tool");
    await flush();
    ports.answer({ action: "answer", answer: "It raises", confidence: 3 });
    await reply;
    ports.running.set(threadId, turnId);
    await sessions.feedback(threadId, { verdict: "partly", feedback: "Close.", gap: null, concepts: [] });
    return store.exercises(sessionId).length;
  };
  return { ports, store, api, threadId, sessionId, question };
}

describe("placing a feedback card", () => {
  it("keeps the highest message the card was drawn above, and the history and the chat read it", async () => {
    const { store, api, ports, threadId, sessionId, question } = await setup();
    const ordinal = await question("turn_2");
    expect(store.feedbackCards(threadId)[0]?.messageSeq).toBeNull();
    expect(store.exercises(sessionId)[0]?.messageSeq).toBeNull();
    const changes = ports.changes;
    // While the turn runs the card is above its newest message; it ends on the turn's last one.
    expect(api.placeFeedback({ threadId, sessionId, ordinal, messageSeq: 40 })).toEqual({ placed: true });
    expect(api.placeFeedback({ threadId, sessionId, ordinal, messageSeq: 52 })).toEqual({ placed: true });
    expect(ports.changes).toBe(changes + 2);
    // An earlier message of the turn on screen (scrolled, or the fold expanded) never moves it back up.
    expect(api.placeFeedback({ threadId, sessionId, ordinal, messageSeq: 40 })).toEqual({ placed: false });
    expect(api.placeFeedback({ threadId, sessionId, ordinal, messageSeq: 52 })).toEqual({ placed: false });
    expect(ports.changes).toBe(changes + 2);
    expect(store.feedbackCards(threadId)[0]?.messageSeq).toBe(52);
    expect(store.exercises(sessionId)[0]?.messageSeq).toBe(52);
  });

  it("is refused for another thread, a question with no card, and an unknown question", async () => {
    const { store, api, threadId, sessionId, question, ports } = await setup();
    const ordinal = await question("turn_2");
    expect(api.placeFeedback({ threadId: WORK, sessionId, ordinal, messageSeq: 9 })).toEqual({ placed: false });
    expect(api.placeFeedback({ threadId, sessionId, ordinal: ordinal + 1, messageSeq: 9 })).toEqual({ placed: false });
    expect(api.placeFeedback({ threadId, sessionId: "ses_gone", ordinal, messageSeq: 9 })).toEqual({ placed: false });
    // A verdict whose turn could not be read has no card, so no place either.
    ports.running.delete(threadId);
    const unplaced = await question("turn_x");
    ports.running.delete(threadId);
    expect(store.feedbackCards(threadId).map((card) => card.ordinal)).toEqual([ordinal, unplaced]);
    expect(store.exercises(sessionId)[0]?.messageSeq).toBeNull();
  });

  it("a later verdict in another turn moves the card, and forgets the old place; one in the same turn keeps it", async () => {
    const { store, api, ports, threadId, sessionId, question } = await setup();
    const sessions = new SessionService(ports, store, () => settingsWith({}));
    const ordinal = await question("turn_2");
    api.placeFeedback({ threadId, sessionId, ordinal, messageSeq: 52 });
    await sessions.feedback(threadId, { verdict: "correct", feedback: "On reflection, right.", gap: null, concepts: [] });
    expect(store.exercises(sessionId)[0]?.messageSeq).toBe(52);
    ports.running.set(threadId, "turn_3");
    await sessions.feedback(threadId, { verdict: "correct", feedback: "Right after all.", gap: null, concepts: [] });
    expect(store.feedbackCards(threadId)[0]).toMatchObject({ turnId: "turn_3", messageSeq: null });
    expect(api.placeFeedback({ threadId, sessionId, ordinal, messageSeq: 61 })).toEqual({ placed: true });
  });
});

describe("the placeFeedback RPC", () => {
  it("validates its input and refuses another plugin, like every change", async () => {
    const { bb, harness } = createFakePluginHost({ pluginId: "learning-exercises" });
    await plugin(bb);
    const input = { threadId: "thr_x", sessionId: "ses_x", ordinal: 1, messageSeq: 3 };
    await expect(harness.callRpc("placeFeedback", input)).resolves.toEqual({ placed: false });
    await expect(harness.callRpc("placeFeedback", { ...input, messageSeq: -1 })).rejects.toThrow();
    await expect(harness.callRpc("placeFeedback", { ...input, messageSeq: 1.5 })).rejects.toThrow();
    await expect(harness.callRpc("placeFeedback", input, { experimental_caller: { kind: "plugin" as const, pluginId: "someone-else" } })).rejects.toThrow("from its own app only");
  });
});
