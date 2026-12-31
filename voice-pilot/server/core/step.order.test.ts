import { expect, it } from "vitest";

import { CUT_ANSWER_MS, talkDeadline } from "./deadlines";
import { initial, nextWake, step } from "./step";
import type { Effect, Event, State } from "./types";

// The safety net of this slice: whatever order the service's, the relay's and the window's events come in,
// one reply at most is active, none is asked for while the user talks or before a cut was answered, a hold
// always ends, and a goodbye ends the session only once the user was answered. The orders are generated from
// a seed, so they are the same on every run and a failure names the seed to play again.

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

/**
 * One event that could come next, plausible or not: about what the session holds, or about nothing it knows.
 * A `quiet` user seldom speaks, so that replies, a goodbye among them, are also heard to their end.
 */
function anyEvent(state: State, at: number, random: () => number, fresh: () => number, quiet: boolean): Event {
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
  const began = (): Event => (quiet && random() < 0.8 ? { type: "alive", at } : svc("input_audio_buffer.speech_started", { item_id: `i${fresh()}` }));
  const choices: Array<() => Event> = [
    began,
    began,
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
    () => svc("response.function_call_arguments.done", { response_id: id, call_id: `c${fresh()}`, name: "briefing", arguments: "{}" }),
    () => svc("error", { error: { code: pick(ERRORS), event_id: active?.key } }),
    () => ({ type: "sound", at, what: pick(["started", "started", "ended", "cut"] as const), responseId: id, playedMs: Math.floor(random() * 5_000), itemId: random() < 0.8 ? `item_${id}` : null }),
    () => ({ type: "sound", at, what: pick(["started", "started", "ended", "cut"] as const), responseId: id, playedMs: Math.floor(random() * 5_000), itemId: random() < 0.8 ? `item_${id}` : null }),
    // A tool answers; now and then it is end_session, which makes the reply that follows the goodbye.
    () => ({ type: "tool.done", at, callId: calls.length === 0 ? "c_none" : pick(calls), output: "{}", control: random() < 0.5 ? "end" : null }),
    () => ({ type: "tool.done", at, callId: calls.length === 0 ? "c_none" : pick(calls), output: "{}", control: random() < 0.5 ? "end" : null }),
    () => ({ type: "greeting.facts", at, facts: "FACTS" }),
    // Rarely, the user taps End.
    () => (random() < 0.03 ? { type: "intent", at, seq: fresh(), action: "end" } : { type: "alive", at }),
  ];
  return pick(choices)();
}

/**
 * One session played from a seed until its events run out or it ends, and how often it held, resumed, cut and
 * so on (`told`). It throws, naming the seed, the step and the event, where a rule breaks.
 */
function playOrder(seed: number, length: number, told: Record<string, number>): State {
  const random = seeded(seed);
  let count = 0;
  const fresh = (): number => (count += 1);
  let state = step(initial({ sessionId: "s1", holderId: "w1", client: "desktop", at: 0, style: "" }), { type: "sound.connected", at: 1 }).state;
  /** The replies the window was told to hold, and those the service reported done. */
  const heldInWindow = new Set<string>();
  const done = new Set<string>();
  /** The cut the relay has not answered yet, and when the window was told of it. */
  let cutTold: { responseId: string; at: number } | null = null;
  let stepNo = 0;

  const apply = (event: Event): void => {
    if (state.phase.kind === "ended") return;
    stepNo += 1;
    const where = `seed ${seed}, step ${stepNo}: ${JSON.stringify(event)}`;
    if (event.type === "service" && event.event.type === "response.done") done.add((event.event.response as { id: string }).id);
    // The relay answered the cut, or its second and a half is over.
    const answered = event.type === "sound" && event.what === "cut" && event.responseId === cutTold?.responseId;
    if (cutTold !== null && (answered || event.at >= cutTold.at + CUT_ANSWER_MS)) cutTold = null;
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
    // No reply is asked for while the user is talking, nor between a cut and the relay's answer to it; and what
    // the user did not hear of the reply before is told to the service first.
    if (asked.length === 1) {
      expect(state.talking, where).toBeNull();
      expect(cutTold, where).toBeNull();
      expect(sent.findIndex((sentEvent) => sentEvent.type === "conversation.item.truncate"), where).toBeLessThan(sent.indexOf(asked[0]));
    }
    // A cancel goes only to a reply the service has not reported done.
    for (const cancel of sent.filter((sentEvent) => sentEvent.type === "response.cancel")) expect(done.has(cancel.response_id as string), where).toBe(false);
    for (const effect of out.effects) {
      told[effect.type] = (told[effect.type] ?? 0) + 1;
      if (effect.type === "sound.hold") {
        // One hold at a time.
        expect(heldInWindow.size, where).toBe(0);
        heldInWindow.add(effect.responseId);
      }
      // Only what was held is let go on. A cut ends a hold too, and also silences a reply given up at its deadline.
      if (effect.type === "sound.resume") expect(heldInWindow.delete(effect.responseId), where).toBe(true);
      if (effect.type === "sound.cut") {
        heldInWindow.delete(effect.responseId);
        // A cut the relay reported unasked is its answer already: none is awaited for the order that follows it.
        const unasked = event.type === "sound" && event.what === "cut" && event.responseId === effect.responseId;
        if (!unasked) cutTold = { responseId: effect.responseId, at: event.at };
      }
    }
    if (state.phase.kind === "ended") {
      told[state.phase.reason] = (told[state.phase.reason] ?? 0) + 1;
      // SE-5: a goodbye ends the session only when the user is not talking, nothing of theirs awaits its answer
      // and nothing is being said or waits to be said.
      if (state.phase.reason === "ended by voice") {
        expect([state.talking, state.openRequest, state.speech.activeKey, state.waitingReplies], where).toEqual([null, null, null, []]);
      }
      return;
    }
    // A goodbye held back for the user: nothing is being said or waits, and still the session did not end.
    if (state.endingByVoice && state.speech.activeKey === null && state.waitingReplies.length === 0) told["goodbye held back"] = (told["goodbye held back"] ?? 0) + 1;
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
  for (let n = 0; n < length && state.phase.kind !== "ended"; n += 1) {
    at += GAPS[Math.floor(random() * GAPS.length)];
    tickTo(at);
    apply({ type: "alive", at });
    apply(anyEvent(state, at, random, fresh, seed % 3 === 0));
  }
  // Nothing more arrives but the answers of the tools still running, which their runner always gives: every
  // deadline that runs is let pass.
  for (const callId of Object.keys(state.toolCalls)) apply({ type: "tool.done", at, callId, output: "{}", control: null });
  for (let wake = talkDeadline(state), guard = 0; wake !== null && state.phase.kind !== "ended"; wake = talkDeadline(state), guard += 1) {
    if (guard > 200) throw new Error(`seed ${seed}: the deadlines never run out`);
    tickTo(wake);
  }
  return state;
}

it("in any order of events one reply at most is active, none is asked for while the user talks or before a cut was answered, every hold ends, and a goodbye waits for the user", () => {
  const told: Record<string, number> = {};
  for (let seed = 1; seed <= 500; seed += 1) {
    const end = playOrder(seed, 120, told);
    if (end.phase.kind === "ended") continue;
    // Left alone, nothing stays held, heard, under way or awaited for good, and nothing the user said stays unanswered.
    expect([seed, end.held, end.talking, end.speech.activeKey, end.serviceBusySince, end.cutAsked]).toEqual([seed, null, null, null, null, null]);
    expect([seed, end.openRequest, end.waitingReplies, end.toolCalls]).toEqual([seed, null, [], {}]);
  }
  // The orders did get there: replies were held, let go on and cut, many times over; sessions ended by voice and
  // by the user's End; and a goodbye was held back for a user still talking or still to be answered.
  expect(told["sound.hold"]).toBeGreaterThan(300);
  expect(told["sound.resume"]).toBeGreaterThan(100);
  expect(told["sound.cut"]).toBeGreaterThan(100);
  expect(told["ended by voice"]).toBeGreaterThan(10);
  expect(told["ended by you"]).toBeGreaterThan(20);
  expect(told["goodbye held back"]).toBeGreaterThan(20);
});
