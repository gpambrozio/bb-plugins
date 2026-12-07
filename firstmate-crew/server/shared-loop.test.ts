import { describe, expect, it } from "vitest";
import { sharedLoop } from "./shared-loop";

function runs() {
  const signals: AbortSignal[] = [];
  const hold = sharedLoop(
    async (signal) => {
      signals.push(signal);
    },
    () => {},
  );
  return { signals, hold };
}

describe("sharedLoop", () => {
  it("starts one loop for every holder and stops it when the last one lets go", async () => {
    const { signals, hold } = runs();
    const a = new AbortController();
    const b = new AbortController();
    const heldA = hold(a.signal);
    const heldB = hold(b.signal);
    expect(signals).toHaveLength(1);

    a.abort();
    await heldA;
    expect(signals[0]!.aborted).toBe(false);
    b.abort();
    await heldB;
    expect(signals[0]!.aborted).toBe(true);

    const c = new AbortController();
    void hold(c.signal);
    expect(signals).toHaveLength(2);
    expect(signals[1]!.aborted).toBe(false);
    c.abort();
  });

  it("ignores a holder that has already gone", async () => {
    const { signals, hold } = runs();
    const gone = new AbortController();
    gone.abort();
    await hold(gone.signal);
    expect(signals).toHaveLength(0);
  });

  it("hands a failing loop to onError", async () => {
    const errors: unknown[] = [];
    const hold = sharedLoop(async () => {
      throw new Error("boom");
    }, (error) => errors.push(error));
    const held = new AbortController();
    void hold(held.signal);
    await Promise.resolve();
    await Promise.resolve();
    expect(errors).toHaveLength(1);
    held.abort();
  });
});
