import { describe, expect, it } from "vitest";

import { type SoundWord, isSoundSocket, lastSounded, soundTally, soundWord, talkAnswer, withoutTickets } from "./wire-watch.ts";

describe("what a run says of a Talk's answer", () => {
  it("never repeats an answer that carries a ticket", () => {
    const answer = JSON.stringify({ result: { sessionId: "ses_1", ticket: "tkt-very-secret" } });
    const told = talkAnswer(200, answer);
    expect(told).toBe("200 (a session and the ticket for its sound)");
    expect(told).not.toContain("tkt-very-secret");
    expect(talkAnswer(200, '{"ticket" : "x"}')).not.toContain("x\"");
  });

  it("repeats a refusal, cut to 400 characters", () => {
    expect(talkAnswer(409, '{"error":"codex-realtime does not let Voice Pilot use the ChatGPT sign-in."}')).toBe(
      '409 {"error":"codex-realtime does not let Voice Pilot use the ChatGPT sign-in."}',
    );
    expect(talkAnswer(500, "x".repeat(900))).toHaveLength(4 + 400);
  });
});

describe("tickets in what a run keeps of other programs' text", () => {
  it("are taken out of an address and of JSON", () => {
    expect(withoutTickets("GET /api/v1/plugins/voice-pilot/http/sound?session=ses_1&ticket=abc-DEF_123 101")).toBe(
      "GET /api/v1/plugins/voice-pilot/http/sound?session=ses_1&ticket=[redacted] 101",
    );
    expect(withoutTickets('answered {"sessionId":"ses_1","ticket":"abc-DEF_123"}')).toBe('answered {"sessionId":"ses_1","ticket":"[redacted]"}');
    expect(withoutTickets("nothing of the kind")).toBe("nothing of the kind");
  });
});

describe("the sound socket", () => {
  it("is known by its route, whatever follows it", () => {
    expect(isSoundSocket("ws://127.0.0.1:47246/api/v1/plugins/voice-pilot/http/sound?session=a&ticket=b")).toBe(true);
    expect(isSoundSocket("ws://127.0.0.1:47246/api/v1/realtime")).toBe(false);
    expect(isSoundSocket("ws://127.0.0.1:47246/api/v1/plugins/voice-pilot/http/soundboard")).toBe(false);
  });

  it("reads the server's words and the window's reports, and nothing else", () => {
    expect(soundWord("server", '{"t":"ready"}', 5)).toEqual({ at: 5, from: "server", word: "ready", reply: null, ms: null });
    expect(soundWord("server", '{"t":"hold","reply":2}', 6)).toEqual({ at: 6, from: "server", word: "hold", reply: 2, ms: null });
    expect(soundWord("window", '{"t":"played","reply":2,"ms":1234.5,"state":"held"}', 7)).toEqual({ at: 7, from: "window", word: "held", reply: 2, ms: 1234.5 });
    expect(soundWord("server", "not json", 8)).toBeNull();
    expect(soundWord("server", '{"t":"hello"}', 8)).toBeNull();
    expect(soundWord("window", '{"t":"played","reply":1,"ms":1,"state":"dancing"}', 8)).toBeNull();
    expect(soundWord("window", '{"t":"hold","reply":1}', 8)).toBeNull();
    expect(soundWord("server", '{"t":"played","reply":1,"ms":1,"state":"cut"}', 8)).toBeNull();
    expect(soundWord("server", "null", 8)).toBeNull();
  });

  it("counts the replies, the holds that resumed, the replies cut and those played to their end", () => {
    const words = [
      '{"t":"ready"}',
      '{"t":"end","reply":1}',
      '{"t":"hold","reply":2}',
      '{"t":"resume","reply":2}',
      '{"t":"end","reply":2}',
      '{"t":"hold","reply":3}',
      '{"t":"cut","reply":3}',
    ].map((text, at) => soundWord("server", text, at));
    const reports = [
      '{"t":"played","reply":1,"ms":40,"state":"playing"}',
      '{"t":"played","reply":1,"ms":140,"state":"playing"}',
      '{"t":"played","reply":1,"ms":900,"state":"ended"}',
      '{"t":"played","reply":2,"ms":40,"state":"playing"}',
      '{"t":"played","reply":2,"ms":600,"state":"held"}',
      '{"t":"played","reply":2,"ms":2000,"state":"ended"}',
      '{"t":"played","reply":3,"ms":40,"state":"playing"}',
      '{"t":"played","reply":3,"ms":700,"state":"held"}',
      '{"t":"played","reply":3,"ms":700,"state":"cut"}',
    ].map((text, at) => soundWord("window", text, 100 + at));
    const all = [...words, ...reports].filter((word) => word !== null);
    expect(soundTally(all)).toEqual({ replies: 3, holds: 2, resumed: 1, cut: 1, playedToTheEnd: 2 });
    expect(soundTally([])).toEqual({ replies: 0, holds: 0, resumed: 0, cut: 0, playedToTheEnd: 0 });
  });

  it("tells how the reply that began to sound last came to its end", () => {
    const window = (reply: number, state: string, at: number): SoundWord => soundWord("window", JSON.stringify({ t: "played", reply, ms: at, state }), at) as SoundWord;
    const server = (reply: number, t: string, at: number): SoundWord => soundWord("server", JSON.stringify({ t, reply }), at) as SoundWord;
    expect(lastSounded([])).toBeNull();
    expect(lastSounded([server(1, "end", 1)])).toBeNull();
    const first = [window(1, "playing", 10), server(1, "end", 20), window(1, "ended", 30)];
    expect(lastSounded(first)).toEqual({ reply: 1, how: "ended" });
    // The next reply sounds: the one before it no longer says anything of what is heard now.
    expect(lastSounded([...first, window(2, "playing", 40)])).toEqual({ reply: 2, how: "sounding" });
    expect(lastSounded([...first, window(2, "playing", 40), server(2, "hold", 50), window(2, "held", 51), server(2, "resume", 60), window(2, "ended", 70)])).toEqual({ reply: 2, how: "ended" });
    expect(lastSounded([...first, window(2, "playing", 40), server(2, "hold", 50), server(2, "cut", 60), window(2, "cut", 61)])).toEqual({ reply: 2, how: "cut" });
  });
});
