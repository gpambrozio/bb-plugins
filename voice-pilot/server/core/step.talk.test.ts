import { describe, expect, it } from "vitest";

import { cardTitle, type Phase } from "../../shared/protocol";
import { play } from "../testing/play";
import { heardToItsEnd } from "./speech";
import {
  AUDIO_END_TIMEOUT_MS,
  COMMIT_GRACE_MS,
  CUT_ANSWER_MS,
  REPLY_DONE_TIMEOUT_MS,
  REPLY_START_TIMEOUT_MS,
  SPEECH_END_TIMEOUT_MS,
  WORDS_TIMEOUT_MS,
} from "./deadlines";
import { ALIVE_TIMEOUT_MS, initial, nextWake, step } from "./step";
import { UNHEARD_RETRIES } from "./talk";
import type { Effect, Event, State } from "./types";

type Played = { state: State; effects: Effect[] };

/** A response.create as the core sends it. */
interface Create {
  type: "response.create";
  event_id: string;
  response: { metadata: { vp: string }; tool_choice?: string; instructions?: string };
}

/** An event from the session's connection to the voice service. */
function svc(type: string, fields: Record<string, unknown> = {}, at = 10): Event {
  return { type: "service", at, event: { type, ...fields } };
}

/** What the relay tells of a reply's sound in the window. */
function sound(what: "started" | "ended" | "cut", id: string, at = 10, playedMs = 0, itemId: string | null = null): Event {
  return { type: "sound", at, what, responseId: id, playedMs, itemId };
}

/** What was sent to the service of one type, oldest first. */
function sent(out: Played, type: string): Array<Record<string, unknown>> {
  const events: Array<Record<string, unknown>> = [];
  for (const effect of out.effects) if (effect.type === "service.send" && effect.event.type === type) events.push(effect.event);
  return events;
}

/** The replies asked of the service, oldest first. */
function creates(out: Played): Create[] {
  return sent(out, "response.create") as unknown as Create[];
}

/** The key of the one reply that was asked for. */
function keyOf(out: Played): string {
  const asked = creates(out);
  if (asked.length !== 1) throw new Error(`Expected one reply to be asked for, and there were ${asked.length}.`);
  return asked[0].response.metadata.vp;
}

function logged(out: Played, kind: string): Array<Extract<Effect, { type: "log" }>> {
  return out.effects.filter((effect): effect is Extract<Effect, { type: "log" }> => effect.type === "log" && effect.kind === kind);
}

/** The phases the published views show, oldest first. */
function phases(out: Played): Phase[] {
  const shown: Phase[] = [];
  for (const effect of out.effects) if (effect.type === "window.signal" && effect.signal.kind === "view") shown.push(effect.signal.view.phase);
  return shown;
}

function ran(out: Played): Array<Extract<Effect, { type: "tool.run" }>> {
  return out.effects.filter((effect): effect is Extract<Effect, { type: "tool.run" }> => effect.type === "tool.run");
}

/** The user says one stretch of speech and the service writes it down. */
function said(itemId: string, words: string, at = 10): Event[] {
  return [
    svc("input_audio_buffer.speech_started", { item_id: itemId }, at),
    svc("input_audio_buffer.committed", { item_id: itemId }, at),
    svc("conversation.item.input_audio_transcription.completed", { item_id: itemId, transcript: words }, at),
  ];
}

/** A stretch of speech the service committed and wrote down without ever telling its start: nothing is held for it. */
function heard(itemId: string, words: string, at = 10): Event[] {
  return [svc("input_audio_buffer.committed", { item_id: itemId }, at), wrote(itemId, words, at)];
}

/** The service wrote down one stretch of speech. */
function wrote(itemId: string, words: string, at = 10): Event {
  return svc("conversation.item.input_audio_transcription.completed", { item_id: itemId, transcript: words }, at);
}

/** A reply called a tool. */
function toolCall(id: string, callId: string, name: string): Event {
  return svc("response.function_call_arguments.done", { response_id: id, call_id: callId, name, arguments: "{}" });
}

type Output = { item: { type: string; call_id: string; output: string } };

function created(key: string, id: string, at = 10): Event {
  return svc("response.created", { response: { id, metadata: { vp: key } } }, at);
}

function done(id: string, status = "completed", at = 10): Event {
  return svc("response.done", { response: { id, status } }, at);
}

/** A reply that speaks and is heard to its end: the service's events, and the relay's of its sound in the window. */
function spoken(key: string, id: string, words = "Words."): Event[] {
  return [
    created(key, id),
    sound("started", id),
    svc("response.output_audio_transcript.done", { response_id: id, transcript: words }),
    done(id),
    sound("ended", id),
  ];
}

/** A session whose Talk was just tapped. */
const STYLE = "Greet me like a ship's bosun would.";
const connecting = initial({ sessionId: "s1", holderId: "w1", client: "desktop", at: 0, style: STYLE });
/** Its call connected: live, the greeting's facts asked for. */
const live = play(connecting, [{ type: "sound.connected", at: 1 }]).state;
/** The greeting asked of the service. */
const greeting = play(live, [{ type: "greeting.facts", at: 2, facts: "FACTS" }]);
/** The greeting said and heard to its end: nothing is active and nothing waits. */
const greeted = play(greeting.state, spoken(keyOf(greeting), "resp_greeting", "Hello.")).state;
/** The user asked something and its reply was asked of the service. */
const asked = play(greeted, said("i1", "What is going on?"));
const askedKey = keyOf(asked);

describe("the greeting", () => {
  it("G-2: the greeting is asked for once, with tools off, and never again in the session", () => {
    const out = play(connecting, [{ type: "sound.connected", at: 1 }, { type: "greeting.facts", at: 2, facts: "FACTS" }]);
    const asked = creates(out);
    expect(asked).toHaveLength(1);
    expect(asked[0].response.tool_choice).toBe("none");
    expect(asked[0].response.instructions).toContain("FACTS");
    // The key goes out twice: the service gives the metadata back with the reply, and the event id with a refusal.
    expect(asked[0].event_id).toBe(asked[0].response.metadata.vp);

    const again = play(out.state, [{ type: "greeting.facts", at: 3, facts: "OTHER FACTS" }]);
    expect(again.state).toBe(out.state);
    expect(again.effects).toEqual([]);
    const later = play(greeted, [{ type: "greeting.facts", at: 30, facts: "FACTS" }]);
    expect(later.state).toBe(greeted);
    expect(later.effects).toEqual([]);
  });

  it("G-3: unreadable threads still greet, and the instructions say so", () => {
    const out = play(live, [{ type: "greeting.facts", at: 2, facts: null }]);
    const asked = creates(out);
    expect(asked).toHaveLength(1);
    expect(asked[0].response.tool_choice).toBe("none");
    expect(asked[0].response.instructions).toContain("The threads could not be read just now.");
  });

  it.each<[string, string | null]>([
    ["with facts", "FACTS"],
    ["with none", null],
  ])("P-10: the greeting is told how the user wants to be spoken to, %s, in the marked part", (_, facts) => {
    const text = creates(play(live, [{ type: "greeting.facts", at: 2, facts }]))[0].response.instructions ?? "";
    // A reply's own instructions replace the session's, so the text has to be in them.
    expect(text.indexOf(STYLE)).toBeGreaterThan(text.indexOf("How to speak:"));
    expect(text.indexOf(STYLE)).toBeLessThan(text.lastIndexOf("End of how to speak."));
    expect(text.indexOf("How to speak:")).toBeGreaterThan(text.indexOf("no question at the end"));
    expect(text.indexOf("no question at the end")).toBeGreaterThanOrEqual(0);
  });

  it("G-2: the greeting counts as said once its sound started, not before", () => {
    const key = keyOf(greeting);
    expect(greeting.state.greeting).toBe("asked");
    const made = play(greeting.state, [created(key, "r0")]);
    expect(made.state.greeting).toBe("asked");
    const sounding = play(made.state, [sound("started", "r0")]);
    expect(sounding.state.greeting).toBe("said");
    expect(greeted.greeting).toBe("said");
  });

  it("the greeting waits while the user is talking, until what they said was committed, or was not in time", () => {
    const talking = play(live, [
      svc("input_audio_buffer.speech_started", { item_id: "i1" }),
      { type: "greeting.facts", at: 2, facts: "FACTS" },
    ]);
    expect(creates(talking)).toHaveLength(0);
    expect(talking.state.waitingReplies.map((reply) => reply.purpose)).toEqual(["greeting"]);

    // Heard to stop is not committed yet: the commit follows the stop.
    const stopped = play(talking.state, [svc("input_audio_buffer.speech_stopped", { item_id: "i1" }, 20)]);
    expect(creates(stopped)).toHaveLength(0);
    const committed = play(stopped.state, [svc("input_audio_buffer.committed", { item_id: "i1" }, 30)]);
    expect(committed.state.speech.byKey[keyOf(committed)].purpose).toBe("greeting");
    const never = play(stopped.state, [{ type: "tick", at: 20 + COMMIT_GRACE_MS }]);
    expect(never.state.speech.byKey[keyOf(never)].purpose).toBe("greeting");
  });

  it("G-1: a user who speaks first cancels nothing: the greeting waits its turn and is then said", () => {
    const first = play(live, said("i1", "What is waiting on me?"));
    const key = keyOf(first);
    const facts = play(first.state, [{ type: "greeting.facts", at: 12, facts: "FACTS" }]);
    expect(creates(facts)).toHaveLength(0);
    expect(facts.state.waitingReplies.map((reply) => reply.purpose)).toEqual(["greeting"]);

    const after = play(facts.state, spoken(key, "r1"));
    const asked = creates(after);
    expect(asked).toHaveLength(1);
    expect(asked[0].response.tool_choice).toBe("none");
    expect(asked[0].response.instructions).toContain("FACTS");
    expect(after.state.waitingReplies).toEqual([]);
  });

  it("facts that arrive before the call connected, or for a greeting not owed, start nothing", () => {
    expect(step(connecting, { type: "greeting.facts", at: 1, facts: "FACTS" })).toEqual({ state: connecting, effects: [] });
    const notOwed = play({ ...connecting, greeting: "said" }, [{ type: "sound.connected", at: 1 }]).state;
    expect(step(notOwed, { type: "greeting.facts", at: 2, facts: "FACTS" })).toEqual({ state: notOwed, effects: [] });
  });
});

describe("hearing the user", () => {
  it("N-1: a cough is deleted from the conversation, logged as Ignored and answered with nothing", () => {
    const out = play(greeted, [svc("input_audio_buffer.committed", { item_id: "i1" }),
      svc("conversation.item.input_audio_transcription.completed", { item_id: "i1", transcript: "Hm." })]);
    expect(sent(out, "conversation.item.delete")).toEqual([expect.objectContaining({ item_id: "i1" })]);
    expect(sent(out, "response.create")).toHaveLength(0);
    expect(logged(out, "ignored")).toHaveLength(1);
    expect(logged(out, "heard")).toHaveLength(0);
    expect(out.state.openRequest).toBeNull();
  });

  it("N-1: a sentence spoken in two pieces is one request and gets one reply", () => {
    const out = play(greeted, [
      svc("input_audio_buffer.speech_started", { item_id: "i1" }),
      svc("input_audio_buffer.committed", { item_id: "i1" }),
      // The user goes on before the first piece is written down.
      svc("input_audio_buffer.speech_started", { item_id: "i2" }),
      svc("conversation.item.input_audio_transcription.completed", { item_id: "i1", transcript: "Tell me about" }),
      svc("input_audio_buffer.committed", { item_id: "i2" }),
      svc("conversation.item.input_audio_transcription.completed", { item_id: "i2", transcript: "the payments thread." }),
    ]);
    expect(creates(out)).toHaveLength(1);
    expect(out.state.requestSeq).toBe(1);
    expect(out.state.openRequest).toBeNull();
    expect(out.state.speech.byKey[keyOf(out)]).toMatchObject({ purpose: "request", requestId: 1 });
    expect(logged(out, "heard").map((entry) => entry.text)).toEqual(["Tell me about", "the payments thread."]);
  });

  it("N-1: a sentence in two pieces gets one reply when each piece is heard to stop before it is committed", () => {
    // The service's own order for a stretch of speech: it began, it stopped, it is committed.
    const first = play(greeted, [
      svc("input_audio_buffer.speech_started", { item_id: "i1" }, 100),
      svc("input_audio_buffer.speech_stopped", { item_id: "i1" }, 200),
      svc("input_audio_buffer.committed", { item_id: "i1" }, 210),
      // The user goes on before the first piece is written down.
      svc("input_audio_buffer.speech_started", { item_id: "i2" }, 300),
      wrote("i1", "Tell me about", 400),
      svc("input_audio_buffer.speech_stopped", { item_id: "i2" }, 500),
    ]);
    // Heard to stop, the second piece is not committed yet: a reply asked for now would answer half a sentence.
    expect(creates(first)).toHaveLength(0);
    expect(first.state.openRequest).toEqual({ id: 1, itemIds: ["i1"] });
    expect(nextWake(first.state)).toBe(500 + COMMIT_GRACE_MS);

    const second = play(first.state, [svc("input_audio_buffer.committed", { item_id: "i2" }, 510)]);
    expect(creates(second)).toHaveLength(0);
    expect(second.state.openRequest).toEqual({ id: 1, itemIds: ["i1", "i2"] });
    // The commit ended the wait for it: what runs now is the wait for the piece's words.
    expect(nextWake(second.state)).toBe(510 + WORDS_TIMEOUT_MS);

    const whole = play(second.state, [wrote("i2", "the payments thread.", 600)]);
    expect(whole.state.speech.byKey[keyOf(whole)]).toMatchObject({ purpose: "request", requestId: 1 });
    expect(whole.state.requestSeq).toBe(1);
    expect(whole.state.openRequest).toBeNull();
    expect(whole.state.waitingReplies).toEqual([]);
  });

  it("N-1: two pieces committed before either is written down are one request and get one reply", () => {
    const half = play(greeted, [
      svc("input_audio_buffer.committed", { item_id: "i1" }),
      svc("input_audio_buffer.committed", { item_id: "i2" }),
      svc("conversation.item.input_audio_transcription.completed", { item_id: "i2", transcript: "the payments thread." }),
    ]);
    // The first piece still awaits its words.
    expect(creates(half)).toHaveLength(0);
    const out = play(half.state, [svc("conversation.item.input_audio_transcription.completed", { item_id: "i1", transcript: "Tell me about" })]);
    expect(creates(out)).toHaveLength(1);
    expect(out.state.requestSeq).toBe(1);
  });

  it("the reply waits for the words: nothing is started between commit and transcript", () => {
    const committed = play(greeted, [svc("input_audio_buffer.speech_started", { item_id: "i1" }), svc("input_audio_buffer.committed", { item_id: "i1" })]);
    expect(creates(committed)).toHaveLength(0);
    expect(committed.state.openRequest).toEqual({ id: 1, itemIds: ["i1"] });

    const written = play(committed.state, [svc("conversation.item.input_audio_transcription.completed", { item_id: "i1", transcript: "What is going on?" })]);
    const asked = creates(written);
    expect(asked).toHaveLength(1);
    // A reply to the user keeps the session's own instructions and its tools.
    expect(asked[0].response).toEqual({ metadata: { vp: asked[0].event_id } });
  });

  it("the reply waits while the user is talking: it starts when what they said is committed and their words are in", () => {
    const talking = play(greeted, [
      svc("input_audio_buffer.committed", { item_id: "i1" }),
      svc("input_audio_buffer.speech_started", { item_id: "i2" }),
      svc("conversation.item.input_audio_transcription.completed", { item_id: "i1", transcript: "Tell me about the payments thread." }),
    ]);
    expect(creates(talking)).toHaveLength(0);
    // What they added was only a sound: the request is the first piece, and it is answered now.
    const stopped = play(talking.state, [
      svc("input_audio_buffer.committed", { item_id: "i2" }),
      svc("conversation.item.input_audio_transcription.completed", { item_id: "i2", transcript: "Um." }),
    ]);
    expect(sent(stopped, "conversation.item.delete")).toEqual([{ type: "conversation.item.delete", item_id: "i2" }]);
    expect(creates(stopped)).toHaveLength(1);
  });

  it("a stretch of speech that stopped and is never committed holds replies back for three seconds, and no longer", () => {
    const talking = play(greeted, [
      svc("input_audio_buffer.committed", { item_id: "i1" }),
      svc("input_audio_buffer.speech_started", { item_id: "i2" }),
      svc("conversation.item.input_audio_transcription.completed", { item_id: "i1", transcript: "What is going on?" }),
    ]);
    expect(creates(talking)).toHaveLength(0);
    expect(talking.state.phase).toEqual({ kind: "live", muted: false, activity: "hearing-you" });
    // The end of another stretch is not the end of this one.
    const other = step(talking.state, svc("input_audio_buffer.speech_stopped", { item_id: "i1" }));
    expect(other.state).toBe(talking.state);
    expect(other.effects).toEqual([]);

    // The card stops saying Hearing you at the stop. The replies wait for the commit, which follows a stop.
    const stopped = play(talking.state, [svc("input_audio_buffer.speech_stopped", { item_id: "i2" }, 1_000)]);
    expect(creates(stopped)).toHaveLength(0);
    expect(stopped.state.phase).toEqual({ kind: "live", muted: false, activity: "listening" });
    expect(nextWake(stopped.state)).toBe(1_000 + COMMIT_GRACE_MS);
    // A stop reported again does not start the wait anew.
    expect(step(stopped.state, svc("input_audio_buffer.speech_stopped", { item_id: "i2" }, 2_000)).state).toBe(stopped.state);
    const early = step(stopped.state, { type: "tick", at: 1_000 + COMMIT_GRACE_MS - 1 });
    expect(early.state).toBe(stopped.state);
    expect(early.effects).toEqual([]);

    // A false start: nothing was committed, so the request is answered, and nothing is logged.
    const late = play(stopped.state, [{ type: "tick", at: 1_000 + COMMIT_GRACE_MS }]);
    expect(late.state.speech.byKey[keyOf(late)]).toMatchObject({ purpose: "request", requestId: 1 });
    expect(late.effects.filter((effect) => effect.type === "log")).toEqual([]);
    expect(nextWake(late.state)).toBe(1_000 + COMMIT_GRACE_MS + REPLY_START_TIMEOUT_MS);
    expect(COMMIT_GRACE_MS).toBe(3_000);

    // A stop that names no stretch is the stop of the one being spoken: a hold never released silences the voice.
    const unnamed = play(talking.state, [svc("input_audio_buffer.speech_stopped", {}, 1_000)]);
    expect(creates(unnamed)).toHaveLength(0);
    expect(creates(play(unnamed.state, [{ type: "tick", at: 1_000 + COMMIT_GRACE_MS }]))).toHaveLength(1);
  });

  it("speech with neither a stop nor a commit holds replies back for two minutes: then they go, logged once", () => {
    const talking = play(greeted, [
      svc("input_audio_buffer.committed", { item_id: "i1" }, 500),
      svc("input_audio_buffer.speech_started", { item_id: "i2" }, 1_000),
      wrote("i1", "What is going on?", 1_100),
    ]);
    const deadline = 1_000 + SPEECH_END_TIMEOUT_MS;
    // The window is still there all the while.
    const held = play(talking.state, [{ type: "alive", at: deadline - 10 }]);
    expect(creates(held)).toHaveLength(0);
    expect(nextWake(held.state)).toBe(deadline);
    const early = step(held.state, { type: "tick", at: deadline - 1 });
    expect(early.state).toBe(held.state);
    expect(early.effects).toEqual([]);

    const late = play(held.state, [{ type: "tick", at: deadline }]);
    expect(logged(late, "error")).toEqual([
      { type: "log", kind: "error", title: "Speech did not end", text: expect.stringContaining("2 minutes") },
    ]);
    expect(late.state.speech.byKey[keyOf(late)]).toMatchObject({ purpose: "request", requestId: 1 });
    expect(late.state.phase).toEqual({ kind: "live", muted: false, activity: "listening" });
    // The speech's deadline is over; the reply's own runs now.
    expect(nextWake(late.state)).toBe(deadline + REPLY_START_TIMEOUT_MS);
    expect(logged(play(late.state, [{ type: "tick", at: deadline + 1 }]), "error")).toEqual([]);
    expect(SPEECH_END_TIMEOUT_MS).toBe(2 * 60_000);
  });

  it("N-1: a sound written down before its commit arrived is still not answered", () => {
    const out = play(greeted, [
      svc("conversation.item.input_audio_transcription.completed", { item_id: "i1", transcript: "Hm." }),
      svc("input_audio_buffer.committed", { item_id: "i1" }),
    ]);
    expect(creates(out)).toHaveLength(0);
    expect(logged(out, "ignored")).toHaveLength(1);
    // It is no request either: an open request is one that will be answered, and holds a goodbye back until then.
    expect(out.state.openRequest).toBeNull();
  });

  it("a commit reported twice puts its piece into the request once", () => {
    const out = play(greeted, [svc("input_audio_buffer.committed", { item_id: "i1" }), svc("input_audio_buffer.committed", { item_id: "i1" })]);
    expect(out.state.openRequest).toEqual({ id: 1, itemIds: ["i1"] });
  });

  it("a stretch of speech that began and was never committed holds nothing back once a later one was committed", () => {
    const out = play(greeted, [svc("input_audio_buffer.speech_started", { item_id: "i1" }), ...said("i2", "What is going on?")]);
    expect(creates(out)).toHaveLength(1);
    expect(out.state.phase).toEqual({ kind: "live", muted: false, activity: "listening" });
  });

  it("N-3: words that could not be written down still get a reply, and the log says so", () => {
    const out = play(greeted, [
      svc("input_audio_buffer.committed", { item_id: "i1" }),
      svc("conversation.item.input_audio_transcription.failed", { item_id: "i1" }),
    ]);
    expect(creates(out)).toHaveLength(1);
    expect(sent(out, "conversation.item.delete")).toHaveLength(0);
    expect(logged(out, "heard")).toEqual([{ type: "log", kind: "heard", title: "Heard words that could not be written down", text: null }]);
  });

  it("words that never arrive hold a request for fifteen seconds: then it is answered, and logged once", () => {
    const committed = play(greeted, [
      svc("input_audio_buffer.speech_started", { item_id: "i1" }, 1_000),
      svc("input_audio_buffer.committed", { item_id: "i1" }, 1_200),
    ]);
    const deadline = 1_200 + 15_000;
    expect(nextWake(committed.state)).toBe(deadline);
    const early = step(committed.state, { type: "tick", at: deadline - 1 });
    expect(early.state).toBe(committed.state);
    expect(early.effects).toEqual([]);

    // N-3: the piece counts as one whose words could not be written down, so the reply may start.
    const late = play(committed.state, [{ type: "tick", at: deadline }]);
    expect(logged(late, "error")).toEqual([
      {
        type: "log",
        kind: "error",
        title: "Words were not written down in time",
        text: expect.stringContaining("15 seconds"),
      },
    ]);
    expect(late.state.utterances.byId.i1.failed).toBe(true);
    expect(late.state.speech.byKey[keyOf(late)]).toMatchObject({ purpose: "request", requestId: 1 });
    expect(late.state.openRequest).toBeNull();
    // The words' deadline is over; the reply's own runs now.
    expect(nextWake(late.state)).toBe(deadline + REPLY_START_TIMEOUT_MS);
    expect(logged(play(late.state, [{ type: "tick", at: deadline + 1 }]), "error")).toEqual([]);
    expect(WORDS_TIMEOUT_MS).toBe(15_000);
  });

  it("the words' deadline is each piece's own, and words that arrive in time end it", () => {
    const two = play(greeted, [
      svc("input_audio_buffer.committed", { item_id: "i1" }, 1_000),
      svc("input_audio_buffer.committed", { item_id: "i2" }, 5_000),
      wrote("i2", "the payments thread.", 5_500),
    ]);
    expect(creates(two)).toHaveLength(0);
    expect(nextWake(two.state)).toBe(1_000 + 15_000);
    // Without the deadline everything said from here on would join this request and never be answered.
    const late = play(two.state, [{ type: "tick", at: 1_000 + 15_000 }]);
    expect(logged(late, "error")).toHaveLength(1);
    expect(late.state.speech.byKey[keyOf(late)]).toMatchObject({ purpose: "request", requestId: 1 });

    const written = play(two.state, [wrote("i1", "Tell me about", 6_000)]);
    expect(creates(written)).toHaveLength(1);
    expect(nextWake(written.state)).toBe(6_000 + REPLY_START_TIMEOUT_MS);
    const later = play(written.state, [created(keyOf(written), "r2", 6_100), { type: "tick", at: 16_000 }]);
    expect(logged(later, "error")).toEqual([]);
  });

  it("D-1: what was heard is logged with its words, and what was ignored with what the service wrote", () => {
    const out = play(greeted, [...said("i2", "Hm."), ...said("i1", "What is going on?")]);
    expect(logged(out, "heard")).toEqual([{ type: "log", kind: "heard", title: "Heard", text: "What is going on?" }]);
    expect(logged(out, "ignored")).toEqual([{ type: "log", kind: "ignored", title: "Ignored", text: "Hm." }]);
    const silence = play(greeted, said("i3", ""));
    expect(logged(silence, "ignored")).toEqual([{ type: "log", kind: "ignored", title: "Ignored", text: null }]);
  });
});

describe("one reply at a time", () => {
  it("a reply asked for while another is speaking waits, and goes when that one is done", () => {
    // The first reply is speaking when the user's next request is ready.
    const speaking = play(asked.state, [created(askedKey, "r1"), sound("started", "r1")]);
    const second = play(speaking.state, [
      svc("input_audio_buffer.committed", { item_id: "i2" }),
      svc("conversation.item.input_audio_transcription.completed", { item_id: "i2", transcript: "And the tests?" }),
    ]);
    expect(creates(second)).toHaveLength(0);
    expect(second.state.waitingReplies).toEqual([{ key: expect.any(String), purpose: "request", requestId: 2, retries: 0 }]);

    // Reported done, its sound still playing: the next one still waits.
    const reported = play(second.state, [done("r1")]);
    expect(creates(reported)).toHaveLength(0);
    const over = play(reported.state, [sound("ended", "r1")]);
    expect(creates(over)).toHaveLength(1);
    expect(over.state.speech.byKey[keyOf(over)]).toMatchObject({ purpose: "request", requestId: 2 });
    expect(over.state.waitingReplies).toEqual([]);
  });

  it("N-1: a piece committed while the request's reply waits its turn joins it, and one reply is asked for", () => {
    const sounding = sound("started", "r1");
    const speaking = play(asked.state, [created(askedKey, "r1"), sounding]);
    const first = play(speaking.state, [
      svc("input_audio_buffer.committed", { item_id: "i2" }),
      svc("conversation.item.input_audio_transcription.completed", { item_id: "i2", transcript: "And the tests," }),
    ]);
    expect(first.state.waitingReplies).toEqual([{ key: expect.any(String), purpose: "request", requestId: 2, retries: 0 }]);
    // The reply has not been asked for, so what the user adds is still the same request.
    const more = play(first.state, [
      svc("input_audio_buffer.committed", { item_id: "i3" }),
      svc("conversation.item.input_audio_transcription.completed", { item_id: "i3", transcript: "do they pass?" }),
    ]);
    expect(more.state.requestSeq).toBe(2);
    expect(more.state.openRequest).toEqual({ id: 2, itemIds: ["i2", "i3"] });
    expect(more.state.waitingReplies).toEqual(first.state.waitingReplies);

    const over = play(more.state, [done("r1"), sound("ended", "r1")]);
    expect(over.state.speech.byKey[keyOf(over)]).toMatchObject({ purpose: "request", requestId: 2 });
    expect(over.state.openRequest).toBeNull();
    expect(over.state.waitingReplies).toEqual([]);
    // Once the reply was asked for the request is closed: what is committed now is the next one.
    const next = play(over.state, [svc("input_audio_buffer.committed", { item_id: "i4" })]);
    expect(next.state.openRequest).toEqual({ id: 3, itemIds: ["i4"] });
  });

  it("N-1: a request whose turn has come still waits for the words of a piece that joined it", () => {
    const waiting = play(asked.state, [
      created(askedKey, "r1"),
      sound("started", "r1"),
      // The user talks over the reply: it is cut, and what they said is the next request.
      ...said("i2", "And the tests,"),
      svc("input_audio_buffer.committed", { item_id: "i3" }),
      sound("cut", "r1"),
      done("r1", "cancelled"),
    ]);
    expect(waiting.state.speech.activeKey).toBeNull();
    expect(creates(waiting)).toHaveLength(0);
    const written = play(waiting.state, [
      svc("conversation.item.input_audio_transcription.completed", { item_id: "i3", transcript: "do they pass?" }),
    ]);
    expect(written.state.speech.byKey[keyOf(written)]).toMatchObject({ purpose: "request", requestId: 2 });
    expect(written.state.requestSeq).toBe(2);
  });

  it("a reply that cannot start yet does not hold back the one behind it", () => {
    const first = play(live, said("i1", "What is waiting on me?"));
    // A second request waits its turn, then the greeting behind it, and the user adds to the request.
    const queue = play(first.state, [
      ...heard("i2", "And the tests,"),
      { type: "greeting.facts", at: 12, facts: "FACTS" },
      svc("input_audio_buffer.committed", { item_id: "i3" }),
    ]);
    expect(queue.state.waitingReplies.map((reply) => reply.purpose)).toEqual(["request", "greeting"]);
    const turn = play(queue.state, [created(keyOf(first), "r1"), done("r1")]);
    expect(turn.state.speech.byKey[keyOf(turn)].purpose).toBe("greeting");
    expect(turn.state.waitingReplies.map((reply) => reply.purpose)).toEqual(["request"]);
  });

  it("a waiting reply to the user does not start while the user is talking again", () => {
    const talkedOver = [created(askedKey, "r1"), sound("started", "r1"), ...said("i2", "And the tests?")];
    const waiting = play(asked.state, [...talkedOver, svc("input_audio_buffer.speech_started", { item_id: "i3" })]);
    expect(waiting.state.waitingReplies).toHaveLength(1);
    // The reply they talked over is reported done: nothing is in the way but the user's own voice.
    const over = play(waiting.state, [done("r1", "cancelled")]);
    expect(over.state.speech.activeKey).toBeNull();
    expect(creates(over)).toHaveLength(0);
    const stopped = play(over.state, [svc("input_audio_buffer.speech_stopped", { item_id: "i3" }, 100)]);
    expect(creates(stopped)).toHaveLength(0);
    // Nothing was committed after the stop: the request is what it was, and is answered.
    const released = play(stopped.state, [{ type: "tick", at: 100 + COMMIT_GRACE_MS }]);
    expect(released.state.speech.byKey[keyOf(released)]).toMatchObject({ requestId: 2 });
    // Committed instead, what they said joins the request, which then waits for its words.
    const joined = play(over.state, [svc("input_audio_buffer.committed", { item_id: "i3" })]);
    expect(creates(joined)).toHaveLength(0);
    expect(joined.state.openRequest).toEqual({ id: 2, itemIds: ["i2", "i3"] });
  });

  it("a refused response.create is asked for again and not lost", () => {
    const refusal = svc("error", { error: { type: "invalid_request_error", code: "conversation_already_has_active_response", event_id: askedKey, message: "Conversation already has an active response." } });
    const refused = play(asked.state, [refusal]);
    // Nothing is asked at once: the service has a reply under way, and would refuse again.
    expect(creates(refused)).toHaveLength(0);
    expect(refused.effects).toEqual([]);
    expect(refused.state.speech.activeKey).toBeNull();
    expect(refused.state.speech.byKey).not.toHaveProperty(askedKey);
    expect(refused.state.waitingReplies).toEqual([{ key: expect.any(String), purpose: "request", requestId: 1, retries: 0 }]);
    const freshKey = refused.state.waitingReplies[0].key;
    expect(freshKey).not.toBe(askedKey);

    // The reply that was in the way is reported done: now it is asked for again, under the fresh key.
    const again = play(refused.state, [done("resp_not_ours")]);
    expect(keyOf(again)).toBe(freshKey);
    expect(again.state.speech.activeKey).toBe(freshKey);

    // A late report that the service created the refused one cannot join the reply asked for since.
    const late = play(again.state, [created(askedKey, "resp_late")]);
    expect(late.state.speech.byKey[freshKey].responseId).toBeNull();
    expect(late.state.speech.byKey).not.toHaveProperty(askedKey);
  });

  it("while the service has a reply of its own under way, nothing else is asked for either", () => {
    const refused = play(asked.state, [svc("error", { error: { code: "conversation_already_has_active_response", event_id: askedKey } })]);
    const more = play(refused.state, [{ type: "tool.done", at: 20, callId: "c0", output: "{}", control: null }, ...said("i2", "And the tests?")]);
    expect(creates(more)).toHaveLength(0);
    const free = play(more.state, [done("resp_not_ours")]);
    expect(free.state.speech.byKey[keyOf(free)]).toMatchObject({ requestId: 1 });
    expect(free.state.waitingReplies).toEqual([{ key: expect.any(String), purpose: "request", requestId: 2, retries: 0 }]);
  });

  it("a refused reply goes back to the front, before the replies that were already waiting", () => {
    const first = play(live, said("i1", "What is waiting on me?"));
    const key = keyOf(first);
    const facts = play(first.state, [{ type: "greeting.facts", at: 12, facts: "FACTS" }]);
    const refused = play(facts.state, [svc("error", { error: { code: "conversation_already_has_active_response", event_id: key } })]);
    expect(refused.state.waitingReplies.map((reply) => reply.purpose)).toEqual(["request", "greeting"]);

    const again = play(refused.state, [done("resp_not_ours")]);
    expect(again.state.speech.byKey[keyOf(again)].purpose).toBe("request");
    expect(again.state.waitingReplies.map((reply) => reply.purpose)).toEqual(["greeting"]);
  });

  it("a refusal that names another event, or comes when no reply awaits its start, releases nothing and is logged", () => {
    const other = play(asked.state, [svc("error", { error: { code: "conversation_already_has_active_response", event_id: "vp_other", message: "Busy." } })]);
    expect(other.state.speech.activeKey).toBe(askedKey);
    expect(logged(other, "error")).toHaveLength(1);

    const made = play(asked.state, [created(askedKey, "r1")]).state;
    const late = play(made, [svc("error", { error: { code: "conversation_already_has_active_response", message: "Busy." } })]);
    expect(late.state.speech.activeKey).toBe(askedKey);
    expect(late.state.waitingReplies).toEqual([]);
    expect(logged(late, "error")).toHaveLength(1);
  });

  it("any other error from the service is logged with its code and message, and changes nothing else", () => {
    const out = play(asked.state, [svc("error", { error: { code: "item_not_found", message: "No such item." } })]);
    expect(out.effects).toEqual([{ type: "log", kind: "error", title: "The voice service reported an error", text: "item_not_found: No such item." }]);
    expect(out.state).toBe(asked.state);
    expect(step(asked.state, svc("error")).effects).toEqual([{ type: "log", kind: "error", title: "The voice service reported an error", text: null }]);
  });

  it("a cancel that arrives after the reply was finished is normal: nothing changes and nothing is logged", () => {
    const made = play(asked.state, [created(askedKey, "r1")]).state;
    const late = step(made, svc("error", { error: { type: "invalid_request_error", code: "response_cancel_not_active", message: "Cancellation failed: no active response found" } }));
    expect(late.state).toBe(made);
    expect(late.effects).toEqual([]);
  });

  it("a reply the service never starts is dropped after twenty seconds, logged once and not asked for again", () => {
    expect(REPLY_START_TIMEOUT_MS).toBe(20_000);
    const waiting = play(greeted, said("i1", "What is going on?", 1_000));
    const deadline = 1_000 + REPLY_START_TIMEOUT_MS;
    expect(nextWake(waiting.state)).toBe(deadline);

    const early = step(waiting.state, { type: "tick", at: deadline - 1 });
    expect(early.state).toBe(waiting.state);
    expect(early.effects).toEqual([]);

    const dropped = play(waiting.state, [{ type: "tick", at: deadline }]);
    expect(dropped.state.phase.kind).toBe("live");
    expect(dropped.state.speech.activeKey).toBeNull();
    expect(dropped.state.waitingReplies).toEqual([]);
    expect(creates(dropped)).toHaveLength(0);
    expect(logged(dropped, "error")).toEqual([{ type: "log", kind: "error", title: "A reply did not start", text: expect.stringContaining("20 seconds") }]);
    expect(nextWake(dropped.state)).toBe(ALIVE_TIMEOUT_MS);

    // The next request is answered as if the dropped reply had never been.
    expect(creates(play(dropped.state, said("i2", "Are you there?", deadline + 5)))).toHaveLength(1);
  });

  it("a reply the service did start has no twenty-second deadline", () => {
    const made = play(greeted, [...said("i1", "What is going on?", 1_000), created(askedKey, "r1", 1_500)]);
    expect(nextWake(made.state)).toBe(ALIVE_TIMEOUT_MS);
    const later = play(made.state, [{ type: "alive", at: 30_000 }, { type: "tick", at: 30_001 }]);
    expect(later.state.speech.activeKey).toBe(askedKey);
    expect(later.effects).toEqual([]);
  });

  it("a reply whose sound never ends is released five minutes after it was done, and logged once", () => {
    expect(AUDIO_END_TIMEOUT_MS).toBe(5 * 60_000);
    const stuck = play(asked.state, [
      created(askedKey, "r1", 1_000),
      sound("started", "r1", 1_500),
      done("r1", "completed", 2_000),
      // The window shows it is there, so the session's own deadline is later than the reply's.
      { type: "alive", at: 2_000 + AUDIO_END_TIMEOUT_MS - 10 },
    ]);
    const deadline = 2_000 + AUDIO_END_TIMEOUT_MS;
    expect(nextWake(stuck.state)).toBe(deadline);
    expect(step(stuck.state, { type: "tick", at: deadline - 1 }).state).toBe(stuck.state);

    const released = play(stuck.state, [{ type: "tick", at: deadline }]);
    // The window may still be playing it: it is told to drop the rest, so that Listening is true.
    expect(released.effects.filter((effect) => effect.type === "sound.cut")).toEqual([{ type: "sound.cut", responseId: "r1" }]);
    expect(sent(released, "response.cancel")).toEqual([]);
    expect(released.state.phase).toEqual({ kind: "live", muted: false, activity: "listening" });
    expect(released.state.speech.activeKey).toBeNull();
    expect(heardToItsEnd(released.state.speech.byKey[askedKey])).toBe(false);
    expect(logged(released, "error")).toEqual([{ type: "log", kind: "error", title: "A reply's sound did not end", text: expect.stringMatching(/^The window did not report .* within 5 minutes/) }]);
    // The relay is given its time to say how much was played, like after any cut.
    expect(nextWake(released.state)).toBe(deadline + CUT_ANSWER_MS);
    expect(nextWake(play(released.state, [sound("cut", "r1", deadline + 5, 9_000, "item_1")]).state)).toBe(2_000 + AUDIO_END_TIMEOUT_MS - 10 + ALIVE_TIMEOUT_MS);
  });

  it("a reply given up at its deadline is silenced in the window and cancelled at the service, once", () => {
    const sounds = (out: Played) => out.effects.filter((effect) => effect.type === "sound.cut" || effect.type === "sound.resume");
    const stuck = play(asked.state, [created(askedKey, "r1", 1_000), sound("started", "r1", 1_500), { type: "alive", at: 1_000 + REPLY_DONE_TIMEOUT_MS - 10 }]);
    const released = play(stuck.state, [{ type: "tick", at: 1_000 + REPLY_DONE_TIMEOUT_MS }]);
    expect(sounds(released)).toEqual([{ type: "sound.cut", responseId: "r1" }]);
    expect(sent(released, "response.cancel")).toEqual([{ type: "response.cancel", response_id: "r1" }]);
    expect(released.state.speech.activeKey).toBeNull();

    // Held at that moment: the one order to drop it also ends the hold.
    const held = play(stuck.state, [svc("input_audio_buffer.speech_started", { item_id: "i2" }, 1_000 + REPLY_DONE_TIMEOUT_MS - 5), { type: "tick", at: 1_000 + REPLY_DONE_TIMEOUT_MS }]);
    expect(sounds(held)).toEqual([{ type: "sound.cut", responseId: "r1" }]);
    expect(held.state.held).toBeNull();

    // One the user had cut already was dropped in the window then: only the ledger is closed (see the next test).
    const cut = play(asked.state, [created(askedKey, "r1", 1_000), sound("started", "r1", 1_500), ...said("i2", "Stop.", 3_000), sound("cut", "r1", 3_010), { type: "alive", at: 1_000 + REPLY_DONE_TIMEOUT_MS - 10 }]);
    const closed = play(cut.state, [{ type: "tick", at: 1_000 + REPLY_DONE_TIMEOUT_MS }]);
    expect(sounds(closed)).toEqual([]);
    expect(sent(closed, "response.cancel")).toEqual([]);
  });

  it("an earlier reply reported done a second time does not take the deadline of the one now sounding", () => {
    const first = play(asked.state, spoken(askedKey, "r1"));
    const second = play(first.state, said("i2", "And the tests?", 3_000));
    const sounding = play(second.state, [created(keyOf(second), "r2", 3_100), sound("started", "r2", 3_200), done("r2", "completed", 3_300)]);
    const again = play(sounding.state, [done("r1", "completed", 9_000), { type: "alive", at: 3_300 + AUDIO_END_TIMEOUT_MS - 10 }]);
    expect(nextWake(again.state)).toBe(3_300 + AUDIO_END_TIMEOUT_MS);
    expect(play(again.state, [{ type: "tick", at: 3_300 + AUDIO_END_TIMEOUT_MS }]).state.speech.activeKey).toBeNull();
  });

  it("a reply the service created and never reports done is released after five minutes, and logged once", () => {
    const stuck = play(asked.state, [
      created(askedKey, "r1", 1_000),
      sound("started", "r1", 1_500),
      ...said("i2", "And the tests?", 3_000),
      sound("cut", "r1", 3_010),
      // The window shows it is there, so the session's own deadline is later than the reply's.
      { type: "alive", at: 1_000 + 5 * 60_000 - 10 },
    ]);
    const deadline = 1_000 + 5 * 60_000;
    // The user talked over it, so it was cut and cancelled: the service's report of that is what never comes.
    expect(stuck.state.phase).toEqual({ kind: "live", muted: false, activity: "listening" });
    expect(nextWake(stuck.state)).toBe(deadline);
    const early = step(stuck.state, { type: "tick", at: deadline - 1 });
    expect(early.state).toBe(stuck.state);
    expect(early.effects).toEqual([]);

    const released = play(stuck.state, [{ type: "tick", at: deadline }]);
    expect(logged(released, "error")).toEqual([
      { type: "log", kind: "error", title: "A reply was not finished", text: expect.stringContaining("5 minutes") },
    ]);
    expect(heardToItsEnd(released.state.speech.byKey[askedKey])).toBe(false);
    expect(released.state.phase).toEqual({ kind: "live", muted: false, activity: "listening" });
    // The reply that waited behind it is asked for at that tick.
    expect(released.state.speech.byKey[keyOf(released)]).toMatchObject({ purpose: "request", requestId: 2 });
    expect(REPLY_DONE_TIMEOUT_MS).toBe(5 * 60_000);
  });

  it("a service that stays busy after refusing a reply is asked again after five minutes, and logged once", () => {
    // The service refused because it has a reply under way, and the report of that reply being done is lost.
    const error = { code: "conversation_already_has_active_response", event_id: askedKey };
    const refusal = svc("error", { error }, 2_000);
    const busy = play(asked.state, [refusal, { type: "alive", at: 2_000 + 5 * 60_000 - 10 }]);
    const deadline = 2_000 + 5 * 60_000;
    expect(nextWake(busy.state)).toBe(deadline);
    const early = step(busy.state, { type: "tick", at: deadline - 1 });
    expect(early.state).toBe(busy.state);
    expect(early.effects).toEqual([]);

    const free = play(busy.state, [{ type: "tick", at: deadline }]);
    expect(logged(free, "error")).toEqual([
      { type: "log", kind: "error", title: "The voice service stayed busy", text: expect.stringContaining("5 min") },
    ]);
    expect(free.state.speech.byKey[keyOf(free)]).toMatchObject({ purpose: "request", requestId: 1 });
    expect(free.state.waitingReplies).toEqual([]);
    expect(nextWake(free.state)).toBe(deadline + REPLY_START_TIMEOUT_MS);
  });

  it("releasing a reply that was never reported done also counts the service as free again", () => {
    const made = play(asked.state, [created(askedKey, "r1", 1_000), sound("started", "r1", 1_500), ...said("i2", "And the tests?", 3_000), sound("cut", "r1", 3_010)]).state;
    // Not a state the events lead to today: a busy service beside a reply it created.
    const odd: State = { ...made, serviceBusySince: 500, lastAliveAt: 1_000 + 5 * 60_000 - 10 };
    const released = play(odd, [{ type: "tick", at: 1_000 + 5 * 60_000 }]);
    expect(released.state.serviceBusySince).toBeNull();
    expect(logged(released, "error")).toHaveLength(1);
    expect(released.state.speech.byKey[keyOf(released)]).toMatchObject({ requestId: 2 });
  });

  it("a reply that waited behind a released one is asked for once the window dropped that one", () => {
    const stuck = play(asked.state, [
      created(askedKey, "r1", 1_000),
      sound("started", "r1", 1_500),
      done("r1", "completed", 2_000),
      ...heard("i2", "And the tests?", 3_000),
      { type: "alive", at: 2_000 + AUDIO_END_TIMEOUT_MS - 10 },
    ]);
    expect(creates(stuck)).toHaveLength(0);
    // Once the relay has said how much of the released one was played, or did not in its time.
    const released = play(stuck.state, [{ type: "tick", at: 2_000 + AUDIO_END_TIMEOUT_MS }, { type: "tick", at: 2_000 + AUDIO_END_TIMEOUT_MS + CUT_ANSWER_MS }]);
    expect(creates(released)).toHaveLength(1);
    expect(nextWake(released.state)).toBe(2_000 + AUDIO_END_TIMEOUT_MS + CUT_ANSWER_MS + REPLY_START_TIMEOUT_MS);
  });

  it("a reply that failed is logged with the service's reason", () => {
    const out = play(asked.state, [
      created(askedKey, "r1"),
      sound("started", "r1"),
      svc("response.done", { response: { id: "r1", status: "failed", status_details: { type: "failed", error: { code: "rate_limit_exceeded", message: "Too many requests." } } } }),
    ]);
    expect(logged(out, "error")).toEqual([{ type: "log", kind: "error", title: "A reply failed", text: "Too many requests." }]);
    expect(out.state.speech.activeKey).toBeNull();
  });

  it.each(["failed", "incomplete", "cancelled"])("a reply the service ended as %s while it sounded is dropped in the window, and nothing is cancelled: the service has none under way", (status) => {
    const out = play(asked.state, [created(askedKey, "r1"), sound("started", "r1"), done("r1", status, 150)]);
    // Otherwise the window plays on what it was sent, the card says Listening over it, and no "Stop" reaches it.
    expect(out.effects.filter((effect) => effect.type === "sound.cut")).toEqual([{ type: "sound.cut", responseId: "r1" }]);
    expect(sent(out, "response.cancel")).toEqual([]);
    expect(out.state.cutAsked).toEqual({ responseId: "r1", at: 150 });
    // What the user says next is answered once the relay said how much was played, which the service is told first.
    const next = play(out.state, said("i2", "And the tests?", 200));
    expect(creates(next)).toHaveLength(0);
    const answered = play(next.state, [sound("cut", "r1", 210, 300, "item_1")]);
    expect(answered.effects.flatMap((effect) => (effect.type === "service.send" ? [effect.event.type] : []))).toEqual(["conversation.item.truncate", "response.create"]);
    // Its sound had begun, so it is not asked for again by itself.
    expect(creates(answered)[0].response.metadata.vp).not.toBe(askedKey);
    expect(answered.state.waitingReplies).toEqual([]);
  });

  it("a reply the service failed before the window said its sound began is dropped there too, and asked for again once the relay answered", () => {
    const out = play(asked.state, [created(askedKey, "r1"), done("r1", "failed", 150)]);
    expect(out.effects.filter((effect) => effect.type === "sound.cut")).toEqual([{ type: "sound.cut", responseId: "r1" }]);
    expect(sent(out, "response.cancel")).toEqual([]);
    // Some of its sound may be in the window already: the same reply over it would be heard to begin twice.
    expect(creates(out)).toHaveLength(0);
    const answered = play(out.state, [sound("cut", "r1", 160, 0, null)]);
    expect(answered.state.speech.byKey[keyOf(answered)]).toMatchObject({ purpose: "request", requestId: 1, retries: 1 });
  });

  it("a reply the user's words cut is not dropped a second time when the service reports it cancelled", () => {
    const cut = play(asked.state, [created(askedKey, "r1"), sound("started", "r1"), svc("input_audio_buffer.speech_started", { item_id: "i2" }, 100), ...heard("i2", "Stop.", 120)]);
    expect(cut.effects.filter((effect) => effect.type === "sound.cut")).toHaveLength(1);
    const reported = play(cut.state, [done("r1", "cancelled", 130)]);
    expect(reported.effects.filter((effect) => effect.type === "sound.cut")).toEqual([]);
  });
});

describe("tools", () => {
  const call = svc("response.function_call_arguments.done", { response_id: "r1", call_id: "c1", name: "briefing", arguments: "{}" });
  /** The reply to the user called a tool and was reported done: the tool is running. */
  const called = play(asked.state, [created(askedKey, "r1"), call, done("r1")]);

  it("a tool call runs once, its output goes back, and one follow-up reply is asked for", () => {
    expect(ran(called)).toEqual([{ type: "tool.run", callId: "c1", name: "briefing", args: "{}", requestId: 1 }]);
    expect(logged(called, "lookup")).toEqual([{ type: "log", kind: "lookup", title: "Looked up", text: "briefing" }]);
    // Nothing is said while the tool runs.
    expect(creates(called)).toHaveLength(0);
    expect(ran(play(called.state, [call]))).toEqual([]);

    const answered = play(called.state, [{ type: "tool.done", at: 20, callId: "c1", output: '{"information":"x"}', control: null }]);
    expect(answered.effects.map((effect) => (effect.type === "service.send" ? effect.event.type : effect.type))).toEqual(["conversation.item.create", "response.create"]);
    expect(sent(answered, "conversation.item.create")).toEqual([
      { type: "conversation.item.create", item: { type: "function_call_output", call_id: "c1", output: '{"information":"x"}' } },
    ]);
    // The follow-up keeps the tools: finding a thread and then reading it are two calls.
    const followUp = creates(answered)[0];
    expect(followUp.response).toEqual({ metadata: { vp: followUp.event_id } });
    expect(answered.state.speech.byKey[followUp.event_id]).toMatchObject({ purpose: "after-tool", requestId: 1 });
    expect(answered.state.toolCalls).toEqual({});

    // The same answer arriving twice gives nothing back a second time.
    const twice = step(answered.state, { type: "tool.done", at: 21, callId: "c1", output: '{"information":"x"}', control: null });
    expect(twice.state).toBe(answered.state);
    expect(twice.effects).toEqual([]);
  });

  it("the follow-up after a tool waits while the user is talking", () => {
    const talking = play(called.state, [
      svc("input_audio_buffer.speech_started", { item_id: "i2" }),
      { type: "tool.done", at: 20, callId: "c1", output: "{}", control: null },
    ]);
    // The tool's answer goes into the conversation at once; only the voice waits.
    expect(sent(talking, "conversation.item.create")).toHaveLength(1);
    expect(creates(talking)).toHaveLength(0);
    const stopped = play(talking.state, [svc("input_audio_buffer.speech_stopped", { item_id: "i2" }, 30)]);
    expect(creates(stopped)).toHaveLength(0);
    // Committed, the stretch awaits its words: were they the user's, the follow-up would answer them too.
    const committed = play(stopped.state, [svc("input_audio_buffer.committed", { item_id: "i2" }, 40)]);
    expect(creates(committed)).toHaveLength(0);
    const noise = play(committed.state, [wrote("i2", "Hm.", 50)]);
    expect(noise.state.speech.byKey[keyOf(noise)]).toMatchObject({ purpose: "after-tool", requestId: 1 });
  });

  it("a tool called from the follow-up belongs to the same request", () => {
    const answered = play(called.state, [{ type: "tool.done", at: 20, callId: "c1", output: "{}", control: null }]);
    const again = play(answered.state, [
      created(keyOf(answered), "r2"),
      svc("response.function_call_arguments.done", { response_id: "r2", call_id: "c2", name: "read_reply", arguments: '{"thread":"T1"}' }),
    ]);
    expect(ran(again)).toEqual([{ type: "tool.run", callId: "c2", name: "read_reply", args: '{"thread":"T1"}', requestId: 1 }]);
  });

  it("two tools called in one reply both run, and one follow-up is asked for once both have answered", () => {
    const both = play(asked.state, [
      created(askedKey, "r1"),
      call,
      svc("response.function_call_arguments.done", { response_id: "r1", call_id: "c2", name: "waiting", arguments: "{}" }),
      done("r1"),
    ]);
    expect(ran(both).map((effect) => effect.callId)).toEqual(["c1", "c2"]);
    const first = play(both.state, [{ type: "tool.done", at: 20, callId: "c2", output: "{}", control: null }]);
    expect(sent(first, "conversation.item.create")).toHaveLength(1);
    expect(creates(first)).toHaveLength(0);
    const second = play(first.state, [{ type: "tool.done", at: 21, callId: "c1", output: "{}", control: null }]);
    expect(sent(second, "conversation.item.create")).toHaveLength(1);
    expect(creates(second)).toHaveLength(1);
  });

  it("a tool that answers before the reply's next call is reported gets one follow-up, after both answered", () => {
    const fast = play(asked.state, [
      created(askedKey, "r1"),
      call,
      { type: "tool.done", at: 20, callId: "c1", output: "{}", control: null },
      toolCall("r1", "c2", "waiting"),
      done("r1"),
    ]);
    expect(sent(fast, "conversation.item.create")).toHaveLength(1);
    // The reply that called is over, and the follow-up still waits: the second tool has not answered.
    expect(fast.state.speech.activeKey).toBeNull();
    expect(creates(fast)).toHaveLength(0);
    const both = play(fast.state, [{ type: "tool.done", at: 21, callId: "c2", output: "{}", control: null }]);
    expect(both.effects.map((effect) => (effect.type === "service.send" ? effect.event.type : effect.type))).toEqual([
      "conversation.item.create",
      "response.create",
    ]);
    expect(both.state.speech.byKey[keyOf(both)]).toMatchObject({ purpose: "after-tool", requestId: 1 });
    expect(both.state.waitingReplies).toEqual([]);
  });

  it("a tool called by a reply nobody asked for is not run: it is answered with a sentence, and logged", () => {
    const out = play(greeting.state, [
      created(keyOf(greeting), "r0"),
      svc("response.function_call_arguments.done", { response_id: "r0", call_id: "c9", name: "briefing", arguments: "{}" }),
    ]);
    expect(ran(out)).toEqual([]);
    expect(out.state.toolCalls).toEqual({});
    expect(logged(out, "error")).toEqual([
      { type: "log", kind: "error", title: "A tool was called outside a request and was not run", text: "briefing" },
    ]);
    // The call is answered all the same, so it does not stay open in the service's conversation.
    const outputs = sent(out, "conversation.item.create") as Output[];
    expect(outputs.map((output) => [output.item.type, output.item.call_id])).toEqual([["function_call_output", "c9"]]);
    const told = JSON.parse(outputs[0].item.output) as unknown;
    expect(told).toEqual({ error: expect.stringMatching(/has not asked.*Nothing was looked up/) });
    expect(out.state.waitingReplies).toEqual([{ key: expect.any(String), purpose: "after-tool", requestId: null, retries: 0 }]);

    // One reply says so once the greeting is over, and it is speech only: it cannot call a tool again (P-6).
    const after = play(out.state, [done("r0")]);
    const followUp = creates(after)[0];
    expect(followUp.response).toEqual({ metadata: { vp: followUp.event_id }, tool_choice: "none" });
    expect(after.state.speech.byKey[followUp.event_id]).toMatchObject({ purpose: "after-tool", requestId: null });
  });

  it("a tool called by a reply the user's words already cut is not run, and not followed up: the words' reply looks it up if it must", () => {
    const cut = play(asked.state, [created(askedKey, "r1"), ...said("i2", "And the tests?", 300)]);
    expect(cut.state.speech.byKey[askedKey].cut).toBe(true);
    const late = play(cut.state, [toolCall("r1", "c1", "briefing")]);
    expect(ran(late)).toEqual([]);
    expect(late.state.toolCalls).toEqual({});
    expect(logged(late, "lookup")).toEqual([{ type: "log", kind: "lookup", title: "Not looked up, for what was said", text: "briefing" }]);
    // Answered all the same, so the call does not stay open in the service's conversation.
    const outputs = sent(late, "conversation.item.create") as Output[];
    expect(outputs.map((output) => output.item.call_id)).toEqual(["c1"]);
    expect(JSON.parse(outputs[0].item.output)).toEqual({ error: expect.stringMatching(/spoke.*Nothing was looked up/) });
    // One reply: the one to the request with the newer words. No follow-up waits beside it.
    expect(late.state.waitingReplies).toEqual([{ key: expect.any(String), purpose: "request", requestId: 1, retries: 1 }]);
    const again = play(late.state, [sound("cut", "r1", 310), done("r1", "cancelled", 320)]);
    expect(again.state.speech.byKey[keyOf(again)]).toMatchObject({ purpose: "request", requestId: 1 });
    expect(again.state.waitingReplies).toEqual([]);

    // The same for a reply cut in its sound.
    const sounding = play(asked.state, [created(askedKey, "r1"), sound("started", "r1"), ...said("i2", "Stop.", 300), toolCall("r1", "c1", "briefing")]);
    expect(ran(sounding)).toEqual([]);
    expect(sounding.state.waitingReplies.map((reply) => reply.purpose)).toEqual(["request"]);
  });

  it.each<[string, Record<string, unknown>, string]>([
    ["no name", { arguments: "{}" }, "name"],
    ["arguments that are not text", { name: "read_reply", arguments: { thread: "T1" } }, "arguments as text"],
    ["no arguments", { name: "briefing" }, "arguments as text"],
  ])("a tool call with %s is not run: it is answered with a sentence and logged", (_, fields, missing) => {
    const made = play(asked.state, [created(askedKey, "r1")]).state;
    const garbled = svc("response.function_call_arguments.done", { response_id: "r1", call_id: "c1", ...fields });
    const out = play(made, [garbled]);
    expect(ran(out)).toEqual([]);
    expect(out.state.toolCalls).toEqual({});
    expect(logged(out, "error")).toEqual([
      {
        type: "log",
        kind: "error",
        title: "The voice service sent an event that could not be read",
        text: `response.function_call_arguments.done without ${missing}`,
      },
    ]);
    const outputs = sent(out, "conversation.item.create") as Output[];
    expect(outputs.map((output) => [output.item.type, output.item.call_id])).toEqual([["function_call_output", "c1"]]);
    const told = JSON.parse(outputs[0].item.output) as unknown;
    expect(told).toEqual({ error: expect.stringMatching(/could not be read.*Nothing was looked up/) });

    // The follow-up belongs to the user's request, so it keeps the tools: the model may call again, properly.
    const after = play(out.state, [done("r1")]);
    const followUp = creates(after)[0];
    expect(followUp.response).toEqual({ metadata: { vp: followUp.event_id } });
    expect(after.state.speech.byKey[followUp.event_id]).toMatchObject({ purpose: "after-tool", requestId: 1 });
  });

  it("a tool the list does not hold is passed on like any other: whoever runs the tools refuses it", () => {
    const out = play(asked.state, [
      created(askedKey, "r1"),
      toolCall("r1", "c1", "archive_all"),
      done("r1"),
      { type: "tool.done", at: 20, callId: "c1", output: '{"error":"There is no such tool."}', control: null },
    ]);
    expect(ran(out)).toEqual([{ type: "tool.run", callId: "c1", name: "archive_all", args: "{}", requestId: 1 }]);
    expect(sent(out, "conversation.item.create")).toEqual([
      {
        type: "conversation.item.create",
        item: { type: "function_call_output", call_id: "c1", output: '{"error":"There is no such tool."}' },
      },
    ]);
    expect(out.state.speech.byKey[keyOf(out)]).toMatchObject({ purpose: "after-tool", requestId: 1 });
  });

  it.each<[string, string[]]>([
    ["goodbye answers first", ["c1", "c2"]],
    ["the lookup answers first", ["c2", "c1"]],
  ])("SE-5: goodbye in one reply with a lookup ends the session only after the follow-up was said (%s)", (_, order) => {
    const both = play(asked.state, [
      created(askedKey, "r1"),
      toolCall("r1", "c1", "end_session"),
      toolCall("r1", "c2", "briefing"),
      done("r1"),
    ]);
    const answer = (callId: string): Event => {
      return { type: "tool.done", at: 20, callId, output: "{}", control: callId === "c1" ? "end" : null };
    };
    // One tool has answered and the other still runs: nothing is said yet, and nothing ends.
    const first = play(both.state, [answer(order[0])]);
    expect(first.state.phase.kind).toBe("live");
    expect(creates(first)).toHaveLength(0);
    expect(first.effects.some((effect) => effect.type === "service.close")).toBe(false);

    const second = play(first.state, [answer(order[1])]);
    expect(second.state.phase.kind).toBe("live");
    const [made, sounding, words, reported, played] = spoken(keyOf(second), "r2", "Two threads are working. Goodbye.");
    const speaking = play(second.state, [made, sounding, words, reported]);
    expect(speaking.state.phase.kind).toBe("live");
    expect(play(speaking.state, [played]).state.phase).toEqual({ kind: "ended", reason: "ended by voice" });
    // A follow-up the service makes no sound for ends the session when it is done.
    expect(play(second.state, [made]).state.phase.kind).toBe("live");
    expect(play(second.state, [made, reported]).state.phase).toEqual({ kind: "ended", reason: "ended by voice" });
  });

  it("SE-5: goodbye ends the session as ended by voice after the last words played", () => {
    const bye = play(asked.state, [
      created(askedKey, "r1"),
      svc("response.function_call_arguments.done", { response_id: "r1", call_id: "c1", name: "end_session", arguments: "{}" }),
      done("r1"),
      { type: "tool.done", at: 20, callId: "c1", output: '{"result":"The session ends after your next words."}', control: "end" },
    ]);
    // The answer goes back and the voice is asked for its last words: the session is still live.
    expect(sent(bye, "conversation.item.create")).toHaveLength(1);
    const last = keyOf(bye);
    expect(bye.state.phase.kind).toBe("live");

    const [made, sounding, words, reported, played] = spoken(last, "r2", "Goodbye.");
    const speaking = play(bye.state, [made, sounding, words, reported]);
    expect(speaking.state.phase).toEqual({ kind: "live", muted: false, activity: "speaking" });
    expect(speaking.effects.some((effect) => effect.type === "service.close")).toBe(false);

    const ended = play(speaking.state, [played]);
    expect(ended.state.phase).toEqual({ kind: "ended", reason: "ended by voice" });
    expect(ended.effects).toEqual([
      { type: "service.close" },
      { type: "log", kind: "session", title: "Voice ended", text: "ended by voice" },
      { type: "window.signal", signal: { kind: "view", view: { sessionId: "s1", holderId: "w1", phase: { kind: "ended", reason: "ended by voice" }, startedAt: 0 } } },
    ]);
  });

  it("SE-5: a goodbye that has to wait its turn is still said before the session ends", () => {
    // The tool answers while the reply that called it is still speaking.
    const speaking = play(asked.state, [
      created(askedKey, "r1"),
      sound("started", "r1"),
      svc("response.function_call_arguments.done", { response_id: "r1", call_id: "c1", name: "end_session", arguments: "{}" }),
      { type: "tool.done", at: 20, callId: "c1", output: "{}", control: "end" },
      done("r1"),
    ]);
    expect(creates(speaking)).toHaveLength(0);
    expect(speaking.state.phase.kind).toBe("live");
    const turn = play(speaking.state, [sound("ended", "r1")]);
    expect(turn.state.phase.kind).toBe("live");
    const ended = play(turn.state, spoken(keyOf(turn), "r2", "Goodbye."));
    expect(ended.state.phase).toEqual({ kind: "ended", reason: "ended by voice" });
    expect(logged(ended, "said").map((entry) => entry.text)).toEqual(["Goodbye."]);
  });

  it("SE-5: a goodbye the service refused is asked for again, and the session ends only after it", () => {
    const bye = play(called.state, [{ type: "tool.done", at: 20, callId: "c1", output: "{}", control: "end" }]);
    const refused = play(bye.state, [svc("error", { error: { code: "conversation_already_has_active_response", event_id: keyOf(bye) } })]);
    expect(refused.state.phase.kind).toBe("live");
    const again = play(refused.state, [done("resp_not_ours")]);
    expect(again.state.phase.kind).toBe("live");
    expect(play(again.state, spoken(keyOf(again), "r2", "Goodbye.")).state.phase).toEqual({ kind: "ended", reason: "ended by voice" });
  });

  it("SE-5: a goodbye that the service never starts still ends the session", () => {
    const bye = play(called.state, [{ type: "tool.done", at: 20, callId: "c1", output: "{}", control: "end" }]);
    const never = play(bye.state, [{ type: "tick", at: 20 + REPLY_START_TIMEOUT_MS }]);
    expect(never.state.phase).toEqual({ kind: "ended", reason: "ended by voice" });
    expect(never.effects.filter((effect) => effect.type === "service.close")).toHaveLength(1);
  });

  it("SE-5: a session does not end by voice while the user is talking, or while a request of theirs is open", () => {
    const bye = play(called.state, [{ type: "tool.done", at: 20, callId: "c1", output: "{}", control: "end" }]);
    const last = keyOf(bye);
    const began = (itemId: string, at: number): Event => svc("input_audio_buffer.speech_started", { item_id: itemId }, at);
    const committed = (itemId: string, at: number): Event => svc("input_audio_buffer.committed", { item_id: itemId }, at);
    // The goodbye is sounding, and the user talks over it in two stretches: the first one's words cut it while
    // the second is still being spoken.
    const over = play(bye.state, [created(last, "r2"), sound("started", "r2"), began("i2", 100), committed("i2", 110), began("i3", 120), wrote("i2", "Wait.", 130)]);
    expect(sent(over, "response.cancel")).toEqual([{ type: "response.cancel", response_id: "r2" }]);
    const reported = play(over.state, [sound("cut", "r2", 140, 300, "item_2"), done("r2", "cancelled", 150)]);
    expect(reported.state.phase.kind).toBe("live");
    expect(reported.effects.some((effect) => effect.type === "service.close")).toBe(false);
    expect(creates(reported)).toHaveLength(0);

    // The second stretch committed and awaiting its words: still live, and one reply then answers both.
    const awaited = play(reported.state, [committed("i3", 160)]);
    expect(awaited.state.phase.kind).toBe("live");
    const both = play(awaited.state, [wrote("i3", "One more thing.", 170)]);
    expect(both.state.speech.byKey[keyOf(both)]).toMatchObject({ purpose: "request", requestId: 2 });
    expect(both.state.answering).toEqual({ id: 2, itemIds: ["i2", "i3"] });
    // The goodbye was cut by the user's words, so the session stays when they are answered.
    expect(play(both.state, spoken(keyOf(both), "r3", "Go ahead.")).state.phase.kind).toBe("live");

    // Words that never come: the request is answered at the words' deadline, and the session lives until then.
    expect(nextWake(awaited.state)).toBe(160 + WORDS_TIMEOUT_MS);
    const late = play(awaited.state, [{ type: "alive", at: 160 + WORDS_TIMEOUT_MS - 1 }, { type: "tick", at: 160 + WORDS_TIMEOUT_MS }]);
    expect(late.state.speech.byKey[keyOf(late)]).toMatchObject({ purpose: "request", requestId: 2 });
    expect(late.state.phase.kind).toBe("live");
  });

  it("SE-5: a goodbye that was dropped while the user was talking ends the session only once they were answered, or said nothing", () => {
    const bye = play(called.state, [{ type: "tool.done", at: 20, callId: "c1", output: "{}", control: "end" }]);
    const refusal = svc("error", { error: { code: "invalid_value", event_id: keyOf(bye), message: "Invalid value." } }, 110);
    const dropped = play(bye.state, [svc("input_audio_buffer.speech_started", { item_id: "i2" }, 100), refusal]);
    expect(dropped.state.speech.activeKey).toBeNull();
    expect(dropped.state.waitingReplies).toEqual([]);
    expect(dropped.state.phase.kind).toBe("live");

    const answering = play(dropped.state, [svc("input_audio_buffer.committed", { item_id: "i2" }, 120), wrote("i2", "Thanks for today.", 130)]);
    expect(answering.state.phase.kind).toBe("live");
    expect(play(answering.state, spoken(keyOf(answering), "r3", "Goodbye.")).state.phase).toEqual({ kind: "ended", reason: "ended by voice" });
    // A false start: nothing was said, so nothing is owed.
    const nothing = play(dropped.state, [svc("input_audio_buffer.speech_stopped", { item_id: "i2" }, 120), { type: "tick", at: 120 + COMMIT_GRACE_MS }]);
    expect(nothing.state.phase).toEqual({ kind: "ended", reason: "ended by voice" });
  });

  it("M-1: mute by voice mutes, tells the window, and the session stays live", () => {
    const muted = play(called.state, [{ type: "tool.done", at: 20, callId: "c1", output: '{"result":"The microphone is muted now."}', control: "mute" }]);
    expect(muted.state.phase).toEqual({ kind: "live", muted: true, activity: "listening" });
    expect(muted.effects.filter((effect) => effect.type === "window.signal" && effect.signal.kind === "mute")).toEqual([
      { type: "window.signal", signal: { kind: "mute", sessionId: "s1", muted: true } },
    ]);
    expect(phases(muted)).toEqual([{ kind: "live", muted: true, activity: "listening" }]);
    expect(muted.effects.some((effect) => effect.type === "service.close")).toBe(false);
    // The voice still says that it muted, and the card says Muted while it does (SE-6).
    const telling = play(muted.state, [created(keyOf(muted), "r2"), sound("started", "r2")]);
    expect(telling.state.phase).toEqual({ kind: "live", muted: true, activity: "speaking" });
    const views = telling.effects.flatMap((effect) => (effect.type === "window.signal" && effect.signal.kind === "view" ? [effect.signal.view] : []));
    expect(views.map(cardTitle)).toEqual(["Voice Pilot · Muted"]);
  });

  it("M-1: mute by voice in a session already muted tells the window nothing new", () => {
    const already = play(called.state, [{ type: "intent", at: 15, seq: 1, action: "mute" }]).state;
    const muted = play(already, [{ type: "tool.done", at: 20, callId: "c1", output: "{}", control: "mute" }]);
    expect(muted.effects.some((effect) => effect.type === "window.signal")).toBe(false);
    expect(muted.state.phase).toMatchObject({ kind: "live", muted: true });
  });

  it("an answer for a tool that is not running changes nothing, and ends nothing", () => {
    const out = step(greeted, { type: "tool.done", at: 20, callId: "c7", output: "{}", control: "end" });
    expect(out.state).toBe(greeted);
    expect(out.effects).toEqual([]);
  });
});

describe("talking over the voice: held first, decided after", () => {
  /** The reply to the user's question is sounding in the window. */
  const sounding = play(asked.state, [created(askedKey, "r1"), sound("started", "r1", 20, 20, "item_1")]).state;
  const began = (itemId: string, at = 100): Event => svc("input_audio_buffer.speech_started", { item_id: itemId }, at);
  const stopped = (itemId: string, at = 200): Event => svc("input_audio_buffer.speech_stopped", { item_id: itemId }, at);
  const committed = (itemId: string, at = 210): Event => svc("input_audio_buffer.committed", { item_id: itemId }, at);
  const failed = (itemId: string, at = 300): Event => svc("conversation.item.input_audio_transcription.failed", { item_id: itemId }, at);
  /** What the window was told to do with a reply's sound, oldest first. */
  const told = (out: Played): string[] => {
    return out.effects.flatMap((effect) => (effect.type === "sound.hold" || effect.type === "sound.resume" || effect.type === "sound.cut" ? [`${effect.type} ${effect.responseId}`] : []));
  };
  const PAUSED = "Paused for a sound that was not speech";
  const speaking: Phase = { kind: "live", muted: false, activity: "speaking" };
  const listening: Phase = { kind: "live", muted: false, activity: "listening" };

  it("N-2: speech that begins while a reply sounds holds it once, and the card never says Speaking while it is held", () => {
    const held = play(sounding, [began("i2")]);
    expect(told(held)).toEqual(["sound.hold r1"]);
    expect(held.state.held).toEqual({ itemId: "i2", key: askedKey });
    expect(held.state.phase).toEqual({ kind: "live", muted: false, activity: "hearing-you" });
    // Heard to stop and committed, its words still to come: the reply is silent in the window.
    const quiet = play(held.state, [stopped("i2"), committed("i2")]);
    expect(told(quiet)).toEqual([]);
    expect(quiet.state.phase).toEqual(listening);
    // A held reply is still the active one, and nothing is cancelled or asked for.
    expect(quiet.state.speech.activeKey).toBe(askedKey);
    expect(quiet.effects.filter((effect) => effect.type === "service.send")).toEqual([]);
  });

  it.each<[string, string, string | null]>([
    ["nothing", "", null],
    ["a filler sound", "Um.", "Um."],
  ])("N-2: its words are %s: the reply goes on where it was held, and can still be heard to its end", (_, words, text) => {
    const out = play(sounding, [began("i2"), stopped("i2"), committed("i2"), wrote("i2", words, 300)]);
    expect(told(out)).toEqual(["sound.hold r1", "sound.resume r1"]);
    expect(out.state.held).toBeNull();
    expect(out.state.phase).toEqual(speaking);
    // N-1: the sound leaves the conversation as any noise does, and nothing is asked for.
    expect(out.effects.flatMap((effect) => (effect.type === "service.send" ? [effect.event] : []))).toEqual([{ type: "conversation.item.delete", item_id: "i2" }]);
    expect(out.state.openRequest).toBeNull();
    expect(out.effects.filter((effect) => effect.type === "log")).toEqual([{ type: "log", kind: "ignored", title: PAUSED, text }]);

    const over = play(out.state, [done("r1", "completed", 400), sound("ended", "r1", 500, 4_000, "item_1")]);
    expect(heardToItsEnd(over.state.speech.byKey[askedKey])).toBe(true);
    expect(over.state.phase).toEqual(listening);
  });

  it("N-2: its words are real: the reply is cut and cancelled, cut back to what was played, and the words get their reply", () => {
    const out = play(sounding, [began("i2"), stopped("i2"), committed("i2"), wrote("i2", "Stop.", 300)]);
    expect(told(out)).toEqual(["sound.hold r1", "sound.cut r1"]);
    expect(sent(out, "response.cancel")).toEqual([{ type: "response.cancel", response_id: "r1" }]);
    expect(out.state.held).toBeNull();
    expect(out.state.speech.byKey[askedKey].cut).toBe(true);
    expect(out.state.phase).toEqual(listening);
    expect(out.effects.filter((effect) => effect.type === "log")).toEqual([
      { type: "log", kind: "heard", title: "Heard", text: "Stop." },
      { type: "log", kind: "heard", title: "Stopped for what was said", text: null },
    ]);
    // The service has not reported the cancelled reply done yet: the reply to the user's words waits for that.
    expect(creates(out)).toHaveLength(0);

    const answered = play(out.state, [sound("cut", "r1", 310, 4_448, "item_1"), done("r1", "cancelled", 320)]);
    expect(sent(answered, "conversation.item.truncate")).toEqual([{ type: "conversation.item.truncate", item_id: "item_1", content_index: 0, audio_end_ms: 4_448 }]);
    expect(answered.state.speech.byKey[keyOf(answered)]).toMatchObject({ purpose: "request", requestId: 2, retries: 0 });
    expect(heardToItsEnd(answered.state.speech.byKey[askedKey])).toBe(false);
    // Heard in part, it is not said again.
    expect(answered.state.waitingReplies).toEqual([]);
  });

  it("N-2: a reply the service already reported done is cut without a cancel", () => {
    const reported = play(sounding, [done("r1")]).state;
    const out = play(reported, [began("i2"), committed("i2"), wrote("i2", "Stop.", 300), sound("cut", "r1", 310, 900, "item_1")]);
    expect(told(out)).toEqual(["sound.hold r1", "sound.cut r1"]);
    expect(sent(out, "response.cancel")).toEqual([]);
    expect(heardToItsEnd(out.state.speech.byKey[askedKey])).toBe(false);
    expect(out.state.speech.byKey[keyOf(out)]).toMatchObject({ purpose: "request", requestId: 2 });
  });

  it("N-3: words that could not be written down, or did not arrive in time, count as the user's: the reply is cut", () => {
    const held = play(sounding, [began("i2", 100), stopped("i2", 200), committed("i2", 210)]);
    const unwritten = play(held.state, [failed("i2")]);
    expect(told(unwritten)).toEqual(["sound.cut r1"]);
    expect(sent(unwritten, "response.cancel")).toHaveLength(1);
    expect(unwritten.state.held).toBeNull();

    expect(nextWake(held.state)).toBe(210 + WORDS_TIMEOUT_MS);
    const late = play(held.state, [{ type: "tick", at: 210 + WORDS_TIMEOUT_MS }]);
    expect(told(late)).toEqual(["sound.cut r1"]);
    expect(late.state.held).toBeNull();
  });

  it("a false start resumes: speech that stopped and was never committed", () => {
    const held = play(sounding, [began("i2", 100), stopped("i2", 200)]);
    expect(nextWake(held.state)).toBe(200 + COMMIT_GRACE_MS);
    const out = play(held.state, [{ type: "tick", at: 200 + COMMIT_GRACE_MS }]);
    expect(told(out)).toEqual(["sound.resume r1"]);
    expect(out.state.held).toBeNull();
    expect(out.state.phase).toEqual(speaking);
    expect(out.effects.filter((effect) => effect.type === "log")).toEqual([{ type: "log", kind: "ignored", title: PAUSED, text: null }]);
    expect(out.effects.filter((effect) => effect.type === "service.send")).toEqual([]);
  });

  it("a hold cannot outlive the deadlines of the speech that caused it", () => {
    // Speech with neither a stop nor a commit is let go after two minutes, and the reply with it.
    const endless = play(sounding, [began("i2", 100), { type: "alive", at: 100 + SPEECH_END_TIMEOUT_MS - 10 }]);
    expect(nextWake(endless.state)).toBe(100 + SPEECH_END_TIMEOUT_MS);
    const released = play(endless.state, [{ type: "tick", at: 100 + SPEECH_END_TIMEOUT_MS }]);
    expect(told(released)).toEqual(["sound.resume r1"]);
    expect(released.state.held).toBeNull();

    // Whatever the service goes on to tell or not: a held session's next deadline is the held speech's own.
    const waits: Array<[Event[], number]> = [
      [[began("i2", 100)], 100 + SPEECH_END_TIMEOUT_MS],
      [[began("i2", 100), stopped("i2", 200)], 200 + COMMIT_GRACE_MS],
      [[began("i2", 100), stopped("i2", 200), committed("i2", 210)], 210 + WORDS_TIMEOUT_MS],
      [[began("i2", 100), committed("i2", 210), began("i3", 220), wrote("i2", "Um.", 230)], 220 + SPEECH_END_TIMEOUT_MS],
    ];
    for (const [events, deadline] of waits) {
      const held = play(sounding, [...events, { type: "alive", at: deadline - 10 }]);
      expect(held.state.held).not.toBeNull();
      expect(nextWake(held.state)).toBe(deadline);
      expect(play(held.state, [{ type: "tick", at: deadline }]).state.held).toBeNull();
    }
  });

  it("speech that begins before the service named the reply: the hold goes out when it does", () => {
    const early = play(asked.state, [began("i2")]);
    expect(told(early)).toEqual([]);
    expect(early.state.held).toEqual({ itemId: "i2", key: askedKey });
    const named = play(early.state, [created(askedKey, "r1", 110)]);
    expect(told(named)).toEqual(["sound.hold r1"]);
    // Reported created a second time, it is not held a second time.
    expect(told(play(named.state, [created(askedKey, "r1", 120)]))).toEqual([]);

    // A sound that proved to be noise before the reply had a name: nothing was held, so nothing is resumed,
    // and the log, which marks every hold, says only that a sound was ignored.
    const noise = play(early.state, [committed("i2"), wrote("i2", "Hm.", 300)]);
    expect(told(noise)).toEqual([]);
    expect(noise.state.held).toBeNull();
    expect(logged(noise, "ignored")).toEqual([{ type: "log", kind: "ignored", title: "Ignored", text: "Hm." }]);
    expect(told(play(noise.state, [created(askedKey, "r1", 310)]))).toEqual([]);
    // A false start then is let go without a word, as when nothing is being said.
    const start = play(early.state, [stopped("i2", 200), { type: "tick", at: 200 + COMMIT_GRACE_MS }]);
    expect(start.state.held).toBeNull();
    expect(start.effects.filter((effect) => effect.type === "log")).toEqual([]);
    // Named meanwhile, the window was told: the noise is logged as what paused the voice.
    expect(logged(play(named.state, [committed("i2"), wrote("i2", "Hm.", 300)]), "ignored")).toEqual([{ type: "log", kind: "ignored", title: PAUSED, text: "Hm." }]);
  });

  it("N-1: a reply cut before any of its sound was heard by nobody: its request is opened again, and one reply answers both", () => {
    const made = play(asked.state, [created(askedKey, "r1")]).state;
    const out = play(made, [began("i2"), committed("i2"), wrote("i2", "And the tests?", 300)]);
    expect(told(out)).toEqual(["sound.hold r1", "sound.cut r1"]);
    expect(sent(out, "response.cancel")).toEqual([{ type: "response.cancel", response_id: "r1" }]);
    expect(creates(out)).toHaveLength(0);
    // What the user said meanwhile joined the request, so the reply that waited for it alone is gone.
    expect(out.state.openRequest).toEqual({ id: 1, itemIds: ["i1", "i2"] });
    expect(out.state.waitingReplies).toEqual([{ key: expect.any(String), purpose: "request", requestId: 1, retries: 1 }]);

    // The relay answers that nothing was played, and the service that the reply was cancelled.
    const again = play(out.state, [sound("cut", "r1", 310, 0, null), done("r1", "cancelled", 320)]);
    expect(sent(again, "conversation.item.truncate")).toEqual([]);
    expect(again.state.speech.byKey[keyOf(again)]).toMatchObject({ purpose: "request", requestId: 1, retries: 1 });
    expect(again.state.waitingReplies).toEqual([]);
    expect(again.state.openRequest).toBeNull();
    // The service's report of the cancelled reply does not ask for it a second time, however often it comes.
    expect(creates(play(again.state, [done("r1", "cancelled", 330)]))).toHaveLength(0);
    // What is said after that is the next request.
    expect(play(again.state, [committed("i3", 400)]).state.openRequest).toEqual({ id: 3, itemIds: ["i3"] });
  });

  it("N-1: speech that began before the reply was created, and was written down first, cuts it at its creation", () => {
    const waiting = play(asked.state, [began("i2"), committed("i2"), wrote("i2", "And the tests?", 300)]);
    // The reply has no name to cut or cancel it by yet.
    expect(told(waiting)).toEqual([]);
    expect(waiting.state.held).not.toBeNull();
    const out = play(waiting.state, [created(askedKey, "r1", 310)]);
    expect(told(out)).toEqual(["sound.hold r1", "sound.cut r1"]);
    expect(sent(out, "response.cancel")).toEqual([{ type: "response.cancel", response_id: "r1" }]);
    const again = play(out.state, [sound("cut", "r1", 315), done("r1", "cancelled", 320)]);
    expect(again.state.speech.byKey[keyOf(again)]).toMatchObject({ purpose: "request", requestId: 1, retries: 1 });
    expect(again.state.waitingReplies).toEqual([]);
  });

  it("a reply cut before its sound counts toward the same limit as one the service ended before its sound", () => {
    const once = play(asked.state, [created(askedKey, "r1"), done("r1", "cancelled"), sound("cut", "r1")]);
    const twice = play(once.state, [created(keyOf(once), "r2"), done("r2", "cancelled"), sound("cut", "r2")]);
    const third = play(twice.state, [created(keyOf(twice), "r3")]).state;
    const out = play(third, [began("i2"), committed("i2"), wrote("i2", "Never mind.", 300), sound("cut", "r3", 310), done("r3", "cancelled", 320)]);
    expect(logged(out, "error")).toEqual([{ type: "log", kind: "error", title: "A reply was dropped", text: expect.stringContaining("3 times") }]);
    // What the user said is answered all the same.
    expect(out.state.speech.byKey[keyOf(out)]).toMatchObject({ purpose: "request", requestId: 2, retries: 0 });
  });

  it("a second stretch of speech while the first's words are awaited: the hold stands until the last verdict", () => {
    const two = play(sounding, [began("i2", 100), committed("i2", 110), began("i3", 120)]);
    expect(told(two)).toEqual(["sound.hold r1"]);
    const first = play(two.state, [wrote("i2", "Um.", 130)]);
    expect(told(first)).toEqual([]);
    expect(first.state.held).not.toBeNull();

    // Noise, then noise: resumed once, and each sound has its entry.
    const noise = play(first.state, [committed("i3", 140), wrote("i3", "Hm.", 150)]);
    expect(told(noise)).toEqual(["sound.resume r1"]);
    expect([...logged(first, "ignored"), ...logged(noise, "ignored")].map((entry) => [entry.title, entry.text])).toEqual([[PAUSED, "Um."], [PAUSED, "Hm."]]);
    // Noise, then words: cut.
    const words = play(first.state, [committed("i3", 140), wrote("i3", "Stop.", 150)]);
    expect(told(words)).toEqual(["sound.cut r1"]);
    expect(words.state.held).toBeNull();
    // Noise, then a false start: resumed when that is let go.
    const start = play(first.state, [stopped("i3", 140), { type: "tick", at: 140 + COMMIT_GRACE_MS }]);
    expect(told(start)).toEqual(["sound.resume r1"]);

    // The later stretch written down first, as the user's: cut at once, and the first one's noise is ignored as any other.
    const swapped = play(two.state, [committed("i3", 140), wrote("i3", "Stop.", 150)]);
    expect(told(swapped)).toEqual(["sound.cut r1"]);
    const after = play(swapped.state, [wrote("i2", "Um.", 160)]);
    expect(told(after)).toEqual([]);
    expect(logged(after, "ignored")).toEqual([{ type: "log", kind: "ignored", title: "Ignored", text: "Um." }]);
  });

  it("a held reply that ends some other way, or is refused, leaves nothing held", () => {
    // The service failed it: what the window kept of it is dropped.
    const failure = svc("response.done", { response: { id: "r1", status: "failed", status_details: { error: { message: "Too many requests." } } } }, 150);
    const gone = play(sounding, [began("i2"), failure]);
    expect(told(gone)).toEqual(["sound.hold r1", "sound.cut r1"]);
    expect(gone.state.held).toBeNull();
    expect(told(play(gone.state, [committed("i2"), wrote("i2", "Um.", 300)]))).toEqual([]);

    // Reported cut by the relay, which the session never asked for: the same, and the hold does not stand on.
    const stray = play(sounding, [began("i2"), sound("cut", "r1", 150, 600, "item_1")]);
    expect(told(stray)).toEqual(["sound.hold r1", "sound.cut r1"]);
    expect(stray.state.held).toBeNull();

    // It only called a tool, and made no sound: the window is let go.
    const silent = play(asked.state, [created(askedKey, "r1"), began("i2"), toolCall("r1", "c1", "briefing"), done("r1", "completed", 150)]);
    expect(told(silent)).toEqual(["sound.hold r1", "sound.resume r1"]);
    expect(silent.state.held).toBeNull();

    // Refused before it had a name: no window was told anything.
    const refused = play(asked.state, [began("i2"), svc("error", { error: { code: "invalid_value", event_id: askedKey, message: "Invalid value." } }, 150)]);
    expect(told(refused)).toEqual([]);
    expect(refused.state.held).toBeNull();
  });

  it("speech holds nothing when no reply is active, or when the active one was cut or its sound has ended", () => {
    expect(play(greeted, [began("i1")]).state.held).toBeNull();
    const cut = play(sounding, [began("i2"), committed("i2"), wrote("i2", "Stop.", 300), began("i3", 310)]);
    expect(cut.state.speech.activeKey).toBe(askedKey);
    expect(cut.state.held).toBeNull();
    expect(told(cut)).toEqual(["sound.hold r1", "sound.cut r1"]);
    const ended = play(sounding, [sound("ended", "r1", 90, 4_000, "item_1"), began("i2")]);
    expect(ended.state.speech.activeKey).toBe(askedKey);
    expect(ended.state.held).toBeNull();
    expect(told(ended)).toEqual([]);
  });

  it("only one hold at a time: speech that begins while a hold stands changes nothing yet", () => {
    const held = play(sounding, [began("i2", 100), stopped("i2", 110)]);
    const more = play(held.state, [began("i3", 120)]);
    expect(told(more)).toEqual([]);
    expect(more.state.held).toEqual(held.state.held);
  });
  describe("the cut is told to the service before the next reply", () => {
    /** The reply was reported done while it sounded; then the user's words cut it, so it is over at once. */
    const cut = play(sounding, [done("r1", "completed", 50), began("i2"), committed("i2"), wrote("i2", "Stop.", 300)]);
    const order = (out: Played): string[] => out.effects.flatMap((effect) => (effect.type === "service.send" ? [String(effect.event.type)] : []));

    it("no reply is asked for until the relay has said how much was played: then the cut goes out first, in the same step", () => {
      expect(told(cut)).toEqual(["sound.hold r1", "sound.cut r1"]);
      expect(cut.state.speech.activeKey).toBeNull();
      expect(creates(cut)).toHaveLength(0);
      const answered = play(cut.state, [sound("cut", "r1", 310, 4_448.7, "item_1")]);
      expect(order(answered)).toEqual(["conversation.item.truncate", "response.create"]);
      // Never a fraction of a millisecond: the service refuses it.
      expect(sent(answered, "conversation.item.truncate")).toEqual([{ type: "conversation.item.truncate", item_id: "item_1", content_index: 0, audio_end_ms: 4_448 }]);
      expect(answered.state.speech.byKey[keyOf(answered)]).toMatchObject({ purpose: "request", requestId: 2 });
    });

    it("a reply the service is still to report done waits for both, in either order", () => {
      const making = play(sounding, [began("i2"), committed("i2"), wrote("i2", "Stop.", 300)]);
      const relayFirst = play(making.state, [sound("cut", "r1", 310, 900, "item_1")]);
      expect(order(relayFirst)).toEqual(["conversation.item.truncate"]);
      expect(creates(play(relayFirst.state, [done("r1", "cancelled", 320)]))).toHaveLength(1);
      const serviceFirst = play(making.state, [done("r1", "cancelled", 310)]);
      expect(creates(serviceFirst)).toHaveLength(0);
      expect(order(play(serviceFirst.state, [sound("cut", "r1", 320, 900, "item_1")]))).toEqual(["conversation.item.truncate", "response.create"]);
    });

    it("a relay that does not answer holds the next reply for a second and a half: then it is asked for without the cut, logged once", () => {
      expect(CUT_ANSWER_MS).toBe(1_500);
      expect(nextWake(cut.state)).toBe(300 + CUT_ANSWER_MS);
      expect(step(cut.state, { type: "tick", at: 300 + CUT_ANSWER_MS - 1 }).state).toBe(cut.state);
      const late = play(cut.state, [{ type: "tick", at: 300 + CUT_ANSWER_MS }]);
      expect(order(late)).toEqual(["response.create"]);
      expect(logged(late, "error")).toEqual([{ type: "log", kind: "error", title: "The window did not say how much of a reply it played", text: expect.stringContaining("1.5 seconds") }]);
      expect(nextWake(late.state)).not.toBe(300 + CUT_ANSWER_MS);
      expect(logged(play(late.state, [{ type: "tick", at: 300 + 2 * CUT_ANSWER_MS }]), "error")).toEqual([]);
    });

    it("a held reply the service ended is dropped in the window too, and the next reply waits for that answer as well", () => {
      const ended = play(sounding, [began("i2"), done("r1", "cancelled", 150), committed("i2"), wrote("i2", "Stop.", 300)]);
      expect(told(ended)).toEqual(["sound.hold r1", "sound.cut r1"]);
      expect(creates(ended)).toHaveLength(0);
      expect(order(play(ended.state, [sound("cut", "r1", 310, 900, "item_1")]))).toEqual(["conversation.item.truncate", "response.create"]);
    });

    it("a cut the relay reports unasked is its answer already: nothing waits for another", () => {
      const stray = play(sounding, [done("r1", "completed", 50), began("i2"), sound("cut", "r1", 150, 600, "item_1"), committed("i2"), wrote("i2", "Stop.", 300)]);
      expect(told(stray)).toEqual(["sound.hold r1", "sound.cut r1"]);
      expect(creates(stray)).toHaveLength(1);
    });
  });
});

describe("words said before an answer was heard", () => {
  const began = (itemId: string, at = 100): Event => svc("input_audio_buffer.speech_started", { item_id: itemId }, at);
  const committed = (itemId: string, at = 210): Event => svc("input_audio_buffer.committed", { item_id: itemId }, at);
  const answer = (callId: string, at = 250, control: "end" | null = null): Event => ({ type: "tool.done", at, callId, output: '{"information":"x"}', control });
  /** The relay's and the service's answers to a cut: how much was played, and the reply's end. */
  const cutAnswered = (id: string, at = 310, playedMs = 0, itemId: string | null = null): Event[] => [sound("cut", id, at, playedMs, itemId), done(id, "cancelled", at + 10)];
  const told = (out: Played): string[] => {
    return out.effects.flatMap((effect) => (effect.type === "sound.hold" || effect.type === "sound.resume" || effect.type === "sound.cut" ? [`${effect.type} ${effect.responseId}`] : []));
  };
  /** The reply to the user's question called a tool and was reported done: the tool is running. */
  const called = play(asked.state, [created(askedKey, "r1"), toolCall("r1", "c1", "briefing"), done("r1")]).state;
  /** The tool answered and its follow-up was asked for. */
  const followUp = play(called, [answer("c1", 20)]);
  /** The tool was end_session: the follow-up is the goodbye. */
  const bye = play(asked.state, [created(askedKey, "r1"), toolCall("r1", "c1", "end_session"), done("r1"), answer("c1", 20, "end")]);
  const closes = (out: Played): boolean => out.effects.some((effect) => effect.type === "service.close");

  describe("while a request's tools run, or their follow-up has not been asked for", () => {
    /** Speech began while the reply was being made, which then proved to be a tool call; the tool answered while the user still spoke. */
    const spoke = play(asked.state, [created(askedKey, "r1"), began("i2"), toolCall("r1", "c1", "briefing"), done("r1", "completed", 150), answer("c1", 160)]);

    it("the follow-up is not asked for while the user is talking, or while a committed stretch awaits its words", () => {
      // The reply made no sound, so the window is let go; the tool's answer goes into the conversation at once.
      expect(told(spoke)).toEqual(["sound.hold r1", "sound.resume r1"]);
      expect(sent(spoke, "conversation.item.create")).toHaveLength(1);
      expect(creates(spoke)).toHaveLength(0);
      const awaited = play(spoke.state, [committed("i2")]);
      expect(creates(awaited)).toHaveLength(0);
      expect(awaited.state.waitingReplies.map((reply) => reply.purpose)).toEqual(["after-tool"]);
      // The words' deadline bounds the wait: the stretch then counts as the user's, and joins the request.
      expect(nextWake(awaited.state)).toBe(210 + WORDS_TIMEOUT_MS);
      const late = play(awaited.state, [{ type: "alive", at: 210 + WORDS_TIMEOUT_MS - 1 }, { type: "tick", at: 210 + WORDS_TIMEOUT_MS }]);
      expect(late.state.speech.byKey[keyOf(late)]).toMatchObject({ purpose: "after-tool", requestId: 1 });
      expect(late.state.answering).toEqual({ id: 1, itemIds: ["i1", "i2"] });
    });

    it("the user's words join the request, and one reply is asked for: the follow-up, with the tools", () => {
      const joined = play(spoke.state, [committed("i2"), wrote("i2", "Never mind, stop.", 300)]);
      const asking = creates(joined);
      expect(asking).toHaveLength(1);
      // The follow-up answers the user's request, so it may use a tool again.
      expect(asking[0].response).toEqual({ metadata: { vp: asking[0].event_id } });
      expect(joined.state.speech.byKey[asking[0].event_id]).toMatchObject({ purpose: "after-tool", requestId: 1 });
      expect(joined.state.answering).toEqual({ id: 1, itemIds: ["i1", "i2"] });
      expect(joined.state.openRequest).toBeNull();
      expect(joined.state.waitingReplies).toEqual([]);
      // No second reply for the newer words: once the follow-up was heard nothing more is asked for.
      const heardOut = play(joined.state, spoken(asking[0].event_id, "r2", "All right."));
      expect(creates(heardOut)).toHaveLength(0);
      expect(heardOut.state.waitingReplies).toEqual([]);
      // What is said after that is the next request.
      expect(play(heardOut.state, [committed("i3", 900)]).state.openRequest).toEqual({ id: 3, itemIds: ["i3"] });
    });

    it("words that are noise change nothing: the follow-up answers the request as usual", () => {
      const noise = play(spoke.state, [committed("i2"), wrote("i2", "Um.", 300)]);
      expect(sent(noise, "conversation.item.delete")).toEqual([{ type: "conversation.item.delete", item_id: "i2" }]);
      expect(noise.state.speech.byKey[keyOf(noise)]).toMatchObject({ purpose: "after-tool", requestId: 1 });
      expect(noise.state.answering).toEqual({ id: 1, itemIds: ["i1"] });
      // A false start is no words either.
      const start = play(spoke.state, [svc("input_audio_buffer.speech_stopped", { item_id: "i2" }, 200), { type: "tick", at: 200 + COMMIT_GRACE_MS }]);
      expect(start.state.speech.byKey[keyOf(start)]).toMatchObject({ purpose: "after-tool", requestId: 1 });
    });

    it("words that arrive while the reply that called the tool is still being made cut it, and the follow-up answers both", () => {
      const cut = play(asked.state, [created(askedKey, "r1"), began("i2"), toolCall("r1", "c1", "briefing"), committed("i2"), wrote("i2", "And the tests?", 300)]);
      expect(told(cut)).toEqual(["sound.hold r1", "sound.cut r1"]);
      expect(sent(cut, "response.cancel")).toEqual([{ type: "response.cancel", response_id: "r1" }]);
      // The tool it called is running and will be followed up: the reply is not asked for again.
      const over = play(cut.state, cutAnswered("r1"));
      expect(creates(over)).toHaveLength(0);
      expect(over.state.waitingReplies).toEqual([]);
      const answered = play(over.state, [answer("c1", 400)]);
      expect(answered.state.speech.byKey[keyOf(answered)]).toMatchObject({ purpose: "after-tool", requestId: 1 });
      expect(answered.state.answering).toEqual({ id: 1, itemIds: ["i1", "i2"] });
      expect(creates(play(answered.state, spoken(keyOf(answered), "r2")))).toHaveLength(0);
    });

    it("the same when the speech begins during the tool's run, where nothing is held", () => {
      const during = play(called, [began("i2"), committed("i2"), wrote("i2", "And the tests?", 220)]);
      expect(told(during)).toEqual([]);
      // The words wait for the tool: they get no reply of their own.
      expect(creates(during)).toHaveLength(0);
      expect(during.state.waitingReplies).toEqual([]);
      const answered = play(during.state, [answer("c1")]);
      expect(answered.state.speech.byKey[keyOf(answered)]).toMatchObject({ purpose: "after-tool", requestId: 1 });
      expect(answered.state.answering).toEqual({ id: 1, itemIds: ["i1", "i2"] });
      expect(creates(play(answered.state, spoken(keyOf(answered), "r2")))).toHaveLength(0);

      // The tool answers first, the words after: the follow-up waits for them.
      const first = play(called, [began("i2"), answer("c1", 150), committed("i2")]);
      expect(creates(first)).toHaveLength(0);
      const then = play(first.state, [wrote("i2", "And the tests?", 300)]);
      expect(then.state.speech.byKey[keyOf(then)]).toMatchObject({ purpose: "after-tool", requestId: 1 });
      expect(then.state.answering).toEqual({ id: 1, itemIds: ["i1", "i2"] });
    });

    it("the same when several tools ran: one follow-up, once the last has answered", () => {
      const both = play(asked.state, [created(askedKey, "r1"), toolCall("r1", "c1", "briefing"), toolCall("r1", "c2", "waiting"), done("r1")]);
      const one = play(both.state, [answer("c2", 20), ...said("i2", "And the tests?", 30)]);
      expect(creates(one)).toHaveLength(0);
      const last = play(one.state, [answer("c1", 40)]);
      expect(last.state.speech.byKey[keyOf(last)]).toMatchObject({ purpose: "after-tool", requestId: 1 });
      expect(last.state.answering).toEqual({ id: 1, itemIds: ["i1", "i2"] });
      expect(creates(play(last.state, spoken(keyOf(last), "r2")))).toHaveLength(0);
    });

    it("a reply that already waited for the newer words alone goes when the follow-up takes them", () => {
      // The reply is sounding and the words come with no start told, so nothing holds it: their reply waits its turn.
      const waiting = play(asked.state, [created(askedKey, "r1"), sound("started", "r1"), ...heard("i2", "And the tests?"), toolCall("r1", "c1", "briefing")]);
      expect(waiting.state.waitingReplies.map((reply) => reply.purpose)).toEqual(["request"]);
      const over = play(waiting.state, [done("r1"), sound("ended", "r1")]);
      expect(creates(over)).toHaveLength(0);
      const answered = play(over.state, [answer("c1")]);
      expect(answered.state.speech.byKey[keyOf(answered)]).toMatchObject({ purpose: "after-tool", requestId: 1 });
      expect(answered.state.waitingReplies).toEqual([]);
      expect(answered.state.openRequest).toBeNull();
    });
  });

  describe("a reply the user's words cut before any of its sound", () => {
    it("a follow-up is not asked for again by itself: its request is open again with the newer words, and one reply answers all", () => {
      const first = keyOf(followUp);
      const cut = play(followUp.state, [created(first, "r2"), began("i2"), committed("i2"), wrote("i2", "And the tests?", 300)]);
      expect(told(cut)).toEqual(["sound.hold r2", "sound.cut r2"]);
      expect(sent(cut, "response.cancel")).toEqual([{ type: "response.cancel", response_id: "r2" }]);
      expect(cut.state.openRequest).toEqual({ id: 1, itemIds: ["i1", "i2"] });
      expect(cut.state.waitingReplies).toEqual([{ key: expect.any(String), purpose: "request", requestId: 1, retries: 1 }]);

      const again = play(cut.state, cutAnswered("r2"));
      const asking = creates(again);
      expect(asking).toHaveLength(1);
      // It answers the request, the tool's result and the newer words together, and may use a tool again.
      expect(asking[0].response).toEqual({ metadata: { vp: asking[0].event_id } });
      expect(again.state.speech.byKey[asking[0].event_id]).toMatchObject({ purpose: "request", requestId: 1 });
      expect(again.state.answering).toEqual({ id: 1, itemIds: ["i1", "i2"] });
      expect(again.state.waitingReplies).toEqual([]);
      expect(creates(play(again.state, spoken(asking[0].event_id, "r3")))).toHaveLength(0);
    });

    it("a follow-up that took the user's words with it gives them back to the request when it is cut", () => {
      const joined = play(called, [...said("i2", "And the tests?", 30), answer("c1", 40)]);
      const cut = play(joined.state, [created(keyOf(joined), "r2", 50), began("i3"), committed("i3"), wrote("i3", "Only the failing ones.", 300)]);
      expect(cut.state.openRequest).toEqual({ id: 1, itemIds: ["i1", "i2", "i3"] });
      expect(play(cut.state, cutAnswered("r2")).state.answering).toEqual({ id: 1, itemIds: ["i1", "i2", "i3"] });
    });

    it("a request's own reply the same: one reply answers the request and the newer words", () => {
      const cut = play(asked.state, [created(askedKey, "r1"), began("i2"), committed("i2"), wrote("i2", "And the tests?", 300), ...cutAnswered("r1")]);
      expect(creates(cut)).toHaveLength(1);
      expect(cut.state.answering).toEqual({ id: 1, itemIds: ["i1", "i2"] });
      expect(cut.state.waitingReplies).toEqual([]);
    });

    it("a reply to a tool nobody asked for is let go, and the user's words are answered", () => {
      const outside = play(greeting.state, [created(keyOf(greeting), "rg"), sound("started", "rg"), toolCall("rg", "c0", "briefing"), done("rg"), sound("ended", "rg")]);
      const cut = play(outside.state, [created(keyOf(outside), "r0"), ...said("i1", "What is waiting on me?", 300), ...cutAnswered("r0")]);
      expect(cut.state.speech.byKey[keyOf(cut)]).toMatchObject({ purpose: "request", requestId: 1 });
      expect(cut.state.waitingReplies).toEqual([]);
    });

    it("the service ending a follow-up by itself is another matter: that one is asked for again", () => {
      const again = play(followUp.state, [created(keyOf(followUp), "r2"), done("r2", "cancelled"), sound("cut", "r2")]);
      expect(again.state.speech.byKey[keyOf(again)]).toMatchObject({ purpose: "after-tool", requestId: 1, retries: 1 });
    });
  });

  describe("the greeting", () => {
    const first = keyOf(greeting);
    /** The user spoke as the greeting was being made: it was cut before its sound, and the service reported it cancelled. */
    const cut = play(greeting.state, [created(first, "rg"), began("i1"), committed("i1"), wrote("i1", "What is waiting on me?", 300), ...cutAnswered("rg")]);

    it("cut before its sound by the user's words, it goes behind the reply to those words and is said once", () => {
      expect(told(cut)).toEqual(["sound.hold rg", "sound.cut rg"]);
      // The words are answered first.
      expect(cut.state.speech.byKey[keyOf(cut)]).toMatchObject({ purpose: "request", requestId: 1 });
      expect(cut.state.waitingReplies).toEqual([{ key: expect.any(String), purpose: "greeting", requestId: null, retries: 1 }]);
      expect(cut.state.greeting).toBe("asked");

      const after = play(cut.state, spoken(keyOf(cut), "r1", "Two threads wait."));
      const greeted = creates(after);
      expect(greeted).toHaveLength(1);
      expect(greeted[0].event_id).not.toBe(first);
      expect(greeted[0].response).toMatchObject({ tool_choice: "none", instructions: expect.stringContaining("FACTS") });
      const said = play(after.state, spoken(greeted[0].event_id, "rg2", "Hello."));
      expect(said.state.greeting).toBe("said");
      expect(creates(said)).toHaveLength(0);
      expect(said.state.waitingReplies).toEqual([]);
    });

    it("one the service ended before its sound waits the same way while the user's words await their answer", () => {
      const ended = play(greeting.state, [created(first, "rg"), began("i1"), done("rg", "cancelled", 150), sound("cut", "rg", 160), committed("i1")]);
      // Asked for again first, as any reply the service ended; but not before the words that are on their way.
      expect(ended.state.waitingReplies).toEqual([{ key: expect.any(String), purpose: "greeting", requestId: null, retries: 1 }]);
      expect(creates(ended)).toHaveLength(0);
      const words = play(ended.state, [wrote("i1", "What is waiting on me?", 300)]);
      expect(words.state.speech.byKey[keyOf(words)]).toMatchObject({ purpose: "request", requestId: 1 });
      expect(play(ended.state, [wrote("i1", "Hm.", 300)]).state.speech.activeKey).toBe(ended.state.waitingReplies[0].key);
    });

    it("it is never said before an answer the user waits for, also when that answer is cut in its sound", () => {
      const stopped = play(cut.state, [created(keyOf(cut), "r1", 400), sound("started", "r1", 410, 20, "item_1"), ...said("i2", "Stop.", 500), ...cutAnswered("r1", 510, 300, "item_1")]);
      expect(stopped.state.speech.byKey[keyOf(stopped)]).toMatchObject({ purpose: "request", requestId: 2 });
      expect(stopped.state.waitingReplies.map((reply) => reply.purpose)).toEqual(["greeting"]);
    });

    it("cut again the same way it keeps its limit: the third time it is dropped, with one entry in the log", () => {
      let out = cut;
      const greetings: string[] = [];
      const errors: Array<string | null> = [];
      for (let n = 1; n <= 3; n += 1) {
        // The reply to the user's words is heard, and the next thing asked for is the greeting, if it still is.
        const next = play(out.state, spoken(keyOf(out), `a${n}`));
        if (creates(next).length === 0) break;
        expect(next.state.speech.byKey[keyOf(next)].purpose).toBe("greeting");
        greetings.push(keyOf(next));
        out = play(next.state, [created(keyOf(next), `g${n}`), ...said(`j${n}`, "And the tests?"), ...cutAnswered(`g${n}`)]);
        errors.push(...logged(out, "error").map((entry) => entry.title));
        expect(out.state.speech.byKey[keyOf(out)].purpose).toBe("request");
      }
      expect(UNHEARD_RETRIES).toBe(2);
      expect(greetings).toHaveLength(2);
      expect(errors).toEqual(["A reply was dropped"]);
      expect(out.state.waitingReplies).toEqual([]);
    });
  });

  describe("a goodbye", () => {
    it("cut before its sound by the user's words no longer ends the session: the words are answered", () => {
      const cut = play(bye.state, [created(keyOf(bye), "r2"), began("i2"), committed("i2"), wrote("i2", "Wait, one more thing.", 300)]);
      expect(sent(cut, "response.cancel")).toEqual([{ type: "response.cancel", response_id: "r2" }]);
      expect(cut.state.endingByVoice).toBe(false);
      const answering = play(cut.state, cutAnswered("r2"));
      expect(answering.state.phase.kind).toBe("live");
      expect(answering.state.speech.byKey[keyOf(answering)]).toMatchObject({ purpose: "request", requestId: 1 });
      const heardOut = play(answering.state, spoken(keyOf(answering), "r3", "Go ahead."));
      expect(heardOut.state.phase.kind).toBe("live");
      expect(closes(heardOut)).toBe(false);
    });

    it("cut during its sound the same: the session stays until the user says goodbye again", () => {
      const cut = play(bye.state, [created(keyOf(bye), "r2"), sound("started", "r2", 30, 20, "item_2"), ...said("i2", "Wait.", 300)]);
      expect(cut.state.endingByVoice).toBe(false);
      const answering = play(cut.state, cutAnswered("r2", 310, 300, "item_2"));
      expect(answering.state.speech.byKey[keyOf(answering)]).toMatchObject({ purpose: "request", requestId: 2 });
      const heardOut = play(answering.state, spoken(keyOf(answering), "r3", "Yes?"));
      expect(heardOut.state.phase.kind).toBe("live");
      expect(closes(heardOut)).toBe(false);

      // Goodbye again: the session ends after the last words, as the first time.
      const again = play(heardOut.state, said("i3", "Goodbye.", 900));
      const second = play(again.state, [created(keyOf(again), "r4"), toolCall("r4", "c2", "end_session"), done("r4"), answer("c2", 950, "end")]);
      expect(play(second.state, spoken(keyOf(second), "r5", "Goodbye.")).state.phase).toEqual({ kind: "ended", reason: "ended by voice" });
    });

    it("that the user's words joined before it was asked for is no goodbye any longer; noise leaves it one", () => {
      const talking = play(asked.state, [created(askedKey, "r1"), toolCall("r1", "c1", "end_session"), done("r1"), began("i2"), answer("c1", 150, "end"), committed("i2")]);
      expect(creates(talking)).toHaveLength(0);
      const joined = play(talking.state, [wrote("i2", "Wait, one more thing.", 300)]);
      expect(joined.state.speech.byKey[keyOf(joined)]).toMatchObject({ purpose: "after-tool", requestId: 1 });
      expect(joined.state.endingByVoice).toBe(false);
      expect(play(joined.state, spoken(keyOf(joined), "r2", "Go ahead.")).state.phase.kind).toBe("live");

      const noise = play(talking.state, [wrote("i2", "Hm.", 300)]);
      expect(noise.state.endingByVoice).toBe(true);
      expect(play(noise.state, spoken(keyOf(noise), "r2", "Goodbye.")).state.phase).toEqual({ kind: "ended", reason: "ended by voice" });
    });
  });
});

describe("what the card says the session is doing", () => {
  it("SE-6: the view says Listening only while connected, unmuted and silent", () => {
    const out = play(connecting, [
      // Before the call connected nothing is heard, and nothing says Listening.
      svc("input_audio_buffer.speech_started", { item_id: "i0" }),
      { type: "sound.connected", at: 1 },
      svc("input_audio_buffer.speech_started", { item_id: "i1" }),
      svc("input_audio_buffer.committed", { item_id: "i1" }),
      svc("conversation.item.input_audio_transcription.completed", { item_id: "i1", transcript: "What is going on?" }),
    ]);
    const whole = play(out.state, [...spoken(keyOf(out), "r1"), { type: "intent", at: 30, seq: 1, action: "mute" }]);
    const shown = [...out.effects, ...whole.effects].flatMap((effect) => (effect.type === "window.signal" && effect.signal.kind === "view" ? [effect.signal.view] : []));
    expect(shown.map(cardTitle)).toEqual([
      "Voice Pilot · Listening",
      "Voice Pilot · Hearing you",
      "Voice Pilot · Listening",
      "Voice Pilot · Speaking",
      "Voice Pilot · Listening",
      "Voice Pilot · Muted",
    ]);
  });

  it("SE-6: the view is published when what the session is doing changes, and only then", () => {
    const start = play(greeted, [svc("input_audio_buffer.speech_started", { item_id: "i1" })]);
    expect(phases(start)).toEqual([{ kind: "live", muted: false, activity: "hearing-you" }]);
    const commit = play(start.state, [svc("input_audio_buffer.committed", { item_id: "i1" })]);
    expect(phases(commit)).toEqual([{ kind: "live", muted: false, activity: "listening" }]);
    // Words arriving, a reply asked for, created, written down and reported done change nothing on the card.
    const quiet = play(commit.state, [svc("conversation.item.input_audio_transcription.completed", { item_id: "i1", transcript: "What is going on?" })]);
    expect(phases(quiet)).toEqual([]);
    const [made, sounding, words, reported, played] = spoken(keyOf(quiet), "r1");
    expect(phases(play(quiet.state, [made]))).toEqual([]);
    const speaking = play(quiet.state, [made, sounding]);
    expect(phases(speaking)).toEqual([{ kind: "live", muted: false, activity: "speaking" }]);
    // Reported done with its sound still playing: still speaking.
    const still = play(speaking.state, [words, reported]);
    expect(phases(still)).toEqual([]);
    expect(still.state.phase).toEqual({ kind: "live", muted: false, activity: "speaking" });
    expect(phases(play(still.state, [played]))).toEqual([{ kind: "live", muted: false, activity: "listening" }]);
  });

  it("SE-6: a reply whose sound was cut, or has ended, is not Speaking, even before the service reports it done", () => {
    const speaking = play(asked.state, [created(askedKey, "r1"), sound("started", "r1")]);
    const cleared = play(speaking.state, [sound("cut", "r1")]);
    expect(cleared.state.speech.activeKey).toBe(askedKey);
    expect(cleared.state.phase).toEqual({ kind: "live", muted: false, activity: "listening" });
    const ended = play(speaking.state, [sound("ended", "r1")]);
    expect(ended.state.speech.activeKey).toBe(askedKey);
    expect(ended.state.phase).toEqual({ kind: "live", muted: false, activity: "listening" });
  });

  it("SE-6: the user's voice wins over the reply still playing under it", () => {
    const speaking = play(asked.state, [created(askedKey, "r1"), sound("started", "r1")]);
    const both = play(speaking.state, [svc("input_audio_buffer.speech_started", { item_id: "i2" })]);
    expect(both.state.phase).toEqual({ kind: "live", muted: false, activity: "hearing-you" });
  });
});

describe("a reply the service ended before it made a sound", () => {
  const cancelled = (id: string): Event => done(id, "cancelled");
  /** The service ended the reply by itself, and the relay, told to drop it, answered that the window had played none of it. */
  const ended = (id: string): Event[] => [cancelled(id), sound("cut", id)];
  const drops = (out: Played) => logged(out, "error").filter((entry) => entry.title === "A reply was dropped");

  it("a request's reply the service ended while a sound held it is asked for again once the sound proved to be noise, under a fresh key", () => {
    const cut = play(asked.state, [created(askedKey, "r1"), svc("input_audio_buffer.speech_started", { item_id: "i2" }), cancelled("r1")]);
    expect(creates(cut)).toHaveLength(0);
    expect(cut.state.speech.activeKey).toBeNull();
    expect(cut.state.waitingReplies).toEqual([{ key: expect.any(String), purpose: "request", requestId: 1, retries: 1 }]);
    expect(cut.state.waitingReplies[0].key).not.toBe(askedKey);
    // The request is open again, so that what interrupted it joins it.
    expect(cut.state.openRequest).toEqual({ id: 1, itemIds: ["i1"] });

    // The window held it, so it is told to drop it, and the relay answers that nothing was played.
    const noise = play(cut.state, [sound("cut", "r1"), svc("input_audio_buffer.committed", { item_id: "i2" }), wrote("i2", "Hm.")]);
    expect(logged(noise, "ignored")).toHaveLength(1);
    expect(keyOf(noise)).toBe(cut.state.waitingReplies[0].key);
    expect(noise.state.speech.byKey[keyOf(noise)]).toMatchObject({ purpose: "request", requestId: 1, retries: 1 });
    expect(noise.state.openRequest).toBeNull();
    expect(noise.state.waitingReplies).toEqual([]);
    expect(logged(noise, "error")).toEqual([]);
  });

  it("N-1: words said while the service ended the answer join its request, and one reply answers both", () => {
    const cut = play(asked.state, [created(askedKey, "r1"), svc("input_audio_buffer.speech_started", { item_id: "i2" }), cancelled("r1")]);
    const joined = play(cut.state, [sound("cut", "r1"), svc("input_audio_buffer.committed", { item_id: "i2" }), wrote("i2", "And the tests?")]);
    expect(creates(joined)).toHaveLength(1);
    expect(joined.state.speech.byKey[keyOf(joined)]).toMatchObject({ purpose: "request", requestId: 1 });
    expect(joined.state.waitingReplies).toEqual([]);
    expect(joined.state.openRequest).toBeNull();
  });

  it("a tool's follow-up that was cancelled before it made a sound is asked for again", () => {
    const call = svc("response.function_call_arguments.done", { response_id: "r1", call_id: "c1", name: "briefing", arguments: "{}" });
    const told = play(asked.state, [created(askedKey, "r1"), call, done("r1"), { type: "tool.done", at: 20, callId: "c1", output: "{}", control: null }]);
    const first = keyOf(told);
    const again = play(told.state, [created(first, "r2"), ...ended("r2")]);
    expect(keyOf(again)).not.toBe(first);
    expect(again.state.speech.byKey[keyOf(again)]).toMatchObject({ purpose: "after-tool", requestId: 1, retries: 1 });
  });

  it("G-1: a greeting the service ended before it made a sound is asked for again, and is then said", () => {
    const first = keyOf(greeting);
    const again = play(greeting.state, [created(first, "rg"), svc("input_audio_buffer.speech_started", { item_id: "i0" }), cancelled("rg")]);
    expect(creates(again)).toHaveLength(0);
    expect(again.state.greeting).toBe("asked");
    // A door closing: the service hears it stop and commits nothing.
    const quiet = play(again.state, [svc("input_audio_buffer.speech_stopped", { item_id: "i0" }, 100), { type: "tick", at: 100 + COMMIT_GRACE_MS }]);
    const asked = creates(quiet);
    expect(asked).toHaveLength(1);
    expect(asked[0].event_id).not.toBe(first);
    expect(asked[0].response).toMatchObject({ tool_choice: "none", instructions: expect.stringContaining("FACTS") });
    expect(play(quiet.state, spoken(asked[0].event_id, "rg2", "Hello.")).state.greeting).toBe("said");
  });

  it("is asked for again twice at most: the third time it is dropped, with one entry in the log", () => {
    expect(UNHEARD_RETRIES).toBe(2);
    const once = play(asked.state, [created(askedKey, "r1"), ...ended("r1")]);
    const twice = play(once.state, [created(keyOf(once), "r2"), ...ended("r2")]);
    expect(twice.state.speech.byKey[keyOf(twice)]).toMatchObject({ purpose: "request", requestId: 1, retries: 2 });
    expect([...drops(once), ...drops(twice)]).toEqual([]);

    const dropped = play(twice.state, [created(keyOf(twice), "r3"), ...ended("r3")]);
    expect(creates(dropped)).toHaveLength(0);
    expect(dropped.state.speech.activeKey).toBeNull();
    expect(dropped.state.waitingReplies).toEqual([]);
    expect(logged(dropped, "error")).toEqual([{ type: "log", kind: "error", title: "A reply was dropped", text: expect.stringContaining("3 times") }]);
    // The next thing said is answered.
    expect(creates(play(dropped.state, said("i9", "Are you there?")))).toHaveLength(1);
  });

  it("the limit holds for a follow-up and for the greeting, and a goodbye that is dropped still ends the session", () => {
    const thrice = (from: Played): Played[] => {
      const outs: Played[] = [from];
      for (let n = 1; n <= 3; n += 1) outs.push(play(outs[n - 1].state, [created(keyOf(outs[n - 1]), `x${n}`), ...ended(`x${n}`)]));
      return outs.slice(1);
    };
    const greetings = thrice(greeting);
    expect(greetings.map((out) => creates(out).length)).toEqual([1, 1, 0]);
    expect(greetings.map((out) => drops(out).length)).toEqual([0, 0, 1]);

    const call = svc("response.function_call_arguments.done", { response_id: "r1", call_id: "c1", name: "end_session", arguments: "{}" });
    const bye = play(asked.state, [created(askedKey, "r1"), call, done("r1"), { type: "tool.done", at: 20, callId: "c1", output: "{}", control: "end" }]);
    const goodbyes = thrice(bye);
    expect(goodbyes.map((out) => out.state.phase.kind)).toEqual(["live", "live", "ended"]);
    expect(goodbyes.map((out) => drops(out).length)).toEqual([0, 0, 1]);
  });

  it("a failed reply that made no sound is asked for again too, and each failure is logged", () => {
    const failed = svc("response.done", { response: { id: "r1", status: "failed", status_details: { error: { message: "Too many requests." } } } });
    const out = play(asked.state, [created(askedKey, "r1"), failed, sound("cut", "r1")]);
    expect(logged(out, "error")).toEqual([{ type: "log", kind: "error", title: "A reply failed", text: "Too many requests." }]);
    expect(out.state.speech.byKey[keyOf(out)]).toMatchObject({ purpose: "request", requestId: 1, retries: 1 });
  });

  it("is not asked for again when its sound had started, when it completed, or when a tool it called will be followed up", () => {
    // N-2: cut while speaking is not said again.
    const heard = play(asked.state, [created(askedKey, "r1"), sound("started", "r1"), cancelled("r1")]);
    expect(creates(heard)).toHaveLength(0);
    expect(heard.state.waitingReplies).toEqual([]);
    // Completed without a sound: a reply that only called a tool.
    expect(play(asked.state, [created(askedKey, "r1"), done("r1")]).state.waitingReplies).toEqual([]);
    // Cancelled after it called a tool: the tool's follow-up tells the user, once.
    const call = svc("response.function_call_arguments.done", { response_id: "r1", call_id: "c1", name: "briefing", arguments: "{}" });
    const running = play(asked.state, [created(askedKey, "r1"), call, cancelled("r1")]);
    expect(creates(running)).toHaveLength(0);
    expect(running.state.waitingReplies).toEqual([]);
    const answered = play(running.state, [sound("cut", "r1"), { type: "tool.done", at: 20, callId: "c1", output: "{}", control: null }]);
    expect(answered.state.speech.byKey[keyOf(answered)]).toMatchObject({ purpose: "after-tool", requestId: 1, retries: 0 });
    // A second report of the same ending asks for nothing more.
    const once = play(asked.state, [created(askedKey, "r1"), ...ended("r1")]);
    expect(creates(play(once.state, [cancelled("r1")]))).toHaveLength(0);
  });

  it("a reply refused as busy keeps the count of the times it was cancelled", () => {
    const once = play(asked.state, [created(askedKey, "r1"), ...ended("r1")]);
    const refused = play(once.state, [svc("error", { error: { code: "conversation_already_has_active_response", event_id: keyOf(once) } })]);
    expect(refused.state.waitingReplies).toEqual([{ key: expect.any(String), purpose: "request", requestId: 1, retries: 1 }]);
  });
});

describe("a reply reported done before its sound", () => {
  const words = (id: string, said = "Three threads are working."): Event => svc("response.output_audio_transcript.done", { response_id: id, transcript: said });

  it("a completed reply with written words is sounding until its sound started and ended: the next reply waits", () => {
    const reported = play(asked.state, [created(askedKey, "r1"), words("r1"), done("r1"), ...heard("i2", "And the tests?")]);
    expect(reported.state.speech.activeKey).toBe(askedKey);
    expect(creates(reported)).toHaveLength(0);

    const sounding = play(reported.state, [sound("started", "r1")]);
    expect(sounding.state.phase).toEqual({ kind: "live", muted: false, activity: "speaking" });
    expect(creates(sounding)).toHaveLength(0);

    const over = play(sounding.state, [sound("ended", "r1")]);
    expect(over.state.speech.byKey[keyOf(over)]).toMatchObject({ purpose: "request", requestId: 2 });
    expect(heardToItsEnd(over.state.speech.byKey[askedKey])).toBe(true);
  });

  it("the usual order, sound first, releases the reply when its sound ends, as before", () => {
    const out = play(asked.state, [...spoken(askedKey, "r1"), ...said("i2", "And the tests?")]);
    expect(out.state.speech.byKey[keyOf(out)]).toMatchObject({ requestId: 2 });
  });

  it("a sound reported ended without its start releases the reply too", () => {
    const out = play(asked.state, [created(askedKey, "r1"), words("r1"), done("r1"), sound("ended", "r1")]);
    expect(out.state.speech.activeKey).toBeNull();
  });

  it("SE-5: a goodbye reported done before its sound does not end the session before it was heard", () => {
    const call = svc("response.function_call_arguments.done", { response_id: "r1", call_id: "c1", name: "end_session", arguments: "{}" });
    const bye = play(asked.state, [created(askedKey, "r1"), call, done("r1"), { type: "tool.done", at: 20, callId: "c1", output: "{}", control: "end" }]);
    const last = keyOf(bye);
    const reported = play(bye.state, [created(last, "r2"), words("r2", "Goodbye."), done("r2")]);
    expect(reported.state.phase.kind).toBe("live");
    expect(reported.effects.some((effect) => effect.type === "service.close")).toBe(false);
    const sounding = play(reported.state, [sound("started", "r2")]);
    expect(sounding.state.phase.kind).toBe("live");
    expect(play(sounding.state, [sound("ended", "r2")]).state.phase).toEqual({ kind: "ended", reason: "ended by voice" });
  });

  it("waits for that sound no longer than five minutes from the reply's end, and says so once", () => {
    const stuck = play(asked.state, [created(askedKey, "r1", 1_000), words("r1"), done("r1", "completed", 2_000), { type: "alive", at: 2_000 + AUDIO_END_TIMEOUT_MS - 10 }]);
    const deadline = 2_000 + AUDIO_END_TIMEOUT_MS;
    expect(nextWake(stuck.state)).toBe(deadline);
    expect(step(stuck.state, { type: "tick", at: deadline - 1 }).state).toBe(stuck.state);
    const released = play(stuck.state, [{ type: "tick", at: deadline }]);
    expect(released.state.speech.activeKey).toBeNull();
    expect(logged(released, "error")).toEqual([{ type: "log", kind: "error", title: "A reply's sound did not end", text: expect.stringMatching(/^The window did not report .* within 5 minutes/) }]);
  });

  it("a reply that completed without a written word made no sound, and is over when it is reported done", () => {
    const out = play(asked.state, [created(askedKey, "r1"), words("r1", " "), done("r1")]);
    expect(out.state.speech.activeKey).toBeNull();
  });
});

describe("a reply's sound, as the relay tells it", () => {
  const words = svc("response.output_audio_transcript.done", { response_id: "r1", transcript: "Three threads are working." });
  const sounding = play(asked.state, [created(askedKey, "r1"), sound("started", "r1", 20, 20, "item_1")]).state;

  it("heard to its end is a completed reply whose sound was reported ended, and never one that was cut", () => {
    const reported = play(sounding, [words, done("r1")]).state;
    expect(heardToItsEnd(reported.speech.byKey[askedKey])).toBe(false);
    const ended = play(reported, [sound("ended", "r1", 30, 4_000, "item_1")]).state;
    expect(heardToItsEnd(ended.speech.byKey[askedKey])).toBe(true);
    expect(ended.speech.activeKey).toBeNull();

    const cut = play(reported, [sound("cut", "r1", 30, 1_200, "item_1"), sound("ended", "r1", 40, 4_000, "item_1")]).state;
    expect(cut.speech.byKey[askedKey]).toMatchObject({ cut: true, heardAt: null });
    expect(heardToItsEnd(cut.speech.byKey[askedKey])).toBe(false);
  });

  it("N-2: a cut reported with the reply's item cuts the service's copy back to what was played, in whole milliseconds", () => {
    const cut = play(sounding, [sound("cut", "r1", 30, 4_448.7, "item_1")]);
    expect(cut.effects).toEqual([
      { type: "service.send", event: { type: "conversation.item.truncate", item_id: "item_1", content_index: 0, audio_end_ms: 4_448 } },
      { type: "window.signal", signal: { kind: "view", view: expect.objectContaining({ phase: { kind: "live", muted: false, activity: "listening" } }) } },
    ]);
    // No sound of the reply ever arrived: the service holds nothing of it to cut back.
    const none = play(asked.state, [created(askedKey, "r1"), sound("cut", "r1", 30, 0, null)]);
    expect(sent(none, "conversation.item.truncate")).toEqual([]);
    expect(none.state.speech.byKey[askedKey].cut).toBe(true);
  });

  it("the service's own reports of a reply's sound, which a plain session never sends, change nothing", () => {
    for (const type of ["output_audio_buffer.started", "output_audio_buffer.stopped", "output_audio_buffer.cleared"]) {
      const out = step(sounding, svc(type, { response_id: "r1" }));
      expect(out.state, type).toBe(sounding);
      expect(out.effects, type).toEqual([]);
    }
  });

  it("sound of a reply this session does not hold changes nothing, and cuts nothing back", () => {
    for (const what of ["started", "ended", "cut"] as const) {
      const out = step(sounding, sound(what, "r9", 30, 500, "item_9"));
      expect(out.state, what).toBe(sounding);
      expect(out.effects, what).toEqual([]);
    }
  });
});

describe("what the service says of a reply it was asked for", () => {
  it("a reply created without its key, while one awaits its creation, is taken as that one", () => {
    const made = play(asked.state, [svc("response.created", { response: { id: "r1" } }, 1_500)]);
    expect(made.state.speech.byKey[askedKey].responseId).toBe("r1");
    expect(made.state.replyCreated).toEqual({ key: askedKey, at: 1_500 });
    // It no longer has twenty seconds to start, and is released like any other.
    expect(play(made.state, [done("r1")]).state.speech.activeKey).toBeNull();

    // Once the reply asked for was created, another one without a key is not this session's: it is stopped.
    const other = step(made.state, svc("response.created", { response: { id: "r9" } }));
    expect(other.state).toBe(made.state);
    expect(other.effects).toEqual([{ type: "service.send", event: { type: "response.cancel", response_id: "r9" } }]);
    // The same reply reported created a second time, without its key, is still this session's own.
    expect(step(made.state, svc("response.created", { response: { id: "r1" } })).effects).toEqual([]);
  });

  it("a reply the service creates after all, for a key this session let go at its deadline, is stopped there", () => {
    const gone = play(asked.state, [{ type: "tick", at: 10 + REPLY_START_TIMEOUT_MS }]);
    expect(gone.state.speech.byKey).not.toHaveProperty(askedKey);
    // Its sound would go to the window all the same, where nothing could hold it or cut it: the core does not know it.
    const late = step(gone.state, created(askedKey, "r1", 25_000));
    expect(late.state).toBe(gone.state);
    expect(late.effects).toEqual([{ type: "service.send", event: { type: "response.cancel", response_id: "r1" } }]);
  });

  it("an error that names the reply awaiting its creation, with any code but the busy one, releases it at once, with one entry", () => {
    const waiting = play(greeted, said("i1", "What is going on?", 1_000));
    const key = keyOf(waiting);
    const refused = play(waiting.state, [svc("error", { error: { code: "invalid_value", event_id: key, message: "Invalid value." } }, 1_100)]);
    expect(refused.state.speech.activeKey).toBeNull();
    expect(refused.state.speech.byKey).not.toHaveProperty(key);
    expect(refused.state.waitingReplies).toEqual([]);
    expect(refused.state.serviceBusySince).toBeNull();
    expect(refused.effects).toEqual([{ type: "log", kind: "error", title: "The voice service refused a reply, and it was dropped", text: "invalid_value: Invalid value." }]);
    // Nothing waits twenty seconds for it, and the next request is answered.
    expect(nextWake(refused.state)).toBe(ALIVE_TIMEOUT_MS);
    expect(creates(play(refused.state, said("i2", "Are you there?", 1_200)))).toHaveLength(1);

    // An error that names the reply once it was created is only logged.
    const made = play(waiting.state, [created(key, "r1", 1_050)]);
    const late = play(made.state, [svc("error", { error: { code: "invalid_value", event_id: key, message: "Invalid value." } }, 1_100)]);
    expect(late.state).toBe(made.state);
    expect(logged(late, "error")).toHaveLength(1);
  });
});

describe("the log", () => {
  it("D-1: what the voice said is logged with the reply's written words, and kept with the reply", () => {
    const out = play(asked.state, spoken(askedKey, "r1", "Three threads are working."));
    expect(logged(out, "said")).toEqual([{ type: "log", kind: "said", title: "Said", text: "Three threads are working." }]);
    expect(out.state.speech.byKey[askedKey].said).toBe("Three threads are working.");
    expect(heardToItsEnd(out.state.speech.byKey[askedKey])).toBe(true);
  });

  it("D-1: words the service does not put to a reply are logged all the same", () => {
    const out = play(greeted, [svc("response.output_audio_transcript.done", { transcript: "Pausing." })]);
    expect(logged(out, "said")).toEqual([{ type: "log", kind: "said", title: "Said", text: "Pausing." }]);
    expect(out.state).toBe(greeted);
  });

  it("a reply that said nothing is not logged as said", () => {
    const out = play(asked.state, [created(askedKey, "r1"), svc("response.output_audio_transcript.done", { response_id: "r1", transcript: "" }), done("r1")]);
    expect(logged(out, "said")).toEqual([]);
  });
});

describe("what the service sends that the core cannot use", () => {
  it("before the call connected nothing is heard, and nothing is said", () => {
    const out = play(connecting, said("i1", "What is going on?"));
    expect(out.state).toBe(connecting);
    expect(out.effects).toEqual([]);
  });

  it("an event the core does not read leaves the session as it is", () => {
    for (const type of ["session.updated", "response.output_audio.delta", "conversation.item.added"]) {
      const out = step(asked.state, svc(type, { response_id: "r1", item_id: "i1" }));
      expect(out.state, type).toBe(asked.state);
      expect(out.effects, type).toEqual([]);
    }
  });

  it.each<[string, Record<string, unknown>, string]>([
    ["input_audio_buffer.speech_started", {}, "item_id"],
    ["input_audio_buffer.committed", { item_id: 7 }, "item_id"],
    ["conversation.item.input_audio_transcription.completed", { transcript: "Hello." }, "item_id"],
    ["conversation.item.input_audio_transcription.completed", { item_id: "i1" }, "transcript"],
    ["conversation.item.input_audio_transcription.failed", {}, "item_id"],
    ["response.created", { response: { metadata: { vp: "vp_1" } } }, "response.id"],
    ["response.done", {}, "response.id"],
    ["response.output_audio_transcript.done", { response_id: "r1" }, "transcript"],
    ["response.function_call_arguments.done", { name: "briefing" }, "call_id"],
  ])("%s without what it must carry is logged as an error and changes nothing", (type, fields, missing) => {
    const out = step(asked.state, svc(type, fields));
    expect(out.state).toBe(asked.state);
    expect(out.effects).toEqual([{ type: "log", kind: "error", title: "The voice service sent an event that could not be read", text: `${type} without ${missing}` }]);
  });

  it("a reply the service made that this session did not ask for joins nothing, and is stopped at the service", () => {
    const out = step(greeted, svc("response.created", { response: { id: "r9" } }));
    expect(out.state).toBe(greeted);
    expect(out.effects).toEqual([{ type: "service.send", event: { type: "response.cancel", response_id: "r9" } }]);
  });
});

describe("the core's own rules", () => {
  it("a waiting reply that is to say a script fails loudly: this part of the core has none to give it", () => {
    const odd: State = { ...greeted, waitingReplies: [{ key: "vp_90", purpose: "script", requestId: null, retries: 0 }] };
    expect(() => step(odd, done("resp_any"))).toThrow('The reply "vp_90" is to say a script');
  });

  it("a greeting asked for before its facts arrived fails loudly", () => {
    const odd: State = { ...live, waitingReplies: [{ key: "vp_90", purpose: "greeting", requestId: null, retries: 0 }] };
    expect(() => step(odd, done("resp_any"))).toThrow('The greeting "vp_90" has no instructions');
  });

  it("never changes the state it was given", () => {
    const before = structuredClone(live);
    const out = play(live, [
      { type: "greeting.facts", at: 2, facts: "FACTS" },
      ...said("i1", "What is going on?"),
      svc("error", { error: { code: "conversation_already_has_active_response" } }),
      done("resp_not_ours"),
      { type: "tool.done", at: 20, callId: "c1", output: "{}", control: "mute" },
      { type: "tick", at: 40_000 },
    ]);
    expect(out.state).not.toBe(live);
    expect(live).toEqual(before);
  });
});
