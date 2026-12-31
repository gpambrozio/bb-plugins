import { expect, it } from "vitest";

import { talkDeadline } from "./deadlines";
import { initial, nextWake, step } from "./step";
import type { Effect, Event, State } from "./types";

// The safety net of this slice: whatever order the service's, the relay's and the window's events come in,
// one reply at most is active, none is asked for while the user talks, and a hold always ends. The orders are
// generated from a seed, so they are the same on every run and a failure names the seed to play again.

/** mulberry32: a small generator of numbers from 0 up to 1, the same for the same seed. */
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const WORDS = ["", "Um.", "Hm.", "Stop.", "What is going on?", "And the tests?"];
const STATUSES = ["completed", "completed", "cancelled", "failed"];
const ERRORS = ["conversation_already_has_active_response", "response_cancel_not_active", "invalid_value"];
const GAPS = [1, 40, 700, 4_000, 21_000];

/** One event that could come next, plausible or not: about what the session holds, or about nothing it knows. */
function anyEvent(state: State, at: number, random: () => number, fresh: () => number): Event {
  const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)];
  const svc = (type: string, fields: Record<string, unknown>): Event => ({ type: "service", at, event: { type, ...fields } });
  const items = state.utterances.order.slice(-3);
  const item = items.length === 0 ? "i_none" : pick(items);
  const replies = Object.values(state.speech.byKey).slice(-2);
  const id = (replies.length === 0 ? null : pick(replies).responseId) ?? "r_none";
  const active = state.speech.activeKey === null ? null : state.speech.byKey[state.speech.activeKey];
  // The service names a reply once: a second name for the same key is not an order it produces.
  const metadata = active !== null && active.responseId === null ? { vp: active.key } : {};
  const calls = Object.keys(state.toolCalls);
  const choices: Array<() => Event> = [
    () => svc("input_audio_buffer.speech_started", { item_id: `i${fresh()}` }),
    () => svc("input_audio_buffer.speech_started", { item_id: `i${fresh()}` }),
    () => svc("input_audio_buffer.speech_stopped", { item_id: item }),
    () => svc("input_audio_buffer.committed", { item_id: item }),
    () => svc("input_audio_buffer.committed", { item_id: item }),
    () => svc("conversation.item.input_audio_transcription.completed", { item_id: item, transcript: pick(WORDS) }),
    () => svc("conversation.item.input_audio_transcription.completed", { item_id: item, transcript: pick(WORDS) }),
    () => svc("conversation.item.input_audio_transcription.failed", { item_id: item }),
    () => svc("response.created", { response: { id: `r${fresh()}`, metadata } }),
    () => svc("response.created", { response: { id: `r${fresh()}`, metadata } }),
    () => svc("response.output_audio_transcript.done", { response_id: id, transcript: "Three threads are working." }),
    () => svc("response.done", { response: { id, status: pick(STATUSES) } }),
    () => svc("response.done", { response: { id, status: pick(STATUSES) } }),
    () => svc("response.function_call_arguments.done", { response_id: id, call_id: `c${fresh()}`, name: "briefing", arguments: "{}" }),
    () => svc("error", { error: { code: pick(ERRORS), event_id: active?.key } }),
    () => ({ type: "sound", at, what: pick(["started", "started", "ended", "cut"] as const), responseId: id, playedMs: Math.floor(random() * 5_000), itemId: random() < 0.8 ? `item_${id}` : null }),
    () => ({ type: "sound", at, what: pick(["started", "started", "ended", "cut"] as const), responseId: id, playedMs: Math.floor(random() * 5_000), itemId: random() < 0.8 ? `item_${id}` : null }),
    () => ({ type: "tool.done", at, callId: calls.length === 0 ? "c_none" : pick(calls), output: "{}", control: null }),
    () => ({ type: "greeting.facts", at, facts: "FACTS" }),
  ];
  return pick(choices)();
}

/** One session played from a seed, and how often it held, resumed and cut. It throws, naming the seed, the step and the event, where a rule breaks. */
function playOrder(seed: number, length: number, told: Record<string, number>): State {
  const random = seeded(seed);
  let count = 0;
  const fresh = (): number => (count += 1);
  let state = step(initial({ sessionId: "s1", holderId: "w1", client: "desktop", at: 0, style: "" }), { type: "sound.connected", at: 1 }).state;
  /** The replies the window was told to hold, and those the service reported done. */
  const heldInWindow = new Set<string>();
  const done = new Set<string>();
  let stepNo = 0;

  const apply = (event: Event): void => {
    stepNo += 1;
    const where = `seed ${seed}, step ${stepNo}: ${JSON.stringify(event)}`;
    if (event.type === "service" && event.event.type === "response.done") done.add((event.event.response as { id: string }).id);
    let out: { state: State; effects: Effect[] };
    try {
      // The speech ledger throws when a reply is asked for while another is active.
      out = step(state, event);
    } catch (error) {
      throw new Error(`${where} threw: ${String(error)}`);
    }
    state = out.state;
    const sent = out.effects.flatMap((effect) => (effect.type === "service.send" ? [effect.event] : []));
    const asked = sent.filter((sentEvent) => sentEvent.type === "response.create");
    expect(asked.length, where).toBeLessThanOrEqual(1);
    // No reply is asked for while the user is talking.
    if (asked.length === 1) expect(state.talking, where).toBeNull();
    // A cancel goes only to a reply the service has not reported done.
    for (const cancel of sent.filter((sentEvent) => sentEvent.type === "response.cancel")) expect(done.has(cancel.response_id as string), where).toBe(false);
    for (const effect of out.effects) {
      told[effect.type] = (told[effect.type] ?? 0) + 1;
      if (effect.type === "sound.hold") {
        // One hold at a time, and never twice for the same reply.
        expect(heldInWindow.size, where).toBe(0);
        heldInWindow.add(effect.responseId);
      }
      // Only what was held is let go on or cut.
      if (effect.type === "sound.resume" || effect.type === "sound.cut") expect(heldInWindow.delete(effect.responseId), where).toBe(true);
    }
    expect(state.phase.kind, where).toBe("live");
    if (state.held !== null) {
      // What is held is the active reply, not cut, and the card does not say it is being spoken.
      expect(state.speech.activeKey, where).toBe(state.held.key);
      expect(state.speech.byKey[state.held.key].cut, where).toBe(false);
      expect(state.phase.kind === "live" && state.phase.activity, where).not.toBe("speaking");
    } else {
      expect(heldInWindow.size, where).toBe(0);
    }
  };

  /** The session's timer, as its runner keeps it: a tick at every deadline up to `until`, with a window that is there. */
  const tickTo = (until: number): void => {
    for (let wake = nextWake(state), guard = 0; wake !== null && wake <= until; wake = nextWake(state), guard += 1) {
      if (guard > 100) throw new Error(`seed ${seed}: the deadline at ${wake} does not move on`);
      apply({ type: "alive", at: wake });
      apply({ type: "tick", at: wake });
    }
  };

  let at = 1;
  for (let n = 0; n < length; n += 1) {
    at += GAPS[Math.floor(random() * GAPS.length)];
    tickTo(at);
    apply({ type: "alive", at });
    apply(anyEvent(state, at, random, fresh));
  }
  // Nothing more arrives: every deadline that runs is let pass.
  for (let wake = talkDeadline(state), guard = 0; wake !== null; wake = talkDeadline(state), guard += 1) {
    if (guard > 200) throw new Error(`seed ${seed}: the deadlines never run out`);
    tickTo(wake);
  }
  return state;
}

it("in any order of events one reply at most is active, none is asked for while the user talks, and every hold ends", () => {
  const told: Record<string, number> = {};
  for (let seed = 1; seed <= 300; seed += 1) {
    const end = playOrder(seed, 120, told);
    // Left alone, nothing stays held, heard or under way for good.
    expect([seed, end.held, end.talking, end.speech.activeKey, end.serviceBusySince]).toEqual([seed, null, null, null, null]);
  }
  // The orders did get there: replies were held, let go on and cut, many times over.
  expect(told["sound.hold"]).toBeGreaterThan(300);
  expect(told["sound.resume"]).toBeGreaterThan(100);
  expect(told["sound.cut"]).toBeGreaterThan(100);
});
