import { describe, expect, it } from "vitest";

import { MAX_WORDS_CHARS, askedToDeny, isNoise, RateLimit, SendGate, TRANSCRIPT_WAIT_MS, UTTERANCE_MAX_AGE_MS, UtteranceLog, saidYes } from "./policy";
import { FakeClock, settle } from "./testing/fakes";

describe("saidYes", () => {
  it.each(["Yes.", "yeah, approve it", "Go ahead", "OK, do it", "Confirmed.", "Sure, send it"])("takes %j as a yes", (words) => {
    expect(saidYes(words)).toBe(true);
  });

  it.each([
    "No.",
    "No, don't approve it",
    "Yes, but wait",
    "not yet",
    "I'm not sure",
    "Hold on",
    "deny it",
    "What does it do?",
    // A question about the yes is no yes (review pass 3), with or without its question mark.
    "What happens if I say yes?",
    "what happens if I say yes",
    "yes I think it deletes the data",
    "",
    null,
  ])(
    "does not take %j as a yes",
    (words) => {
      expect(saidYes(words)).toBe(false);
    },
  );

  it("reads a curly apostrophe like a straight one", () => {
    expect(saidYes("Yes… actually, don’t")).toBe(false);
  });
});

describe("askedToDeny", () => {
  it.each(["Deny it.", "deny", "Reject that one.", "Okay, decline it, please.", "Hmm. Okay. Deny it.", "No. Deny it.", "Go ahead and reject it.", "Block the command, thanks."])(
    "takes %j as a request to deny",
    (words) => {
      expect(askedToDeny(words)).toBe(true);
    },
  );

  it.each([
    // A negated or undecided denial is no denial (astra review 2, pass 1, finding 3).
    "I don't want you to deny it",
    "I haven't decided whether to reject it",
    "I haven\u2019t decided whether to reject it.",
    "Not sure if I should deny it.",
    "Maybe deny it.",
    "Deny it if it touches main.",
    "Reject it, it looks wrong.",
    "Don't deny it.",
    "Never reject it.",
    "No need to deny it.",
    "What happens if I deny it?",
    "Deny it. Actually, wait.",
    // A no after a denial takes it back (pass 2, finding 3); "No. Deny it." above stays a denial.
    "Reject it. No. No.",
    "Deny it. Nope.",
    "Deny it. Okay, no.",
    "Okay.",
    "",
    null,
  ])("does not take %j as a request to deny", (words) => {
    expect(askedToDeny(words)).toBe(false);
  });
});

describe("UtteranceLog", () => {
  // Astra review 2, pass 3, finding 31: a failed transcript, or one that never came, is no silence.
  it("says an answer is complete only when every utterance in it was transcribed", async () => {
    const clock = new FakeClock();
    const log = new UtteranceLog(clock);
    const start = clock.now() - 1;
    log.committed("a");
    log.transcribed("a", "Deny it.");
    expect(await log.answer(start, clock.now())).toEqual({ words: "Deny it.", complete: true, lost: false });
    await clock.advance(1);
    log.committed("b");
    log.failed("b");
    expect(await log.answer(start, clock.now())).toEqual({ words: "Deny it.", complete: false, lost: false });
    await clock.advance(1);
    const later = clock.now() - 1;
    log.committed("c");
    const waiting = log.answer(later, clock.now());
    await clock.advance(TRANSCRIPT_WAIT_MS);
    expect(await waiting).toEqual({ words: null, complete: false, lost: false });
  });

  // Astra review 2, pass 4, finding 31: words and completeness read in two waits let a transcript that came after the
  // first wait ("No, wait") make the earlier words ("Deny it.") count as the whole answer.
  it("reads an answer's words and whether it is complete together, once", async () => {
    const clock = new FakeClock();
    const log = new UtteranceLog(clock);
    const start = clock.now() - 1;
    log.committed("a");
    log.transcribed("a", "Deny it.");
    await clock.advance(1);
    log.committed("b");
    const reading = log.answer(start, clock.now());
    await clock.advance(TRANSCRIPT_WAIT_MS);
    log.transcribed("b", "No, wait.");
    expect(await reading).toEqual({ words: "Deny it.", complete: false, lost: false });
  });

  // Astra review 2, pass 5, finding 46: words no longer kept made a shorter answer look like the whole of it.
  describe("says an answer lost words that are no longer kept", () => {
    it("too old", async () => {
      const clock = new FakeClock();
      const log = new UtteranceLog(clock);
      const start = clock.now() - 1;
      log.committed("a");
      log.transcribed("a", "Keep the production database unchanged.");
      await clock.advance(UTTERANCE_MAX_AGE_MS + 1);
      log.committed("b");
      log.transcribed("b", "Use the copy from Tuesday.");
      expect(await log.answer(start, clock.now())).toEqual({ words: "Use the copy from Tuesday.", complete: false, lost: true });
      // Silence that aged out took no words with it.
      const quiet = clock.now();
      await clock.advance(1);
      log.committed("c");
      log.transcribed("c", "");
      await clock.advance(UTTERANCE_MAX_AGE_MS + 1);
      log.committed("d");
      log.transcribed("d", "Yes.");
      expect(await log.answer(quiet, clock.now())).toEqual({ words: "Yes.", complete: true, lost: false });
    });

    it("pushed out by the newer ones", async () => {
      const clock = new FakeClock();
      const log = new UtteranceLog(clock);
      const start = clock.now() - 1;
      for (let at = 0; at < 41; at += 1) {
        await clock.advance(1);
        log.committed(`u${at}`);
        log.transcribed(`u${at}`, `Part ${at}.`);
      }
      const answer = await log.answer(start, clock.now());
      expect(answer).toMatchObject({ complete: false, lost: true });
      expect(answer.words).not.toContain("Part 0.");
      // A span after the one pushed out lost nothing.
      expect(await log.answer(clock.now() - 2, clock.now())).toEqual({ words: "Part 39. Part 40.", complete: true, lost: false });
      // Nor did one whose pushed-out utterance was silence.
      const silent = new UtteranceLog(clock);
      const from = clock.now() - 1;
      silent.committed("quiet");
      silent.transcribed("quiet", "");
      for (let at = 0; at < 40; at += 1) {
        await clock.advance(1);
        silent.committed(`v${at}`);
        silent.transcribed(`v${at}`, "Go on.");
      }
      expect(await silent.answer(from, clock.now())).toMatchObject({ complete: true, lost: false });
    });

    it("past the most one read gives", async () => {
      const clock = new FakeClock();
      const log = new UtteranceLog(clock);
      const start = clock.now() - 1;
      log.committed("a");
      log.transcribed("a", "Keep the production database unchanged.");
      await clock.advance(1);
      log.committed("b");
      log.transcribed("b", "x".repeat(MAX_WORDS_CHARS));
      expect(await log.answer(start, clock.now())).toEqual({ words: "x".repeat(MAX_WORDS_CHARS), complete: false, lost: true });
    });
  });

  it("gives what was said between two moments, word for word and in order", async () => {
    const clock = new FakeClock();
    const log = new UtteranceLog(clock);
    log.committed("a");
    log.transcribed("a", "before");
    const from = clock.now();
    await clock.advance(1_000);
    log.committed("b");
    log.transcribed("b", " Use the second one. ");
    await clock.advance(1_000);
    log.committed("c");
    log.transcribed("c", "With tests.");
    const to = clock.now();
    await clock.advance(1_000);
    log.committed("d");
    log.transcribed("d", "after");
    expect(await log.between(from, to)).toBe("Use the second one. With tests.");
  });

  it("waits for a transcript on its way, and gives up after a while", async () => {
    const clock = new FakeClock();
    const log = new UtteranceLog(clock);
    const from = clock.now();
    await clock.advance(10);
    log.committed("a");
    const reading = log.between(from, clock.now());
    await settle();
    log.transcribed("a", "the first");
    expect(await reading).toBe("the first");

    await clock.advance(10);
    log.committed("b");
    const stuck = log.between(from, clock.now());
    await clock.advance(TRANSCRIPT_WAIT_MS);
    expect(await stuck).toBe("the first");
  });

  it("answers null for nothing said, and keeps to the cap by dropping the oldest", async () => {
    const clock = new FakeClock();
    const log = new UtteranceLog(clock);
    const from = clock.now();
    expect(await log.between(from, clock.now())).toBeNull();
    for (const id of ["a", "b", "c"]) {
      await clock.advance(10);
      log.transcribed(id, `${id}`.repeat(MAX_WORDS_CHARS / 2));
    }
    const words = await log.between(from, clock.now());
    expect(words?.startsWith("c")).toBe(true);
    expect(words?.length).toBeLessThanOrEqual(MAX_WORDS_CHARS);
  });
});

describe("limits", () => {
  it("rate-limit within a window", async () => {
    const clock = new FakeClock();
    const limit = new RateLimit(clock, 2, 1_000);
    expect([limit.take(), limit.take(), limit.take()]).toEqual([true, true, false]);
    await clock.advance(1_000);
    expect(limit.take()).toBe(true);
  });

  it("say how long until the next use", async () => {
    const clock = new FakeClock();
    const limit = new RateLimit(clock, 2, 1_000);
    expect(limit.waitMs()).toBe(0);
    limit.take();
    await clock.advance(300);
    limit.take();
    expect(limit.waitMs()).toBe(700);
    await clock.advance(700);
    expect(limit.waitMs()).toBe(0);
    limit.take();
    expect(limit.waitMs()).toBe(300);
  });

  it("refuse a second send while one is out", async () => {
    const gate = new SendGate();
    let release: () => void = () => undefined;
    const first = gate.run(() => new Promise<string>((resolve) => (release = () => resolve("done"))));
    expect(await gate.run(async () => "second")).toEqual({ ok: false });
    release();
    expect(await first).toEqual({ ok: true, value: "done" });
  });
});

describe("isNoise", () => {
  it("is nothing, punctuation or filler sounds", () => {
    for (const text of [null, "", "  ", "...", " Hmm. ", "Um, uh.", "Mm-hmm", "uhh", "Shh"]) expect(isNoise(text)).toBe(true);
  });

  it("is not any real word, short ones included", () => {
    for (const text of ["Yes.", "No", "Hi", "Stop", "OK", "2", "um, the second one", "Olá"]) expect(isNoise(text)).toBe(false);
  });
});
