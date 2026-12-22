/**
 * Herald's word on the phone app's alerts: which events get its sentence, a
 * quiet turn's skip, and a missing, failing or hanging bridge that costs a log line and no more.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { PHONE_ALERTS_TIMEOUT_MS, PhoneAlerts, type AlertText } from "./phone-alerts";
import { recordingLog, settle } from "./testing/fixtures";

const SENTENCE = "Login fix is done: a secret-sounding sentence.";

function setup(answer: (text: AlertText, signal: AbortSignal) => Promise<unknown>, answerSkip: () => Promise<unknown> = async () => ({ skipped: true })) {
  const calls: AlertText[] = [];
  const skips: string[] = [];
  const log = recordingLog();
  const alerts = new PhoneAlerts(
    {
      registered: async () => null,
      text(text, signal) {
        calls.push(text);
        return answer(text, signal);
      },
      skip(threadId) {
        skips.push(threadId);
        return answerSkip();
      },
    },
    log,
  );
  return { alerts, calls, skips, log };
}

describe("PhoneAlerts", () => {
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
    await vi.advanceTimersByTimeAsync(PHONE_ALERTS_TIMEOUT_MS + 1);
    expect(log.lines).toEqual([expect.stringMatching(/^info: .*no answer/)]);
  });

  it("skips a finished turn's alert once, and says nothing when that works", async () => {
    const { alerts, calls, skips, log } = setup(async () => ({ accepted: true }));
    alerts.skipFinished("t1");
    await settle();
    expect(skips).toEqual(["t1"]);
    expect(calls).toEqual([]);
    expect(log.lines).toEqual([]);
  });

  it("logs a bridge too old to skip once, though it takes every sentence in between", async () => {
    const { alerts, skips, log } = setup(
      async () => ({ accepted: true }),
      () => Promise.reject(Object.assign(new Error("No such method"), { status: 404 })),
    );
    for (let i = 0; i < 3; i += 1) {
      alerts.skipFinished("t1");
      await settle();
      alerts.supply("t1", "finished", SENTENCE);
      await settle();
    }
    expect(skips).toHaveLength(3);
    expect(log.lines).toEqual([expect.stringMatching(/^info: .*skip.*HTTP 404/)]);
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
