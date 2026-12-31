import { describe, expect, it } from "vitest";

import { LONG, SHORT, growth } from "./growth";

/** The processor time this process has used so far, in milliseconds. */
function used(): number {
  const { user, system } = process.cpuUsage();
  return (user + system) / 1000;
}

/** Keeps the processor busy for `ms` of its time, however long that takes by the clock. */
function work(ms: number): void {
  const until = used() + ms;
  while (used() < until);
}

/** Lets `ms` pass by the clock without doing anything, as a process does while other work has the processor. */
function wait(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

describe("how work grows with the length of what it is given", () => {
  // A busy machine makes a test wait for the processor, sometimes for longer than the work itself takes. A measure
  // by the clock then fails work that did nothing wrong, and it did: the scrubbing tests, one to three in a run.
  it("does not count the time the work spent waiting for the processor", () => {
    const { took, most } = growth((length) => {
      if (length === LONG) wait(400);
    });
    expect(took).toBeLessThanOrEqual(most);
  }, 60_000);

  it("still tells work that grows with the square of the length", () => {
    const { took, most } = growth((length) => work(20 * (length / SHORT) ** 2));
    expect(took).toBeGreaterThan(most);
  }, 60_000);

  it("passes work that grows in step with the length, and work too short to compare", () => {
    const steady = growth((length) => work(70 * (length / SHORT)));
    expect(steady.took).toBeLessThanOrEqual(steady.most);
    const short = growth(() => undefined);
    expect(short.took).toBeLessThanOrEqual(short.most);
  }, 60_000);
});
