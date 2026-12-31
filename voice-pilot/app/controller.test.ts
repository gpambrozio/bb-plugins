import { type MockInstance, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { EndReason, Signal } from "../shared/protocol";
import { ALIVE_EVERY_MS, Controller, type DeviceState, MESSAGES } from "./controller";
import { FakeAudio, FakeLeg, FakeMicrophone, FakeRpc, deferred, refusal, settled } from "./testing/fake-leg";

const COULD_NOT_START = "Voice Pilot could not start.";
const COULD_NOT_CONNECT = "The call could not connect from this window. Check the network and tap Talk again.";

function named(name: string): Error {
  return Object.assign(new Error("x"), { name });
}

function ended(sessionId: string, holderId: string, reason: EndReason = "ended by voice"): Signal {
  return { kind: "view", view: { sessionId, holderId, phase: { kind: "ended", reason }, startedAt: 0 } };
}

describe("the window's side of a session", () => {
  let rpc: FakeRpc;
  let microphone: FakeMicrophone;
  let media: { getUserMedia: ReturnType<typeof vi.fn<MediaDevices["getUserMedia"]>> };
  let audio: FakeAudio;
  let audiosMade: number;
  let legs: FakeLeg[];
  /** Set to make the next leg fail its offer. */
  let offerFails: Error | null;
  let states: DeviceState[];
  /** What `ended()` answered at each change the window was told of, beside `states`. */
  let reasons: Array<EndReason | null>;
  let onScreen: string | null;
  let controller: Controller;
  let warn: MockInstance<typeof console.warn>;

  const tracks = () => microphone.tracks;
  const leg = (index = 0): FakeLeg => {
    const made = legs[index];
    if (made === undefined) throw new Error(`No leg number ${index + 1} was made.`);
    return made;
  };

  /** Talk, as far as it goes by itself: the server was asked and has not answered. */
  async function asked(): Promise<{ pending: Promise<void> }> {
    const before = rpc.calls("session.start").length;
    const pending = controller.talk();
    await settled();
    expect(rpc.calls("session.start")).toHaveLength(before + 1);
    return { pending };
  }

  /** Talk, answered: the window holds the session. */
  async function holding(sessionId = "s1"): Promise<void> {
    const { pending } = await asked();
    rpc.resolve("session.start", { sessionId, answerSdp: "v=0 answer" });
    await pending;
    expect(controller.state()).toEqual({ kind: "holding", sessionId, muted: false });
  }

  /** Nothing is open on the device: no live microphone, no sound, no leg. */
  function expectNothingOpen(): void {
    expect(tracks().every((track) => track.readyState === "ended")).toBe(true);
    expect(legs.every((made) => made.closed)).toBe(true);
    expect(audio.paused).toBe(true);
    expect(audio.srcObject).toBeNull();
  }

  beforeEach(() => {
    rpc = new FakeRpc();
    microphone = new FakeMicrophone();
    media = { getUserMedia: vi.fn<MediaDevices["getUserMedia"]>(async () => microphone.stream()) };
    audio = new FakeAudio();
    audiosMade = 0;
    legs = [];
    offerFails = null;
    states = [];
    reasons = [];
    onScreen = null;
    warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    controller = new Controller({
      rpc,
      makeLeg: () => {
        const made = new FakeLeg(`v=0 offer ${legs.length + 1}`);
        made.offerFails = offerFails;
        legs.push(made);
        return made;
      },
      media,
      makeAudio: () => {
        audiosMade += 1;
        return audio as unknown as HTMLAudioElement;
      },
      holderId: "win_a",
      client: "desktop",
      threadOnScreen: () => onScreen,
      onChange: (state) => {
        states.push(state);
        reasons.push(controller.ended());
      },
    });
  });

  afterEach(() => {
    // A test that expects something said in the console checks it and clears it: anything left was not expected.
    expect(warn.mock.calls).toEqual([]);
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe("Talk", () => {
    it("Review Focus 1: a refused microphone says what to do and leaves nothing behind", async () => {
      media.getUserMedia.mockRejectedValue(named("NotAllowedError"));
      await controller.talk();
      expect(controller.state()).toEqual({ kind: "failed", message: MESSAGES.denied });
      expect(MESSAGES.denied).toBe("Voice Pilot needs the microphone. Allow it and tap Talk again.");
      expect(rpc.calls("session.start")).toHaveLength(0);
      expect(audio.paused).toBe(true);
      expect(legs).toHaveLength(0);
    });

    it("Review Focus 1: no microphone at all has its own sentence", async () => {
      media.getUserMedia.mockRejectedValue(named("NotFoundError"));
      await controller.talk();
      expect(controller.state()).toEqual({ kind: "failed", message: MESSAGES.noMicrophone });
      expect(MESSAGES.noMicrophone).toBe("There is no microphone to listen with.");
      expect(rpc.calls("session.start")).toHaveLength(0);
      expect(audio.paused).toBe(true);
    });

    it("a microphone that fails some other way gets the plain sentence, and the console says why", async () => {
      const busy = named("NotReadableError");
      media.getUserMedia.mockRejectedValue(busy);
      await controller.talk();
      expect(controller.state()).toEqual({ kind: "failed", message: COULD_NOT_START });
      expect(warn.mock.calls).toEqual([["[voice-pilot] the microphone could not be opened", busy]]);
      warn.mockClear();
      expect(audio.paused).toBe(true);
    });

    it("the audio element is started before the first await", () => {
      const order: string[] = [];
      audio.play = () => {
        order.push("play");
        audio.paused = false;
        return Promise.resolve();
      };
      media.getUserMedia.mockImplementation(() => {
        order.push("getUserMedia");
        return new Promise<MediaStream>(() => undefined);
      });
      void controller.talk();
      // Still inside the tap: nothing was awaited between the call and these.
      expect(order).toEqual(["play", "getUserMedia"]);
      expect(audio.autoplay).toBe(true);
      expect(audio.paused).toBe(false);
      expect(controller.state()).toEqual({ kind: "starting" });
    });

    it("asks for the microphone with the echo taken out, and sends the offer with what the window is", async () => {
      onScreen = "thr_on_screen";
      const { pending } = await asked();
      expect(media.getUserMedia.mock.calls).toEqual([[{ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }]]);
      expect(leg().options).toMatchObject({ audio });
      expect(leg().options?.stream.getTracks()).toEqual(tracks());
      expect(rpc.calls("session.start")).toEqual([
        { holderId: "win_a", intent: 1, client: "desktop", offerSdp: "v=0 offer 1", threadOnScreen: "thr_on_screen", hostId: null },
      ]);
      expect(controller.state()).toEqual({ kind: "starting" });
      rpc.resolve("session.start", { sessionId: "s1", answerSdp: "v=0 answer" });
      await pending;
      expect(leg().answers).toEqual(["v=0 answer"]);
      expect(controller.state()).toEqual({ kind: "holding", sessionId: "s1", muted: false });
      expect(states).toEqual([{ kind: "starting" }, { kind: "holding", sessionId: "s1", muted: false }]);
      expect(tracks().map((track) => track.readyState)).toEqual(["live"]);
    });

    it("does nothing more while a Talk is starting or its session is held, and keeps one audio element", async () => {
      const { pending } = await asked();
      await controller.talk();
      expect(media.getUserMedia).toHaveBeenCalledTimes(1);
      rpc.resolve("session.start", { sessionId: "s1", answerSdp: "v=0 answer" });
      await pending;
      await controller.talk();
      expect(media.getUserMedia).toHaveBeenCalledTimes(1);
      expect(rpc.calls("session.start")).toHaveLength(1);
      controller.end();
      await holding("s2");
      expect(audiosMade).toBe(1);
    });

    it("a start the server refuses shows the server's sentence and closes the leg and the tracks", async () => {
      const sentence = "No OpenAI API key is set, and the ChatGPT sign-in is not available. Set a key in Voice Pilot's settings.";
      const { pending } = await asked();
      rpc.reject("session.start", refusal(sentence));
      await pending;
      expect(controller.state()).toEqual({ kind: "failed", message: sentence });
      expectNothingOpen();
      expect(rpc.calls("session.cancel")).toHaveLength(0);
      expect(rpc.calls("session.intent")).toHaveLength(0);
      // Talk again starts afresh.
      await holding();
    });

    it("shows a plain sentence, never the error's own text, when a start fails with anything else", async () => {
      const crash = Object.assign(new Error("TypeError: undefined is not a function\n    at start (server.js:1:1)"), { code: "handler_error", status: 500 });
      const offline = new TypeError("Failed to fetch");
      for (const error of [crash, offline]) {
        const { pending } = await asked();
        rpc.reject("session.start", error);
        await pending;
        expect(controller.state()).toEqual({ kind: "failed", message: COULD_NOT_START });
        expectNothingOpen();
        expect(warn.mock.calls).toEqual([["[voice-pilot] the server did not start a session", error]]);
        warn.mockClear();
      }
    });

    it("SE-3: a start that fails without the server's refusal gives the Talk up there, since the server may have taken it", async () => {
      // The answer was lost on its way or came too late: the server may hold a call that is being paid for.
      const timedOut = Object.assign(new Error("The request timed out."), { code: "transport_error" });
      const first = await asked();
      rpc.reject("session.start", timedOut);
      await first.pending;
      expect(controller.state()).toEqual({ kind: "failed", message: COULD_NOT_START });
      // The user ended nothing: a session the server made all the same must not be logged "ended by you".
      expect(rpc.calls("session.cancel")).toEqual([{ holderId: "win_a", intent: 1, reason: "failed" }]);
      expect(rpc.calls("session.intent")).toHaveLength(0);
      expect(warn.mock.calls).toEqual([["[voice-pilot] the server did not start a session", timedOut]]);
      warn.mockClear();

      // With no network the word to give it up does not arrive either, and the console says both.
      const offline = new TypeError("Failed to fetch");
      rpc.fails("session.cancel", offline);
      const second = await asked();
      rpc.reject("session.start", offline);
      await second.pending;
      await settled();
      expect(rpc.calls("session.cancel")).toEqual([
        { holderId: "win_a", intent: 1, reason: "failed" },
        { holderId: "win_a", intent: 2, reason: "failed" },
      ]);
      expect(warn.mock.calls).toEqual([
        ["[voice-pilot] the server did not start a session", offline],
        ["[voice-pilot] session.cancel did not reach the server", offline],
      ]);
      warn.mockClear();
      expectNothingOpen();
    });

    it("a leg that cannot make its offer fails the start before the server is asked", async () => {
      const noWebRtc = new Error("RTCPeerConnection is not defined");
      offerFails = noWebRtc;
      await controller.talk();
      expect(controller.state()).toEqual({ kind: "failed", message: COULD_NOT_START });
      expectNothingOpen();
      expect(rpc.calls("session.start")).toHaveLength(0);
      expect(warn.mock.calls).toEqual([["[voice-pilot] the call's offer could not be made", noWebRtc]]);
      warn.mockClear();
    });

    it("SE-6: the window is starting until its call is connected: it holds nothing, mutes nothing and shows no sign of life before", async () => {
      vi.useFakeTimers();
      const connecting = deferred<void>();
      const { pending } = await asked();
      leg().accepting = connecting.promise;
      rpc.resolve("session.start", { sessionId: "s1", answerSdp: "v=0 answer" });
      await settled();
      // The server made the session and may call it live: this window's call is not up yet.
      expect(controller.state()).toEqual({ kind: "starting" });
      controller.setMuted(true);
      await vi.advanceTimersByTimeAsync(ALIVE_EVERY_MS);
      expect(rpc.calls("session.alive")).toHaveLength(0);
      expect(rpc.calls("session.intent")).toHaveLength(0);

      connecting.resolve();
      await pending;
      expect(controller.state()).toEqual({ kind: "holding", sessionId: "s1", muted: false });
      expect(states).toEqual([{ kind: "starting" }, { kind: "holding", sessionId: "s1", muted: false }]);
    });

    it("SE-3: a call that cannot connect from this window is a start that failed, with its own sentence, and the server's session is given up as failed", async () => {
      // What the leg says of a connection that failed, was closed, or did not come up in time; or of an answer it could not take.
      const noRoute = new Error("The call's connection failed before it came up.");
      const { pending } = await asked();
      leg().accepting = Promise.reject(noRoute);
      rpc.resolve("session.start", { sessionId: "s1", answerSdp: "v=0 answer" });
      await pending;
      expect(controller.state()).toEqual({ kind: "failed", message: COULD_NOT_CONNECT });
      expect(states).toEqual([{ kind: "starting" }, { kind: "failed", message: COULD_NOT_CONNECT }]);
      expectNothingOpen();
      // The server made a session for this Talk. Nobody ended it: it is given up as a start that failed.
      expect(rpc.calls("session.cancel")).toEqual([{ holderId: "win_a", intent: 1, reason: "failed" }]);
      expect(rpc.calls("session.intent")).toHaveLength(0);
      // No session of this window ended: none was held.
      expect(controller.ended()).toBeNull();
      expect(warn.mock.calls).toEqual([["[voice-pilot] the call could not connect from this window", noRoute]]);
      warn.mockClear();
    });

    it("End while the call is connecting is the user's End: the leg is closed, and the Talk given up without a reason", async () => {
      const connecting = deferred<void>();
      const { pending } = await asked();
      leg().accepting = connecting.promise;
      rpc.resolve("session.start", { sessionId: "s1", answerSdp: "v=0 answer" });
      await settled();
      controller.end();
      expect(controller.state()).toEqual({ kind: "idle" });
      expect(controller.ended()).toBe("ended by you");
      expectNothingOpen();
      expect(rpc.calls("session.cancel")).toEqual([{ holderId: "win_a", intent: 1 }]);
      // The leg that was closed fails its wait for that reason alone: nothing is shown or said for it.
      connecting.reject(new Error("The call's connection was closed before it came up."));
      await pending;
      expect(controller.state()).toEqual({ kind: "idle" });
    });

    it("Review Focus 5: a session another Talk took over before its answer arrived is not held", async () => {
      const { pending } = await asked();
      controller.onSignal(ended("s1", "win_a", "a new session took over"));
      rpc.resolve("session.start", { sessionId: "s1", answerSdp: "v=0 answer" });
      await pending;
      expect(controller.state()).toEqual({ kind: "idle" });
      expectNothingOpen();
      expect(rpc.calls("session.intent")).toHaveLength(0);
      expect(rpc.calls("session.cancel")).toHaveLength(0);
    });

    it("Review Focus 5: a session another Talk took over while the leg takes its answer is not held", async () => {
      vi.useFakeTimers();
      const taking = deferred<void>();
      const { pending } = await asked();
      leg().accepting = taking.promise;
      rpc.resolve("session.start", { sessionId: "s1", answerSdp: "v=0 answer" });
      await settled();
      // The loser's answer and the view that says its session was taken over arrive within milliseconds.
      controller.onSignal(ended("s1", "win_a", "a new session took over"));
      taking.resolve();
      await pending;
      expect(controller.state()).toEqual({ kind: "idle" });
      expect(states).toEqual([{ kind: "starting" }, { kind: "idle" }]);
      expectNothingOpen();
      expect(controller.ended()).toBe("a new session took over");
      // The server ended it: there is nothing to tell it, and no sign of life to show it.
      expect(rpc.calls("session.intent")).toHaveLength(0);
      expect(rpc.calls("session.cancel")).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(ALIVE_EVERY_MS * 2);
      expect(rpc.calls("session.alive")).toHaveLength(0);
    });

    it("a connection that fails while the Talk is starting fails the start, the console says why, and the Talk is given up", async () => {
      const { pending } = await asked();
      leg().lose();
      expect(controller.state()).toEqual({ kind: "failed", message: COULD_NOT_CONNECT });
      expectNothingOpen();
      expect(warn.mock.calls).toEqual([["[voice-pilot] the call's connection failed before its session was held"]]);
      warn.mockClear();
      expect(rpc.calls("session.cancel")).toEqual([{ holderId: "win_a", intent: 1, reason: "failed" }]);
      expect(rpc.calls("session.intent")).toHaveLength(0);
      // No session of this window ended: none began.
      expect(controller.ended()).toBeNull();
      // The answer that comes all the same is thrown away, like one that comes after End.
      rpc.resolve("session.start", { sessionId: "s1", answerSdp: "v=0 answer" });
      await pending;
      expect(controller.state()).toEqual({ kind: "failed", message: COULD_NOT_CONNECT });
      expect(rpc.calls("session.intent")).toEqual([{ sessionId: "s1", seq: 2, action: "end" }]);
      expect(leg().answers).toEqual([]);
    });

    it("the ending of an earlier session of this window does not stop the Talk after it", async () => {
      const { pending } = await asked();
      controller.onSignal(ended("s0", "win_a"));
      rpc.resolve("session.start", { sessionId: "s1", answerSdp: "v=0 answer" });
      await pending;
      expect(controller.state()).toEqual({ kind: "holding", sessionId: "s1", muted: false });
    });
  });

  describe("End", () => {
    it("stops microphone and sound first, then tells the server", async () => {
      await holding();
      const atTheCall: unknown[] = [];
      rpc.onCall = () => atTheCall.push({ microphone: tracks()[0]?.readyState, soundPaused: audio.paused, legClosed: leg().closed, state: controller.state() });
      controller.end();
      expect(atTheCall).toEqual([{ microphone: "ended", soundPaused: true, legClosed: true, state: { kind: "idle" } }]);
      expect(rpc.calls("session.intent")).toEqual([{ sessionId: "s1", seq: 2, action: "end" }]);
      expectNothingOpen();
    });

    it("AC-SE-1: End during starting stops the microphone at once and a late answer is thrown away", async () => {
      const { pending } = await asked();
      controller.end();
      expect(tracks().every((t) => t.readyState === "ended")).toBe(true);
      expectNothingOpen();
      expect(controller.state()).toEqual({ kind: "idle" });
      // The server is told which Talk to give up, by the number that Talk was sent with.
      expect(rpc.calls("session.cancel")).toEqual([{ holderId: "win_a", intent: 1 }]);
      rpc.resolve("session.start", { sessionId: "s1", answerSdp: "v=0" });
      await pending;
      expect(controller.state()).toEqual({ kind: "idle" });
      expect(rpc.calls("session.intent")).toEqual([expect.objectContaining({ sessionId: "s1", action: "end" })]);
      expect(leg().answers).toEqual([]);
      expectNothingOpen();
    });

    it("AC-SE-1: a start the server refuses because End gave it up is the ending that was asked for", async () => {
      const { pending } = await asked();
      controller.end();
      rpc.reject("session.start", refusal("Voice ended: ended by you."));
      await pending;
      expect(controller.state()).toEqual({ kind: "idle" });
      expect(states).toEqual([{ kind: "starting" }, { kind: "idle" }]);
      expect(rpc.calls("session.intent")).toHaveLength(0);
    });

    it("AC-SE-1: End while the device still asks for the microphone stops it as it arrives, and the server is never asked", async () => {
      const prompt = deferred<MediaStream>();
      media.getUserMedia.mockReturnValue(prompt.promise);
      const pending = controller.talk();
      controller.end();
      expect(controller.state()).toEqual({ kind: "idle" });
      expect(audio.paused).toBe(true);
      prompt.resolve(microphone.stream());
      await pending;
      expect(tracks().map((track) => track.readyState)).toEqual(["ended"]);
      expect(legs).toHaveLength(0);
      expect(rpc.calls("session.start")).toHaveLength(0);
      expect(rpc.calls("session.cancel")).toHaveLength(0);
      expect(controller.state()).toEqual({ kind: "idle" });
    });

    it("AC-SE-1: a microphone refused after End is no failure to show", async () => {
      const prompt = deferred<MediaStream>();
      media.getUserMedia.mockReturnValue(prompt.promise);
      const pending = controller.talk();
      controller.end();
      prompt.reject(named("NotAllowedError"));
      await pending;
      expect(controller.state()).toEqual({ kind: "idle" });
    });

    it("P-9: End while the leg takes the answer ends that Talk, and nothing is held afterwards", async () => {
      vi.useFakeTimers();
      const taking = deferred<void>();
      const { pending } = await asked();
      leg().accepting = taking.promise;
      rpc.resolve("session.start", { sessionId: "s1", answerSdp: "v=0 answer" });
      await settled();
      controller.end();
      expect(rpc.calls("session.cancel")).toEqual([{ holderId: "win_a", intent: 1 }]);
      taking.resolve();
      await pending;
      expect(controller.state()).toEqual({ kind: "idle" });
      expectNothingOpen();
      await vi.advanceTimersByTimeAsync(ALIVE_EVERY_MS * 2);
      expect(rpc.calls("session.alive")).toHaveLength(0);
    });

    it("P-9: a late answer for a Talk that was ended does not disturb the Talk after it", async () => {
      const first = await asked();
      controller.end();
      const second = await asked();
      rpc.resolve("session.start", { sessionId: "s1", answerSdp: "v=0 answer" });
      await first.pending;
      expect(controller.state()).toEqual({ kind: "starting" });
      expect(rpc.calls("session.intent")).toEqual([{ sessionId: "s1", seq: 3, action: "end" }]);
      expect(leg(1).closed).toBe(false);
      rpc.resolve("session.start", { sessionId: "s2", answerSdp: "v=0 answer" });
      await second.pending;
      expect(controller.state()).toEqual({ kind: "holding", sessionId: "s2", muted: false });
      expect(rpc.calls("session.start")).toMatchObject([{ intent: 1 }, { intent: 2 }]);
    });

    it("does nothing where nothing is started or held", async () => {
      controller.end();
      media.getUserMedia.mockRejectedValueOnce(named("NotAllowedError"));
      await controller.talk();
      controller.end();
      expect(controller.state()).toEqual({ kind: "failed", message: MESSAGES.denied });
      expect(rpc.calls("session.intent")).toHaveLength(0);
      expect(rpc.calls("session.cancel")).toHaveLength(0);
    });

    it("has acted on the device all the same when the server cannot be told, and the console says so", async () => {
      const offline = new TypeError("Failed to fetch");
      await holding();
      rpc.fails("session.intent", offline);
      controller.end();
      await settled();
      expect(controller.state()).toEqual({ kind: "idle" });
      expectNothingOpen();
      expect(warn.mock.calls).toEqual([["[voice-pilot] session.intent did not reach the server", offline]]);
      warn.mockClear();
    });
  });

  describe("Mute", () => {
    it("mute disables the track before the server is told, and unmute is never applied from a signal", async () => {
      await holding();
      const enabledAtTheCall: unknown[] = [];
      rpc.onCall = () => enabledAtTheCall.push(tracks()[0]?.enabled);

      controller.setMuted(true);
      expect(enabledAtTheCall).toEqual([false]);
      expect(rpc.calls("session.intent")).toEqual([{ sessionId: "s1", seq: 2, action: "mute" }]);
      expect(controller.state()).toEqual({ kind: "holding", sessionId: "s1", muted: true });

      // M-1: the session never unmutes by itself, whatever the server sends.
      controller.onSignal({ kind: "mute", sessionId: "s1", muted: false });
      expect(tracks()[0]?.enabled).toBe(false);
      expect(controller.state()).toEqual({ kind: "holding", sessionId: "s1", muted: true });
      expect(rpc.calls("session.intent")).toHaveLength(1);

      controller.setMuted(false);
      expect(enabledAtTheCall).toEqual([false, true]);
      expect(rpc.calls("session.intent")).toEqual([
        { sessionId: "s1", seq: 2, action: "mute" },
        { sessionId: "s1", seq: 3, action: "unmute" },
      ]);
      expect(controller.state()).toEqual({ kind: "holding", sessionId: "s1", muted: false });
    });

    it("M-1: a mute asked for by voice disables the track, and the server is not told what it already knows", async () => {
      await holding();
      controller.onSignal({ kind: "mute", sessionId: "another session", muted: true });
      expect(tracks()[0]?.enabled).toBe(true);
      controller.onSignal({ kind: "mute", sessionId: "s1", muted: true });
      expect(tracks()[0]?.enabled).toBe(false);
      expect(controller.state()).toEqual({ kind: "holding", sessionId: "s1", muted: true });
      expect(rpc.calls("session.intent")).toHaveLength(0);
    });

    it("says nothing to the server for a mute that changes nothing", async () => {
      await holding();
      controller.setMuted(false);
      controller.setMuted(true);
      controller.setMuted(true);
      expect(rpc.calls("session.intent")).toEqual([{ sessionId: "s1", seq: 2, action: "mute" }]);
    });

    it("there is no Mute before the session is held", async () => {
      controller.setMuted(true);
      expect(controller.state()).toEqual({ kind: "idle" });
      const { pending } = await asked();
      controller.setMuted(true);
      controller.onSignal({ kind: "mute", sessionId: "s1", muted: true });
      expect(controller.state()).toEqual({ kind: "starting" });
      expect(tracks()[0]?.enabled).toBe(true);
      rpc.resolve("session.start", { sessionId: "s1", answerSdp: "v=0 answer" });
      await pending;
      expect(controller.state()).toEqual({ kind: "holding", sessionId: "s1", muted: false });
      expect(rpc.calls("session.intent")).toHaveLength(0);
    });
  });

  describe("what the server says", () => {
    it("intents are numbered upward, and a view for another holder's session is ignored", async () => {
      await holding();
      controller.setMuted(true);
      controller.setMuted(false);
      controller.onSignal(ended("s9", "win_b"));
      expect(controller.state()).toEqual({ kind: "holding", sessionId: "s1", muted: false });
      expect(tracks()[0]?.readyState).toBe("live");
      controller.end();
      expect(rpc.calls("session.intent")).toEqual([
        { sessionId: "s1", seq: 2, action: "mute" },
        { sessionId: "s1", seq: 3, action: "unmute" },
        { sessionId: "s1", seq: 4, action: "end" },
      ]);
      // The next Talk takes the next number: one count for everything this window asks.
      await asked();
      expect(rpc.calls("session.start")).toMatchObject([{ intent: 1 }, { intent: 5 }]);
    });

    it("when the server says this session ended, microphone and sound stop", async () => {
      await holding();
      controller.onSignal({ kind: "view", view: { sessionId: "s1", holderId: "win_a", phase: { kind: "live", muted: false, activity: "speaking" }, startedAt: 0 } });
      expect(controller.state()).toEqual({ kind: "holding", sessionId: "s1", muted: false });
      controller.onSignal(ended("s1", "win_a"));
      expect(controller.state()).toEqual({ kind: "idle" });
      expectNothingOpen();
      // The server ended it: there is nothing to tell it.
      expect(rpc.calls("session.intent")).toHaveLength(0);
    });

    it("a connection that fails stops the microphone and the sound, then tells the server it was lost, not ended by the user", async () => {
      await holding();
      const atTheCall: unknown[] = [];
      rpc.onCall = () => atTheCall.push({ microphone: tracks()[0]?.readyState, soundPaused: audio.paused, legClosed: leg().closed, state: controller.state() });
      leg().lose();
      expect(atTheCall).toEqual([{ microphone: "ended", soundPaused: true, legClosed: true, state: { kind: "idle" } }]);
      // Not a failed start: the session was held, and it is over. Why is `ended()`'s to say.
      expect(controller.state()).toEqual({ kind: "idle" });
      expectNothingOpen();
      expect(rpc.calls("session.intent")).toEqual([{ sessionId: "s1", seq: 2, action: "lost" }]);
      expect(rpc.calls("session.cancel")).toHaveLength(0);
    });

    it("a leg that was let go says nothing of the session after it", async () => {
      await holding();
      controller.end();
      await holding("s2");
      leg(0).lose();
      expect(controller.state()).toEqual({ kind: "holding", sessionId: "s2", muted: false });
    });
  });

  describe("why this window's session ended", () => {
    it("is nothing before any session, and nothing while one is held", async () => {
      expect(controller.ended()).toBeNull();
      await holding();
      expect(controller.ended()).toBeNull();
      expect(reasons).toEqual([null, null]);
    });

    it("is the reason the server gave for this window's own session, told with the state it changed with", async () => {
      await holding();
      controller.onSignal(ended("s9", "win_b", "the plugin stopped"));
      expect(controller.ended()).toBeNull();
      controller.onSignal(ended("s1", "win_a", "quiet for ten minutes"));
      expect(controller.ended()).toBe("quiet for ten minutes");
      expect(states).toEqual([{ kind: "starting" }, { kind: "holding", sessionId: "s1", muted: false }, { kind: "idle" }]);
      expect(reasons).toEqual([null, null, "quiet for ten minutes"]);
    });

    it("is the connection was lost when this window lost its leg, said here without waiting for the server", async () => {
      await holding();
      leg().lose();
      expect(controller.ended()).toBe("the connection was lost");
      expect(states.at(-1)).toEqual({ kind: "idle" });
      expect(reasons).toEqual([null, null, "the connection was lost"]);
      // The server's own word for it changes nothing, and is not told again.
      controller.onSignal(ended("s1", "win_a", "the connection was lost"));
      expect(reasons).toHaveLength(3);
    });

    it("is the server's reason when that comes after the leg was lost: a take-over hangs the call up before its view arrives", async () => {
      await holding();
      leg().lose();
      controller.onSignal(ended("s1", "win_a", "a new session took over"));
      expect(controller.ended()).toBe("a new session took over");
      expect(controller.state()).toEqual({ kind: "idle" });
      expect(states.slice(2)).toEqual([{ kind: "idle" }, { kind: "idle" }]);
      expect(reasons).toEqual([null, null, "the connection was lost", "a new session took over"]);
    });

    it('is "ended by you" at once when the user ends a held session, and the server\'s same word for it is no news', async () => {
      await holding();
      controller.end();
      // The window knows its own ending: it does not wait for the server to say so.
      expect(controller.ended()).toBe("ended by you");
      expect(states.slice(2)).toEqual([{ kind: "idle" }]);
      expect(reasons.slice(2)).toEqual(["ended by you"]);
      controller.onSignal(ended("s1", "win_a", "ended by you"));
      expect(controller.ended()).toBe("ended by you");
      expect(reasons).toHaveLength(3);
      expect(rpc.calls("session.intent")).toEqual([{ sessionId: "s1", seq: 2, action: "end" }]);
    });

    it("is the server's reason when the server made something else of a session the user ended", async () => {
      await holding();
      controller.end();
      // Another window's Talk took the session over as End was on its way.
      controller.onSignal(ended("s1", "win_a", "a new session took over"));
      expect(controller.ended()).toBe("a new session took over");
      expect(states.slice(2)).toEqual([{ kind: "idle" }, { kind: "idle" }]);
      expect(reasons.slice(2)).toEqual(["ended by you", "a new session took over"]);
    });

    it('is "ended by you" at once when the user ends a Talk that is still starting, whatever answer comes late', async () => {
      const { pending } = await asked();
      controller.end();
      expect(controller.ended()).toBe("ended by you");
      expect(states).toEqual([{ kind: "starting" }, { kind: "idle" }]);
      expect(reasons).toEqual([null, "ended by you"]);
      rpc.resolve("session.start", { sessionId: "s1", answerSdp: "v=0 answer" });
      await pending;
      expect(controller.ended()).toBe("ended by you");
      expect(states).toHaveLength(2);
    });

    it("is nothing after an End where nothing was started or held", async () => {
      controller.end();
      expect(controller.ended()).toBeNull();
      media.getUserMedia.mockRejectedValueOnce(named("NotAllowedError"));
      await controller.talk();
      controller.end();
      expect(controller.ended()).toBeNull();
      expect(controller.state()).toEqual({ kind: "failed", message: MESSAGES.denied });
    });

    it("is cleared when the next Talk begins, and a late word about the session before it does not bring it back", async () => {
      await holding();
      controller.onSignal(ended("s1", "win_a", "ended by voice"));
      expect(controller.ended()).toBe("ended by voice");
      const { pending } = await asked();
      expect(controller.ended()).toBeNull();
      expect(states.at(-1)).toEqual({ kind: "starting" });
      expect(reasons.at(-1)).toBeNull();
      controller.onSignal(ended("s1", "win_a", "ended by voice"));
      rpc.resolve("session.start", { sessionId: "s2", answerSdp: "v=0 answer" });
      await pending;
      controller.onSignal(ended("s1", "win_a", "ended by voice"));
      expect(controller.state()).toEqual({ kind: "holding", sessionId: "s2", muted: false });
      expect(controller.ended()).toBeNull();
    });

    it("is nothing after a Talk that failed, though the server says only now how the session before it ended", async () => {
      await holding();
      controller.end();
      media.getUserMedia.mockRejectedValueOnce(named("NotAllowedError"));
      await controller.talk();
      const told = states.length;
      controller.onSignal(ended("s1", "win_a", "ended by you"));
      expect(controller.ended()).toBeNull();
      expect(states).toHaveLength(told);
      expect(controller.state()).toEqual({ kind: "failed", message: MESSAGES.denied });
    });

    it("is the reason of a session that ended before its answer arrived", async () => {
      const { pending } = await asked();
      controller.onSignal(ended("s1", "win_a", "a new session took over"));
      rpc.resolve("session.start", { sessionId: "s1", answerSdp: "v=0 answer" });
      await pending;
      expect(controller.ended()).toBe("a new session took over");
      expect(states).toEqual([{ kind: "starting" }, { kind: "idle" }]);
      expect(reasons).toEqual([null, "a new session took over"]);
    });

    it("is nothing after a start that failed, whatever the server then says of the Talk it gave up", async () => {
      const { pending } = await asked();
      leg().accepting = Promise.reject(new Error("Failed to parse SessionDescription."));
      rpc.resolve("session.start", { sessionId: "s1", answerSdp: "nonsense" });
      await pending;
      warn.mockClear();
      // The server ends the session it had made, as the window asked: as a start that failed.
      controller.onSignal(ended("s1", "win_a", "the connection was lost"));
      expect(controller.state()).toEqual({ kind: "failed", message: COULD_NOT_CONNECT });
      expect(controller.ended()).toBeNull();
      expect(states).toEqual([{ kind: "starting" }, { kind: "failed", message: COULD_NOT_CONNECT }]);
    });
  });

  describe("the window going", () => {
    it("stops the microphone and the sound, then tells the server the call was lost, not ended by the user", async () => {
      await holding();
      const atTheCall: unknown[] = [];
      rpc.onCall = () => atTheCall.push({ microphone: tracks()[0]?.readyState, soundPaused: audio.paused, legClosed: leg().closed, state: controller.state() });
      controller.release();
      expect(atTheCall).toEqual([{ microphone: "ended", soundPaused: true, legClosed: true, state: { kind: "idle" } }]);
      expect(rpc.calls("session.intent")).toEqual([{ sessionId: "s1", seq: 2, action: "lost" }]);
      expect(rpc.calls("session.cancel")).toHaveLength(0);
      expect(controller.ended()).toBe("the connection was lost");
      expectNothingOpen();
    });

    it("sends no sign of life afterwards", async () => {
      vi.useFakeTimers();
      await holding();
      controller.release();
      await vi.advanceTimersByTimeAsync(ALIVE_EVERY_MS * 4);
      expect(rpc.calls("session.alive")).toHaveLength(0);
    });

    it("gives up a Talk that is still starting, which has no session yet to call lost, and claims no End of the user's", async () => {
      const { pending } = await asked();
      controller.release();
      expectNothingOpen();
      expect(controller.state()).toEqual({ kind: "idle" });
      expect(controller.ended()).toBeNull();
      // No End of the user's: a session the server made for it ends as the connection was lost.
      expect(rpc.calls("session.cancel")).toEqual([{ holderId: "win_a", intent: 1, reason: "failed" }]);
      expect(rpc.calls("session.intent")).toHaveLength(0);
      // Its answer, when it comes late, is thrown away like any other, and its session ended by its id.
      rpc.resolve("session.start", { sessionId: "s1", answerSdp: "v=0 answer" });
      await pending;
      expect(controller.state()).toEqual({ kind: "idle" });
      expect(leg().answers).toEqual([]);
    });

    it("does nothing where nothing is started or held", () => {
      controller.release();
      expect(states).toEqual([]);
      expect(rpc.calls("session.intent")).toHaveLength(0);
      expect(rpc.calls("session.cancel")).toHaveLength(0);
    });
  });

  describe("the sign of life", () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    it("an alive call goes out every fifteen seconds while holding, and none after", async () => {
      expect(ALIVE_EVERY_MS).toBe(15_000);
      const { pending } = await asked();
      await vi.advanceTimersByTimeAsync(ALIVE_EVERY_MS * 2);
      expect(rpc.calls("session.alive")).toHaveLength(0);
      rpc.resolve("session.start", { sessionId: "s1", answerSdp: "v=0 answer" });
      await pending;
      await vi.advanceTimersByTimeAsync(ALIVE_EVERY_MS - 1);
      expect(rpc.calls("session.alive")).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(1);
      expect(rpc.calls("session.alive")).toEqual([{ sessionId: "s1" }]);
      await vi.advanceTimersByTimeAsync(ALIVE_EVERY_MS * 2);
      expect(rpc.calls("session.alive")).toHaveLength(3);
      controller.end();
      await vi.advanceTimersByTimeAsync(ALIVE_EVERY_MS * 4);
      expect(rpc.calls("session.alive")).toHaveLength(3);
    });

    it("none goes out after the server ended the session, or after its connection failed", async () => {
      await holding();
      controller.onSignal(ended("s1", "win_a"));
      await holding("s2");
      leg(1).lose();
      await vi.advanceTimersByTimeAsync(ALIVE_EVERY_MS * 4);
      expect(rpc.calls("session.alive")).toHaveLength(0);
    });

    it("a session the server no longer has is let go at the next sign of life", async () => {
      await holding();
      rpc.answers("session.alive", { live: false, muted: false });
      await vi.advanceTimersByTimeAsync(ALIVE_EVERY_MS);
      expect(controller.state()).toEqual({ kind: "idle" });
      expectNothingOpen();
      expect(rpc.calls("session.intent")).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(ALIVE_EVERY_MS * 4);
      expect(rpc.calls("session.alive")).toHaveLength(1);
    });

    it("an answer about a session that was ended meanwhile does not stop the session after it", async () => {
      await holding();
      const answer = deferred<{ live: boolean; muted: boolean }>();
      rpc.call = ((original) => (method: string, input: unknown) => (method === "session.alive" ? answer.promise : original(method, input)))(rpc.call.bind(rpc));
      await vi.advanceTimersByTimeAsync(ALIVE_EVERY_MS);
      controller.end();
      await holding("s2");
      answer.resolve({ live: false, muted: false });
      await settled();
      expect(controller.state()).toEqual({ kind: "holding", sessionId: "s2", muted: false });
    });

    it("B5: a mute by voice this window never heard of reaches it with the next sign of life, and the server is not told what it knows", async () => {
      await holding();
      // The one broadcast that told of the mute was lost: the server's answer says it again.
      rpc.answers("session.alive", { live: true, muted: true });
      await vi.advanceTimersByTimeAsync(ALIVE_EVERY_MS);
      expect(tracks()[0]?.enabled).toBe(false);
      expect(controller.state()).toEqual({ kind: "holding", sessionId: "s1", muted: true });
      expect(states.at(-1)).toEqual({ kind: "holding", sessionId: "s1", muted: true });
      expect(rpc.calls("session.intent")).toHaveLength(0);
    });

    it("M-1: nothing unmutes from a sign of life, whatever the server says of the microphone", async () => {
      await holding();
      controller.setMuted(true);
      rpc.answers("session.alive", { live: true, muted: false });
      await vi.advanceTimersByTimeAsync(ALIVE_EVERY_MS * 2);
      expect(tracks()[0]?.enabled).toBe(false);
      expect(controller.state()).toEqual({ kind: "holding", sessionId: "s1", muted: true });
    });

    it("B5: an answer that was asked for before the user's own Unmute does not mute again", async () => {
      await holding();
      controller.setMuted(true);
      const answer = deferred<{ live: boolean; muted: boolean }>();
      const original = rpc.call.bind(rpc);
      rpc.call = (method: string, input: unknown) => {
        const made = original(method, input);
        return method === "session.alive" ? answer.promise : made;
      };
      // The sign of life goes out while the microphone is muted, and the user unmutes before it is answered.
      await vi.advanceTimersByTimeAsync(ALIVE_EVERY_MS);
      expect(rpc.calls("session.alive")).toHaveLength(1);
      controller.setMuted(false);
      answer.resolve({ live: true, muted: true });
      await settled();
      expect(tracks()[0]?.enabled).toBe(true);
      expect(controller.state()).toEqual({ kind: "holding", sessionId: "s1", muted: false });

      // One asked for after that Unmute is the server's word again: the voice muted since.
      rpc.call = original;
      rpc.answers("session.alive", { live: true, muted: true });
      await vi.advanceTimersByTimeAsync(ALIVE_EVERY_MS);
      expect(controller.state()).toEqual({ kind: "holding", sessionId: "s1", muted: true });
    });

    it("B2: asked to check, it shows a sign of life at once, and lets go of a session the server no longer has", async () => {
      controller.check();
      expect(rpc.calls("session.alive")).toHaveLength(0);
      await holding();
      controller.check();
      expect(rpc.calls("session.alive")).toEqual([{ sessionId: "s1" }]);
      await settled();
      expect(controller.state()).toEqual({ kind: "holding", sessionId: "s1", muted: false });

      rpc.answers("session.alive", { live: false, muted: false });
      controller.check();
      await settled();
      expect(controller.state()).toEqual({ kind: "idle" });
      expectNothingOpen();
    });

    it("one that does not reach the server is said in the console, and the session goes on", async () => {
      const offline = new TypeError("Failed to fetch");
      await holding();
      rpc.fails("session.alive", offline);
      await vi.advanceTimersByTimeAsync(ALIVE_EVERY_MS);
      expect(controller.state()).toEqual({ kind: "holding", sessionId: "s1", muted: false });
      expect(warn.mock.calls).toEqual([["[voice-pilot] session.alive did not reach the server", offline]]);
      warn.mockClear();
    });
  });
});
