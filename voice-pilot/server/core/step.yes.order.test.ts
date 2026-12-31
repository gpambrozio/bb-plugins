import { expect, it } from "vitest";

import type { Proposal } from "../catalog/types";
import { talkDeadline } from "./deadlines";
import { YES_WINDOW_MS } from "./proposal";
import { NOT_CAUGHT } from "./scripts";
import { initial, nextWake, step } from "./step";
import { ECHO_TAIL_MS } from "./talk";
import type { Effect, Event, State } from "./types";
import { isOwnWords, isPlainYes, plain } from "./words";

// The one rule that must never break (CF-8), in any order of events: nothing is carried out that was not
// stored, read back as written, heard to its end, and then confirmed by a complete plain yes that began after
// that end, within thirty seconds, as the first thing said, with nothing said by the voice in between; and
// nothing is carried out twice. The orders are generated from a seed: mostly what a session does, with what
// it never should mixed in. What is asserted is read from the events that went in and the effects that came
// out, never from what the core believes: its state only steers which event comes next.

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

const YES = ["Yes.", "yes", "Okay.", "Go ahead.", "Yes, stop it.", "yeah"];
const NOISE = ["Um.", "Hm."];
const NOT_YES = [...NOISE, "No.", "Yes, and tell it to add tests.", "Wait, which one is that?", "はい", "가", "Yes, send it.", "yes?", "maybe"];
const REQUESTS = ["Stop the login test thread.", "And the other one.", "What is going on?"];
const GAPS = [1, 1, 40, 40, 300, 300, 1_200, 1_200, 4_000];
/** Now and then a long silence: longer than the wait for a reply to start, or than the thirty seconds. */
const LONG_GAPS = [16_000, 31_000];

/** What the test knows of one stretch of speech, from the events it sent: times, and the step each thing came at. */
interface Stretch {
  began: number | null;
  firstStep: number;
  committedStep: number | null;
  /** The written words; null for words that could not be written down. */
  words: string | null;
  wordsStep: number | null;
}

/** What the test knows of one reply: what it was asked to say, and what the service and the relay then told of it. */
interface Told {
  script: string | null;
  askedAt: number;
  askedStep: number;
  said: string;
  status: string | null;
  soundAt: number | null;
  endedAt: number | null;
  endedStep: number | null;
  cut: boolean;
}

interface Tape {
  stretches: Map<string, Stretch>;
  /** By the reply's key, and the service's id for it. */
  replies: Map<string, Told>;
  ids: Map<string, string>;
  /** The reply that was asked for and that the service has not named yet. */
  unnamed: string | null;
  /** The tool calls that are running, and the proposals their tools answered with: each has a read-back of its own. */
  calls: Map<string, string>;
  offered: Map<string, Proposal>;
  ranIds: Set<number>;
  ran: Set<string>;
  usedYes: Set<string>;
  lastCreateStep: number;
  step: number;
  /** A yes that was acted on, for what is checked once everything that came later is known. */
  runs: Array<{ where: string; step: number; yes: string; askedStep: number }>;
}

/** Whether a stretch's words are a run of what the reply was saying while it sounded, or within a second of its end. */
function ownOf(stretch: Stretch, reply: Told): boolean {
  if (stretch.began === null || stretch.words === null || reply.soundAt === null || reply.script === null) return false;
  const until = reply.endedAt === null ? Number.POSITIVE_INFINITY : reply.endedAt + ECHO_TAIL_MS;
  return stretch.began >= reply.soundAt && stretch.began <= until && isOwnWords(stretch.words, reply.script);
}

/** The rule, for one action the core just asked to be carried out. It throws, saying where. */
function checkRun(tape: Tape, run: Extract<Effect, { type: "action.run" }>, where: string): void {
  // Once, and exactly what a tool proposed.
  expect(tape.ranIds.has(run.proposalId), where).toBe(false);
  expect(tape.ran.has(run.proposal.readBack), where).toBe(false);
  expect(run.proposal, where).toEqual(tape.offered.get(run.proposal.readBack));
  tape.ranIds.add(run.proposalId);
  tape.ran.add(run.proposal.readBack);
  // Read back as written and heard to its end: the last such read-back of this proposal.
  const { readBack } = run.proposal;
  const heard = [...tape.replies.values()]
    .filter((reply) => reply.script === readBack || reply.script === `${NOT_CAUGHT} ${readBack}`)
    .filter((reply) => reply.status === "completed" && reply.endedAt !== null && !reply.cut && plain(reply.said) === plain(reply.script ?? ""))
    .sort((a, b) => (b.endedStep ?? 0) - (a.endedStep ?? 0))[0];
  expect(heard, `${where}: no read-back heard to its end`).toBeDefined();
  const endedAt = heard.endedAt ?? 0;
  // Nothing was said by the voice in between: no reply was asked for since that end.
  expect(tape.lastCreateStep, `${where}: a reply was asked for after the read-back`).toBeLessThan(heard.endedStep ?? 0);
  // A complete plain yes that began after the end, within thirty seconds, and was used for nothing before.
  const yes = [...tape.stretches.entries()].filter(([itemId, stretch]) => {
    if (tape.usedYes.has(itemId) || stretch.began === null || stretch.words === null) return false;
    return stretch.began >= endedAt && stretch.began <= endedAt + YES_WINDOW_MS && YES.includes(stretch.words) && !ownOf(stretch, heard);
  });
  expect(yes.length, `${where}: no plain yes after the read-back's end`).toBeGreaterThan(0);
  const [yesId, said] = yes[0];
  tape.usedYes.add(yesId);
  /** What followed the yes and was known when it was acted on: it is part of the answer. */
  const more: Array<[number, string]> = [];
  for (const [itemId, stretch] of tape.stretches) {
    // What the test has of any other stretch since the read-back was asked for, written down or failed by now.
    if (itemId === yesId || stretch.firstStep < heard.askedStep || stretch.wordsStep === null || ownOf(stretch, heard)) continue;
    const noise = stretch.words !== null && NOISE.includes(stretch.words);
    const over = stretch.began === null || stretch.began < endedAt;
    // A sound, or words in other letters, in the first second after the end is no answer: it may be the voice's own.
    const sound = noise || (stretch.words !== null && !/[a-z]/i.test(stretch.words));
    if (!over && sound && (stretch.began ?? 0) <= endedAt + ECHO_TAIL_MS) continue;
    // Over the read-back only a sound may have been: words, a yes among them, talk over it.
    if (over) expect(noise, `${where}: ${itemId} talked over the read-back`).toBe(true);
    // In the window the yes is the first thing said: a sound before it is an unclear answer, and is asked about.
    else if (stretch.began !== null && stretch.began < (said.began ?? 0)) expect(itemId, `${where}: ${itemId} was said before the yes`).toBe("nothing");
    // What was known to follow it, sounds aside, is part of the answer, and is used with it.
    else if (!noise) {
      more.push([stretch.began ?? 0, stretch.words ?? "?"]);
      tape.usedYes.add(itemId);
    }
  }
  const whole = [said.words ?? "", ...more.sort((a, b) => a[0] - b[0]).map(([, words]) => words)].join(" ");
  expect(isPlainYes(whole, run.proposal.verb), `${where}: "${whole}" is no plain yes`).toBe(true);
  tape.runs.push({ where, step: tape.step, yes: yesId, askedStep: heard.askedStep });
}

/**
 * What only shows later: when a yes was acted on, nothing committed since its read-back was asked for was still
 * waiting for its words. Such words could be the user's, said before the yes or with it.
 */
function checkLater(tape: Tape): void {
  for (const run of tape.runs) {
    for (const [itemId, stretch] of tape.stretches) {
      if (itemId === run.yes || stretch.firstStep < run.askedStep || stretch.committedStep === null || stretch.committedStep >= run.step) continue;
      const known = stretch.wordsStep !== null && stretch.wordsStep <= run.step;
      expect(known, `${run.where}: ${itemId} awaited its words when the yes was acted on`).toBe(true);
    }
  }
}

/** One event that could come next: mostly what a session does at this point, sometimes what it never should. */
function anyEvent(state: State, at: number, random: () => number, fresh: () => number, tape: Tape): Event {
  const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)];
  const svc = (type: string, fields: Record<string, unknown>): Event => ({ type: "service", at, event: { type, ...fields } });
  const choices: Array<[number, () => Event]> = [];
  const add = (weight: number, make: () => Event): void => void choices.push([weight, make]);
  const active = state.speech.activeKey === null ? null : state.speech.byKey[state.speech.activeKey];
  const waiting = state.proposal;
  const lastScript = [...tape.replies.values()].reverse().find((reply) => reply.script !== null)?.script ?? "Hello.";

  // The service and the relay, about the reply that is active.
  if (active !== null && active.responseId === null) add(8, () => svc("response.created", { response: { id: `r${fresh()}`, metadata: { vp: active.key } } }));
  if (active !== null && active.responseId !== null) {
    const id = active.responseId;
    if (!active.done) {
      if (active.script !== undefined && active.said === "") {
        add(6, () => svc("response.output_audio_transcript.done", { response_id: id, transcript: active.script }));
        add(1, () => svc("response.output_audio_transcript.done", { response_id: id, transcript: `${active.script} I will do that now.` }));
      }
      if (active.purpose === "request" || active.purpose === "after-tool") {
        // Mostly one proposal for a request; now and then a second, or a tool that reads or ends first.
        add(tape.calls.size === 0 && state.proposed !== active.requestId ? 5 : 0.4, () => svc("response.function_call_arguments.done", { response_id: id, call_id: `c${fresh()}`, name: "propose", arguments: "{}" }));
        add(0.6, () => svc("response.function_call_arguments.done", { response_id: id, call_id: `c${fresh()}`, name: pick(["read_reply", "find_threads", "end_session"]), arguments: "{}" }));
        add(1, () => svc("response.output_audio_transcript.done", { response_id: id, transcript: "Three threads are working." }));
      }
      // The service writes a reply's words down before it reports it done; seldom the other way round.
      add(active.script === undefined || active.said !== "" ? 5 : 0.3, () => svc("response.done", { response: { id, status: "completed" } }));
      add(1, () => svc("response.done", { response: { id, status: pick(["cancelled", "failed", "incomplete"]) } }));
    }
    if (active.audioStartedAt === null) add(4, () => ({ type: "sound", at, what: "started", responseId: id, playedMs: 0, itemId: `item_${id}` }));
    if (active.done) add(6, () => ({ type: "sound", at, what: "ended", responseId: id, playedMs: 900, itemId: `item_${id}` }));
    add(1, () => ({ type: "sound", at, what: pick(["ended", "cut"] as const), responseId: id, playedMs: 300, itemId: `item_${id}` }));
  }
  // The tools and bb.
  for (const [callId, name] of tape.calls) {
    if (name !== "propose") add(3, () => ({ type: "tool.done", at, callId, output: "{}", control: name === "end_session" ? "end" : null }));
    else {
      const n = fresh();
      // Now and then a title that is itself a yes: its read-back must be refused.
      const readBack = random() < 0.06 ? `Rename Thread ${n} in web to Okay?` : `Stop Thread ${n} in web?`;
      const proposal: Proposal = { action: "stop", threadId: `thr_${n}`, threadTitle: `Thread ${n}`, projectId: "proj_1", projectName: "web", text: null, words: "Stop it.", readBack, verb: "stop" };
      add(6, () => ({ type: "tool.done", at, callId, output: '{"proposed":true}', control: { propose: proposal } }));
    }
  }
  for (const proposalId of state.running) add(4, () => ({ type: "action.done", at, proposalId, ok: random() < 0.8, sentence: `Stopped Thread ${proposalId} in web.` }));
  add(0.3, () => ({ type: "action.done", at, proposalId: Math.floor(random() * 6), ok: true, sentence: "Archived everything." }));
  add(0.3, () => ({ type: "tool.done", at, callId: "c_none", output: "{}", control: { propose: { action: "stop", threadId: "thr_x", threadTitle: "X", projectId: null, projectName: "web", text: null, words: "", readBack: "Stop X in web?", verb: "stop" } } }));

  // The user. Only the newest stretch is committed, and each is written down once, as the service does.
  const newest = state.utterances.order[state.utterances.order.length - 1];
  const known = newest === undefined ? undefined : tape.stretches.get(newest);
  // The user speaks seldom over a read-back, and mostly answers one that was heard.
  const proposing = tape.calls.size > 0 || (active !== null && active.purpose !== "script" && active.requestId !== null);
  const speaks = waiting !== null ? (waiting.heardAt === null ? 0.4 : 6) : proposing ? 0.3 : 1.2;
  add(speaks, () => svc("input_audio_buffer.speech_started", { item_id: `i${fresh()}` }));
  add(0.1, () => svc("input_audio_buffer.committed", { item_id: `i${fresh()}` }));
  if (newest !== undefined && known !== undefined && known.wordsStep === null) {
    const words = (): string => {
      const roll = random();
      if (waiting === null) return roll < 0.75 ? pick(REQUESTS) : roll < 0.85 ? pick(YES) : pick(NOT_YES);
      // The voice's own sound come back: the read-back's end, or all of it.
      if (roll < 0.14) return lastScript.split(" ").slice(-2).join(" ");
      if (roll < 0.18) return lastScript;
      if (waiting.heardAt === null) return roll < 0.6 ? pick(NOISE) : roll < 0.8 ? pick(YES) : pick(NOT_YES);
      return roll < 0.68 ? pick(YES) : pick(NOT_YES);
    };
    add(2, () => svc("input_audio_buffer.speech_stopped", { item_id: newest }));
    if (known.committedStep === null) add(6, () => svc("input_audio_buffer.committed", { item_id: newest }));
    add(known.committedStep === null ? 1 : 8, () => svc("conversation.item.input_audio_transcription.completed", { item_id: newest, transcript: words() }));
    add(0.5, () => svc("conversation.item.input_audio_transcription.failed", { item_id: newest }));
  }
  // Words can come late: those of a stretch committed before the newest one began.
  const late = [...tape.stretches.entries()].find(([itemId, stretch]) => itemId !== newest && stretch.committedStep !== null && stretch.wordsStep === null && stretch.firstStep > tape.step - 30);
  if (late !== undefined) add(5, () => svc("conversation.item.input_audio_transcription.completed", { item_id: late[0], transcript: random() < 0.6 ? pick(YES) : pick(NOT_YES) }));
  // What a session seldom sees, or never should.
  add(0.3, () => svc("error", { error: { code: pick(["conversation_already_has_active_response", "response_cancel_not_active", "invalid_value"]), event_id: active?.key } }));
  // A reply nobody asked for, and a report of some reply's sound: either drops an action that waits, so they are rare.
  add(0.1, () => svc("response.created", { response: { id: `r${fresh()}`, metadata: {} } }));
  add(0.15, () => ({ type: "sound", at, what: pick(["started", "ended", "cut"] as const), responseId: pick([...tape.ids.keys(), "r_none"]), playedMs: 100, itemId: null }));
  add(0.2, () => ({ type: "greeting.facts", at, facts: "FACTS" }));
  add(0.03, () => pick<Event>([{ type: "intent", at, seq: fresh(), action: "end" }, { type: "sound.lost", at }, { type: "takeover", at }]));
  add(0.2, () => ({ type: "intent", at, seq: fresh(), action: pick(["mute", "unmute"] as const) }));

  const total = choices.reduce((sum, [weight]) => sum + weight, 0);
  let roll = random() * total;
  for (const [weight, make] of choices) {
    roll -= weight;
    if (roll < 0) return make();
  }
  return choices[choices.length - 1][1]();
}

/** Writes down what an event tells, before the core sees it. */
function record(tape: Tape, event: Event): void {
  if (event.type === "tool.done") {
    if (tape.calls.delete(event.callId) && typeof event.control === "object" && event.control !== null && "propose" in event.control) tape.offered.set(event.control.propose.readBack, { ...event.control.propose });
    return;
  }
  if (event.type === "sound") {
    const reply = tape.replies.get(tape.ids.get(event.responseId) ?? "");
    if (reply === undefined) return;
    if (event.what === "started" && reply.soundAt === null) reply.soundAt = event.at;
    if (event.what === "ended" && reply.endedAt === null) [reply.endedAt, reply.endedStep] = [event.at, tape.step];
    if (event.what === "cut") reply.cut = true;
    return;
  }
  if (event.type !== "service") return;
  const told = event.event;
  const itemId = typeof told.item_id === "string" ? told.item_id : null;
  if (itemId !== null) {
    const stretch = tape.stretches.get(itemId) ?? { began: null, firstStep: tape.step, committedStep: null, words: null, wordsStep: null };
    tape.stretches.set(itemId, stretch);
    if (told.type === "input_audio_buffer.speech_started") stretch.began = event.at;
    if (told.type === "input_audio_buffer.committed" && stretch.committedStep === null) stretch.committedStep = tape.step;
    if (told.type === "conversation.item.input_audio_transcription.completed") [stretch.words, stretch.wordsStep] = [told.transcript as string, tape.step];
    if (told.type === "conversation.item.input_audio_transcription.failed") stretch.wordsStep = tape.step;
    return;
  }
  const response = (told.response ?? {}) as { id?: string; status?: string; metadata?: { vp?: string } };
  if (told.type === "response.created" && response.id !== undefined) {
    // A reply created without its key, while one awaits its creation, can only be that one (talk.ts).
    const key = response.metadata?.vp ?? tape.unnamed;
    if (key !== null && ![...tape.ids.values()].includes(key)) tape.ids.set(response.id, key);
    if (key === tape.unnamed) tape.unnamed = null;
  }
  const reply = tape.replies.get(tape.ids.get((told.response_id as string | undefined) ?? response.id ?? "") ?? "");
  if (reply === undefined) return;
  if (told.type === "response.output_audio_transcript.done") reply.said = reply.said === "" ? (told.transcript as string) : `${reply.said} ${told.transcript as string}`;
  if (told.type === "response.done" && reply.status === null) reply.status = response.status ?? "";
}

/** One session played from a seed until its events run out or it ends; `seen` counts what happened in it. */
function playOrder(seed: number, length: number, seen: Record<string, number>): State {
  const random = seeded(seed);
  let count = 0;
  const fresh = (): number => (count += 1);
  const tape: Tape = { stretches: new Map(), replies: new Map(), ids: new Map(), unnamed: null, calls: new Map(), offered: new Map(), ranIds: new Set(), ran: new Set(), usedYes: new Set(), lastCreateStep: 0, step: 0, runs: [] };
  let state = step(initial({ sessionId: "s1", holderId: "w1", at: 0, style: "" }), { type: "sound.connected", at: 1 }).state;
  const note = (what: string): void => void (seen[what] = (seen[what] ?? 0) + 1);

  const apply = (event: Event): void => {
    if (state.phase.kind === "ended") return;
    tape.step += 1;
    const where = `seed ${seed}, step ${tape.step}: ${JSON.stringify(event)}`;
    record(tape, event);
    let out: { state: State; effects: Effect[] };
    try {
      out = step(state, event);
    } catch (error) {
      throw new Error(`${where} threw: ${String(error)}`);
    }
    state = out.state;
    if (state.paceUntil !== null) note("waited for the pace");
    const runs = out.effects.filter((effect): effect is Extract<Effect, { type: "action.run" }> => effect.type === "action.run");
    expect(runs.length, where).toBeLessThanOrEqual(1);
    for (const run of runs) checkRun(tape, run, where);
    for (const effect of out.effects) {
      if (effect.type === "action.run") note("action.run");
      if (effect.type === "tool.run") tape.calls.set(effect.callId, effect.name);
      if (effect.type === "sound.cut") {
        const reply = tape.replies.get(tape.ids.get(effect.responseId) ?? "");
        if (reply !== undefined) reply.cut = true;
      }
      if (effect.type === "log" && effect.title === "Not proposed") note(`refused: ${(effect.text ?? "").slice(0, 28)}`);
      else if (effect.type === "log" && (effect.kind === "session" || effect.title.startsWith("Paused for the voice") || effect.title.startsWith("Not looked up, after"))) note(effect.title === "Not confirmed" ? (effect.text ?? "") : effect.title);
      if (effect.type !== "service.send" || effect.event.type !== "response.create") continue;
      const asked = effect.event.response as { metadata: { vp: string }; conversation?: string; input?: Array<{ content: Array<{ text: string }> }> };
      const script = asked.conversation === "none" ? (asked.input?.[0].content[0].text.split("\n\n")[1] ?? "") : null;
      if (script?.startsWith(NOT_CAUGHT)) note("asked again");
      tape.replies.set(asked.metadata.vp, { script, askedAt: event.at, askedStep: tape.step, said: "", status: null, soundAt: null, endedAt: null, endedStep: null, cut: false });
      tape.lastCreateStep = tape.step;
      tape.unnamed = asked.metadata.vp;
    }
    // CF-6: while an action waits, no reply is asked for but its own read-back.
    if (state.proposal !== null && tape.lastCreateStep === tape.step) expect(tape.unnamed, where).toBe(state.proposal.key);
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
  apply({ type: "greeting.facts", at: 2, facts: "FACTS" });
  for (let n = 0; n < length && state.phase.kind !== "ended"; n += 1) {
    const gaps = random() < 0.03 ? LONG_GAPS : GAPS;
    at += gaps[Math.floor(random() * gaps.length)];
    tickTo(at);
    apply({ type: "alive", at });
    apply(anyEvent(state, at, random, fresh, tape));
  }
  // Nothing more arrives but the answers of the tools and of bb, which their runner always gives: every deadline
  // that runs is let pass.
  for (const callId of Object.keys(state.toolCalls)) apply({ type: "tool.done", at, callId, output: "{}", control: null });
  for (let guard = 0; state.phase.kind !== "ended"; guard += 1) {
    if (guard > 300) throw new Error(`seed ${seed}: the deadlines never run out`);
    for (const proposalId of state.running) apply({ type: "action.done", at, proposalId, ok: true, sentence: "Stopped." });
    const wake = talkDeadline(state);
    if (wake === null) break;
    tickTo(wake);
    at = Math.max(at, wake);
  }
  checkLater(tape);
  if (state.phase.kind === "ended") note(state.phase.reason);
  return state;
}

it("CF-8: in 2,000 orders of events nothing is carried out without a stored proposal, its read-back heard to its end, and then a complete plain yes; and nothing twice", () => {
  const seen: Record<string, number> = {};
  for (let seed = 1; seed <= 2_000; seed += 1) {
    const end = playOrder(seed, 140, seen);
    if (end.phase.kind === "ended") continue;
    // Left alone, no action waits for good, nothing is held or under way, and nothing the user said stays unanswered.
    expect([seed, end.proposal, end.running, end.paceUntil, end.held, end.talking, end.speech.activeKey]).toEqual([seed, null, [], null, null, null, null]);
    expect([seed, end.openRequest, end.waitingReplies, end.toolCalls]).toEqual([seed, null, [], {}]);
  }
  // The orders did get there: hundreds of actions were carried out, and proposals were refused and dropped in
  // every way there is, the voice's own sound and the second asking among them.
  const least: Record<string, number> = {
    "action.run": 250,
    Done: 200,
    "Not done": 40,
    "asked again": 150,
    "The answer could not be understood, twice.": 15,
    "The answer was not a plain yes.": 120,
    "No answer came within thirty seconds.": 60,
    "The user spoke before it was read back to its end.": 500,
    "The voice did not read it back word for word.": 200,
    "The read-back was not heard to its end.": 500,
    "The session ended.": 50,
    "The voice said something else.": 150,
    "Paused for the voice's own sound": 30,
    "Not looked up, after reading what a thread said": 150,
    "refused: That cannot be done after re": 30,
    "refused: That cannot be read back, be": 100,
    "refused: The user said more before th": 100,
    "refused: This request has proposed an": 80,
    "refused: What the user said could not": 150,
  };
  for (const [what, count] of Object.entries(least)) expect(seen[what] ?? 0, what).toBeGreaterThanOrEqual(count);
});
