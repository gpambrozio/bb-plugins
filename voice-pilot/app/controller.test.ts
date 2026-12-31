import { type MockInstance, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { rpcContract } from "../shared/contract";
import type { Client, EndReason, Signal } from "../shared/protocol";
import { ALIVE_EVERY_MS, Controller, type DeviceState, MESSAGES, REASON_WAIT_MS } from "./controller";
import { FakeMicrophone, FakeRpc, FakeSound, deferred, refusal, settled } from "./testing/fake-device";

const COULD_NOT_START = "Voice Pilot could not start.";
const COULD_NOT_CONNECT = "The sound could not connect from this window. Check the network and tap Talk again.";
const LEFT_THE_SCREEN = "Voice Pilot stopped because the app left the screen. Tap Talk again.";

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
  /** Every sound connection the window made, oldest first: one for each Talk. */
  let sounds: FakeSound[];
  let states: DeviceState[];
  /** What `ended()` answered at each change the window was told of, beside `states`. */
  let reasons: Array<EndReason | null>;
  let onScreen: string | null;
  /** Who waits to hear that the page left the screen. */
  let hiddenListeners: Set<() => void>;
  /** Every time the window asked for the screen to stay on, and whether it has let that go since. */
  let wakeLocks: Array<{ released: boolean }>;
  let controller: Controller;
  let warn: MockInstance<typeof console.warn>;

  const tracks = () => microphone.tracks;
  const sound = (index = 0): FakeSound => {
    const made = sounds[index];
    if (made === undefined) throw new Error(`No sound number ${index + 1} was made.`);
    return made;
  };

  /** The page leaves the screen. */
  const hide = (): void => {
    for (const listener of [...hiddenListeners]) listener();
  };

  /** A window's Controller in a client of the given kind. */
  function build(client: Client): Controller {
    return new Controller({
      rpc,
      makeSound: () => {
        const made = new FakeSound();
        sounds.push(made);
        return made;
      },
      media,
      onHidden: (listener) => {
        hiddenListeners.add(listener);
        return () => hiddenListeners.delete(listener);
      },
      keepAwake: () => {
        const lock = { released: false };
        wakeLocks.push(lock);
        return () => {
          lock.released = true;
        };
      },
      holderId: "win_a",
      client,
      stopsWhenHidden: client === "phone",
      threadOnScreen: () => onScreen,
      onChange: (state) => {
        states.push(state);
        reasons.push(controller.ended());
      },
    });
  }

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
    rpc.resolve("session.start", { sessionId, ticket: "t1" });
    await pending;
    expect(controller.state()).toEqual({ kind: "holding", sessionId, muted: false });
  }

  /** Nothing is open on the device: no live microphone, and no sound connection that was not let go. */
  function expectNothingOpen(): void {
    expect(tracks().every((track) => track.readyState === "ended")).toBe(true);
    expect(sounds.every((made) => made.closed)).toBe(true);
  }

  beforeEach(() => {
    rpc = new FakeRpc();
    microphone = new FakeMicrophone();
    media = { getUserMedia: vi.fn<MediaDevices["getUserMedia"]>(async () => microphone.stream()) };
    sounds = [];
    states = [];
    reasons = [];
    onScreen = null;
    warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    hiddenListeners = new Set();
    wakeLocks = [];
    controller = build("desktop");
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
      expectNothingOpen();
    });

    it("Review Focus 1: no microphone at all has its own sentence", async () => {
      media.getUserMedia.mockRejectedValue(named("NotFoundError"));
      await controller.talk();
      expect(controller.state()).toEqual({ kind: "failed", message: MESSAGES.noMicrophone });
      expect(MESSAGES.noMicrophone).toBe("There is no microphone to listen with.");
      expect(rpc.calls("session.start")).toHaveLength(0);
      expectNothingOpen();
    });

    it("a microphone that fails some other way gets the plain sentence, and the console says why", async () => {
      const busy = named("NotReadableError");
      media.getUserMedia.mockRejectedValue(busy);
      await controller.talk();
      expect(controller.state()).toEqual({ kind: "failed", message: COULD_NOT_START });
      expect(warn.mock.calls).toEqual([["[voice-pilot] the microphone could not be opened", busy]]);
      warn.mockClear();
      expectNothingOpen();
    });

    it("the sound context is made and started inside the tap, before anything is awaited", () => {
      let primedAtTheMicrophone: boolean | null = null;
      media.getUserMedia.mockImplementation(() => {
        primedAtTheMicrophone = sound().primed;
        return new Promise<MediaStream>(() => undefined);
      });
      void controller.talk();
      // Still inside the tap: nothing was awaited between the call and these.
      expect(sound().primed).toBe(true);
      expect(primedAtTheMicrophone).toBe(true);
      expect(sound().options).toBeNull();
      expect(controller.state()).toEqual({ kind: "starting" });
    });

    it("asks for the microphone with the echo taken out, tells the server what the window is, and opens the sound with the answer's ticket", async () => {
      onScreen = "thr_on_screen";
      const { pending } = await asked();
      expect(media.getUserMedia.mock.calls).toEqual([[{ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }]]);
      expect(rpc.calls("session.start")).toEqual([{ holderId: "win_a", intent: 1, client: "desktop", threadOnScreen: "thr_on_screen", hostId: null }]);
      expect(controller.state()).toEqual({ kind: "starting" });
      // No sound connection before the server's answer: the ticket it is opened with is in it.
      expect(sound().options).toBeNull();
      rpc.resolve("session.start", { sessionId: "s1", ticket: "ticket-1" });
      await pending;
      expect(sound().options).toMatchObject({ sessionId: "s1", ticket: "ticket-1" });
      expect(sound().options?.stream.getTracks()).toEqual(tracks());
      expect(controller.state()).toEqual({ kind: "holding", sessionId: "s1", muted: false });
      expect(states).toEqual([{ kind: "starting" }, { kind: "holding", sessionId: "s1", muted: false }]);
      expect(tracks().map((track) => track.readyState)).toEqual(["live"]);
    });

    it("does nothing more while a Talk is starting or its session is held, and makes one sound for each Talk", async () => {
      const { pending } = await asked();
      await controller.talk();
      expect(media.getUserMedia).toHaveBeenCalledTimes(1);
      rpc.resolve("session.start", { sessionId: "s1", ticket: "t1" });
      await pending;
      await controller.talk();
      expect(media.getUserMedia).toHaveBeenCalledTimes(1);
      expect(rpc.calls("session.start")).toHaveLength(1);
      controller.end();
      expect(sounds).toHaveLength(1);
      await holding("s2");
      expect(sounds.map((made) => made.closed)).toEqual([true, false]);
    });

    it("a start the server refuses shows the server's sentence and lets go of the sound and the tracks", async () => {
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
      // The answer was lost on its way or came too late: the server may hold a session that is being paid for.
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

    it('SE-6: the window is starting until the server said "ready" on its sound connection: it holds nothing, mutes nothing and shows no sign of life before', async () => {
      vi.useFakeTimers();
      const connecting = deferred<void>();
      const { pending } = await asked();
      sound().opening = connecting.promise;
      rpc.resolve("session.start", { sessionId: "s1", ticket: "t1" });
      await settled();
      // The server made the session and may call it live: this window's sound connection is not up yet.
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

    it("SE-3: a sound connection that does not come up is a start that failed, with its own sentence, and the server's session is given up as failed", async () => {
      // What the sound says of a socket that closed, of processors that could not load, or of a "ready" that never came.
      const noRoute = new Error("The sound connection closed before it came up (code 1006).");
      const { pending } = await asked();
      sound().opening = Promise.reject(noRoute);
      rpc.resolve("session.start", { sessionId: "s1", ticket: "t1" });
      await pending;
      expect(controller.state()).toEqual({ kind: "failed", message: COULD_NOT_CONNECT });
      expect(states).toEqual([{ kind: "starting" }, { kind: "failed", message: COULD_NOT_CONNECT }]);
      expectNothingOpen();
      // The server made a session for this Talk. Nobody ended it: it is given up as a start that failed.
      expect(rpc.calls("session.cancel")).toEqual([{ holderId: "win_a", intent: 1, reason: "failed" }]);
      expect(rpc.calls("session.intent")).toHaveLength(0);
      // No session of this window ended: none was held.
      expect(controller.ended()).toBeNull();
      expect(warn.mock.calls).toEqual([["[voice-pilot] the sound could not connect from this window", noRoute]]);
      warn.mockClear();
    });

    it("End while the sound is connecting is the user's End: the sound is let go, and the Talk given up without a reason", async () => {
      const connecting = deferred<void>();
      const { pending } = await asked();
      sound().opening = connecting.promise;
      rpc.resolve("session.start", { sessionId: "s1", ticket: "t1" });
      await settled();
      controller.end();
      expect(controller.state()).toEqual({ kind: "idle" });
      expect(controller.ended()).toBe("ended by you");
      expectNothingOpen();
      expect(rpc.calls("session.cancel")).toEqual([{ holderId: "win_a", intent: 1 }]);
      // The sound that was let go fails its wait for that reason alone: nothing is shown or said for it.
      connecting.reject(new Error("The sound connection was closed before it came up."));
      await pending;
      expect(controller.state()).toEqual({ kind: "idle" });
    });

    it("Review Focus 5: a session another Talk took over before its answer arrived is not held", async () => {
      const { pending } = await asked();
      controller.onSignal(ended("s1", "win_a", "a new session took over"));
      rpc.resolve("session.start", { sessionId: "s1", ticket: "t1" });
      await pending;
      expect(controller.state()).toEqual({ kind: "idle" });
      expectNothingOpen();
      expect(rpc.calls("session.intent")).toHaveLength(0);
      expect(rpc.calls("session.cancel")).toHaveLength(0);
    });

    it("Review Focus 5: a session another Talk took over while the sound is connecting is not held", async () => {
      vi.useFakeTimers();
      const taking = deferred<void>();
      const { pending } = await asked();
      sound().opening = taking.promise;
      rpc.resolve("session.start", { sessionId: "s1", ticket: "t1" });
      await settled();
      // The loser's answer and the view that says its session was taken over arrive within milliseconds.
      controller.onSignal(ended("s9", "win_b", "ended by voice"));
      expect(controller.state()).toEqual({ kind: "starting" });
      controller.onSignal(ended("s1", "win_a", "a new session took over"));
      // At once: the microphone is not left open, nor the card on Connecting, until the sound's wait is over.
      expect(controller.state()).toEqual({ kind: "idle" });
      expectNothingOpen();
      expect(controller.ended()).toBe("a new session took over");
      taking.resolve();
      await pending;
      expect(controller.state()).toEqual({ kind: "idle" });
      expect(states).toEqual([{ kind: "starting" }, { kind: "idle" }]);
      expect(reasons).toEqual([null, "a new session took over"]);
      // The server ended it: there is nothing to tell it, and no sign of life to show it.
      expect(rpc.calls("session.intent")).toHaveLength(0);
      expect(rpc.calls("session.cancel")).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(ALIVE_EVERY_MS * 2);
      expect(rpc.calls("session.alive")).toHaveLength(0);
    });

    it("Review Focus 5: a session the server ended while the sound was connecting, and whose socket it then closed, ended: it did not fail", async () => {
      const connecting = deferred<void>();
      const { pending } = await asked();
      sound().opening = connecting.promise;
      rpc.resolve("session.start", { sessionId: "s1", ticket: "t1" });
      await settled();
      controller.onSignal(ended("s1", "win_a", "a new session took over"));
      connecting.reject(new Error("The sound connection closed before it came up (code 1000)."));
      await pending;
      expect(controller.state()).toEqual({ kind: "idle" });
      expect(controller.ended()).toBe("a new session took over");
      expectNothingOpen();
      // The server ended it: there is nothing to give up there.
      expect(rpc.calls("session.cancel")).toHaveLength(0);
      expect(rpc.calls("session.intent")).toHaveLength(0);
    });

    it("the ending of an earlier session of this window does not stop the Talk after it", async () => {
      const { pending } = await asked();
      controller.onSignal(ended("s0", "win_a"));
      rpc.resolve("session.start", { sessionId: "s1", ticket: "t1" });
      await pending;
      expect(controller.state()).toEqual({ kind: "holding", sessionId: "s1", muted: false });
    });
  });

  describe("End", () => {
    it("stops microphone and sound first, then tells the server", async () => {
      await holding();
      const atTheCall: unknown[] = [];
      rpc.onCall = () => atTheCall.push({ microphone: tracks()[0]?.readyState, soundClosed: sound().closed, state: controller.state() });
      controller.end();
      expect(atTheCall).toEqual([{ microphone: "ended", soundClosed: true, state: { kind: "idle" } }]);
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
      rpc.resolve("session.start", { sessionId: "s1", ticket: "t1" });
      await pending;
      expect(controller.state()).toEqual({ kind: "idle" });
      expect(rpc.calls("session.intent")).toEqual([expect.objectContaining({ sessionId: "s1", action: "end" })]);
      // No sound connection was opened for it.
      expect(sound().options).toBeNull();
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
      expect(sound().closed).toBe(true);
      prompt.resolve(microphone.stream());
      await pending;
      expect(tracks().map((track) => track.readyState)).toEqual(["ended"]);
      expect(sound().options).toBeNull();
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

    it("P-9: End while the sound is connecting ends that Talk, and nothing is held afterwards", async () => {
      vi.useFakeTimers();
      const taking = deferred<void>();
      const { pending } = await asked();
      sound().opening = taking.promise;
      rpc.resolve("session.start", { sessionId: "s1", ticket: "t1" });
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
      rpc.resolve("session.start", { sessionId: "s1", ticket: "t1" });
      await first.pending;
      expect(controller.state()).toEqual({ kind: "starting" });
      expect(rpc.calls("session.intent")).toEqual([{ sessionId: "s1", seq: 3, action: "end" }]);
      expect(sound(1).closed).toBe(false);
      rpc.resolve("session.start", { sessionId: "s2", ticket: "t1" });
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

    it("an Unmute whose word does not reach the server mutes the microphone again and shows Muted: the server would send the service silence for it", async () => {
      const offline = new TypeError("Failed to fetch");
      await holding();
      controller.setMuted(true);
      rpc.fails("session.intent", offline);
      controller.setMuted(false);
      expect(tracks()[0]?.enabled).toBe(true);
      await settled();
      expect(tracks()[0]?.enabled).toBe(false);
      expect(controller.state()).toEqual({ kind: "holding", sessionId: "s1", muted: true });
      expect(states.at(-1)).toEqual({ kind: "holding", sessionId: "s1", muted: true });
      // The server is told nothing more: it has the session muted, which is what the window now shows.
      expect(rpc.calls("session.intent")).toHaveLength(2);
      expect(warn.mock.calls).toEqual([["[voice-pilot] session.intent did not reach the server", offline]]);
      warn.mockClear();
    });

    it("an Unmute that failed changes nothing once the user has tapped Mute and Unmute since", async () => {
      await holding();
      controller.setMuted(true);
      const first = deferred<unknown>();
      const original = rpc.call.bind(rpc);
      rpc.call = (method: string, input: unknown) => {
        const made = original(method, input);
        return (input as { seq?: number }).seq === 3 ? first.promise : made;
      };
      controller.setMuted(false);
      controller.setMuted(true);
      controller.setMuted(false);
      const offline = new TypeError("Failed to fetch");
      first.reject(offline);
      await settled();
      // The newest Unmute reached the server: the microphone is the user's again.
      expect(tracks()[0]?.enabled).toBe(true);
      expect(controller.state()).toEqual({ kind: "holding", sessionId: "s1", muted: false });
      expect(warn.mock.calls).toEqual([["[voice-pilot] session.intent did not reach the server", offline]]);
      warn.mockClear();
    });

    it("a Mute whose word does not reach the server stays a mute here, and an Unmute that failed after End changes nothing", async () => {
      const offline = new TypeError("Failed to fetch");
      await holding();
      rpc.fails("session.intent", offline);
      controller.setMuted(true);
      await settled();
      expect(tracks()[0]?.enabled).toBe(false);
      expect(controller.state()).toEqual({ kind: "holding", sessionId: "s1", muted: true });
      controller.setMuted(false);
      controller.end();
      const changes = states.length;
      await settled();
      expect(controller.state()).toEqual({ kind: "idle" });
      expect(states).toHaveLength(changes);
      expect(warn).toHaveBeenCalledTimes(3);
      warn.mockClear();
    });

    it("there is no Mute before the session is held", async () => {
      controller.setMuted(true);
      expect(controller.state()).toEqual({ kind: "idle" });
      const { pending } = await asked();
      controller.setMuted(true);
      controller.onSignal({ kind: "mute", sessionId: "s1", muted: true });
      expect(controller.state()).toEqual({ kind: "starting" });
      expect(tracks()[0]?.enabled).toBe(true);
      rpc.resolve("session.start", { sessionId: "s1", ticket: "t1" });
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

    it("a sound connection that is lost stops the microphone and the sound, then tells the server it was lost, not ended by the user", async () => {
      await holding();
      const atTheCall: unknown[] = [];
      rpc.onCall = () => atTheCall.push({ microphone: tracks()[0]?.readyState, soundClosed: sound().closed, state: controller.state() });
      sound().lose();
      expect(atTheCall).toEqual([{ microphone: "ended", soundClosed: true, state: { kind: "idle" } }]);
      // Not a failed start: the session was held, and it is over. Why is `ended()`'s to say.
      expect(controller.state()).toEqual({ kind: "idle" });
      expectNothingOpen();
      expect(rpc.calls("session.intent")).toEqual([{ sessionId: "s1", seq: 2, action: "lost" }]);
      expect(rpc.calls("session.cancel")).toHaveLength(0);
    });

    it("a sound connection the server closed itself lets the session go, and the server, which ended it, is told nothing", async () => {
      vi.useFakeTimers();
      await holding();
      // The server closes the socket with 1000 when it ended the session: its view says why, on another connection.
      sound().lose(1000);
      expect(controller.state()).toEqual({ kind: "idle" });
      expectNothingOpen();
      expect(rpc.calls("session.intent")).toHaveLength(0);
      expect(rpc.calls("session.cancel")).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(ALIVE_EVERY_MS * 4);
      // Only the one that went out as the window came to hold.
      expect(rpc.calls("session.alive")).toHaveLength(1);
    });

    it("a thread to show is the window's to show: the device does nothing with it", async () => {
      await holding();
      const before = states.length;
      controller.onSignal({ kind: "show", sessionId: "s1", threadId: "thr_a" });
      expect(states).toHaveLength(before);
      expect(tracks()[0]?.enabled).toBe(true);
      expect(rpc.calls("session.intent")).toHaveLength(0);
    });

    it("a sound that was let go says nothing of the session after it", async () => {
      await holding();
      controller.end();
      await holding("s2");
      sound(0).lose();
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

    it("is the connection was lost when this window lost its sound connection, said here without waiting for the server", async () => {
      await holding();
      sound().lose();
      expect(controller.ended()).toBe("the connection was lost");
      expect(states.at(-1)).toEqual({ kind: "idle" });
      expect(reasons).toEqual([null, null, "the connection was lost"]);
      // The server's own word for it changes nothing, and is not told again.
      controller.onSignal(ended("s1", "win_a", "the connection was lost"));
      expect(reasons).toHaveLength(3);
    });

    it("is the server's reason when that comes after the sound was lost: an ending can close the socket before its view arrives", async () => {
      await holding();
      sound().lose();
      controller.onSignal(ended("s1", "win_a", "a new session took over"));
      expect(controller.ended()).toBe("a new session took over");
      expect(controller.state()).toEqual({ kind: "idle" });
      expect(states.slice(2)).toEqual([{ kind: "idle" }, { kind: "idle" }]);
      expect(reasons).toEqual([null, null, "the connection was lost", "a new session took over"]);
    });

    it("is nothing of the window's own when the server closed the sound itself, and the server's reason once its view says it", async () => {
      await holding();
      sound().lose(1000);
      // The window does not know why: whoever shows the ending asks, as for a session the server no longer has.
      expect(controller.ended()).toBeNull();
      expect(states.slice(2)).toEqual([{ kind: "idle" }]);
      expect(reasons.slice(2)).toEqual([null]);
      controller.onSignal(ended("s1", "win_a", "quiet for ten minutes"));
      expect(controller.ended()).toBe("quiet for ten minutes");
      expect(reasons.slice(2)).toEqual([null, "quiet for ten minutes"]);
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
      rpc.resolve("session.start", { sessionId: "s1", ticket: "t1" });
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
      rpc.resolve("session.start", { sessionId: "s2", ticket: "t1" });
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
      rpc.resolve("session.start", { sessionId: "s1", ticket: "t1" });
      await pending;
      expect(controller.ended()).toBe("a new session took over");
      expect(states).toEqual([{ kind: "starting" }, { kind: "idle" }]);
      expect(reasons).toEqual([null, "a new session took over"]);
    });

    describe("a take-over that lands while the window's sound is still connecting (Review Focus 5)", () => {
      const TOOK_OVER = { live: false, muted: false, reason: "a new session took over" };
      const closed = (): Error => new Error("The sound connection closed before it came up (code 1008).");

      /** Talk, answered, and the sound connection fails to come up: the take-over closed the socket, or refused it. */
      async function soundFails(error = closed()): Promise<{ pending: Promise<void> }> {
        const { pending } = await asked();
        sound().opening = Promise.reject(error);
        rpc.resolve("session.start", { sessionId: "s1", ticket: "t1" });
        return { pending };
      }

      it('reads "a new session took over" though the closed socket came before the view, or the view never comes: never the sentence for a connection that failed', async () => {
        rpc.answers("session.alive", TOOK_OVER);
        const { pending } = await soundFails();
        await pending;
        expect(controller.state()).toEqual({ kind: "idle" });
        expect(controller.ended()).toBe("a new session took over");
        // The window was never shown a failure: not for a moment.
        expect(states).toEqual([{ kind: "starting" }, { kind: "idle" }]);
        expect(reasons).toEqual([null, "a new session took over"]);
        expectNothingOpen();
        expect(rpc.calls("session.alive")).toEqual([{ sessionId: "s1" }]);
        // The server ended it: nothing is given up there. Its view, when it does come, is no news.
        controller.onSignal(ended("s1", "win_a", "a new session took over"));
        expect(states).toHaveLength(2);
        expect(rpc.calls("session.cancel")).toHaveLength(0);
        expect(rpc.calls("session.intent")).toHaveLength(0);
      });

      it("lets the microphone and the sound go before the server is asked why, and shows Connecting meanwhile", async () => {
        rpc.answers("session.alive", TOOK_OVER);
        const atTheQuestion: unknown[] = [];
        rpc.onCall = (method) => {
          if (method === "session.alive") atTheQuestion.push({ microphone: tracks()[0]?.readyState, soundClosed: sound().closed, state: controller.state() });
        };
        const { pending } = await soundFails();
        await pending;
        expect(atTheQuestion).toEqual([{ microphone: "ended", soundClosed: true, state: { kind: "starting" } }]);
      });

      it("the view that arrives while the server is asked ends the Talk at once, and the answer that comes later changes nothing", async () => {
        const why = deferred<unknown>();
        rpc.call = ((original) => (method: string, input: unknown) => (method === "session.alive" ? why.promise : original(method, input)))(rpc.call.bind(rpc));
        const { pending } = await soundFails();
        await settled();
        expect(controller.state()).toEqual({ kind: "starting" });
        controller.onSignal(ended("s1", "win_a", "a new session took over"));
        expect(controller.state()).toEqual({ kind: "idle" });
        expect(controller.ended()).toBe("a new session took over");
        why.resolve({ live: true, muted: false, reason: null });
        await pending;
        expect(states).toEqual([{ kind: "starting" }, { kind: "idle" }]);
        expect(rpc.calls("session.cancel")).toHaveLength(0);
      });

      it("End while the server is asked is the user's End, whatever the server then answers", async () => {
        const why = deferred<unknown>();
        rpc.call = ((original) => (method: string, input: unknown) => (method === "session.alive" ? why.promise : original(method, input)))(rpc.call.bind(rpc));
        const { pending } = await soundFails();
        await settled();
        controller.end();
        expect(controller.state()).toEqual({ kind: "idle" });
        expect(controller.ended()).toBe("ended by you");
        expect(rpc.calls("session.cancel")).toEqual([{ holderId: "win_a", intent: 1 }]);
        why.resolve(TOOK_OVER);
        await pending;
        expect(controller.ended()).toBe("ended by you");
        expect(states).toEqual([{ kind: "starting" }, { kind: "idle" }]);
      });

      it("a session the server still has, or ended as this very failure, or gives no reason for, is a start that failed", async () => {
        const answers = [{ live: true, muted: false, reason: null }, { live: false, muted: false, reason: "the connection was lost" }, { live: false, muted: false, reason: null }, { live: false, muted: false }, null];
        for (const [index, answer] of answers.entries()) {
          controller = build("desktop");
          states = [];
          sounds = [];
          rpc.answers("session.alive", answer);
          const error = closed();
          const { pending } = await soundFails(error);
          await pending;
          expect(controller.state(), JSON.stringify(answer)).toEqual({ kind: "failed", message: COULD_NOT_CONNECT });
          expect(states, JSON.stringify(answer)).toEqual([{ kind: "starting" }, { kind: "failed", message: COULD_NOT_CONNECT }]);
          expect(controller.ended()).toBeNull();
          // Nobody ended it: the Talk is given up as a start that failed, which does nothing where there is no session.
          expect(rpc.calls("session.cancel").at(-1)).toEqual({ holderId: "win_a", intent: 1, reason: "failed" });
          expect(rpc.calls("session.cancel")).toHaveLength(index + 1);
          expect(warn.mock.calls).toEqual([["[voice-pilot] the sound could not connect from this window", error]]);
          warn.mockClear();
        }
      });

      it("a server that cannot be asked leaves the sentence for a connection that failed, and its view still replaces it", async () => {
        const offline = new TypeError("Failed to fetch");
        rpc.fails("session.alive", offline);
        const error = closed();
        const { pending } = await soundFails(error);
        await pending;
        expect(controller.state()).toEqual({ kind: "failed", message: COULD_NOT_CONNECT });
        expect(warn.mock.calls).toEqual([
          ["[voice-pilot] session.alive did not reach the server", offline],
          ["[voice-pilot] the sound could not connect from this window", error],
        ]);
        warn.mockClear();
        // Another session's ending is not this one's.
        controller.onSignal(ended("s9", "win_b", "ended by voice"));
        expect(controller.state()).toEqual({ kind: "failed", message: COULD_NOT_CONNECT });
        controller.onSignal(ended("s1", "win_a", "a new session took over"));
        expect(controller.state()).toEqual({ kind: "idle" });
        expect(controller.ended()).toBe("a new session took over");
        expect(states).toEqual([{ kind: "starting" }, { kind: "failed", message: COULD_NOT_CONNECT }, { kind: "idle" }]);
        expect(reasons).toEqual([null, null, "a new session took over"]);
        // Nothing more is told the server than that the Talk was given up, and the same word again is no news.
        controller.onSignal(ended("s1", "win_a", "a new session took over"));
        expect(states).toHaveLength(3);
        expect(rpc.calls("session.cancel")).toEqual([{ holderId: "win_a", intent: 1, reason: "failed" }]);
        expect(rpc.calls("session.intent")).toHaveLength(0);
      });

      it("a server that has not answered after three seconds is not waited for: a window whose sound failed may have no network", async () => {
        vi.useFakeTimers();
        expect(REASON_WAIT_MS).toBe(3_000);
        const why = deferred<unknown>();
        rpc.call = ((original) => (method: string, input: unknown) => (method === "session.alive" ? why.promise : original(method, input)))(rpc.call.bind(rpc));
        const error = closed();
        const { pending } = await soundFails(error);
        await vi.advanceTimersByTimeAsync(REASON_WAIT_MS - 1);
        expect(controller.state()).toEqual({ kind: "starting" });
        await vi.advanceTimersByTimeAsync(1);
        await pending;
        expect(controller.state()).toEqual({ kind: "failed", message: COULD_NOT_CONNECT });
        expect(rpc.calls("session.cancel")).toEqual([{ holderId: "win_a", intent: 1, reason: "failed" }]);
        expect(warn.mock.calls).toEqual([["[voice-pilot] the sound could not connect from this window", error]]);
        warn.mockClear();
        // The answer comes after all: the Talk is over, and nothing changes.
        why.resolve(TOOK_OVER);
        await settled();
        expect(controller.state()).toEqual({ kind: "failed", message: COULD_NOT_CONNECT });
        expect(vi.getTimerCount()).toBe(0);
      });
    });

    it("is nothing after a start that failed, whatever the server then says of the Talk it gave up", async () => {
      const { pending } = await asked();
      sound().opening = Promise.reject(new Error("The sound connection closed before it came up (code 1006)."));
      rpc.resolve("session.start", { sessionId: "s1", ticket: "t1" });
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
    it("stops the microphone and the sound, then tells the server the connection was lost, not ended by the user", async () => {
      await holding();
      const atTheCall: unknown[] = [];
      rpc.onCall = () => atTheCall.push({ microphone: tracks()[0]?.readyState, soundClosed: sound().closed, state: controller.state() });
      controller.release();
      expect(atTheCall).toEqual([{ microphone: "ended", soundClosed: true, state: { kind: "idle" } }]);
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
      // Only the one that went out as the window came to hold.
      expect(rpc.calls("session.alive")).toHaveLength(1);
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
      rpc.resolve("session.start", { sessionId: "s1", ticket: "t1" });
      await pending;
      expect(controller.state()).toEqual({ kind: "idle" });
      // No sound connection was opened for it.
      expect(sound().options).toBeNull();
    });

    it("does nothing where nothing is started or held", () => {
      controller.release();
      expect(states).toEqual([]);
      expect(rpc.calls("session.intent")).toHaveLength(0);
      expect(rpc.calls("session.cancel")).toHaveLength(0);
    });
  });

  describe("a page that leaves the screen", () => {
    it("on a phone that holds a session: the microphone and the sound are let go, then the server is told the window is away", async () => {
      controller = build("phone");
      await holding();
      const atTheCall: unknown[] = [];
      rpc.onCall = () => atTheCall.push({ microphone: tracks()[0]?.readyState, soundClosed: sound().closed, state: controller.state() });
      hide();
      expect(atTheCall).toEqual([{ microphone: "ended", soundClosed: true, state: { kind: "idle" } }]);
      expect(rpc.calls("session.intent")).toEqual([{ sessionId: "s1", seq: 2, action: "away" }]);
      expect(rpc.calls("session.cancel")).toHaveLength(0);
      // Nothing may look as if it listens: the window says the ending at once, as the server will word it.
      expect(controller.ended()).toBe("the app stopped answering");
      expect(states.at(-1)).toEqual({ kind: "idle" });
      expect(reasons.at(-1)).toBe("the app stopped answering");
      expectNothingOpen();
      // The server's same word for it is no news, and the page coming and going again does nothing.
      controller.onSignal(ended("s1", "win_a", "the app stopped answering"));
      hide();
      expect(states).toHaveLength(3);
      expect(rpc.calls("session.intent")).toHaveLength(1);
    });

    it("on a phone that holds a session: no sign of life goes out afterwards", async () => {
      vi.useFakeTimers();
      controller = build("phone");
      await holding();
      hide();
      await vi.advanceTimersByTimeAsync(ALIVE_EVERY_MS * 4);
      // Only the one that went out as the window came to hold.
      expect(rpc.calls("session.alive")).toHaveLength(1);
    });

    it("on a phone whose Talk is still starting: the Talk is given up as a start that failed, with a sentence, and nothing is left open", async () => {
      controller = build("phone");
      const { pending } = await asked();
      hide();
      expect(controller.state()).toEqual({ kind: "failed", message: LEFT_THE_SCREEN });
      expectNothingOpen();
      // Nobody ended it: a session the server made for the Talk must not be logged "ended by you".
      expect(rpc.calls("session.cancel")).toEqual([{ holderId: "win_a", intent: 1, reason: "failed" }]);
      expect(rpc.calls("session.intent")).toHaveLength(0);
      expect(controller.ended()).toBeNull();
      // Its answer, when it comes late, is thrown away like any other, and its session ended by its id.
      rpc.resolve("session.start", { sessionId: "s1", ticket: "t1" });
      await pending;
      expect(controller.state()).toEqual({ kind: "failed", message: LEFT_THE_SCREEN });
      expect(rpc.calls("session.intent")).toEqual([{ sessionId: "s1", seq: 2, action: "end" }]);
      expect(sound().options).toBeNull();
    });

    it("on a phone whose sound is still connecting: the same, and the session the server made is given up", async () => {
      controller = build("phone");
      const connecting = deferred<void>();
      const { pending } = await asked();
      sound().opening = connecting.promise;
      rpc.resolve("session.start", { sessionId: "s1", ticket: "t1" });
      await settled();
      hide();
      expect(controller.state()).toEqual({ kind: "failed", message: LEFT_THE_SCREEN });
      expectNothingOpen();
      expect(rpc.calls("session.cancel")).toEqual([{ holderId: "win_a", intent: 1, reason: "failed" }]);
      connecting.reject(new Error("The sound connection was closed before it came up."));
      await pending;
      // The server's word for the Talk that was given up is no news: the sentence stays.
      controller.onSignal(ended("s1", "win_a", "the connection was lost"));
      expect(controller.state()).toEqual({ kind: "failed", message: LEFT_THE_SCREEN });
      expect(controller.ended()).toBeNull();
    });

    it("on a phone that is still asking for the microphone: the Talk fails, and the server, which was never asked, is told nothing", async () => {
      controller = build("phone");
      const prompt = deferred<MediaStream>();
      media.getUserMedia.mockReturnValue(prompt.promise);
      const pending = controller.talk();
      hide();
      expect(controller.state()).toEqual({ kind: "failed", message: LEFT_THE_SCREEN });
      prompt.resolve(microphone.stream());
      await pending;
      expectNothingOpen();
      expect(rpc.calls("session.start")).toHaveLength(0);
      expect(rpc.calls("session.cancel")).toHaveLength(0);
    });

    it("on a phone that holds nothing: nothing happens, and nobody is left listening for it after a session", async () => {
      controller = build("phone");
      hide();
      expect(states).toEqual([]);
      await holding();
      expect(hiddenListeners.size).toBe(1);
      controller.end();
      expect(hiddenListeners.size).toBe(0);
      hide();
      expect(controller.ended()).toBe("ended by you");
      expect(rpc.calls("session.intent")).toEqual([{ sessionId: "s1", seq: 2, action: "end" }]);
    });

    it.each(["desktop", "browser"] as const)("in a %s window: nothing happens, starting or holding", async (client) => {
      controller = build(client);
      const { pending } = await asked();
      hide();
      expect(controller.state()).toEqual({ kind: "starting" });
      rpc.resolve("session.start", { sessionId: "s1", ticket: "t1" });
      await pending;
      hide();
      expect(controller.state()).toEqual({ kind: "holding", sessionId: "s1", muted: false });
      expect(tracks()[0]?.readyState).toBe("live");
      expect(sound().closed).toBe(false);
      expect(rpc.calls("session.intent")).toHaveLength(0);
      expect(rpc.calls("session.cancel")).toHaveLength(0);
    });
  });

  describe("the screen of a phone", () => {
    const lettingGo: Array<[string, () => void]> = [
      ["the user's End", () => controller.end()],
      ["the page leaving the screen", () => hide()],
      ["the server's ending", () => controller.onSignal(ended("s1", "win_a"))],
      ["a lost connection", () => sound().lose()],
      ["the window going", () => controller.release()],
    ];

    it.each(lettingGo)("is kept on while the phone holds a session, and let go with %s", async (_, letGo) => {
      controller = build("phone");
      const { pending } = await asked();
      // Not for a Talk that holds nothing yet.
      expect(wakeLocks).toEqual([]);
      rpc.resolve("session.start", { sessionId: "s1", ticket: "t1" });
      await pending;
      expect(wakeLocks).toEqual([{ released: false }]);
      letGo();
      expect(wakeLocks).toEqual([{ released: true }]);
      expectNothingOpen();
      // Each session asks for its own.
      await holding("s2");
      expect(wakeLocks).toEqual([{ released: true }, { released: false }]);
    });

    it("is not asked for by a Talk that comes to hold nothing", async () => {
      controller = build("phone");
      const { pending } = await asked();
      rpc.reject("session.start", refusal("No OpenAI API key is set."));
      await pending;
      expect(controller.state()).toEqual({ kind: "failed", message: "No OpenAI API key is set." });
      expect(wakeLocks).toEqual([]);
    });

    it.each(["desktop", "browser"] as const)("is left alone by a %s window, whose session goes on out of sight", async (client) => {
      controller = build(client);
      await holding();
      controller.end();
      expect(wakeLocks).toEqual([]);
    });
  });

  describe("the thread on screen (T-1)", () => {
    const reports = (): unknown[] => rpc.calls("session.screen");

    it("is told the server as the window comes to hold, and whenever the window says it changed, numbered upward", async () => {
      onScreen = "thr_a";
      await holding();
      expect(reports()).toEqual([{ sessionId: "s1", seq: 1, threadId: "thr_a" }]);
      onScreen = "thr_b";
      controller.screen();
      // A window that shows no thread says so.
      onScreen = null;
      controller.screen();
      expect(reports()).toEqual([
        { sessionId: "s1", seq: 1, threadId: "thr_a" },
        { sessionId: "s1", seq: 2, threadId: "thr_b" },
        { sessionId: "s1", seq: 3, threadId: null },
      ]);
      // Each is what the contract takes.
      for (const report of reports()) expect(rpcContract["session.screen"].input.safeParse(report).success).toBe(true);
    });

    it("tells nothing while the window holds no session: before a Talk, while one is starting, and after End", async () => {
      onScreen = "thr_a";
      controller.screen();
      const { pending } = await asked();
      controller.screen();
      expect(reports()).toEqual([]);
      rpc.resolve("session.start", { sessionId: "s1", ticket: "t1" });
      await pending;
      expect(reports()).toHaveLength(1);
      controller.end();
      onScreen = "thr_b";
      controller.screen();
      expect(reports()).toHaveLength(1);
    });

    it("goes on numbering upward in the window's next session, which is told the thread on screen as it begins", async () => {
      onScreen = "thr_a";
      await holding();
      controller.screen();
      controller.end();
      onScreen = "thr_b";
      await holding("s2");
      expect(reports().slice(2)).toEqual([{ sessionId: "s2", seq: 3, threadId: "thr_b" }]);
    });

    it("one that does not reach the server is said in the console, and the session goes on", async () => {
      await holding();
      const offline = new TypeError("Failed to fetch");
      rpc.fails("session.screen", offline);
      controller.screen();
      await settled();
      expect(controller.state()).toEqual({ kind: "holding", sessionId: "s1", muted: false });
      expect(warn.mock.calls).toEqual([["[voice-pilot] session.screen did not reach the server", offline]]);
      warn.mockClear();
    });

    it("one that did not reach the server is sent again with each sign of life, as the screen then is, until one arrives", async () => {
      vi.useFakeTimers();
      onScreen = "thr_a";
      await holding();
      const offline = new TypeError("Failed to fetch");
      rpc.fails("session.screen", offline);
      // The move the server must not miss: "the selected thread" would stay the thread the window left.
      onScreen = "thr_b";
      controller.screen();
      await settled();
      expect(reports()).toHaveLength(2);
      // Still no way through at the next sign of life: it is tried, fails, and is owed again.
      await vi.advanceTimersByTimeAsync(ALIVE_EVERY_MS);
      expect(reports().slice(2)).toEqual([{ sessionId: "s1", seq: 3, threadId: "thr_b" }]);
      rpc.answers("session.screen", { ok: true });
      onScreen = "thr_c";
      await vi.advanceTimersByTimeAsync(ALIVE_EVERY_MS);
      // Under a new number, and what the window shows by now: only the newest counts (P-9).
      expect(reports().slice(3)).toEqual([{ sessionId: "s1", seq: 4, threadId: "thr_c" }]);
      // It arrived: nothing is owed any more.
      await vi.advanceTimersByTimeAsync(ALIVE_EVERY_MS * 2);
      expect(reports()).toHaveLength(4);
      const unheard = ["[voice-pilot] session.screen did not reach the server", offline];
      expect(warn.mock.calls).toEqual([unheard, unheard]);
      warn.mockClear();
    });

    it("a report that failed is not sent again when a newer one went out after it", async () => {
      vi.useFakeTimers();
      onScreen = "thr_a";
      await holding();
      const offline = new TypeError("Failed to fetch");
      rpc.fails("session.screen", offline);
      onScreen = "thr_b";
      controller.screen();
      // The user moves on before the failure is known, and that report arrives.
      rpc.answers("session.screen", { ok: true });
      onScreen = "thr_c";
      controller.screen();
      await settled();
      await vi.advanceTimersByTimeAsync(ALIVE_EVERY_MS * 2);
      expect(reports().map((report) => (report as { seq: number }).seq)).toEqual([1, 2, 3]);
      expect(warn.mock.calls).toEqual([["[voice-pilot] session.screen did not reach the server", offline]]);
      warn.mockClear();
    });

    it("a report still owed when the session ended is not sent to the window's next session as an old debt: that one is told at its start", async () => {
      vi.useFakeTimers();
      await holding();
      const offline = new TypeError("Failed to fetch");
      rpc.fails("session.screen", offline);
      controller.screen();
      await settled();
      controller.end();
      rpc.answers("session.screen", { ok: true });
      await holding("s2");
      await vi.advanceTimersByTimeAsync(ALIVE_EVERY_MS * 2);
      expect(reports().slice(2)).toEqual([{ sessionId: "s2", seq: 3, threadId: null }]);
      expect(warn.mock.calls).toEqual([["[voice-pilot] session.screen did not reach the server", offline]]);
      warn.mockClear();
    });
  });

  describe("the sign of life", () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    it("an alive call goes out as the window comes to hold, then every fifteen seconds, and none after", async () => {
      expect(ALIVE_EVERY_MS).toBe(15_000);
      const { pending } = await asked();
      await vi.advanceTimersByTimeAsync(ALIVE_EVERY_MS * 2);
      expect(rpc.calls("session.alive")).toHaveLength(0);
      rpc.resolve("session.start", { sessionId: "s1", ticket: "t1" });
      await pending;
      // At once: the server counts its fifty seconds from the Talk, and a slow start has used many of them.
      expect(rpc.calls("session.alive")).toEqual([{ sessionId: "s1" }]);
      await vi.advanceTimersByTimeAsync(ALIVE_EVERY_MS - 1);
      expect(rpc.calls("session.alive")).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(rpc.calls("session.alive")).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(ALIVE_EVERY_MS * 2);
      expect(rpc.calls("session.alive")).toHaveLength(4);
      controller.end();
      await vi.advanceTimersByTimeAsync(ALIVE_EVERY_MS * 4);
      expect(rpc.calls("session.alive")).toHaveLength(4);
    });

    it("a session that ended while the window's sound connected is let go as the window comes to hold it, with the server's reason", async () => {
      // Another window's Talk took over, and this window was shown nothing of it: no view, and a socket that came up.
      rpc.answers("session.alive", { live: false, muted: false, reason: "a new session took over" });
      const { pending } = await asked();
      rpc.resolve("session.start", { sessionId: "s1", ticket: "t1" });
      await pending;
      await settled();
      expect(controller.state()).toEqual({ kind: "idle" });
      expect(controller.ended()).toBe("a new session took over");
      expect(states).toEqual([{ kind: "starting" }, { kind: "holding", sessionId: "s1", muted: false }, { kind: "idle" }]);
      expect(reasons).toEqual([null, null, "a new session took over"]);
      expectNothingOpen();
      // The server ended it: there is nothing to tell it, and no sign of life to show it any more.
      expect(rpc.calls("session.intent")).toHaveLength(0);
      expect(rpc.calls("session.cancel")).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(ALIVE_EVERY_MS * 4);
      expect(rpc.calls("session.alive")).toHaveLength(1);
    });

    it("none goes out after the server ended the session, or after its connection failed", async () => {
      await holding();
      controller.onSignal(ended("s1", "win_a"));
      await holding("s2");
      sound(1).lose();
      // One for each session, as the window came to hold it.
      expect(rpc.calls("session.alive")).toEqual([{ sessionId: "s1" }, { sessionId: "s2" }]);
      await vi.advanceTimersByTimeAsync(ALIVE_EVERY_MS * 4);
      expect(rpc.calls("session.alive")).toHaveLength(2);
    });

    it("a session the server no longer has is let go at the next sign of life, with the server's reason for its ending", async () => {
      await holding();
      rpc.answers("session.alive", { live: false, muted: false, reason: "quiet for ten minutes" });
      await vi.advanceTimersByTimeAsync(ALIVE_EVERY_MS);
      expect(controller.state()).toEqual({ kind: "idle" });
      expect(controller.ended()).toBe("quiet for ten minutes");
      expect(reasons.at(-1)).toBe("quiet for ten minutes");
      expectNothingOpen();
      expect(rpc.calls("session.intent")).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(ALIVE_EVERY_MS * 4);
      expect(rpc.calls("session.alive")).toHaveLength(2);
    });

    it("a session the server no longer has and gives no reason for is let go all the same, and no reason is made up", async () => {
      // No reason, none at all (a server from before it gave one), and one this version does not know.
      for (const [index, answer] of [{ live: false, muted: false, reason: null }, { live: false, muted: false }, { live: false, muted: false, reason: "it fell over" }].entries()) {
        rpc.answers("session.alive", { live: true, muted: false, reason: null });
        await holding(`s${index + 1}`);
        rpc.answers("session.alive", answer);
        await vi.advanceTimersByTimeAsync(ALIVE_EVERY_MS);
        expect(controller.state(), JSON.stringify(answer)).toEqual({ kind: "idle" });
        expect(controller.ended(), JSON.stringify(answer)).toBeNull();
        expectNothingOpen();
      }
    });

    it("an answer about a session that was ended meanwhile does not stop the session after it", async () => {
      await holding();
      const answer = deferred<{ live: boolean; muted: boolean }>();
      // Only the first session's sign of life waits: the one the next session shows as it comes to be held is answered.
      const first = (input: unknown): boolean => (input as { sessionId?: string }).sessionId === "s1";
      rpc.call = ((original) => (method: string, input: unknown) => (method === "session.alive" && first(input) ? answer.promise : original(method, input)))(rpc.call.bind(rpc));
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
      expect(rpc.calls("session.alive")).toHaveLength(2);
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
      const shown = rpc.calls("session.alive").length;
      controller.check();
      expect(rpc.calls("session.alive").slice(shown)).toEqual([{ sessionId: "s1" }]);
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
