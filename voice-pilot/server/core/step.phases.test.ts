import { describe, expect, it } from "vitest";

import type { SessionView } from "../../shared/protocol";
import { play } from "../testing/play";
import { noSpeech } from "./speech";
import { ALIVE_TIMEOUT_MS, initial, nextWake, step } from "./step";
import type { Effect, Event, State } from "./types";
import { noUtterances } from "./utterances";

/** A session whose Talk was just tapped: the call is being placed. */
const start = initial({ sessionId: "s1", holderId: "w1", client: "desktop", at: 0, style: "Speak plainly." });
/** The same session once its call connected. */
const live = play(start, [{ type: "sound.connected", at: 1 }]).state;

/** The views the effects publish, oldest first. */
function views(effects: Effect[]): SessionView[] {
  const published: SessionView[] = [];
  for (const effect of effects) {
    if (effect.type === "window.signal" && effect.signal.kind === "view") published.push(effect.signal.view);
  }
  return published;
}

function logged(effects: Effect[]): Array<Extract<Effect, { type: "log" }>> {
  return effects.filter((effect): effect is Extract<Effect, { type: "log" }> => effect.type === "log");
}

describe("a new session", () => {
  it("is connecting, owes its greeting, and holds nothing heard or said", () => {
    expect(start).toEqual({
      sessionId: "s1",
      holderId: "w1",
      client: "desktop",
      startedAt: 0,
      style: "Speak plainly.",
      phase: { kind: "connecting" },
      connected: false,
      lastIntent: 0,
      lastAliveAt: 0,
      greeting: "owed",
      greetingInstructions: null,
      talking: null,
      utterances: noUtterances,
      speech: noSpeech,
      requestSeq: 0,
      openRequest: null,
      answering: null,
      toolCalls: {},
      waitingReplies: [],
      replySeq: 0,
      replyCreated: null,
      replyDone: null,
      serviceBusySince: null,
      held: null,
      cutAsked: null,
      endingByVoice: false,
    } satisfies State);
  });
});

describe("the call connecting", () => {
  it("makes the session live, unmuted and listening, and asks once for the greeting's facts", () => {
    const out = play(start, [{ type: "sound.connected", at: 1 }]);
    expect(out.state.phase).toEqual({ kind: "live", muted: false, activity: "listening" });
    expect(out.state.connected).toBe(true);
    expect(out.state.greeting).toBe("asked");
    expect(out.effects.filter((e) => e.type === "greeting.gather")).toHaveLength(1);
    expect(out.effects.some((e) => e.type === "service.send")).toBe(false);
  });

  it("a session that does not owe its greeting connects without asking for one", () => {
    const out = step({ ...start, greeting: "said" }, { type: "sound.connected", at: 1 });
    expect(out.state.phase.kind).toBe("live");
    expect(out.state.greeting).toBe("said");
    expect(out.effects.some((e) => e.type === "greeting.gather")).toBe(false);
  });

  it("a second report of the same connection changes nothing and greets nothing", () => {
    const out = step(live, { type: "sound.connected", at: 5 });
    expect(out.state).toBe(live);
    expect(out.effects).toEqual([]);
  });

  it("AC-SE-1: End while connecting hangs up, greets nothing, and a late connection changes nothing", () => {
    const out = play(start, [{ type: "intent", at: 10, seq: 1, action: "end" }, { type: "sound.connected", at: 900 }]);
    expect(out.state.phase).toEqual({ kind: "ended", reason: "ended by you" });
    expect(out.effects.filter((e) => e.type === "service.close")).toHaveLength(1);
    expect(out.effects.some((e) => e.type === "greeting.gather" || e.type === "service.send")).toBe(false);
  });
});

describe("intents from the window", () => {
  it("P-9: an older intent arriving late is ignored", () => {
    const out = play(live, [{ type: "intent", at: 2, seq: 5, action: "mute" }, { type: "intent", at: 3, seq: 4, action: "unmute" }]);
    expect(out.state.phase).toMatchObject({ kind: "live", muted: true });
  });

  it("P-9: an older End arriving after a newer intent does not end the session", () => {
    const out = play(live, [{ type: "intent", at: 2, seq: 5, action: "unmute" }, { type: "intent", at: 3, seq: 4, action: "end" }]);
    expect(out.state.phase.kind).toBe("live");
    expect(out.effects).toEqual([]);
  });

  it("P-9: an intent delivered twice is applied once", () => {
    const muted = play(live, [{ type: "intent", at: 2, seq: 5, action: "mute" }]).state;
    const again = step(muted, { type: "intent", at: 3, seq: 5, action: "mute" });
    expect(again.state).toBe(muted);
    expect(again.effects).toEqual([]);
  });

  it("P-9: a mute while connecting changes nothing, but still counts as the newest intent", () => {
    const out = play(start, [
      { type: "intent", at: 2, seq: 3, action: "mute" },
      { type: "intent", at: 3, seq: 2, action: "end" },
      { type: "sound.connected", at: 4 },
    ]);
    expect(out.state.lastIntent).toBe(3);
    expect(out.state.phase).toEqual({ kind: "live", muted: false, activity: "listening" });
    expect(views(out.effects).map((view) => view.phase.kind)).toEqual(["live"]);
  });

  it("M-1: muting sends nothing to the service and keeps the session live", () => {
    const out = play(live, [{ type: "intent", at: 2, seq: 1, action: "mute" }]);
    expect(out.state.phase).toEqual({ kind: "live", muted: true, activity: "listening" });
    expect(out.state.connected).toBe(true);
    expect(out.effects.some((e) => e.type === "service.send" || e.type === "service.close")).toBe(false);
    expect(views(out.effects).map((view) => view.phase)).toEqual([{ kind: "live", muted: true, activity: "listening" }]);
  });

  it("M-1: the window muted itself before it told the server, so no order to mute goes back to it", () => {
    const out = play(live, [{ type: "intent", at: 2, seq: 1, action: "mute" }, { type: "intent", at: 3, seq: 2, action: "unmute" }]);
    expect(out.effects.some((e) => e.type === "window.signal" && e.signal.kind === "mute")).toBe(false);
  });

  it("M-1: unmuting by button brings the microphone back", () => {
    const out = play(live, [{ type: "intent", at: 2, seq: 1, action: "mute" }, { type: "intent", at: 3, seq: 2, action: "unmute" }]);
    expect(out.state.phase).toEqual({ kind: "live", muted: false, activity: "listening" });
    expect(views(out.effects).map((view) => view.phase.kind === "live" && view.phase.muted)).toEqual([true, false]);
  });

  it("a mute that asks for what already holds counts as the newest intent and publishes nothing", () => {
    const out = play(live, [{ type: "intent", at: 2, seq: 7, action: "unmute" }]);
    expect(out.state.lastIntent).toBe(7);
    expect(out.state.phase).toEqual(live.phase);
    expect(out.effects).toEqual([]);
  });
});

describe("endings", () => {
  it("F-1: each way of ending gives its own reason", () => {
    expect(play(live, [{ type: "intent", at: 1, seq: 1, action: "end" }]).state.phase).toEqual({ kind: "ended", reason: "ended by you" });
    expect(play(live, [{ type: "takeover", at: 1 }]).state.phase).toEqual({ kind: "ended", reason: "a new session took over" });
    expect(play(live, [{ type: "dispose", at: 1 }]).state.phase).toEqual({ kind: "ended", reason: "the plugin stopped" });
    expect(play(live, [{ type: "sound.lost", at: 1 }]).state.phase).toEqual({ kind: "ended", reason: "the connection was lost" });
    expect(play(live, [{ type: "tick", at: ALIVE_TIMEOUT_MS + 1 }]).state.phase).toEqual({ kind: "ended", reason: "the app stopped answering" });
  });

  it("F-1: every ending hangs up once, logs its reason, and publishes the ended view last", () => {
    const endings: Event[] = [
      { type: "intent", at: 2, seq: 1, action: "end" },
      { type: "takeover", at: 2 },
      { type: "dispose", at: 2 },
      { type: "sound.lost", at: 2 },
      { type: "tick", at: ALIVE_TIMEOUT_MS },
    ];
    for (const ending of endings) {
      const out = step(live, ending);
      if (out.state.phase.kind !== "ended") throw new Error(`${ending.type} did not end the session`);
      const { reason } = out.state.phase;
      expect(out.state.connected).toBe(false);
      expect(out.effects).toEqual([
        { type: "service.close" },
        { type: "log", kind: "session", title: "Voice ended", text: reason },
        { type: "window.signal", signal: { kind: "view", view: { sessionId: "s1", holderId: "w1", phase: { kind: "ended", reason }, startedAt: 0 } } },
      ]);
    }
  });

  it("SE-3: a start that fails ends with its message logged and leaves no call", () => {
    const out = play(start, [{ type: "start.failed", at: 5, message: "The voice service refused the call." }]);
    expect(out.state.phase).toEqual({ kind: "ended", reason: "the connection was lost" });
    expect(out.state.connected).toBe(false);
    expect(logged(out.effects).filter((entry) => entry.kind === "error")).toEqual([
      { type: "log", kind: "error", title: "Voice could not start", text: "The voice service refused the call." },
    ]);
    expect(out.effects.filter((e) => e.type === "service.close")).toHaveLength(1);
    expect(out.effects.some((e) => e.type === "greeting.gather" || e.type === "service.send")).toBe(false);
  });

  it("a phone's page leaving the screen ends the session as the app stopped answering, and the log says why first", () => {
    for (const from of [start, live]) {
      const out = step(from, { type: "away", at: 7 });
      expect(out.state.phase).toEqual({ kind: "ended", reason: "the app stopped answering" });
      expect(out.state.connected).toBe(false);
      expect(out.effects).toEqual([
        {
          type: "log",
          kind: "session",
          title: "The phone's page left the screen",
          text: "A session held by a phone ends when its page leaves the screen. Pausing comes later.",
        },
        { type: "service.close" },
        { type: "log", kind: "session", title: "Voice ended", text: "the app stopped answering" },
        { type: "window.signal", signal: { kind: "view", view: { sessionId: "s1", holderId: "w1", phase: { kind: "ended", reason: "the app stopped answering" }, startedAt: 0 } } },
      ]);
    }
  });

  it("an ended session ignores every later event and emits nothing", () => {
    const ended = play(live, [{ type: "intent", at: 2, seq: 1, action: "end" }]).state;
    const later: Event[] = [
      { type: "sound.connected", at: 3 },
      { type: "start.failed", at: 3, message: "late" },
      { type: "sound.lost", at: 3 },
      { type: "away", at: 3 },
      { type: "sound", at: 3, what: "started", responseId: "r1", playedMs: 20, itemId: "item_1" },
      { type: "service", at: 3, event: { type: "input_audio_buffer.committed", item_id: "i1" } },
      { type: "intent", at: 3, seq: 9, action: "unmute" },
      { type: "intent", at: 3, seq: 10, action: "end" },
      { type: "alive", at: 3 },
      { type: "takeover", at: 3 },
      { type: "dispose", at: 3 },
      { type: "greeting.facts", at: 3, facts: "FACTS" },
      { type: "tool.done", at: 3, callId: "c1", output: "x", control: "end" },
      { type: "tick", at: ALIVE_TIMEOUT_MS * 10 },
    ];
    for (const event of later) {
      const out = step(ended, event);
      expect(out.state, event.type).toBe(ended);
      expect(out.effects, event.type).toEqual([]);
    }
  });

  it("every phase change publishes the view, and ending publishes it last", () => {
    const out = play(start, [
      { type: "sound.connected", at: 1 },
      { type: "intent", at: 2, seq: 1, action: "mute" },
      { type: "intent", at: 3, seq: 2, action: "unmute" },
      { type: "takeover", at: 4 },
    ]);
    expect(views(out.effects)).toEqual(
      [
        { kind: "live", muted: false, activity: "listening" },
        { kind: "live", muted: true, activity: "listening" },
        { kind: "live", muted: false, activity: "listening" },
        { kind: "ended", reason: "a new session took over" },
      ].map((phase) => ({ sessionId: "s1", holderId: "w1", phase, startedAt: 0 })),
    );
    expect(out.effects.at(-1)).toEqual({
      type: "window.signal",
      signal: { kind: "view", view: { sessionId: "s1", holderId: "w1", phase: { kind: "ended", reason: "a new session took over" }, startedAt: 0 } },
    });
  });
});

describe("the app's sign of life", () => {
  it("the deadline runs from the session's start, in every phase but ended", () => {
    expect(nextWake(start)).toBe(ALIVE_TIMEOUT_MS);
    expect(nextWake(live)).toBe(ALIVE_TIMEOUT_MS);
    expect(nextWake(play(live, [{ type: "takeover", at: 2 }]).state)).toBeNull();
  });

  it("a session still connecting whose app went silent ends too", () => {
    const out = play(start, [{ type: "tick", at: ALIVE_TIMEOUT_MS }]);
    expect(out.state.phase).toEqual({ kind: "ended", reason: "the app stopped answering" });
    expect(out.effects.filter((e) => e.type === "service.close")).toHaveLength(1);
  });

  it("each sign of life moves the deadline, and a tick before it changes nothing", () => {
    const alive = play(live, [{ type: "alive", at: 30_000 }]);
    expect(alive.effects).toEqual([]);
    expect(nextWake(alive.state)).toBe(30_000 + ALIVE_TIMEOUT_MS);

    const early = step(alive.state, { type: "tick", at: 30_000 + ALIVE_TIMEOUT_MS - 1 });
    expect(early.state).toBe(alive.state);
    expect(early.effects).toEqual([]);
  });

  it("a tick at the deadline ends the session, so the timer set for it never has to fire twice", () => {
    const alive = play(live, [{ type: "alive", at: 30_000 }]).state;
    const wake = nextWake(alive);
    if (wake === null) throw new Error("a live session has a deadline");
    expect(step(alive, { type: "tick", at: wake }).state.phase).toEqual({ kind: "ended", reason: "the app stopped answering" });
  });
});

it("an event of a kind the core does not know fails loudly instead of being dropped", () => {
  const stray = { type: "call.renewed", at: 2 } as unknown as Event;
  expect(() => step(live, stray)).toThrow('does not know: {"type":"call.renewed","at":2}');
});

describe("play", () => {
  it("steps the events in order and returns every effect, oldest first", () => {
    const events: Event[] = [{ type: "sound.connected", at: 1 }, { type: "sound.lost", at: 2 }];
    const first = step(start, events[0]);
    const second = step(first.state, events[1]);
    expect(play(start, events)).toEqual({ state: second.state, effects: [...first.effects, ...second.effects] });
  });

  it("never changes the state it was given", () => {
    const before = structuredClone(start);
    play(start, [{ type: "sound.connected", at: 1 }, { type: "intent", at: 2, seq: 1, action: "mute" }, { type: "alive", at: 3 }, { type: "dispose", at: 4 }]);
    expect(start).toEqual(before);
  });
});
