import { describe, expect, it } from "vitest";

import { play } from "../testing/play";
import { initial } from "./step";
import { ECHO_TAIL_MS } from "./talk";
import type { Effect, Event, State } from "./types";

type Played = { state: State; effects: Effect[] };

/** An event from the session's connection to the voice service. */
function svc(type: string, fields: Record<string, unknown>, at: number): Event {
  return { type: "service", at, event: { type, ...fields } };
}

/** What the relay tells of a reply's sound in the window. */
function sound(what: "started" | "ended" | "cut", id: string, at: number, playedMs = 0, itemId: string | null = null): Event {
  return { type: "sound", at, what, responseId: id, playedMs, itemId };
}

const began = (itemId: string, at: number): Event => svc("input_audio_buffer.speech_started", { item_id: itemId }, at);
const committed = (itemId: string, at: number): Event => svc("input_audio_buffer.committed", { item_id: itemId }, at);
const wrote = (itemId: string, words: string, at: number): Event => svc("conversation.item.input_audio_transcription.completed", { item_id: itemId, transcript: words }, at);
const failed = (itemId: string, at: number): Event => svc("conversation.item.input_audio_transcription.failed", { item_id: itemId }, at);
const created = (key: string, id: string, at: number): Event => svc("response.created", { response: { id, metadata: { vp: key } } }, at);
const wordsOfReply = (id: string, words: string, at: number): Event => svc("response.output_audio_transcript.done", { response_id: id, transcript: words }, at);
const done = (id: string, at: number, status = "completed"): Event => svc("response.done", { response: { id, status } }, at);

/** The user says one stretch of speech: it begins at `at`, and is committed and written down within the next 20 ms. */
function said(itemId: string, words: string, at: number): Event[] {
  return [began(itemId, at), committed(itemId, at + 10), wrote(itemId, words, at + 20)];
}

/** A reply that says `words`: its sound starts at `at` and is heard to its end at `end`. */
function spoken(key: string, id: string, words: string, at: number, end: number): Event[] {
  return [created(key, id, at), sound("started", id, at), wordsOfReply(id, words, at + 1), done(id, at + 2), sound("ended", id, end)];
}

/** What was sent to the service of one type, oldest first. */
function sent(out: Played, type: string): Array<Record<string, unknown>> {
  const events: Array<Record<string, unknown>> = [];
  for (const effect of out.effects) if (effect.type === "service.send" && effect.event.type === type) events.push(effect.event);
  return events;
}

interface Create {
  event_id: string;
  response: { metadata: { vp: string }; conversation?: string; tool_choice?: string; instructions?: string; input?: Array<{ role: string; content: Array<{ text: string }> }> };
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

/** What the window's sound was told, oldest first. */
function told(out: Played): string[] {
  return out.effects.flatMap((effect) => (effect.type === "sound.hold" || effect.type === "sound.resume" || effect.type === "sound.cut" ? [`${effect.type} ${effect.responseId}`] : []));
}

/** The log's entries, as "title: text". */
function logs(out: Played, kind?: string): string[] {
  return out.effects.flatMap((effect) => (effect.type === "log" && (kind === undefined || effect.kind === kind) ? [`${effect.title}: ${effect.text}`] : []));
}

/** A session that was greeted: the greeting's sound ended at 1,000. */
const connecting = initial({ sessionId: "s1", holderId: "w1", at: 0, style: "" });
const greeting = play(connecting, [{ type: "sound.connected", at: 1 }, { type: "greeting.facts", at: 2, facts: "FACTS" }]);
const greeted = play(greeting.state, spoken(keyOf(greeting), "r_greeting", "Hello.", 10, 1_000)).state;

const OWN = "Paused for the voice's own sound";

// Slice 1's echo try: the greeting's "Hello." came back through the microphone, was written down as words,
// and the voice answered itself. Words heard while a reply sounds, or within a second of its end, that are a
// run of that reply's own words are the voice's own: noise for the hold, never a request.
describe("the voice's own words, played back as speech", () => {
  it("the greeting, while it sounds: it is held, goes on, the words leave the conversation, and nothing answers them", () => {
    const sounding = play(greeting.state, [created(keyOf(greeting), "r0", 10), sound("started", "r0", 20), wordsOfReply("r0", "Hello. Three threads are working.", 30), done("r0", 40)]).state;
    const out = play(sounding, said("i1", "Hello.", 400));
    expect(told(out)).toEqual(["sound.hold r0", "sound.resume r0"]);
    expect(sent(out, "conversation.item.delete")).toEqual([{ type: "conversation.item.delete", item_id: "i1" }]);
    expect(logs(out)).toEqual([`${OWN}: Hello.`]);
    expect(creates(out)).toEqual([]);
    expect(out.state.openRequest).toBeNull();
    // The greeting is heard to its end, and still nothing answers the echo.
    const over = play(out.state, [sound("ended", "r0", 3_000)]);
    expect(creates(over)).toEqual([]);
    expect(over.state.waitingReplies).toEqual([]);
  });

  it("the greeting's last word, begun within a second of its end: nothing is held, and nothing answers it", () => {
    const out = play(greeted, said("i1", "hello", 1_000 + ECHO_TAIL_MS));
    expect(told(out)).toEqual([]);
    expect(sent(out, "conversation.item.delete")).toEqual([{ type: "conversation.item.delete", item_id: "i1" }]);
    expect(logs(out)).toEqual([`${OWN}: hello`]);
    expect(creates(out)).toEqual([]);
    expect(out.state.openRequest).toBeNull();
  });

  it("the same word later than that is the user's, and is answered", () => {
    const out = play(greeted, said("i1", "Hello.", 1_001 + ECHO_TAIL_MS));
    expect(logs(out)).toEqual(["Heard: Hello."]);
    expect(out.state.speech.byKey[keyOf(out)]).toMatchObject({ purpose: "request", requestId: 1 });
  });

  it("an answer, while it sounds: a run of its words goes on, and words it did not say cut it", () => {
    const asked = play(greeted, said("i1", "What is going on?", 2_000));
    const sounding = play(asked.state, [created(keyOf(asked), "r1", 2_100), sound("started", "r1", 2_200), wordsOfReply("r1", "Three threads are working, and one waits for you.", 2_300)]).state;
    const echo = play(sounding, said("i2", "one waits for you", 3_000));
    expect(told(echo)).toEqual(["sound.hold r1", "sound.resume r1"]);
    expect(logs(echo)).toEqual([`${OWN}: one waits for you`]);
    expect(echo.state.openRequest).toBeNull();

    const user = play(sounding, said("i2", "Which one waits?", 3_000));
    expect(told(user)).toEqual(["sound.hold r1", "sound.cut r1"]);
    expect(logs(user)).toEqual(["Heard: Which one waits?", "Stopped for what was said: null"]);
  });

  it("words that began before the reply's sound are not its echo, whatever they are", () => {
    const asked = play(greeted, said("i1", "What is going on?", 2_000));
    const made = play(asked.state, [created(keyOf(asked), "r1", 2_100), began("i2", 2_150), sound("started", "r1", 2_200), wordsOfReply("r1", "Three threads are working.", 2_300)]).state;
    const out = play(made, [committed("i2", 2_400), wrote("i2", "Three threads", 2_500)]);
    expect(told(out)).toEqual(["sound.cut r1"]);
    expect(logs(out, "heard")).toContain("Heard: Three threads");
  });

  it("words written down before their commit, and the voice's own, join no request at the commit either", () => {
    const out = play(greeted, [began("i1", 1_500), wrote("i1", "Hello.", 1_600), committed("i1", 1_700)]);
    expect(out.state.openRequest).toBeNull();
    expect(creates(out)).toEqual([]);
  });

  it("a reply that was cut is not sounding: a run of its words afterwards is the user's", () => {
    const asked = play(greeted, said("i1", "What is going on?", 2_000));
    const sounding = play(asked.state, [created(keyOf(asked), "r1", 2_100), sound("started", "r1", 2_200), wordsOfReply("r1", "Three threads are working.", 2_300)]).state;
    const cut = play(sounding, [...said("i2", "Stop.", 3_000), sound("cut", "r1", 3_100, 800, "item_1"), done("r1", 3_200, "cancelled")]);
    const after = play(cut.state, said("i3", "Three threads?", 60_000));
    expect(logs(after, "heard")).toEqual(["Heard: Three threads?"]);
  });
});
