import { describe, expect, it } from "vitest";

import { play } from "../testing/play";
import { ECHO_TAIL_MS } from "./talk";
import { began, committed, created, creates, done, greeted, greeting, keyOf, logs, said, sent, sound, told, wordsOfReply, wrote } from "./testing/events";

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
