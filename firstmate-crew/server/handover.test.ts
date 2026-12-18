import { describe, expect, it } from "vitest";

import { createHandover, HANDOVER_REFUSAL, type DispatchFacts } from "./handover";

const PLUGIN = "firstmate-crew";
const OLD = "thr_old";

function dispatch(fields: Partial<DispatchFacts> = {}): DispatchFacts {
  return { thread: { id: OLD }, initiator: "user", originPluginId: null, queuedMessages: [], ...fields };
}

describe("createHandover", () => {
  it("lets everything through when no restart is handing over", () => {
    expect(createHandover(PLUGIN).decide(dispatch())).toEqual({ action: "proceed" });
  });

  it("refuses the captain's and agents' sends to the thread being handed over from, and only to it", () => {
    const handover = createHandover(PLUGIN);
    handover.begin(OLD);

    expect(handover.decide(dispatch({ initiator: "user" }))).toEqual({ action: "reject", message: HANDOVER_REFUSAL });
    expect(handover.decide(dispatch({ initiator: "agent" }))).toEqual({ action: "reject", message: HANDOVER_REFUSAL });
    expect(handover.decide(dispatch({ initiator: "user", originPluginId: "another-plugin" }))).toEqual({ action: "reject", message: HANDOVER_REFUSAL });
    expect(handover.decide(dispatch({ thread: { id: "thr_other" } }))).toEqual({ action: "proceed" });
  });

  it("lets bb's own notices and FirstMate's own messages through", () => {
    const handover = createHandover(PLUGIN);
    handover.begin(OLD);

    expect(handover.decide(dispatch({ initiator: "system" }))).toEqual({ action: "proceed" });
    expect(handover.decide(dispatch({ initiator: "user", originPluginId: PLUGIN }))).toEqual({ action: "proceed" });
  });

  it("decides a re-attempt of queued messages by each one's author", () => {
    const handover = createHandover(PLUGIN);
    handover.begin(OLD);
    const notice = { initiator: "system" as const, originPluginId: null };
    const ours = { initiator: "user" as const, originPluginId: PLUGIN };
    const captain = { initiator: "user" as const, originPluginId: null };

    expect(handover.decide(dispatch({ initiator: "mixed", originPluginId: "mixed", queuedMessages: [notice, ours] }))).toEqual({ action: "proceed" });
    expect(handover.decide(dispatch({ initiator: "mixed", originPluginId: "mixed", queuedMessages: [notice, captain] }))).toEqual({
      action: "reject",
      message: HANDOVER_REFUSAL,
    });
  });

  it("lets sends through again once the hand-over ends", () => {
    const handover = createHandover(PLUGIN);
    const end = handover.begin(OLD);
    end();

    expect(handover.decide(dispatch())).toEqual({ action: "proceed" });
  });
});
