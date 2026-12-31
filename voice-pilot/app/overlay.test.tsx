// @vitest-environment jsdom
/**
 * The card, as bb's toast stack is asked to draw it. `sonner` is mocked, so each test reads what the overlay
 * asked for (the title and the options) and draws the row it handed over, as bb's card would.
 */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { toast } from "sonner";
import { type MockInstance, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { rpcContract } from "../shared/contract";
import { type EndReason, type Phase, SESSION_CHANNEL, type SessionView } from "../shared/protocol";
import { ALIVE_EVERY_MS, MESSAGES } from "./controller";
import { CARD_ID, HOLDER_ID, VoiceOverlay, keepAwake, onHidden, talk } from "./overlay";
import { FakeDevice, deferred, settled } from "./testing/fake-device";

vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { dismiss: vi.fn() }) }));

/** The thread the window shows once a test has moved it; until then it is the one the window was mounted with. */
const moved = vi.hoisted(() => ({ to: undefined as string | null | undefined, watching: new Set<() => void>() }));

// bb's test harness gives a window one thread for as long as it is mounted. A window moves from thread to thread,
// so `useBbContext` is the harness's own until a test moves the window (`showsThread`).
vi.mock("@get-bb/plugin-sdk/app", async (original) => {
  const real = await original<typeof import("@get-bb/plugin-sdk/app")>();
  const { useSyncExternalStore } = await import("react");
  const watch = (listener: () => void) => {
    moved.watching.add(listener);
    return () => void moved.watching.delete(listener);
  };
  const useBbContext: typeof real.useBbContext = () => {
    const context = real.useBbContext();
    const to = useSyncExternalStore(watch, () => moved.to);
    return to === undefined ? context : { ...context, threadId: to };
  };
  return { ...real, useBbContext };
});

type RpcContract = typeof rpcContract;
type Started = { sessionId: string; ticket: string };

const LIVE: Phase = { kind: "live", muted: false, activity: "listening" };

function view(sessionId: string, phase: Phase, holderId = HOLDER_ID): SessionView {
  return { sessionId, holderId, phase, startedAt: 1_000 };
}

describe("the card", () => {
  let device: FakeDevice;
  /** The server's answers to Talk, oldest first: each waits until the test gives it. */
  let starts: Array<ReturnType<typeof deferred<Started>>>;
  /** What `session.view` answers. */
  let current: SessionView | null;
  /** Set to make `session.view` wait for the test, and then answer with what the test gives it. */
  let slowView: ReturnType<typeof deferred<SessionView | null>> | null;
  /** What `session.alive` answers: whether the server still has the session, and why it ended when it has not. */
  let alive: boolean;
  let reason: EndReason | null;
  /** Set to answer `session.alive` some other way: late, or not at all. */
  let aliveInstead: (() => unknown) | null;
  let slot: ReturnType<typeof renderSlot>;
  let warn: MockInstance<typeof console.warn>;

  function mount(threadId: string | null = null): void {
    const Overlay = () => <VoiceOverlay device={device.parts} />;
    slot = renderSlot<object, RpcContract>({ component: Overlay }, {}, {
      context: { threadId },
      rpc: {
        "session.start": () => {
          const start = deferred<Started>();
          starts.push(start);
          return start.promise;
        },
        "session.cancel": () => ({ ok: true }),
        "session.intent": () => ({ ok: true }),
        "session.alive": () => (aliveInstead === null ? { live: alive, muted: false, reason } : (aliveInstead() as never)),
        "session.screen": () => ({ ok: true }),
        "session.view": () => slowView?.promise ?? current,
        "log.sessions": () => [],
        "log.entries": () => [],
      },
    });
  }

  /** What the overlay last asked bb's toast stack to show. */
  function card(): { title: unknown; options: NonNullable<Parameters<typeof toast>[1]> } {
    const call = vi.mocked(toast).mock.calls.at(-1);
    if (call === undefined || call[1] === undefined) throw new Error("No card was shown.");
    return { title: call[0], options: call[1] };
  }

  /** Every title the card was ever given, oldest first. */
  const titles = (): unknown[] => vi.mocked(toast).mock.calls.map((call) => call[0]);

  /** The labels of the buttons in the card's row, drawn as bb's card draws what it was handed. */
  function buttons(): string[] {
    const drawn = render(<>{card().options.description}</>);
    const labels = within(drawn.container).queryAllByRole("button").map((button) => button.textContent ?? "");
    drawn.unmount();
    return labels;
  }

  /** Taps a button of the card's row. */
  function tap(label: string): void {
    const drawn = render(<>{card().options.description}</>);
    fireEvent.click(within(drawn.container).getByRole("button", { name: label }));
    drawn.unmount();
  }

  /** Talk, as far as it goes by itself: the server was asked and has not answered. */
  async function asked(): Promise<void> {
    const before = starts.length;
    await act(async () => {
      talk();
      await settled();
    });
    expect(starts).toHaveLength(before + 1);
  }

  /** The server answers the newest Talk, and the window holds its session. */
  async function answered(sessionId: string): Promise<void> {
    await act(async () => {
      starts.at(-1)?.resolve({ sessionId, ticket: "t1" });
      await settled();
    });
  }

  /** A session this window holds, which the server calls live. */
  async function live(sessionId = "s1"): Promise<void> {
    await asked();
    await answered(sessionId);
    await slot.emitRealtime(SESSION_CHANNEL, { kind: "view", view: view(sessionId, LIVE) });
  }

  const intents = (): unknown[] => slot.rpcCalls.filter((call) => call.method === "session.intent").map((call) => call.input);
  const logReads = (): number => slot.rpcCalls.filter((call) => call.method === "log.sessions").length;
  /** Every time the server was asked about a session, oldest first. */
  const aliveAsked = (): unknown[] => slot.rpcCalls.filter((call) => call.method === "session.alive").map((call) => call.input);
  const screens = (): unknown[] => slot.rpcCalls.filter((call) => call.method === "session.screen").map((call) => call.input);

  /** The window moves to another thread, or to a page that shows none. */
  async function showsThread(threadId: string | null): Promise<void> {
    await act(async () => {
      moved.to = threadId;
      for (const listener of [...moved.watching]) listener();
      await settled();
    });
  }

  /** The server no longer has the session this window holds, which the window learns at its next sign of life. */
  async function goneAtTheServer(why: EndReason | null = null): Promise<void> {
    alive = false;
    reason = why;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ALIVE_EVERY_MS);
      await settled();
    });
    expect(device.open()).toBe(false);
  }

  beforeEach(() => {
    device = new FakeDevice();
    starts = [];
    current = null;
    slowView = null;
    alive = true;
    reason = null;
    aliveInstead = null;
    moved.to = undefined;
    warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.mocked(toast).mockClear();
    vi.mocked(toast.dismiss).mockClear();
  });

  afterEach(() => {
    cleanup();
    // A test that expects something said in the console checks it and clears it: anything left was not expected.
    expect(warn.mock.calls).toEqual([]);
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("the card cannot be dismissed and carries Mute and End while live", async () => {
    mount();
    await live();

    expect(card()).toEqual({
      title: "Voice Pilot · Listening",
      options: expect.objectContaining({ id: CARD_ID, duration: Infinity, dismissible: false }),
    });
    expect(buttons()).toEqual(["Mute", "End"]);

    // Mute is the device's own: the microphone is off and the card says so before the server has said anything.
    tap("Mute");
    expect(device.microphone.tracks[0]?.enabled).toBe(false);
    expect(card().title).toBe("Voice Pilot · Muted");
    expect(buttons()).toEqual(["Unmute", "End"]);
    expect(card().options.dismissible).toBe(false);

    tap("Unmute");
    expect(device.microphone.tracks[0]?.enabled).toBe(true);
    expect(card().title).toBe("Voice Pilot · Listening");

    tap("End");
    expect(device.open()).toBe(false);
    expect(intents()).toEqual([
      { sessionId: "s1", seq: 2, action: "mute" },
      { sessionId: "s1", seq: 3, action: "unmute" },
      { sessionId: "s1", seq: 4, action: "end" },
    ]);
  });

  it("Unmute reads Listening with Mute at once, though the server still says muted", async () => {
    mount();
    await live();
    tap("Mute");
    await slot.emitRealtime(SESSION_CHANNEL, { kind: "view", view: view("s1", { kind: "live", muted: true, activity: "listening" }) });
    expect(card().title).toBe("Voice Pilot · Muted");
    expect(buttons()).toEqual(["Unmute", "End"]);

    // The device is the truth for this window's microphone: it is heard again before the server has said so.
    tap("Unmute");
    expect(device.microphone.tracks[0]?.enabled).toBe(true);
    expect(card().title).toBe("Voice Pilot · Listening");
    expect(buttons()).toEqual(["Mute", "End"]);
  });

  it('End changes the card in place to "Voice ended: ended by you." with Talk, before the server says anything', async () => {
    mount();
    await live();
    vi.mocked(toast.dismiss).mockClear();

    tap("End");
    expect(card()).toEqual({
      title: "Voice ended: ended by you.",
      options: expect.objectContaining({ id: CARD_ID, duration: Infinity, dismissible: true }),
    });
    expect(buttons()).toEqual(["Talk"]);
    // bb's stack drops a card that is shown again while it is being put away, so it is never put away in between.
    expect(toast.dismiss).not.toHaveBeenCalled();

    // The server's same word for it changes nothing, and neither does its having no session any more.
    const shown = titles().length;
    await slot.emitRealtime(SESSION_CHANNEL, { kind: "view", view: view("s1", { kind: "ended", reason: "ended by you" }) });
    await slot.setRealtimeConnectionState("reconnecting");
    await slot.setRealtimeConnectionState("connected");
    await act(settled);
    expect(titles()).toHaveLength(shown);
    expect(toast.dismiss).not.toHaveBeenCalled();
  });

  it("the server's reason corrects the card when it made something else of the user's End", async () => {
    mount();
    await live();
    vi.mocked(toast.dismiss).mockClear();
    tap("End");
    expect(card().title).toBe("Voice ended: ended by you.");

    // Another window's Talk took the session over as End was on its way.
    await slot.emitRealtime(SESSION_CHANNEL, { kind: "view", view: view("s1", { kind: "ended", reason: "a new session took over" }) });
    expect(card().title).toBe("Voice ended: a new session took over.");
    expect(buttons()).toEqual(["Talk"]);
    expect(toast.dismiss).not.toHaveBeenCalled();
  });

  it('SE-6: a session the server no longer has reads "Voice ended: <reason>." with Talk at its next sign of life, from the answer itself', async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    mount();
    await live();
    vi.mocked(toast.dismiss).mockClear();
    const shown = titles().length;
    const asked = aliveAsked().length;

    await goneAtTheServer("the plugin stopped");
    // In place, and at once: the card did not vanish, and never said "Voice ended." without its reason.
    expect(titles().slice(shown)).toEqual(["Voice ended: the plugin stopped."]);
    expect(card().options).toEqual(expect.objectContaining({ id: CARD_ID, dismissible: true }));
    expect(buttons()).toEqual(["Talk"]);
    expect(toast.dismiss).not.toHaveBeenCalled();
    // The one sign of life said it: nothing more was asked, and the session log is not read for it.
    expect(aliveAsked().slice(asked)).toEqual([{ sessionId: "s1" }]);
    expect(logReads()).toBe(0);
    // No intent went out: the server ended it.
    expect(intents()).toEqual([]);
  });

  it("a session whose sound the server closed itself is asked about at once, and is never called a lost connection", async () => {
    mount();
    await live();
    const shown = titles().length;
    const asked = aliveAsked().length;
    // The server ended the session and closed the socket with it; its view of the ending never reached this window.
    alive = false;
    reason = "quiet for ten minutes";
    await act(async () => {
      device.sounds[0]?.lose(1000);
      await settled();
    });
    expect(device.open()).toBe(false);
    expect(aliveAsked().slice(asked)).toEqual([{ sessionId: "s1" }]);
    expect(titles().slice(shown)).toEqual(["Voice ended.", "Voice ended: quiet for ten minutes."]);
    expect(buttons()).toEqual(["Talk"]);
    expect(logReads()).toBe(0);
    // The server ended it: there is nothing to tell it.
    expect(intents()).toEqual([]);
  });

  it('reads "Voice ended." while the server has no reason for the session, and asks again when the connection comes back', async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    mount();
    await live();
    await slot.emitRealtime(SESSION_CHANNEL, { kind: "view", view: view("s1", { kind: "live", muted: false, activity: "speaking" }) });
    vi.mocked(toast.dismiss).mockClear();

    const shown = titles().length;
    const asked = aliveAsked().length;
    // The server knows the session is over and no reason for it: it is not among the sessions it keeps.
    await goneAtTheServer();
    // The sign of life, and the question that follows a session gone without a reason.
    expect(aliveAsked().slice(asked)).toEqual([{ sessionId: "s1" }, { sessionId: "s1" }]);
    expect(card().title).toBe("Voice ended.");
    expect(buttons()).toEqual(["Talk"]);

    // A question that fails is said in the console, and the card stays.
    aliveInstead = () => Promise.reject(new TypeError("Failed to fetch"));
    await slot.setRealtimeConnectionState("reconnecting");
    await slot.setRealtimeConnectionState("connected");
    await act(settled);
    expect(aliveAsked().slice(asked)).toHaveLength(3);
    expect(warn.mock.calls).toEqual([["[voice-pilot] why the session ended could not be read", expect.any(Error)]]);
    warn.mockClear();
    expect(card().title).toBe("Voice ended.");

    // An answer from a server that gives no reason at all, or one this version does not know, is none.
    for (const answer of [{ live: false, muted: false }, { live: false, muted: false, reason: "it fell over" }, null]) {
      aliveInstead = () => answer;
      await slot.setRealtimeConnectionState("reconnecting");
      await slot.setRealtimeConnectionState("connected");
      await act(settled);
      expect(card().title).toBe("Voice ended.");
    }

    aliveInstead = null;
    reason = "the app stopped answering";
    await slot.setRealtimeConnectionState("reconnecting");
    await slot.setRealtimeConnectionState("connected");
    await act(settled);
    expect(aliveAsked().slice(asked)).toHaveLength(7);
    expect(card().title).toBe("Voice ended: the app stopped answering.");
    expect(toast.dismiss).not.toHaveBeenCalled();
    // From the moment the session was gone, the card never claimed a session that listens or speaks.
    expect(titles().slice(shown)).toEqual(["Voice ended.", "Voice ended: the app stopped answering."]);

    // Once the reason is known nothing more is asked, and Talk on the kept card is a Talk like any other.
    await slot.setRealtimeConnectionState("reconnecting");
    await slot.setRealtimeConnectionState("connected");
    await act(settled);
    expect(aliveAsked().slice(asked)).toHaveLength(7);
    alive = true;
    reason = null;
    tap("Talk");
    await act(settled);
    expect(card().title).toBe("Voice Pilot · Connecting");
    expect(aliveAsked().slice(asked)).toHaveLength(7);
    expect(logReads()).toBe(0);
  });

  it("a view of another session changes nothing on a live card", async () => {
    mount();
    await live();
    tap("End");
    await asked();
    await answered("s2");
    await slot.emitRealtime(SESSION_CHANNEL, { kind: "view", view: view("s2", LIVE) });
    const shown = titles().length;
    expect(card().title).toBe("Voice Pilot · Listening");

    // Another window's session, and a late word of the session this window held before.
    await slot.emitRealtime(SESSION_CHANNEL, { kind: "view", view: view("s9", { kind: "connecting" }, "another-window") });
    await slot.emitRealtime(SESSION_CHANNEL, { kind: "view", view: view("s9", LIVE, "another-window") });
    await slot.emitRealtime(SESSION_CHANNEL, { kind: "view", view: view("s1", { kind: "ended", reason: "ended by you" }) });

    expect(titles()).toHaveLength(shown);
    expect(buttons()).toEqual(["Mute", "End"]);
    expect(device.open()).toBe(true);
  });

  it("a view of another window's session does not put an ended card away", async () => {
    mount();
    await asked();
    tap("End");
    await slot.emitRealtime(SESSION_CHANNEL, { kind: "view", view: view("s1", { kind: "ended", reason: "ended by you" }) });
    expect(card().title).toBe("Voice ended: ended by you.");
    vi.mocked(toast.dismiss).mockClear();
    const shown = titles().length;

    await slot.emitRealtime(SESSION_CHANNEL, { kind: "view", view: view("s9", LIVE, "another-window") });
    await slot.emitRealtime(SESSION_CHANNEL, { kind: "view", view: view("s9", { kind: "ended", reason: "ended by voice" }, "another-window") });

    expect(toast.dismiss).not.toHaveBeenCalled();
    expect(titles()).toHaveLength(shown);
    expect(card().title).toBe("Voice ended: ended by you.");
  });

  it('the card reads "Voice ended: a new session took over." with Talk after a takeover', async () => {
    mount();
    await live();

    await slot.emitRealtime(SESSION_CHANNEL, { kind: "view", view: view("s1", { kind: "ended", reason: "a new session took over" }) });
    // And the newcomer's own session, which is another window's, changes nothing here.
    await slot.emitRealtime(SESSION_CHANNEL, { kind: "view", view: view("s2", LIVE, "another-window") });

    expect(card().title).toBe("Voice ended: a new session took over.");
    expect(buttons()).toEqual(["Talk"]);
    expect(device.open()).toBe(false);
    // The server ended it, so there is nothing to tell the server.
    expect(intents()).toEqual([]);

    // Talk on the card is a Talk like any other.
    tap("Talk");
    await act(settled);
    expect(card().title).toBe("Voice Pilot · Connecting");
    expect(starts).toHaveLength(2);
  });

  it("a card whose session is over can be put away", async () => {
    mount();
    await live();
    await slot.emitRealtime(SESSION_CHANNEL, { kind: "view", view: view("s1", { kind: "ended", reason: "ended by voice" }) });

    expect(card()).toEqual({
      title: "Voice ended: ended by voice.",
      options: expect.objectContaining({ id: CARD_ID, duration: Infinity, dismissible: true }),
    });
  });

  it("SE-6: the card never reads Listening while the device state is starting", async () => {
    mount();
    await asked();
    expect(card().title).toBe("Voice Pilot · Connecting");
    expect(card().options.dismissible).toBe(false);
    // End is there from the first moment (SE-5), Mute is not.
    expect(buttons()).toEqual(["End"]);

    // The server calls the session live before its answer has reached this window.
    await slot.emitRealtime(SESSION_CHANNEL, { kind: "view", view: view("s1", LIVE) });
    expect(titles()).toEqual(["Voice Pilot · Connecting"]);
    expect(buttons()).toEqual(["End"]);

    await answered("s1");
    expect(card().title).toBe("Voice Pilot · Listening");
    expect(buttons()).toEqual(["Mute", "End"]);
  });

  it("SE-6: a held session the server has not called live reads Connecting, with no Mute", async () => {
    mount();
    await asked();
    await answered("s1");
    expect(titles()).toEqual(["Voice Pilot · Connecting"]);
    expect(buttons()).toEqual(["End"]);

    await slot.emitRealtime(SESSION_CHANNEL, { kind: "view", view: view("s1", { kind: "connecting" }) });
    expect(titles()).toEqual(["Voice Pilot · Connecting"]);
    expect(buttons()).toEqual(["End"]);

    // Another window's live session is not this one's.
    await slot.emitRealtime(SESSION_CHANNEL, { kind: "view", view: view("s0", LIVE, "another-window") });
    expect(titles()).toEqual(["Voice Pilot · Connecting"]);
  });

  it("shows what the session is doing as the server says it", async () => {
    mount();
    await live();
    await slot.emitRealtime(SESSION_CHANNEL, { kind: "view", view: view("s1", { kind: "live", muted: false, activity: "speaking" }) });
    expect(card().title).toBe("Voice Pilot · Speaking");
    await slot.emitRealtime(SESSION_CHANNEL, { kind: "view", view: view("s1", { kind: "live", muted: false, activity: "hearing-you" }) });
    expect(card().title).toBe("Voice Pilot · Hearing you");
  });

  it("M-1: a mute asked for by voice mutes the device, and only Unmute on the card undoes it", async () => {
    mount();
    await live();

    await slot.emitRealtime(SESSION_CHANNEL, { kind: "mute", sessionId: "s1", muted: true });
    expect(device.microphone.tracks[0]?.enabled).toBe(false);
    expect(card().title).toBe("Voice Pilot · Muted");
    expect(buttons()).toEqual(["Unmute", "End"]);

    // The server's view still says the microphone is heard, and a signal asks to unmute: neither does.
    await slot.emitRealtime(SESSION_CHANNEL, { kind: "view", view: view("s1", LIVE) });
    await slot.emitRealtime(SESSION_CHANNEL, { kind: "mute", sessionId: "s1", muted: false });
    expect(device.microphone.tracks[0]?.enabled).toBe(false);
    expect(card().title).toBe("Voice Pilot · Muted");
  });

  it("SE-3: a start that failed shows what failed, with Talk, and leaves nothing open", async () => {
    device.microphoneFails = Object.assign(new Error("denied"), { name: "NotAllowedError" });
    mount();
    await act(async () => {
      talk();
      await settled();
    });

    expect(card()).toEqual({ title: MESSAGES.denied, options: expect.objectContaining({ id: CARD_ID, dismissible: true }) });
    expect(buttons()).toEqual(["Talk"]);
    expect(device.open()).toBe(false);
    expect(starts).toEqual([]);
  });

  it("B1: a sound connection that never comes up reads Connecting, then what failed and what to do, and never Listening", async () => {
    mount();
    await asked();
    const noRoute = new Error("The sound connection closed before it came up (code 1006).");
    const sound = device.sounds[0];
    if (sound === undefined) throw new Error("The window made no sound.");
    const connecting = deferred<void>();
    sound.opening = connecting.promise;
    // The server has the session, and calls it live: its own connection to the voice service is open.
    await slot.emitRealtime(SESSION_CHANNEL, { kind: "view", view: view("s1", LIVE) });
    await answered("s1");
    // The server answered, and the window's sound connection is not up: still Connecting (SE-6).
    expect(card().title).toBe("Voice Pilot · Connecting");
    expect(buttons()).toEqual(["End"]);
    await act(async () => {
      connecting.reject(noRoute);
      await settled();
    });

    expect(card().title).toBe("The sound could not connect from this window. Check the network and tap Talk again.");
    expect(buttons()).toEqual(["Talk"]);
    expect(titles()).not.toContain("Voice Pilot · Listening");
    expect(device.open()).toBe(false);
    // The server's session is given up as a start that failed, not as the user's End.
    expect(slot.rpcCalls.filter((call) => call.method === "session.cancel").map((call) => call.input)).toEqual([{ holderId: HOLDER_ID, intent: 1, reason: "failed" }]);
    expect(warn.mock.calls).toEqual([["[voice-pilot] the sound could not connect from this window", noRoute]]);
    warn.mockClear();

    // The server's word for the Talk this window gave up is no news: the sentence that says what to do stays.
    await slot.emitRealtime(SESSION_CHANNEL, { kind: "view", view: view("s1", { kind: "ended", reason: "the connection was lost" }) });
    expect(card().title).toBe("The sound could not connect from this window. Check the network and tap Talk again.");
  });

  it("Review Focus 5: a session taken over while its sound connects reads why at once, whether the view or the closed socket comes first, and never that the sound could not connect", async () => {
    mount();
    for (const viewFirst of [true, false]) {
      alive = true;
      reason = null;
      await asked();
      const sound = device.sounds.at(-1);
      if (sound === undefined) throw new Error("The window made no sound.");
      const connecting = deferred<void>();
      sound.opening = connecting.promise;
      const sessionId = viewFirst ? "s1" : "s2";
      await answered(sessionId);
      expect(card().title).toBe("Voice Pilot · Connecting");
      // Another window's Talk takes over: the server ends this session, and closes or refuses its sound.
      alive = false;
      reason = "a new session took over";
      const closed = async (): Promise<void> => {
        await act(async () => {
          connecting.reject(new Error("The sound connection closed before it came up (code 1008)."));
          await settled();
        });
      };
      // The closed socket first: the window asks the server, and reads the ending from its answer.
      if (!viewFirst) await closed();
      else await slot.emitRealtime(SESSION_CHANNEL, { kind: "view", view: view(sessionId, { kind: "ended", reason: "a new session took over" }) });
      expect(card().title).toBe("Voice ended: a new session took over.");
      expect(buttons()).toEqual(["Talk"]);
      expect(device.open()).toBe(false);
      // Whichever of the two comes second changes nothing.
      if (viewFirst) await closed();
      else await slot.emitRealtime(SESSION_CHANNEL, { kind: "view", view: view(sessionId, { kind: "ended", reason: "a new session took over" }) });
      expect(card().title).toBe("Voice ended: a new session took over.");
    }
    expect(titles()).not.toContain("Voice Pilot · Listening");
    expect(titles()).not.toContain("The sound could not connect from this window. Check the network and tap Talk again.");
    // The server ended both: neither Talk was given up there.
    expect(slot.rpcCalls.filter((call) => call.method === "session.cancel")).toEqual([]);
  });

  describe("the thread on screen (T-1, T-5)", () => {
    it("the Talk says which thread the window shows, and the server is told it as the window comes to hold", async () => {
      mount("thr_a");
      await asked();
      expect(slot.rpcCalls.find((call) => call.method === "session.start")?.input).toMatchObject({ threadOnScreen: "thr_a" });
      expect(screens()).toEqual([]);
      await answered("s1");
      expect(screens()).toEqual([{ sessionId: "s1", seq: 1, threadId: "thr_a" }]);
    });

    it("each move of the window is told while it holds a session, numbered upward, and none after", async () => {
      mount("thr_a");
      // A window that holds no session tells nothing of where it is.
      await showsThread("thr_0");
      expect(screens()).toEqual([]);
      await live();
      await showsThread("thr_b");
      await showsThread(null);
      expect(screens()).toEqual([
        { sessionId: "s1", seq: 1, threadId: "thr_0" },
        { sessionId: "s1", seq: 2, threadId: "thr_b" },
        { sessionId: "s1", seq: 3, threadId: null },
      ]);
      // T-5: moving around is free. The session goes on, and the card says what it said.
      expect(card().title).toBe("Voice Pilot · Listening");
      expect(device.open()).toBe(true);
      tap("End");
      await showsThread("thr_c");
      expect(screens()).toHaveLength(3);
    });

    it("says it again when the connection comes back: a report made without one is lost", async () => {
      mount("thr_a");
      await live();
      current = view("s1", LIVE);
      await slot.setRealtimeConnectionState("reconnecting");
      await slot.setRealtimeConnectionState("connected");
      await act(settled);
      expect(screens()).toEqual([
        { sessionId: "s1", seq: 1, threadId: "thr_a" },
        { sessionId: "s1", seq: 2, threadId: "thr_a" },
      ]);
    });

    it("T-5: the window that holds the session shows the thread the server names, and the session goes on", async () => {
      mount("thr_a");
      await live();
      const shown = titles().length;
      await slot.emitRealtime(SESSION_CHANNEL, { kind: "show", sessionId: "s1", threadId: "thr_b" });
      expect(slot.navigateCalls).toEqual([{ method: "toThread", threadId: "thr_b" }]);
      expect(titles()).toHaveLength(shown);
      expect(card().title).toBe("Voice Pilot · Listening");
      expect(device.open()).toBe(true);
    });

    it("T-5: a window that does not hold that session shows nothing: another session's, one still starting, one it has let go", async () => {
      mount("thr_a");
      const show = (sessionId: string) => slot.emitRealtime(SESSION_CHANNEL, { kind: "show", sessionId, threadId: "thr_b" });
      await show("s1");
      await asked();
      await show("s1");
      await answered("s1");
      await show("s9");
      tap("End");
      await show("s1");
      expect(slot.navigateCalls).toEqual([]);
    });

    it("leaves a thread to show that it cannot read unread, and says so in the console", async () => {
      mount();
      await live();
      await slot.emitRealtime(SESSION_CHANNEL, { kind: "show", sessionId: "s1" });
      expect(slot.navigateCalls).toEqual([]);
      expect(warn).toHaveBeenCalledTimes(1);
      warn.mockClear();
    });
  });

  describe("a page that leaves the screen", () => {
    /** bb's phone app, as `windowClient` knows it. */
    const asPhone = (): void => {
      (window as unknown as { bb?: unknown }).bb = { native: {} };
    };

    afterEach(() => {
      delete (window as unknown as { bb?: unknown }).bb;
    });

    it('on a phone that holds a session, the card reads "Voice ended: the app stopped answering." with Talk, and never Listening again', async () => {
      asPhone();
      mount();
      await live();
      expect(card().title).toBe("Voice Pilot · Listening");
      // A screen that locked by itself would end the session, so the phone keeps it on while it holds one.
      expect(device.awake).toBe(1);

      act(() => device.hide());
      expect(device.open()).toBe(false);
      expect(device.awake).toBe(0);
      expect(card()).toEqual({
        title: "Voice ended: the app stopped answering.",
        options: expect.objectContaining({ id: CARD_ID, dismissible: true }),
      });
      expect(buttons()).toEqual(["Talk"]);
      expect(intents()).toEqual([{ sessionId: "s1", seq: 2, action: "away" }]);

      // The server's own word for it, when it comes, changes nothing.
      const shown = titles().length;
      await slot.emitRealtime(SESSION_CHANNEL, { kind: "view", view: view("s1", { kind: "ended", reason: "the app stopped answering" }) });
      expect(titles()).toHaveLength(shown);
    });

    it("on a phone that is still starting, the card says what happened, with Talk", async () => {
      asPhone();
      mount();
      await asked();
      expect(card().title).toBe("Voice Pilot · Connecting");

      act(() => device.hide());
      expect(device.open()).toBe(false);
      expect(card().title).toBe("Voice Pilot stopped because the app left the screen. Tap Talk again.");
      expect(buttons()).toEqual(["Talk"]);
      expect(slot.rpcCalls.filter((call) => call.method === "session.cancel").map((call) => call.input)).toEqual([{ holderId: HOLDER_ID, intent: 1, reason: "failed" }]);
    });

    it("in a desktop or browser window, the session goes on", async () => {
      mount();
      await live();
      act(() => device.hide());
      expect(device.open()).toBe(true);
      expect(device.awake).toBe(0);
      expect(card().title).toBe("Voice Pilot · Listening");
      expect(intents()).toEqual([]);
    });

    it("the browser's own word for it is the page's visibility: only hidden counts, and only while it is listened for", () => {
      const visibility = vi.spyOn(document, "visibilityState", "get");
      const heard = vi.fn<() => void>();
      const stop = onHidden(heard);

      visibility.mockReturnValue("visible");
      document.dispatchEvent(new Event("visibilitychange"));
      expect(heard).not.toHaveBeenCalled();
      visibility.mockReturnValue("hidden");
      document.dispatchEvent(new Event("visibilitychange"));
      expect(heard).toHaveBeenCalledTimes(1);

      stop();
      document.dispatchEvent(new Event("visibilitychange"));
      expect(heard).toHaveBeenCalledTimes(1);
    });
  });

  describe("keeping the screen on", () => {
    /** The browser's wake lock, answering each request with what the test gives it. */
    function wakeLock(answer: Promise<{ release(): Promise<void> }>): { request: ReturnType<typeof vi.fn<(type: string) => Promise<unknown>>> } {
      const lock = { request: vi.fn<(type: string) => Promise<unknown>>(() => answer) };
      Object.defineProperty(navigator, "wakeLock", { configurable: true, value: lock });
      return lock;
    }

    afterEach(() => {
      delete (navigator as { wakeLock?: unknown }).wakeLock;
    });

    it("asks the browser for a screen wake lock, and releases it when it is let go, also one that was given late", async () => {
      const given = deferred<{ release(): Promise<void> }>();
      const release = vi.fn(async () => undefined);
      const lock = wakeLock(given.promise);
      const letGo = keepAwake();
      expect(lock.request.mock.calls).toEqual([["screen"]]);
      // Let go before the browser answered: the lock is released as it arrives.
      letGo();
      await settled();
      expect(release).not.toHaveBeenCalled();
      given.resolve({ release });
      await settled();
      expect(release).toHaveBeenCalledTimes(1);

      const second = wakeLock(Promise.resolve({ release }));
      const again = keepAwake();
      await settled();
      expect(second.request).toHaveBeenCalledTimes(1);
      expect(release).toHaveBeenCalledTimes(1);
      again();
      await settled();
      expect(release).toHaveBeenCalledTimes(2);
    });

    it("changes nothing when the browser refuses, and the console says so", async () => {
      const refused = Object.assign(new Error("x"), { name: "NotAllowedError" });
      wakeLock(Promise.reject(refused));
      const letGo = keepAwake();
      await settled();
      expect(warn.mock.calls).toEqual([["[voice-pilot] the browser did not keep the screen on", refused]]);
      warn.mockClear();
      expect(() => letGo()).not.toThrow();
      await settled();
    });

    it("changes nothing in a browser that has no wake lock", () => {
      expect("wakeLock" in navigator).toBe(false);
      expect(() => keepAwake()()).not.toThrow();
    });
  });

  it("a window that holds no session and never did shows no card", async () => {
    current = view("s0", LIVE, "another-window");
    mount();
    await act(settled);
    await slot.emitRealtime(SESSION_CHANNEL, { kind: "view", view: view("s0", { kind: "ended", reason: "ended by you" }, "another-window") });

    expect(toast).not.toHaveBeenCalled();
    expect(screen.queryAllByRole("button")).toEqual([]);
  });

  it("End while Connecting says so at once, with Talk, and the card is not put away in between", async () => {
    mount();
    await asked();
    vi.mocked(toast.dismiss).mockClear();
    tap("End");
    expect(device.open()).toBe(false);
    expect(slot.rpcCalls.filter((call) => call.method === "session.cancel")).toHaveLength(1);
    expect(card().title).toBe("Voice ended: ended by you.");
    expect(buttons()).toEqual(["Talk"]);

    // The server had made the session, and ends it for this window's Talk.
    await slot.emitRealtime(SESSION_CHANNEL, { kind: "view", view: view("s1", { kind: "ended", reason: "ended by you" }) });
    expect(card().title).toBe("Voice ended: ended by you.");
    expect(toast.dismiss).not.toHaveBeenCalled();
  });

  /** The signs of life shown since the window came to hold its session, which shows one itself. */
  const signsOfLife = (): number => aliveAsked().length - 1;

  /** The connection drops and comes back, and the window reads the session again. */
  async function reconnected(): Promise<void> {
    const reads = slot.rpcCalls.filter((call) => call.method === "session.view").length;
    await slot.setRealtimeConnectionState("reconnecting");
    await slot.setRealtimeConnectionState("connected");
    await act(settled);
    expect(slot.rpcCalls.filter((call) => call.method === "session.view")).toHaveLength(reads + 1);
  }

  // The server answers null once a session ended: it never answers an ended view.
  it("B2: a session that ended while the window was not connected is learned of when the connection comes back, without waiting for the next sign of life", async () => {
    mount();
    await live();
    // The word of the ending was published while this window was not connected, and the server has no session now.
    current = null;
    alive = false;
    reason = "the app stopped answering";
    const shownBefore = titles().length;
    await reconnected();

    // Asked at once, and not fifteen seconds later.
    expect(signsOfLife()).toBe(1);
    expect(device.open()).toBe(false);
    // The answer says why, so the card says it in one step, and never went back to Connecting over a session that was gone.
    expect(titles().slice(shownBefore)).toEqual(["Voice ended: the app stopped answering."]);
    expect(buttons()).toEqual(["Talk"]);
  });

  it("B2: after another window took over meanwhile, the card stops saying Listening when the connection comes back", async () => {
    mount();
    await live();
    // What the server now answers is the other window's session.
    current = view("s2", LIVE, "another-window");
    alive = false;
    reason = "a new session took over";
    await reconnected();

    expect(signsOfLife()).toBe(1);
    expect(device.open()).toBe(false);
    expect(card().title).toBe("Voice ended: a new session took over.");
  });

  it("B2: a read that answers no session does not let go of one the server still has", async () => {
    mount();
    await live();
    // A read made before the session existed answers null too: the server is asked, and says it is live.
    current = null;
    await reconnected();

    expect(signsOfLife()).toBe(1);
    expect(device.open()).toBe(true);
    expect(card().title).toBe("Voice Pilot · Listening");
    expect(buttons()).toEqual(["Mute", "End"]);
  });

  it("a read that answers the held session itself asks nothing more", async () => {
    mount();
    await live();
    current = view("s1", { kind: "live", muted: false, activity: "speaking" });
    await reconnected();
    expect(signsOfLife()).toBe(0);
    expect(card().title).toBe("Voice Pilot · Speaking");
  });

  it("does not let a late answer about the session replace what the server said since", async () => {
    slowView = deferred<SessionView | null>();
    mount();
    await asked();
    tap("End");
    // The server's word of the ending arrives while the window's first read of the session is still out.
    await slot.emitRealtime(SESSION_CHANNEL, { kind: "view", view: view("s1", { kind: "ended", reason: "ended by you" }) });
    expect(card().title).toBe("Voice ended: ended by you.");
    vi.mocked(toast.dismiss).mockClear();

    // That read was answered before there was a session, and says so.
    await act(async () => {
      slowView?.resolve(null);
      await settled();
    });
    expect(card().title).toBe("Voice ended: ended by you.");
    expect(toast.dismiss).not.toHaveBeenCalled();
  });

  it("leaves a signal it cannot read unread, and says so in the console", async () => {
    mount();
    await live();
    await slot.emitRealtime(SESSION_CHANNEL, { kind: "view", view: { sessionId: "s1", phase: { kind: "something-new" } } });

    expect(card().title).toBe("Voice Pilot · Listening");
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toMatch(/signal/);
    warn.mockClear();
  });

  it("goes with the overlay, and its session ends as a lost connection, not as the user's End", async () => {
    mount();
    await live();
    slot.unmount();

    expect(toast.dismiss).toHaveBeenLastCalledWith(CARD_ID);
    expect(device.open()).toBe(false);
    // A reload, or the plugin turned off, is no End the user tapped: the log must not say "ended by you".
    expect(intents()).toEqual([{ sessionId: "s1", seq: 2, action: "lost" }]);
    // A row bb still holds draws nothing, so that no control of it acts on a window that is gone.
    expect(buttons()).toEqual([]);
  });

  it("refuses Talk in a window whose overlay is not there", () => {
    expect(() => talk()).toThrow(/overlay/);
  });
});
