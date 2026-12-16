// @vitest-environment jsdom
/**
 * The pill is a bb toast: plain options and `{ label, onClick }` buttons, so bb draws it as its own card in its
 * own stack. While a call is live it offers Mute (or Unmute), Pause and End, three buttons where bb's card draws two,
 * so the live card draws its own row as its description; paused, Resume and End; once it ends, Talk and Close. The overlay
 * draws nothing itself; it also tells the controller the thread on screen, and sends a debug-tab request with
 * no thread named to the Voice page.
 */
import { act, cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { renderSlot, type PluginRpcTestHandlers } from "@get-bb/plugin-sdk/testing/app";
import { toast, type ExternalToast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { rpcContract } from "../server";
import { HEADPHONE_MUTE_PAUSES } from "../shared/channel";
import type { VoiceState } from "./controller";

/**
 * bb's toast stack as far as the mock can tell it: the cards on screen by id. Showing a toast with an id on
 * screen updates that card; `dismiss` takes it away, as the live card's End does with its own card, and a card
 * still fading out can be pressed again.
 */
const cards = vi.hoisted(() => new Map<string | number, string>());
vi.mock("sonner", () => ({
  toast: Object.assign(
    vi.fn((title: string, options?: { id?: string | number }) => {
      if (options?.id !== undefined) cards.set(options.id, title);
    }),
    { dismiss: vi.fn((id?: string | number) => void (id !== undefined && cards.delete(id))) },
  ),
}));

/** The window's voice controller, reduced to a state the test sets and the calls the toast's buttons make. */
const fake = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const idle = { phase: "idle", muted: false, speaking: { user: false, voice: false }, note: null, opened: null, pausedBy: null };
  const voice = {
    snapshot: idle as VoiceState,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    attach: vi.fn(),
    focus: vi.fn(),
    titled: vi.fn(),
    onSignal: vi.fn(),
    talk: vi.fn(),
    toggleMute: vi.fn(),
    pauseByUser: vi.fn(),
    setPressPauses: vi.fn(),
    unmounted: vi.fn(),
    mounted: vi.fn((): (() => void) => fake.voice.unmounted),
    end: vi.fn(async () => undefined),
    dismiss: vi.fn(),
  };
  return {
    voice,
    idle: idle as VoiceState,
    set(next: Partial<VoiceState>) {
      voice.snapshot = { ...voice.snapshot, ...next };
      for (const listener of listeners) listener();
    },
  };
});
vi.mock("./controller", () => ({ voice: fake.voice }));

const { VOICE_TOAST_ID, VoicePill, voiceToast } = await import("./overlay");
const { debugOpen } = await import("./debug-view");

type Rpc = PluginRpcTestHandlers<typeof rpcContract>;

function stubs(): Rpc {
  return {} as Partial<Rpc> as Rpc;
}

/** The last toast shown, as sonner received it. */
function shown(): { title: string; options: ExternalToast } {
  const call = vi.mocked(toast).mock.calls.at(-1);
  if (!call) throw new Error("no toast shown");
  return { title: String(call[0]), options: call[1] ?? {} };
}

function click(button: unknown, prevent = vi.fn()): ReturnType<typeof vi.fn> {
  (button as { onClick(event: unknown): void }).onClick({ preventDefault: prevent });
  return prevent;
}

/** The live card's own row, drawn as bb's card draws a description: its words, its buttons, and a press on one. */
function row(options: ExternalToast): { text: string; labels: string[]; press(label: string): void } {
  const view = render(<div>{options.description as ReactNode}</div>);
  const buttons = within(view.container).queryAllByRole("button");
  return {
    text: [...view.container.querySelectorAll("span")].map((span) => span.textContent).join(""),
    labels: buttons.map((button) => button.textContent ?? ""),
    press: (label) => fireEvent.click(within(view.container).getByRole("button", { name: label })),
  };
}

function live(next: Partial<VoiceState> = {}): Partial<VoiceState> {
  return { phase: "live", note: null, ...next };
}

beforeEach(() => {
  fake.voice.snapshot = fake.idle;
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  cards.clear();
  debugOpen.done();
});

describe("the headphone mute setting", () => {
  it("is handed to the controller: off until the setting says on", async () => {
    renderSlot({ component: VoicePill }, {}, { rpc: stubs() });
    await waitFor(() => expect(fake.voice.setPressPauses).toHaveBeenLastCalledWith(false));
    cleanup();
    renderSlot({ component: VoicePill }, {}, { rpc: stubs(), settings: { [HEADPHONE_MUTE_PAUSES]: true } });
    await waitFor(() => expect(fake.voice.setPressPauses).toHaveBeenLastCalledWith(true));
  });
});

describe("the overlay's lifetime", () => {
  // Astra review 2, pass 2, finding 29: removed for good, the overlay lets the controller go.
  it("tells the controller when it mounts and when it is removed", async () => {
    renderSlot({ component: VoicePill }, {}, { rpc: stubs() });
    await waitFor(() => expect(fake.voice.mounted).toHaveBeenCalledTimes(1));
    expect(fake.voice.unmounted).not.toHaveBeenCalled();
    cleanup();
    expect(fake.voice.unmounted).toHaveBeenCalledTimes(1);
  });
});

describe("the voice toast", () => {
  it("is not shown while there is nothing to say", async () => {
    const view = renderSlot({ component: VoicePill }, {}, { rpc: stubs() });
    await waitFor(() => expect(fake.voice.attach).toHaveBeenCalled());
    expect(toast).not.toHaveBeenCalled();
    expect(view.container.textContent).toBe("");
  });

  it("stays up while live, with the status in its title, and Mute, Pause and End in a row of its own that keep it up", async () => {
    fake.set(live({ speaking: { user: false, voice: true } }));
    renderSlot({ component: VoicePill }, {}, { rpc: stubs() });
    await waitFor(() => expect(toast).toHaveBeenCalled());
    const { title, options } = shown();
    expect(title).toBe("Voice Pilot · Speaking");
    expect(String(options.id)).toMatch(new RegExp(`^${VOICE_TOAST_ID}-`));
    expect(VOICE_TOAST_ID).toMatch(/^voice-pilot-session-[a-z0-9]+$/);
    // bb's card draws two buttons at most: the live card's three are its own row, and the card gets neither.
    expect(options).toMatchObject({ duration: Infinity, dismissible: false, action: undefined, cancel: undefined });
    const buttons = row(options);
    expect(buttons.labels).toEqual(["Mute", "Pause", "End"]);
    expect(buttons.text).toBe("");

    buttons.press("Mute");
    expect(fake.voice.toggleMute).toHaveBeenCalledTimes(1);
    buttons.press("Pause");
    expect(fake.voice.pauseByUser).toHaveBeenCalledTimes(1);
    expect(fake.voice.end).not.toHaveBeenCalled();
    expect([...cards.keys()]).toEqual([options.id]);
  });

  it("shows Resume and End where the row was once paused by its Pause, and says only Resume picks it up", async () => {
    fake.set(live());
    renderSlot({ component: VoicePill }, {}, { rpc: stubs() });
    await waitFor(() => expect(toast).toHaveBeenCalled());
    const id = shown().options.id;
    act(() => fake.set({ phase: "paused", pausedBy: "user" }));
    await waitFor(() => expect(shown().title).toBe("Voice Pilot · Paused"));
    expect(shown().options.id).toBe(id);
    expect(shown().options.description).toBe("Paused. It still follows your threads; tap Resume to pick up where you left off.");
    expect(shown().options.action).toMatchObject({ label: "Resume" });
    expect(shown().options.cancel).toMatchObject({ label: "End" });
  });

  it("changes in place as the call does, and reads Unmute while muted", async () => {
    fake.set(live());
    renderSlot({ component: VoicePill }, {}, { rpc: stubs() });
    await waitFor(() => expect(shown().title).toBe("Voice Pilot · Listening"));
    const id = shown().options.id;
    act(() => fake.set({ muted: true }));
    await waitFor(() => expect(shown().title).toBe("Voice Pilot · Muted"));
    expect(shown().options.id).toBe(id);
    expect(row(shown().options)).toMatchObject({ labels: ["Unmute", "Pause", "End"], text: "The voice cannot hear you. Tap Unmute to talk again." });
    // A render that changes nothing the toast says does not show it again.
    const times = vi.mocked(toast).mock.calls.length;
    act(() => fake.set({ muted: true }));
    expect(vi.mocked(toast).mock.calls.length).toBe(times);
  });

  it("goes to the ended state on End, in a new toast, with Talk that keeps it up and Close", async () => {
    fake.set(live());
    renderSlot({ component: VoicePill }, {}, { rpc: stubs() });
    await waitFor(() => expect(toast).toHaveBeenCalled());
    const first = shown().options;
    row(first).press("End");
    expect(fake.voice.end).toHaveBeenCalledWith("ended by you");
    // End takes its card with it, as bb's cancel button does.
    expect(toast.dismiss).toHaveBeenCalledWith(first.id);

    act(() => fake.set({ phase: "ending" }));
    await waitFor(() => expect(shown().title).toBe("Voice Pilot · Ending…"));
    // sonner's cancel dismissed the first toast; this one is new, so it is not merged into the one fading out.
    expect(shown().options.id).not.toBe(first.id);
    expect(shown().options).toMatchObject({ action: undefined, cancel: undefined });

    act(() => fake.set({ phase: "idle", note: "Voice ended: ended by you." }));
    await waitFor(() => expect(shown().options.description).toBe("Voice ended: ended by you."));
    const ended = shown();
    expect(ended.title).toBe("Voice Pilot");
    expect(ended.options.action).toMatchObject({ label: "Talk" });
    expect(ended.options.cancel).toMatchObject({ label: "Close" });

    expect(click(ended.options.action)).toHaveBeenCalled();
    expect(fake.voice.talk).toHaveBeenCalledTimes(1);
    click(ended.options.cancel);
    expect(fake.voice.dismiss).toHaveBeenCalledTimes(1);
  });

  it("keeps track of the card on screen when End is pressed twice on a card fading out", async () => {
    fake.set(live());
    const view = renderSlot({ component: VoicePill }, {}, { rpc: stubs() });
    await waitFor(() => expect(toast).toHaveBeenCalled());
    const first = shown().options;
    const firstRow = row(first);
    firstRow.press("End");
    // The controller is ending; its end RPC is still on its way.
    act(() => fake.set({ phase: "ending" }));
    await waitFor(() => expect(shown().title).toBe("Voice Pilot · Ending…"));
    const ending = shown().options.id;
    // The first card, still fading out, takes a second press.
    firstRow.press("End");
    expect(fake.voice.end).toHaveBeenCalledTimes(1);
    expect([...cards.keys()]).toEqual([ending]);

    // The end RPC answers: the ended state is that same card, changed in place, and the only one on screen.
    act(() => fake.set({ phase: "idle", note: "Voice ended: ended by you." }));
    await waitFor(() => expect(shown().title).toBe("Voice Pilot"));
    expect(shown().options.id).toBe(ending);
    expect([...cards.entries()]).toEqual([[ending, "Voice Pilot"]]);

    view.unmount();
    expect(cards.size).toBe(0);
  });

  it("does not end a new call for a press on the old call's card still fading out", async () => {
    fake.set(live());
    renderSlot({ component: VoicePill }, {}, { rpc: stubs() });
    await waitFor(() => expect(toast).toHaveBeenCalled());
    const first = shown().options;
    const firstRow = row(first);
    firstRow.press("End");
    act(() => fake.set({ phase: "idle", note: "Voice ended: ended by you." }));
    // Talk again at once: the new call's card offers End too.
    act(() => fake.set({ phase: "connecting", note: null }));
    await waitFor(() => expect(shown().title).toBe("Voice Pilot · Connecting…"));
    const second = shown().options.id;
    firstRow.press("End");
    expect(fake.voice.end).toHaveBeenCalledTimes(1);
    expect([...cards.keys()]).toEqual([second]);
  });

  it("offers only End while connecting, and goes when there is nothing left to say", async () => {
    fake.set({ phase: "connecting", note: null });
    renderSlot({ component: VoicePill }, {}, { rpc: stubs() });
    await waitFor(() => expect(shown().title).toBe("Voice Pilot · Connecting…"));
    expect(shown().options).toMatchObject({ action: undefined, cancel: { label: "End" } });
    const id = shown().options.id;
    act(() => fake.set({ phase: "idle", note: null }));
    await waitFor(() => expect(toast.dismiss).toHaveBeenCalledWith(id));
  });

  it("does nothing for a button the state has moved past", async () => {
    fake.set(live());
    renderSlot({ component: VoicePill }, {}, { rpc: stubs() });
    await waitFor(() => expect(toast).toHaveBeenCalled());
    const stale = row(shown().options);
    act(() => fake.set({ phase: "ending" }));
    stale.press("Mute");
    stale.press("Pause");
    expect(fake.voice.toggleMute).not.toHaveBeenCalled();
    expect(fake.voice.pauseByUser).not.toHaveBeenCalled();
  });

  it("is taken away when the overlay unmounts", async () => {
    fake.set(live());
    const view = renderSlot({ component: VoicePill }, {}, { rpc: stubs() });
    await waitFor(() => expect(toast).toHaveBeenCalled());
    const id = shown().options.id;
    vi.mocked(toast.dismiss).mockClear();
    view.unmount();
    expect(toast.dismiss).toHaveBeenCalledWith(id);
  });

  it("says on the live card what the voice last opened", () => {
    const live = { ...fake.idle, phase: "live" as const };
    expect(voiceToast({ ...live, opened: { label: "github.com/acme/web/pull/20", ok: true } })?.description).toBe("Opened github.com/acme/web/pull/20");
    expect(voiceToast({ ...live, opened: { label: "example.com/x", ok: false } })?.description).toBe("Could not open example.com/x");
    expect(voiceToast(live)?.description).toBeUndefined();
    expect(voiceToast({ ...live, muted: true })).toMatchObject({ title: "Voice Pilot · Muted", description: "The voice cannot hear you. Tap Unmute to talk again.", row: ["unmute", "pause", "end"] });
  });

  it("says a paused session picks up on return, with Resume and End", () => {
    const paused = { ...fake.idle, phase: "paused" as const };
    expect(voiceToast(paused)).toEqual({
      title: "Voice Pilot · Paused",
      description: "bb left the screen. It picks up where you left off when you come back.",
      action: "resume",
      cancel: "end",
      row: null,
    });
    expect(voiceToast({ ...paused, pausedBy: "interruption" })?.description).toBe("A call or another app took the microphone. Come back to bb or tap Resume to pick up where you left off.");
    expect(voiceToast({ ...paused, note: "Could not pick the session up. Tap Resume to try again." })?.description).toContain("Tap Resume");
    expect(voiceToast({ ...paused, phase: "resuming" })).toEqual({ title: "Voice Pilot · Coming back…", description: undefined, action: null, cancel: "end", row: null });
  });

  it("says what Talk could not do, the same way", () => {
    expect(voiceToast({ ...fake.idle, note: "There is no microphone to listen with." })).toEqual({
      title: "Voice Pilot",
      description: "There is no microphone to listen with.",
      action: "talk",
      cancel: "close",
      row: null,
    });
    expect(voiceToast(fake.idle)).toBeNull();
  });
});

describe("a debug-tab request with no thread named", () => {
  it("goes to the Voice page, which shows the log", async () => {
    const view = renderSlot({ component: VoicePill }, {}, { rpc: stubs(), context: { threadId: null } });
    await waitFor(() => expect(fake.voice.attach).toHaveBeenCalled());
    act(() => debugOpen.ask(null));
    await waitFor(() => expect(view.navigateCalls).toEqual([expect.objectContaining({ method: "toPluginPanel", path: "voice" })]));
    expect(debugOpen.wanted).toBeNull();
  });
});

describe("the window", () => {
  it("tells the controller which thread is on its screen, its title, and how to show one", async () => {
    const get = vi.fn(async ({ threadId }: { threadId: string }) => ({ id: threadId, title: "Fix the login test" }));
    const view = renderSlot({ component: VoicePill }, {}, { rpc: stubs(), context: { threadId: "thr_shown" }, sdk: { threads: { get } } as never });
    await waitFor(() => expect(fake.voice.focus).toHaveBeenCalledWith("thr_shown"));
    // For the lock screen and bb shell.
    await waitFor(() => expect(fake.voice.titled).toHaveBeenCalledWith("thr_shown", "Fix the login test"));
    const navigate = vi.mocked(fake.voice.attach).mock.calls[0]?.[2] as (id: string) => void;
    act(() => navigate("thr_next"));
    expect(view.navigateCalls).toContainEqual(expect.objectContaining({ method: "toThread", threadId: "thr_next" }));
  });
});
