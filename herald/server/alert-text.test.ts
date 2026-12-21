/**
 * Herald's sentence handed to the phone app's alerts: which events carry one,
 * and a missing, failing or hanging bridge that costs a log line and no more.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { ALERT_TEXT_TIMEOUT_MS, AlertTexts, type AlertText } from "./alert-text";
import { recordingLog, settle } from "./testing/fixtures";

const SENTENCE = "Login fix is done: a secret-sounding sentence.";

function setup(answer: (text: AlertText, signal: AbortSignal) => Promise<unknown>) {
  const calls: AlertText[] = [];
  const log = recordingLog();
  const alerts = new AlertTexts((text, signal) => {
    calls.push(text);
    return answer(text, signal);
  }, log);
  return { alerts, calls, log };
}

describe("AlertTexts", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("supplies a finished turn's and a failure's sentence, each as its kind", async () => {
    const { alerts, calls, log } = setup(async () => ({ accepted: true }));
    alerts.supply("t1", "finished", SENTENCE);
    alerts.supply("t2", "error", "It failed.");
    await settle();
    expect(calls).toEqual([
      { threadId: "t1", kind: "turn-finished", body: SENTENCE },
      { threadId: "t2", kind: "thread-error", body: "It failed." },
    ]);
    expect(log.lines).toEqual([]);
  });

  it("leaves questions, plans and permissions to the bridge", async () => {
    const { alerts, calls } = setup(async () => ({ accepted: true }));
    for (const reason of ["question", "plan", "permission"] as const) alerts.supply("t1", reason, SENTENCE);
    await settle();
    expect(calls).toEqual([]);
  });

  it("logs a missing bridge once, at info, without the sentence, and again only after one that worked", async () => {
    let up = false;
    const { alerts, calls, log } = setup(async ({ body }) => {
      if (!up) throw Object.assign(new Error(`refused ${body}`), { status: 404 });
    });
    for (let i = 0; i < 3; i += 1) alerts.supply("t1", "finished", SENTENCE);
    await settle();
    expect(calls).toHaveLength(3);
    expect(log.lines).toHaveLength(1);
    expect(log.lines[0]).toMatch(/^info: .*HTTP 404/);
    up = true;
    alerts.supply("t1", "finished", SENTENCE);
    await settle();
    up = false;
    alerts.supply("t1", "finished", SENTENCE);
    await settle();
    expect(log.lines).toHaveLength(2);
    expect(log.lines.join("\n")).not.toContain(SENTENCE);
  });

  it("gives up on a bridge that never answers, whatever it does with the signal", async () => {
    vi.useFakeTimers();
    const { alerts, log } = setup(() => new Promise(() => {}));
    alerts.supply("t1", "finished", SENTENCE);
    await vi.advanceTimersByTimeAsync(ALERT_TEXT_TIMEOUT_MS + 1);
    expect(log.lines).toEqual([expect.stringMatching(/^info: .*no answer/)]);
  });

  it("says nothing about a call that fails after Herald unloaded", async () => {
    let fail: (error: Error) => void = () => {};
    const { alerts, log } = setup(() => new Promise((_resolve, reject) => (fail = reject)));
    alerts.supply("t1", "finished", SENTENCE);
    alerts.close();
    fail(new Error("disposed"));
    await settle();
    expect(log.lines).toEqual([]);
  });

  it("does not throw when the call itself does", async () => {
    const { alerts, log } = setup(() => {
      throw new TypeError("no such method");
    });
    expect(() => alerts.supply("t1", "finished", SENTENCE)).not.toThrow();
    await settle();
    expect(log.lines).toHaveLength(1);
  });
});
