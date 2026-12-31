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
import { type Phase, SESSION_CHANNEL, type SessionView } from "../shared/protocol";
import { MESSAGES } from "./controller";
import { CARD_ID, HOLDER_ID, VoiceOverlay, talk } from "./overlay";
import { FakeDevice, deferred, settled } from "./testing/fake-leg";

vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { dismiss: vi.fn() }) }));

type RpcContract = typeof rpcContract;
type Started = { sessionId: string; answerSdp: string };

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
  let slot: ReturnType<typeof renderSlot>;
  let warn: MockInstance<typeof console.warn>;

  function mount(): void {
    const Overlay = () => <VoiceOverlay device={device.parts} />;
    slot = renderSlot<object, RpcContract>({ component: Overlay }, {}, {
      rpc: {
        "session.start": () => {
          const start = deferred<Started>();
          starts.push(start);
          return start.promise;
        },
        "session.cancel": () => ({ ok: true }),
        "session.intent": () => ({ ok: true }),
        "session.alive": () => ({ live: true }),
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
      starts.at(-1)?.resolve({ sessionId, answerSdp: "v=0 answer" });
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

  beforeEach(() => {
    device = new FakeDevice();
    starts = [];
    current = null;
    slowView = null;
    warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.mocked(toast).mockClear();
    vi.mocked(toast.dismiss).mockClear();
  });

  afterEach(() => {
    cleanup();
    // A test that expects something said in the console checks it and clears it: anything left was not expected.
    expect(warn.mock.calls).toEqual([]);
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

  it("a window that holds no session and never did shows no card", async () => {
    current = view("s0", LIVE, "another-window");
    mount();
    await act(settled);
    await slot.emitRealtime(SESSION_CHANNEL, { kind: "view", view: view("s0", { kind: "ended", reason: "ended by you" }, "another-window") });

    expect(toast).not.toHaveBeenCalled();
    expect(screen.queryAllByRole("button")).toEqual([]);
  });

  it("End while Connecting shows why the session ended once the server says", async () => {
    mount();
    await asked();
    tap("End");
    expect(device.open()).toBe(false);
    expect(slot.rpcCalls.filter((call) => call.method === "session.cancel")).toHaveLength(1);

    // The server had made the session, and ends it for this window's Talk.
    await slot.emitRealtime(SESSION_CHANNEL, { kind: "view", view: view("s1", { kind: "ended", reason: "ended by you" }) });
    expect(card().title).toBe("Voice ended: ended by you.");
    expect(buttons()).toEqual(["Talk"]);
  });

  it("reads the session again when the connection comes back, and learns there that it ended", async () => {
    mount();
    await live();
    expect(slot.rpcCalls.filter((call) => call.method === "session.view")).toHaveLength(1);

    // The word of the ending was published while this window was not connected.
    await slot.setRealtimeConnectionState("reconnecting");
    current = view("s1", { kind: "ended", reason: "quiet for ten minutes" });
    await slot.setRealtimeConnectionState("connected");
    await act(settled);

    expect(slot.rpcCalls.filter((call) => call.method === "session.view")).toHaveLength(2);
    expect(card().title).toBe("Voice ended: quiet for ten minutes.");
    expect(device.open()).toBe(false);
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

  it("goes with the overlay, and so does the session", async () => {
    mount();
    await live();
    slot.unmount();

    expect(toast.dismiss).toHaveBeenLastCalledWith(CARD_ID);
    expect(device.open()).toBe(false);
    // A row bb still holds draws nothing, so that no control of it acts on a window that is gone.
    expect(buttons()).toEqual([]);
  });

  it("refuses Talk in a window whose overlay is not there", () => {
    expect(() => talk()).toThrow(/overlay/);
  });
});
