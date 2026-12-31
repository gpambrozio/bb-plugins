// @vitest-environment jsdom
/**
 * The Voice page, beside the overlay that holds the window's Controller, as bb mounts the two in one window. The
 * server is the harness's: each test says what its log holds.
 */
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { type MockInstance, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { rpcContract } from "../shared/contract";
import { type EndReason, type Phase, SESSION_CHANNEL, type SessionView } from "../shared/protocol";
import { ALIVE_EVERY_MS } from "./controller";
import { HOLDER_ID, VoiceOverlay } from "./overlay";
import { VoicePage } from "./page";
import { FakeDevice, deferred, settled } from "./testing/fake-device";

vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { dismiss: vi.fn() }) }));

type RpcContract = typeof rpcContract;
type Started = { sessionId: string; ticket: string };

const LIVE: Phase = { kind: "live", muted: false, activity: "listening" };

function view(sessionId: string, phase: Phase, holderId = HOLDER_ID): SessionView {
  return { sessionId, holderId, phase, startedAt: 1_000 };
}

/** A moment on one morning, in the test's own time zone. */
function at(hour: number, minute: number, second: number): number {
  return new Date(2026, 11, 30, hour, minute, second).getTime();
}

/** A time of day as the page writes one. */
function clock(time: number): string {
  return new Date(time).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

const NEWEST = [
  { seq: 1, at: at(9, 0, 5), kind: "session", title: "Voice started", text: null },
  { seq: 2, at: at(9, 0, 7), kind: "said", title: "Greeting", text: "Hello. Two threads are waiting for you." },
  { seq: 3, at: at(9, 0, 21), kind: "heard", title: "You said", text: "What is the first one about?" },
  { seq: 4, at: at(9, 0, 22), kind: "lookup", title: "Read a thread's latest reply", text: null },
  { seq: 5, at: at(9, 1, 2), kind: "ignored", title: "Too short to be words", text: null },
  { seq: 6, at: at(9, 1, 30), kind: "error", title: "The voice service stopped answering", text: "No reply for ten seconds." },
];

describe("the Voice page", () => {
  let device: FakeDevice;
  let starts: Array<ReturnType<typeof deferred<Started>>>;
  /** The server's kept sessions, newest first, and each one's entries. */
  let sessions: unknown[];
  let entries: Record<string, unknown[]>;
  /** What `session.alive` answers: whether the server still has the session, and why it ended when it has not. */
  let alive: boolean;
  let reason: EndReason | null;
  /** Set to make reading the sessions fail. */
  let sessionsFail: Error | null;
  /** When set, each read of a session's entries waits here for the test, oldest first. */
  let slowEntries: Array<ReturnType<typeof deferred<unknown[]>>> | null;
  let slot: ReturnType<typeof renderSlot>;
  let warn: MockInstance<typeof console.warn>;

  function mount(): void {
    const Window = () => (
      <>
        <VoiceOverlay device={device.parts} />
        <VoicePage subPath="" />
      </>
    );
    slot = renderSlot<object, RpcContract>({ component: Window }, {}, {
      rpc: {
        "session.start": () => {
          const start = deferred<Started>();
          starts.push(start);
          return start.promise;
        },
        "session.cancel": () => ({ ok: true }),
        "session.intent": () => ({ ok: true }),
        "session.alive": () => ({ live: alive, muted: false, reason }),
        "session.screen": () => ({ ok: true }),
        "session.view": () => null,
        "log.sessions": () => {
          if (sessionsFail !== null) throw sessionsFail;
          return sessions as never;
        },
        "log.entries": ({ sessionId }) => {
          if (slowEntries === null) return (entries[sessionId] ?? []) as never;
          const read = deferred<unknown[]>();
          slowEntries.push(read);
          return read.promise as never;
        },
      },
    });
  }

  const buttons = (): string[] => screen.queryAllByRole("button").map((button) => button.textContent ?? "");
  const status = (): string => screen.getByTestId("state").textContent ?? "";
  const rows = (): HTMLElement[] => screen.queryAllByRole("listitem");
  const logReads = (): unknown[] => slot.rpcCalls.filter((call) => call.method === "log.entries").map((call) => call.input);

  beforeEach(() => {
    device = new FakeDevice();
    starts = [];
    sessions = [
      { id: "sess_newest", startedAt: at(9, 0, 5), endedAt: null, reason: null },
      { id: "sess_older", startedAt: at(8, 0, 0), endedAt: at(8, 5, 0), reason: "ended by you" },
    ];
    entries = { sess_newest: NEWEST, sess_older: [{ seq: 1, at: at(8, 0, 0), kind: "session", title: "An older session", text: null }] };
    alive = true;
    reason = null;
    sessionsFail = null;
    slowEntries = null;
    warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });

  afterEach(() => {
    cleanup();
    expect(warn.mock.calls).toEqual([]);
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("the page shows the log entries of the newest session in order with their times", async () => {
    mount();
    await screen.findByText("Voice started");

    expect(rows().map((row) => within(row).getByRole("time").textContent)).toEqual(NEWEST.map((entry) => clock(entry.at)));
    expect(rows().map((row) => within(row).getByRole("time").getAttribute("datetime"))).toEqual(NEWEST.map((entry) => new Date(entry.at).toISOString()));
    expect(rows().map((row) => within(row).getByTestId("kind").textContent)).toEqual(["Session", "Said", "Heard", "Looked up", "Ignored", "Error"]);
    expect(rows().map((row) => within(row).getByTestId("title").textContent)).toEqual(NEWEST.map((entry) => entry.title));
    expect(within(rows()[1] as HTMLElement).getByText("Hello. Two threads are waiting for you.")).toBeTruthy();
    expect(within(rows()[5] as HTMLElement).getByText("No reply for ten seconds.")).toBeTruthy();

    // Only the newest session's log is read, and no bb id is on the page.
    expect(logReads()).toEqual([{ sessionId: "sess_newest" }]);
    expect(screen.queryByText("An older session")).toBeNull();
    expect(document.body.textContent).not.toMatch(/sess_|window-/);
  });

  it("says when the session began, and why it ended once it has", async () => {
    sessions = [{ id: "sess_newest", startedAt: at(9, 0, 5), endedAt: at(9, 2, 0), reason: "ended by voice" }];
    mount();
    const heading = await screen.findByTestId("session");
    expect(within(heading).getByRole("time").getAttribute("datetime")).toBe(new Date(at(9, 0, 5)).toISOString());
    expect(heading.textContent).toContain("Voice ended: ended by voice.");
  });

  it("reads the log again when the server says the session changed", async () => {
    mount();
    await screen.findByText("Voice started");
    expect(rows()).toHaveLength(6);

    entries.sess_newest = [...NEWEST, { seq: 7, at: at(9, 2, 0), kind: "said", title: "Answer", text: "It is about the release." }];
    await slot.emitRealtime(SESSION_CHANNEL, { kind: "view", view: view("s9", LIVE, "another-window") });
    expect(await screen.findByText("It is about the release.")).toBeTruthy();
    expect(rows()).toHaveLength(7);

    // A word to the holder about its microphone is no change to the log.
    const reads = logReads().length;
    await slot.emitRealtime(SESSION_CHANNEL, { kind: "mute", sessionId: "s9", muted: true });
    await act(settled);
    expect(logReads()).toHaveLength(reads);
  });

  it("does not let a read that answers late replace what a later read brought", async () => {
    slowEntries = [];
    mount();
    await act(settled);
    await slot.emitRealtime(SESSION_CHANNEL, { kind: "view", view: view("s9", LIVE, "another-window") });
    await act(settled);
    expect(slowEntries).toHaveLength(2);

    const later = [...NEWEST, { seq: 7, at: at(9, 2, 0), kind: "said", title: "Answer", text: "It is about the release." }];
    await act(async () => {
      slowEntries?.[1]?.resolve(later);
      await settled();
    });
    expect(rows()).toHaveLength(7);

    await act(async () => {
      slowEntries?.[0]?.resolve(NEWEST);
      await settled();
    });
    expect(rows()).toHaveLength(7);
    expect(screen.getByText("It is about the release.")).toBeTruthy();
  });

  it("shows an entry as far as it can be read, and the rest of the log with it", async () => {
    entries.sess_newest = [
      NEWEST[0],
      { seq: 2 },
      null,
      { seq: 4, at: "yesterday", kind: 7, title: null, text: { not: "a text" } },
      { seq: 5, at: at(9, 1, 0), kind: "a-kind-from-a-later-version", title: "Something new", text: null },
      NEWEST[5],
    ];
    mount();
    await screen.findByText("Voice started");

    expect(rows()).toHaveLength(6);
    expect(rows().map((row) => within(row).queryByRole("time")?.textContent ?? null)).toEqual([clock(at(9, 0, 5)), null, null, null, clock(at(9, 1, 0)), clock(at(9, 1, 30))]);
    expect(within(rows()[4] as HTMLElement).getByTestId("kind").textContent).toBe("a-kind-from-a-later-version");
    expect(within(rows()[5] as HTMLElement).getByTestId("title").textContent).toBe("The voice service stopped answering");
  });

  it("says so when no session has been logged, and when a session has logged nothing yet", async () => {
    sessions = [];
    mount();
    expect(await screen.findByText("No voice session has been logged yet.")).toBeTruthy();
    expect(logReads()).toEqual([]);

    sessions = [{ id: "sess_newest", startedAt: at(9, 0, 5), endedAt: null, reason: null }];
    entries = {};
    await slot.emitRealtime(SESSION_CHANNEL, { kind: "view", view: view("s9", { kind: "connecting" }, "another-window") });
    expect(await screen.findByText("Nothing is in this session's log yet.")).toBeTruthy();
  });

  it("says so when the log cannot be read, and keeps the log it had", async () => {
    sessionsFail = new Error("The log is closed.");
    mount();
    expect(await screen.findByText("The session log could not be read.")).toBeTruthy();
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockClear();

    sessionsFail = null;
    await slot.emitRealtime(SESSION_CHANNEL, { kind: "view", view: view("s9", LIVE, "another-window") });
    await screen.findByText("Voice started");

    sessionsFail = new Error("The log is closed.");
    await slot.emitRealtime(SESSION_CHANNEL, { kind: "view", view: view("s9", LIVE, "another-window") });
    await act(settled);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockClear();
    expect(screen.getByText("Voice started")).toBeTruthy();
    expect(screen.queryByText("The session log could not be read.")).toBeNull();
  });

  it("SE-2: shows the same state and controls as the card", async () => {
    mount();
    await screen.findByText("Voice started");
    expect(status()).toBe("No voice session in this window.");
    expect(buttons()).toEqual(["Talk"]);

    // Talk on the page starts the sound inside the tap, before anything is awaited.
    fireEvent.click(screen.getByRole("button", { name: "Talk" }));
    expect(device.sounds.at(-1)?.primed).toBe(true);
    expect(status()).toBe("Voice Pilot · Connecting");
    expect(buttons()).toEqual(["End"]);

    await act(settled);
    await act(async () => {
      starts[0]?.resolve({ sessionId: "s1", ticket: "t1" });
      await settled();
    });
    await slot.emitRealtime(SESSION_CHANNEL, { kind: "view", view: view("s1", LIVE) });
    expect(status()).toBe("Voice Pilot · Listening");
    expect(buttons()).toEqual(["Mute", "End"]);

    fireEvent.click(screen.getByRole("button", { name: "Mute" }));
    expect(device.microphone.tracks[0]?.enabled).toBe(false);
    expect(status()).toBe("Voice Pilot · Muted");
    expect(buttons()).toEqual(["Unmute", "End"]);

    fireEvent.click(screen.getByRole("button", { name: "End" }));
    expect(device.open()).toBe(false);
    await slot.emitRealtime(SESSION_CHANNEL, { kind: "view", view: view("s1", { kind: "ended", reason: "ended by you" }) });
    expect(status()).toBe("Voice ended: ended by you.");
    expect(buttons()).toEqual(["Talk"]);
  });
  it('SE-6: a session gone at the server without a reason reads "Voice ended." with Talk, then why once the server says', async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    sessions = [{ id: "s1", startedAt: at(9, 0, 5), endedAt: null, reason: null }];
    entries = {};
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Talk" }));
    await act(settled);
    await act(async () => {
      starts[0]?.resolve({ sessionId: "s1", ticket: "t1" });
      await settled();
    });
    await slot.emitRealtime(SESSION_CHANNEL, { kind: "view", view: view("s1", LIVE) });
    expect(status()).toBe("Voice Pilot · Listening");

    // The server no longer has the session, which the window learns at its next sign of life.
    alive = false;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ALIVE_EVERY_MS);
      await settled();
    });
    expect(device.open()).toBe(false);
    // Nobody listens any more, and the page does not say that anybody does.
    expect(status()).toBe("Voice ended.");
    expect(buttons()).toEqual(["Talk"]);

    // The window asks the server why, again when the connection comes back, and now it knows.
    reason = "the plugin stopped";
    await slot.setRealtimeConnectionState("reconnecting");
    await slot.setRealtimeConnectionState("connected");
    await act(settled);
    expect(status()).toBe("Voice ended: the plugin stopped.");
    expect(buttons()).toEqual(["Talk"]);
  });
});
