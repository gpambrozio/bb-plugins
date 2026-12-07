import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const legs: FakeLeg[] = [];
const platform = { value: "desktop" };

class FakeLeg {
  offer = `v=0 offer ${legs.length + 1}`;
  closed = false;
  fail: Error | null = null;
  async accept(): Promise<void> {
    if (this.fail !== null) throw this.fail;
  }
  async connected(): Promise<void> {
    if (this.fail !== null) throw this.fail;
  }
  close(): void {
    this.closed = true;
  }
}

vi.mock("./webrtc", () => ({
  openLeg: async () => {
    const leg = new FakeLeg();
    legs.push(leg);
    return leg;
  },
}));
vi.mock("./platform", async (original) => ({ ...(await original<typeof import("./platform")>()), voicePlatform: () => platform.value }));

const { MIC_MUTED_PAUSE_MS, VoiceController } = await import("./controller");

class FakeTrack {
  stopped = false;
  enabled = true;
  muted = false;
  private readonly handlers = new Map<string, Set<() => void>>();
  stop(): void {
    this.stopped = true;
  }
  addEventListener(type: string, handler: () => void): void {
    if (!this.handlers.has(type)) this.handlers.set(type, new Set());
    this.handlers.get(type)?.add(handler);
  }
  removeEventListener(type: string, handler: () => void): void {
    this.handlers.get(type)?.delete(handler);
  }
  /** The system mutes, unmutes or ends the track, as a phone call does. */
  fire(type: "mute" | "unmute" | "ended"): void {
    if (type !== "ended") this.muted = type === "mute";
    for (const handler of this.handlers.get(type) ?? []) handler();
  }
  get watched(): number {
    return [...this.handlers.values()].reduce((sum, set) => sum + set.size, 0);
  }
}

function fakeStream() {
  const track = new FakeTrack();
  return { track, stream: { getTracks: () => [track], getAudioTracks: () => [track] } as unknown as MediaStream };
}

/** A microphone permission prompt the test answers when it likes. */
function pendingMicrophone() {
  const asks: { resolve: (stream: MediaStream) => void }[] = [];
  vi.stubGlobal("navigator", {
    mediaDevices: { getUserMedia: () => new Promise<MediaStream>((resolve) => asks.push({ resolve })) },
  });
  return asks;
}

function fakeRpc() {
  const calls: { method: string; input: Record<string, unknown> }[] = [];
  let sessions = 0;
  const renewFails = { value: false };
  const resume: { fail: Error | null; live: boolean } = { fail: null, live: true };
  const rpc = {
    call: async (method: string, input: Record<string, unknown>) => {
      calls.push({ method, input });
      if (method === "session.start") {
        sessions += 1;
        return { sessionId: `vp_${sessions}`, answerSdp: "answer" };
      }
      if (method === "session.renew") return { answerSdp: "renewal answer" };
      if (method === "session.resume") {
        if (resume.fail !== null) throw resume.fail;
        return { answerSdp: "resume answer" };
      }
      if (method === "session.alive") return { live: resume.live };
      return null;
    },
  };
  return { rpc: rpc as never, calls, renewFails, resume };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
}

/** The page's visibility, as bb's mobile app leaving and coming back to the screen changes it. */
const page = {
  visibilityState: "visible",
  listeners: new Set<() => void>(),
  addEventListener(_type: string, listener: () => void) {
    page.listeners.add(listener);
  },
  removeEventListener(_type: string, listener: () => void) {
    page.listeners.delete(listener);
  },
  show(state: "visible" | "hidden") {
    page.visibilityState = state;
    for (const listener of page.listeners) listener();
  },
};

beforeEach(() => {
  legs.length = 0;
  platform.value = "desktop";
  page.visibilityState = "visible";
  page.listeners.clear();
  vi.stubGlobal("document", page);
  vi.stubGlobal(
    "Audio",
    class {
      autoplay = false;
      srcObject: unknown = null;
      play() {
        return Promise.resolve();
      }
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the voice controller", () => {
  it("names the window's client and machine at Talk, for the voice hooks", async () => {
    const asks = pendingMicrophone();
    const { rpc, calls } = fakeRpc();
    const voice = new VoiceController();
    voice.attach(rpc, async () => "host_mine");
    voice.talk();
    asks[0]?.resolve(fakeStream().stream);
    await flush();
    expect(calls.find((call) => call.method === "session.start")?.input).toEqual({ sdp: "v=0 offer 1", hostId: "host_mine", client: "desktop", threadId: null });
    await voice.end("ended by you");
  });

  it("starts the session with no machine when the lookup fails or none was handed over", async () => {
    for (const machine of [async () => Promise.reject(new Error("no daemon")), undefined]) {
      legs.length = 0;
      const asks = pendingMicrophone();
      const { rpc, calls } = fakeRpc();
      const voice = new VoiceController();
      voice.attach(rpc, machine);
      voice.talk();
      asks[0]?.resolve(fakeStream().stream);
      await flush();
      expect(calls.find((call) => call.method === "session.start")?.input).toMatchObject({ hostId: null, client: "desktop" });
      expect(voice.snapshot.phase).toBe("live");
      await voice.end("ended by you");
    }
  });

  // Astra review pass 2, finding 18: the machine lookup was awaited inside the start's arguments, after the last
  // check, so an End during it still sent a start, which ends any other device's session.
  it("starts no server call when End comes while the machine lookup is on its way", async () => {
    const asks = pendingMicrophone();
    const { rpc, calls } = fakeRpc();
    let found: (hostId: string | null) => void = () => undefined;
    const voice = new VoiceController();
    voice.attach(rpc, () => new Promise<string | null>((resolve) => (found = resolve)));
    voice.talk();
    const { stream, track } = fakeStream();
    asks[0]?.resolve(stream);
    await flush();
    expect(legs).toHaveLength(1);
    await voice.end("ended by you");
    found("host_mine");
    await flush();
    expect(calls.filter((call) => call.method === "session.start")).toEqual([]);
    expect(track.stopped).toBe(true);
    expect(legs[0]?.closed).toBe(true);
    expect(voice.snapshot.phase).toBe("idle");
  });

  it("stops the microphone granted after End, and starts no server call", async () => {
    const asks = pendingMicrophone();
    const { rpc, calls } = fakeRpc();
    const voice = new VoiceController();
    voice.attach(rpc);
    voice.talk();
    await voice.end("ended by you");
    expect(voice.snapshot.phase).toBe("idle");
    // It says why, so the pill shows the ended state with Talk again.
    expect(voice.snapshot.note).toBe("Voice ended: ended by you.");
    const { stream, track } = fakeStream();
    asks[0]?.resolve(stream);
    await flush();
    expect(track.stopped).toBe(true);
    expect(calls.filter((call) => call.method === "session.start")).toEqual([]);
    expect(voice.snapshot.phase).toBe("idle");
  });

  it("lets an earlier attempt clean up only its own microphone when Talk is tapped again", async () => {
    const asks = pendingMicrophone();
    const { rpc, calls } = fakeRpc();
    const voice = new VoiceController();
    voice.attach(rpc);
    voice.talk();
    await voice.end("ended by you");
    voice.talk();
    const second = fakeStream();
    asks[1]?.resolve(second.stream);
    await flush();
    expect(voice.snapshot.phase).toBe("live");
    const first = fakeStream();
    asks[0]?.resolve(first.stream);
    await flush();
    expect(first.track.stopped).toBe(true);
    expect(second.track.stopped).toBe(false);
    expect(voice.snapshot.phase).toBe("live");
    expect(calls.filter((call) => call.method === "session.start")).toHaveLength(1);
    await voice.end("ended by you");
  });

  it("ends the server's session when End comes while the start is on its way", async () => {
    const asks = pendingMicrophone();
    const { calls } = fakeRpc();
    let release: () => void = () => {};
    const slow = {
      call: async (method: string, input: Record<string, unknown>) => {
        calls.push({ method, input });
        if (method === "session.start") {
          await new Promise<void>((resolve) => (release = resolve));
          return { sessionId: "vp_slow", answerSdp: "answer" };
        }
        return null;
      },
    };
    const voice = new VoiceController();
    voice.attach(slow as never);
    voice.talk();
    const { stream, track } = fakeStream();
    asks[0]?.resolve(stream);
    await flush();
    await voice.end("ended by you");
    release();
    await flush();
    expect(track.stopped).toBe(true);
    expect(legs[0]?.closed).toBe(true);
    expect(calls.filter((call) => call.method === "session.end").map((call) => call.input.sessionId)).toEqual(["vp_slow"]);
  });

  it("opens what the voice asks for, from this window, and keeps what it opened for the session card", async () => {
    const asks = pendingMicrophone();
    const { rpc } = fakeRpc();
    const voice = new VoiceController();
    const threads: string[] = [];
    const urls: string[] = [];
    voice.attach(rpc, undefined, (id) => threads.push(id), (url) => (urls.push(url), !url.includes("blocked")));
    voice.talk();
    asks[0]?.resolve(fakeStream().stream);
    await flush();
    voice.onSignal({ sessionId: "vp_1", type: "open-link", url: "https://github.com/acme/web/pull/20", label: "github.com/acme/web/pull/20" });
    expect(urls).toEqual(["https://github.com/acme/web/pull/20"]);
    expect(voice.snapshot.opened).toEqual({ label: "github.com/acme/web/pull/20", ok: true });
    voice.onSignal({ sessionId: "vp_1", type: "open-link", url: "https://example.com/blocked", label: "example.com/blocked" });
    expect(voice.snapshot.opened).toEqual({ label: "example.com/blocked", ok: false });
    voice.onSignal({ sessionId: "vp_1", type: "open", threadId: "thr_a", label: "Fix the login test" });
    expect(threads).toEqual(["thr_a"]);
    expect(voice.snapshot.opened).toEqual({ label: "Fix the login test", ok: true });
    // Another session's signal opens nothing here.
    voice.onSignal({ sessionId: "vp_other", type: "open-link", url: "https://example.com/x", label: "example.com/x" });
    expect(urls).toHaveLength(2);
    await voice.end("ended by you");
    expect(voice.snapshot.opened).toBeNull();
  });

  it("confirms a renewal only once the new leg connected, then retires the old leg", async () => {
    const asks = pendingMicrophone();
    const { rpc, calls } = fakeRpc();
    const voice = new VoiceController();
    voice.attach(rpc);
    voice.talk();
    asks[0]?.resolve(fakeStream().stream);
    await flush();
    voice.onSignal({ sessionId: "vp_1", type: "renew" });
    await flush();
    expect(calls.map((call) => call.method)).toEqual(["session.start", "session.renew", "session.renewed"]);
    expect(legs[0]?.closed).toBe(true);
    expect(legs[1]?.closed).toBe(false);
    expect(voice.snapshot.phase).toBe("live");
    await voice.end("ended by you");
  });

  /** An RPC whose answers to the named methods wait until the test releases them. */
  function heldRpc(held: string[]) {
    const calls: { method: string; input: Record<string, unknown> }[] = [];
    const waiting = new Map<string, () => void>();
    let sessions = 0;
    const rpc = {
      call: async (method: string, input: Record<string, unknown>) => {
        calls.push({ method, input });
        if (held.includes(method)) await new Promise<void>((resolve) => waiting.set(method, resolve));
        if (method === "session.start") {
          sessions += 1;
          return { sessionId: `vp_${sessions}`, answerSdp: "answer" };
        }
        if (method === "session.renew") return { answerSdp: "renewal answer" };
        if (method === "session.alive") return { live: true };
        return null;
      },
    };
    return { rpc: rpc as never, calls, release: (method: string) => waiting.get(method)?.() };
  }

  it("leaves a newer session alone when an old renewal's acknowledgement comes back late", async () => {
    const asks = pendingMicrophone();
    const { rpc, release } = heldRpc(["session.renewed"]);
    const voice = new VoiceController();
    voice.attach(rpc);
    voice.talk();
    asks[0]?.resolve(fakeStream().stream);
    await flush();
    voice.onSignal({ sessionId: "vp_1", type: "renew" });
    await flush(); // the renewal's leg is up; its acknowledgement is held
    voice.onSignal({ sessionId: "vp_1", type: "state", state: "ended", reason: "the hour ran out" });
    voice.talk();
    const fresh = fakeStream();
    asks[1]?.resolve(fresh.stream);
    await flush();
    expect(voice.snapshot.phase).toBe("live");
    const freshLeg = legs[2]!;
    release("session.renewed");
    await flush();
    expect(legs[1]?.closed).toBe(true); // the obsolete renewal leg closed itself
    expect(freshLeg.closed).toBe(false);
    expect(fresh.track.stopped).toBe(false);
    expect(voice.snapshot.phase).toBe("live");
    await voice.end("ended by you");
  });

  it("leaves a newer session alone when End's answer comes back after the ended signal and a new Talk", async () => {
    const asks = pendingMicrophone();
    const { rpc, release } = heldRpc(["session.end"]);
    const voice = new VoiceController();
    voice.attach(rpc);
    voice.talk();
    asks[0]?.resolve(fakeStream().stream);
    await flush();
    const ending = voice.end("ended by you");
    voice.onSignal({ sessionId: "vp_1", type: "state", state: "ended", reason: "ended by you" });
    expect(voice.snapshot.phase).toBe("idle");
    voice.talk();
    const fresh = fakeStream();
    asks[1]?.resolve(fresh.stream);
    await flush();
    expect(voice.snapshot.phase).toBe("live");
    release("session.end");
    await ending;
    await flush();
    expect(voice.snapshot.phase).toBe("live");
    expect(fresh.track.stopped).toBe(false);
    expect(legs[1]?.closed).toBe(false);
  });

  it("ends the session when the renewal's leg fails after the server made the call", async () => {
    const asks = pendingMicrophone();
    const { rpc, calls } = fakeRpc();
    const voice = new VoiceController();
    voice.attach(rpc);
    voice.talk();
    const { stream, track } = fakeStream();
    asks[0]?.resolve(stream);
    await flush();
    const failing = vi.spyOn(FakeLeg.prototype, "connected").mockRejectedValueOnce(new Error("ICE failed"));
    voice.onSignal({ sessionId: "vp_1", type: "renew" });
    await flush();
    failing.mockRestore();
    expect(calls.map((call) => call.method)).toEqual(["session.start", "session.renew", "session.end"]);
    expect(calls.at(-1)?.input).toEqual({ sessionId: "vp_1", reason: "the renewal could not connect" });
    expect(voice.snapshot.phase).toBe("idle");
    expect(track.stopped).toBe(true);
    expect(legs.every((leg) => leg.closed)).toBe(true);
  });
});

describe("the window's screen", () => {
  // Review pass 3: End waited for bb's answer before letting the microphone go, so a stalled answer kept
  // audio flowing to OpenAI; and a stream still waiting on the start was the attempt's alone.
  it("stops the microphone and closes the leg at End, before bb answers, and while the start is on its way", async () => {
    for (const stall of ["session.end", "session.start"]) {
      legs.length = 0;
      const asks = pendingMicrophone();
      const { rpc: base } = fakeRpc();
      const rpc = {
        call: (method: string, input: Record<string, unknown>) =>
          method === stall ? new Promise(() => undefined) : (base as { call(method: string, input: Record<string, unknown>): Promise<unknown> }).call(method, input),
      };
      const voice = new VoiceController();
      voice.attach(rpc as never);
      voice.talk();
      const { stream, track } = fakeStream();
      asks[0]?.resolve(stream);
      await flush();
      expect(voice.snapshot.phase).toBe(stall === "session.end" ? "live" : "connecting");
      void voice.end("ended by you");
      expect(track.stopped).toBe(true);
      expect(legs[0]?.closed).toBe(true);
    }
  });

  it("names the thread on screen at Talk, tells the live session when it changes, and shows a thread the voice asks for", async () => {
    const asks = pendingMicrophone();
    const { rpc, calls } = fakeRpc();
    const shown: string[] = [];
    const voice = new VoiceController();
    voice.attach(rpc, undefined, (id) => shown.push(id));
    voice.focus("thr_a");
    voice.talk();
    asks[0]?.resolve(fakeStream().stream);
    await flush();
    expect(calls.find((call) => call.method === "session.start")?.input).toMatchObject({ threadId: "thr_a" });
    voice.focus("thr_b");
    voice.focus("thr_b");
    expect(calls.filter((call) => call.method === "session.focus").map((call) => call.input)).toEqual([{ sessionId: "vp_1", threadId: "thr_b" }]);
    voice.onSignal({ sessionId: "vp_1", type: "open", threadId: "thr_c" });
    voice.onSignal({ sessionId: "vp_other", type: "open", threadId: "thr_d" });
    expect(shown).toEqual(["thr_c"]);
    await voice.end("ended by you");
  });

  it("says nothing of the screen while no session is live", () => {
    const { rpc, calls } = fakeRpc();
    const voice = new VoiceController();
    voice.attach(rpc);
    voice.focus("thr_a");
    expect(calls).toEqual([]);
  });
});

describe("bb's mobile app leaving the screen", () => {
  /** A live session in the given client, with every microphone prompt answered at once. */
  async function live(client: "mobile" | "desktop") {
    platform.value = client;
    const tracks: FakeTrack[] = [];
    vi.stubGlobal("navigator", {
      mediaDevices: {
        getUserMedia: async () => {
          const { track, stream } = fakeStream();
          tracks.push(track);
          return stream;
        },
      },
    });
    const harness = fakeRpc();
    const voice = new VoiceController();
    voice.attach(harness.rpc);
    voice.talk();
    await flush();
    expect(voice.snapshot.phase).toBe("live");
    return { ...harness, voice, tracks };
  }

  // Astra review pass 2, finding 19: the listener was added only once live, so leaving the screen while connecting
  // was missed and the session ran on until its heartbeat ran out.
  it("ends an attempt that is still connecting when bb leaves the screen", async () => {
    platform.value = "mobile";
    const asks = pendingMicrophone();
    const { rpc, calls } = fakeRpc();
    const voice = new VoiceController();
    voice.attach(rpc);
    voice.talk();
    page.show("hidden");
    await flush();
    expect(voice.snapshot.phase).toBe("idle");
    const { stream, track } = fakeStream();
    asks[0]?.resolve(stream);
    await flush();
    expect(track.stopped).toBe(true);
    expect(calls.filter((call) => call.method === "session.start")).toEqual([]);
  });

  it("pauses a session that connects while bb is already off the screen", async () => {
    platform.value = "mobile";
    const asks = pendingMicrophone();
    const { rpc, calls } = fakeRpc();
    const voice = new VoiceController();
    voice.attach(rpc);
    voice.talk();
    // Hidden with no event this window heard (the web view was suspended as it left).
    page.visibilityState = "hidden";
    asks[0]?.resolve(fakeStream().stream);
    await flush();
    expect(voice.snapshot.phase).toBe("paused");
    expect(calls.filter((call) => call.method === "session.pause")).toEqual([{ method: "session.pause", input: { sessionId: "vp_1", reason: "bb left the screen", pauseId: "pause_1", kind: "away" } }]);
  });

  // Astra review pass 3, finding 22: the server's answer to the app's own pause came after bb was back, and
  // paused the resume under way.
  it("lets the late answer to its own pause leave a resume alone, and still pauses for the server's own", async () => {
    const { voice, calls } = await live("mobile");
    page.show("hidden");
    await flush();
    const pauseId = calls.find((call) => call.method === "session.pause")?.input.pauseId as string;
    page.show("visible");
    expect(voice.snapshot.phase).toBe("resuming");
    voice.onSignal({ sessionId: "vp_1", type: "state", state: "paused", reason: "bb left the screen", pauseId });
    await flush();
    expect(voice.snapshot.phase).toBe("live");
    // A pause the server made on its own still pauses.
    voice.onSignal({ sessionId: "vp_1", type: "state", state: "paused", reason: "the connection to OpenAI was lost" });
    expect(voice.snapshot.phase).toBe("paused");
  });

  it("pauses the session instead of ending it, and picks it up on a new leg when bb is back", async () => {
    const { voice, calls, tracks } = await live("mobile");
    voice.toggleMute();
    page.show("hidden");
    await flush();
    expect(voice.snapshot.phase).toBe("paused");
    expect(voice.active).toBe(true);
    expect(tracks[0]?.stopped).toBe(true);
    expect(legs[0]?.closed).toBe(true);
    expect(calls.find((call) => call.method === "session.pause")?.input).toEqual({ sessionId: "vp_1", reason: "bb left the screen", pauseId: "pause_1", kind: "away" });
    expect(calls.some((call) => call.method === "session.end")).toBe(false);

    page.show("visible");
    await flush();
    expect(voice.snapshot.phase).toBe("live");
    expect(calls.find((call) => call.method === "session.resume")?.input).toEqual({ sessionId: "vp_1", sdp: "v=0 offer 2" });
    // A new microphone stream, muted as it was.
    expect(tracks).toHaveLength(2);
    expect(tracks[1]?.enabled).toBe(false);
    expect(voice.snapshot.muted).toBe(true);
    await voice.end("ended by you");
    expect(tracks[1]?.stopped).toBe(true);
    expect(legs[1]?.closed).toBe(true);
  });

  it("stays paused, with Resume, when the session cannot be picked up; ends here when the server ended it", async () => {
    const first = await live("mobile");
    first.resume.fail = new Error("The audio connection to OpenAI failed.");
    page.show("hidden");
    page.show("visible");
    await flush();
    expect(first.voice.snapshot.phase).toBe("paused");
    expect(first.voice.snapshot.note).toContain("Tap Resume to try again");
    expect(legs.at(-1)?.closed).toBe(true);
    first.resume.fail = null;
    await first.voice.resume();
    expect(first.voice.snapshot.phase).toBe("live");
    await first.voice.end("ended by you");

    const second = await live("mobile");
    second.resume.fail = new Error("That voice session is no longer live.");
    second.resume.live = false;
    page.show("hidden");
    page.show("visible");
    await flush();
    expect(second.voice.snapshot.phase).toBe("idle");
    expect(second.voice.snapshot.note).toBe("Voice ended while bb was away.");
  });

  it("follows the server when it paused the session, and ends a paused one on End", async () => {
    const { voice, calls } = await live("mobile");
    voice.onSignal({ sessionId: "vp_1", type: "state", state: "paused", reason: "the app stopped answering" });
    expect(voice.snapshot.phase).toBe("paused");
    expect(calls.some((call) => call.method === "session.pause")).toBe(false);
    voice.toggle();
    await flush();
    expect(calls.find((call) => call.method === "session.end")?.input).toEqual({ sessionId: "vp_1", reason: "ended by you" });
    expect(voice.snapshot.phase).toBe("idle");
  });

  it("mutes when the voice is asked to, as Mute does, says so to the server, and never unmutes", async () => {
    const { voice, tracks, calls } = await live("desktop");
    voice.onSignal({ sessionId: "vp_1", type: "mute" });
    expect(voice.snapshot.muted).toBe(true);
    expect(tracks[0]?.enabled).toBe(false);
    // The server waits for this before the voice says the user is muted (review pass 3).
    expect(calls.filter((call) => call.method === "session.muted").map((call) => call.input)).toEqual([{ sessionId: "vp_1", muted: true }]);
    voice.onSignal({ sessionId: "vp_1", type: "mute" });
    expect(voice.snapshot.muted).toBe(true);
    voice.onSignal({ sessionId: "vp_other", type: "mute" });
    voice.toggleMute();
    expect(tracks[0]?.enabled).toBe(true);
    await voice.end("ended by you");
  });

  it("keeps a desktop session running when its window is hidden", async () => {
    const { voice, calls } = await live("desktop");
    page.show("hidden");
    await flush();
    expect(voice.snapshot.phase).toBe("live");
    expect(calls.some((call) => call.method === "session.pause" || call.method === "session.end")).toBe(false);
    await voice.end("ended by you");
  });
});

/** A page window: bb shell's globals when given, and its `bbshell:audio-interruption` event. */
function fakeWindow(globals: Record<string, unknown> = {}) {
  const listeners = new Map<string, Set<(event: Event) => void>>();
  const target = {
    ...globals,
    addEventListener(type: string, listener: (event: Event) => void) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)?.add(listener);
    },
    removeEventListener(type: string, listener: (event: Event) => void) {
      listeners.get(type)?.delete(listener);
    },
    interruption(ended: boolean) {
      for (const listener of listeners.get("bbshell:audio-interruption") ?? []) listener({ detail: { ended } } as unknown as Event);
    },
    listening: (type: string) => listeners.get(type)?.size ?? 0,
  };
  vi.stubGlobal("window", target);
  return target;
}

/** bb shell with its background audio on, and what it was told. */
function bbShell() {
  const told: Record<string, unknown>[] = [];
  const window = fakeWindow({
    bbShell: { backgroundAudio: { available: true } },
    webkit: { messageHandlers: { bbShellBackgroundAudio: { postMessage: (message: Record<string, unknown>) => told.push(message) } } },
  });
  return { window, told };
}

/** A Media Session, as Safari and Chrome have; `knows` is the actions it takes (WebKit's adds `togglemicrophone`). */
function fakeMediaSession(knows: string[] = ["play", "pause", "hangup"]) {
  const session = {
    metadata: null as { title?: string; artist?: string } | null,
    playbackState: "none",
    handlers: new Map<string, ((details?: unknown) => void) | null>(),
    setActionHandler(action: string, handler: ((details?: unknown) => void) | null) {
      if (!knows.includes(action)) throw new TypeError(`Unknown action ${action}`);
      session.handlers.set(action, handler);
    },
  };
  vi.stubGlobal(
    "MediaMetadata",
    class {
      constructor(init: { title?: string; artist?: string }) {
        Object.assign(this, init);
      }
    },
  );
  return session;
}

/** A live session with every microphone prompt answered at once, and a Media Session when given. */
async function liveIn(client: "mobile" | "desktop" | "browser", media?: ReturnType<typeof fakeMediaSession>) {
  platform.value = client;
  const tracks: FakeTrack[] = [];
  vi.stubGlobal("navigator", {
    mediaDevices: {
      getUserMedia: async () => {
        const { track, stream } = fakeStream();
        tracks.push(track);
        return stream;
      },
    },
    ...(media === undefined ? {} : { mediaSession: media }),
  });
  const harness = fakeRpc();
  const voice = new VoiceController();
  voice.attach(harness.rpc);
  voice.talk();
  await flush();
  expect(voice.snapshot.phase).toBe("live");
  return { ...harness, voice, tracks };
}

describe("an interruption taking the microphone", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  // The device probe: a phone call muted the microphone track, suspended the app and failed the call; the session
  // stayed live and deaf.
  it.each(["mobile", "desktop", "browser"] as const)("pauses a %s session whose microphone stays muted, and picks it up on return", async (client) => {
    const { voice, calls, tracks } = await liveIn(client);
    tracks[0]?.fire("mute");
    vi.advanceTimersByTime(MIC_MUTED_PAUSE_MS - 1);
    expect(voice.snapshot.phase).toBe("live");
    vi.advanceTimersByTime(1);
    expect(voice.snapshot.phase).toBe("paused");
    expect(tracks[0]?.stopped).toBe(true);
    expect(tracks[0]?.watched).toBe(0);
    expect(calls.find((call) => call.method === "session.pause")?.input).toEqual({
      sessionId: "vp_1",
      reason: "a call or another app took the microphone",
      pauseId: "pause_1",
      kind: "interruption",
    });
    page.show("visible");
    await flush();
    expect(voice.snapshot.phase).toBe("live");
    expect(calls.find((call) => call.method === "session.resume")?.input).toEqual({ sessionId: "vp_1", sdp: "v=0 offer 2" });
    // The new microphone is watched in turn.
    expect(tracks[1]?.watched).toBe(3);
    await voice.end("ended by you");
  });

  it("lets a short mute pass, and the Mute button is no interruption", async () => {
    const { voice, calls, tracks } = await liveIn("mobile");
    tracks[0]?.fire("mute");
    vi.advanceTimersByTime(MIC_MUTED_PAUSE_MS - 500);
    tracks[0]?.fire("unmute");
    voice.toggleMute();
    vi.advanceTimersByTime(10 * MIC_MUTED_PAUSE_MS);
    expect(voice.snapshot.phase).toBe("live");
    expect(calls.some((call) => call.method === "session.pause")).toBe(false);
    await voice.end("ended by you");
  });

  it("pauses at once when the microphone ends, and not for a track it already let go", async () => {
    const { voice, calls, tracks } = await liveIn("desktop");
    tracks[0]?.fire("ended");
    expect(voice.snapshot.phase).toBe("paused");
    expect(calls.find((call) => call.method === "session.pause")?.input).toMatchObject({ reason: "the microphone stopped", kind: "interruption" });
    page.show("visible");
    await flush();
    expect(voice.snapshot.phase).toBe("live");
    // The old track's events reach nothing any more.
    tracks[0]?.fire("ended");
    tracks[0]?.fire("mute");
    vi.advanceTimersByTime(10 * MIC_MUTED_PAUSE_MS);
    expect(voice.snapshot.phase).toBe("live");
    await voice.end("ended by you");
  });
});

describe("in bb shell, which keeps audio going off the screen", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps talking when bb leaves the screen, and tells the shell each change of state, mute and title", async () => {
    const { told } = bbShell();
    const { voice, calls } = await liveIn("mobile");
    page.show("hidden");
    await flush();
    expect(voice.snapshot.phase).toBe("live");
    expect(calls.some((call) => call.method === "session.pause")).toBe(false);
    voice.toggleMute();
    voice.focus("thr_a");
    voice.titled("thr_a", "Fix the login test");
    voice.titled("thr_b", "Not on screen");
    await voice.end("ended by you");
    expect(told).toEqual([
      { id: "voice-pilot", state: "live", muted: false, title: "Voice Pilot" },
      { id: "voice-pilot", state: "live", muted: true, title: "Voice Pilot" },
      { id: "voice-pilot", state: "live", muted: true, title: "Fix the login test" },
      { id: "voice-pilot", state: "ended", muted: true, title: "Fix the login test" },
    ]);
  });

  it("picks an interrupted session up when the shell says the interruption ended, still away", async () => {
    const { window, told } = bbShell();
    const { voice, calls, tracks } = await liveIn("mobile");
    page.show("hidden");
    tracks[0]?.fire("mute");
    vi.advanceTimersByTime(MIC_MUTED_PAUSE_MS);
    expect(voice.snapshot.phase).toBe("paused");
    expect(told.at(-1)).toMatchObject({ state: "paused" });
    window.interruption(false);
    await flush();
    expect(voice.snapshot.phase).toBe("paused");
    window.interruption(true);
    await flush();
    expect(voice.snapshot.phase).toBe("live");
    expect(calls.filter((call) => call.method === "session.resume")).toHaveLength(1);
    expect(told.at(-1)).toMatchObject({ state: "live" });
    await voice.end("ended by you");
    expect(window.listening("bbshell:audio-interruption")).toBe(0);
  });

  it("stays paused when picking up after the interruption fails, until bb is back on the screen", async () => {
    const { window } = bbShell();
    const { voice, resume, tracks } = await liveIn("mobile");
    page.show("hidden");
    tracks[0]?.fire("ended");
    resume.fail = new Error("The audio connection to OpenAI failed.");
    window.interruption(true);
    await flush();
    expect(voice.snapshot.phase).toBe("paused");
    expect(voice.snapshot.note).toContain("Tap Resume to try again");
    resume.fail = null;
    page.show("visible");
    await flush();
    expect(voice.snapshot.phase).toBe("live");
    await voice.end("ended by you");
  });
});

describe("without bb shell: bb's own iOS app and browsers", () => {
  it("pauses on leaving the screen as before, tells no shell and never throws, in a WKWebView with other handlers", async () => {
    const postMessage = vi.fn();
    // bb's own iOS app is a WKWebView too: its handlers are not the shell's.
    const window = fakeWindow({ webkit: { messageHandlers: { bbNative: { postMessage } } }, bb: { native: {} } });
    const { voice, calls } = await liveIn("mobile");
    page.show("hidden");
    await flush();
    expect(voice.snapshot.phase).toBe("paused");
    expect(calls.find((call) => call.method === "session.pause")?.input).toEqual({ sessionId: "vp_1", reason: "bb left the screen", pauseId: "pause_1", kind: "away" });
    // An interruption's end picks up only a pause for an interruption.
    window.interruption(true);
    await flush();
    expect(voice.snapshot.phase).toBe("paused");
    page.show("visible");
    await flush();
    expect(voice.snapshot.phase).toBe("live");
    await voice.end("ended by you");
    expect(postMessage).not.toHaveBeenCalled();
  });

  it("pauses as before when the shell's flag is there but off, and shrugs off a shell handler that throws", async () => {
    fakeWindow({
      bbShell: { backgroundAudio: { available: false } },
      webkit: {
        messageHandlers: {
          bbShellBackgroundAudio: {
            postMessage: () => {
              throw new Error("gone");
            },
          },
        },
      },
    });
    const { voice } = await liveIn("mobile");
    page.show("hidden");
    await flush();
    expect(voice.snapshot.phase).toBe("paused");
    page.show("visible");
    await flush();
    expect(voice.snapshot.phase).toBe("live");
    await voice.end("ended by you");
  });

  it("works with no Media Session, and with one that does not know hang up", async () => {
    const { voice } = await liveIn("browser");
    voice.toggleMute();
    await voice.end("ended by you");
    const media = fakeMediaSession(["play", "pause"]);
    const second = await liveIn("browser", media);
    expect(media.handlers.has("hangup")).toBe(false);
    expect(media.handlers.has("togglemicrophone")).toBe(false);
    expect(media.playbackState).toBe("playing");
    await second.voice.end("ended by you");
    expect(media.playbackState).toBe("none");
  });
});

describe("the Pause button", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each(["mobile", "desktop", "browser"] as const)("pauses a %s session, lets the microphone go, and only Resume picks it up", async (client) => {
    const { voice, calls, tracks } = await liveIn(client);
    voice.pauseByUser();
    expect(voice.snapshot).toMatchObject({ phase: "paused", pausedBy: "user" });
    expect(tracks[0]?.stopped).toBe(true);
    expect(calls.find((call) => call.method === "session.pause")?.input).toEqual({ sessionId: "vp_1", reason: "paused by you", pauseId: "pause_1", kind: "user" });
    // Leaving the screen and coming back does not undo the user's own pause.
    page.show("hidden");
    page.show("visible");
    await flush();
    expect(voice.snapshot.phase).toBe("paused");
    expect(calls.some((call) => call.method === "session.resume")).toBe(false);

    await voice.resume();
    await flush();
    expect(voice.snapshot).toMatchObject({ phase: "live", pausedBy: null });
    expect(calls.filter((call) => call.method === "session.resume")).toHaveLength(1);
    await voice.end("ended by you");
  });

  it("does nothing unless the session is live", async () => {
    const { voice, calls } = await liveIn("desktop");
    voice.pauseByUser();
    voice.pauseByUser();
    expect(calls.filter((call) => call.method === "session.pause")).toHaveLength(1);
    await voice.end("ended by you");
    voice.pauseByUser();
    expect(voice.snapshot.phase).toBe("idle");
  });

  it("in bb shell, tells the shell it is paused, and the end of an interruption does not pick it up", async () => {
    const { window, told } = bbShell();
    const { voice, calls } = await liveIn("mobile");
    voice.pauseByUser();
    expect(told.at(-1)).toMatchObject({ state: "paused" });
    window.interruption(true);
    await flush();
    expect(voice.snapshot.phase).toBe("paused");
    expect(calls.some((call) => call.method === "session.resume")).toBe(false);
    await voice.end("ended by you");
  });
});

describe("the microphone mute from headphones (togglemicrophone)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const WEBKIT = ["play", "pause", "hangup", "togglemicrophone"];
  const press = (media: ReturnType<typeof fakeMediaSession>, isActivating: unknown) => media.handlers.get("togglemicrophone")?.({ action: "togglemicrophone", isActivating });

  // The owner's phone test: an AirPods stem press in bb shell did not mute. The shell now holds the press as the
  // capture's mute, and WebKit tells the page with togglemicrophone while it mutes the track.
  it("in bb shell, a press mutes as the Mute button does and never pauses; the next unmutes", async () => {
    const { told } = bbShell();
    const media = fakeMediaSession(WEBKIT);
    const { voice, calls, tracks } = await liveIn("mobile", media);
    press(media, false);
    tracks[0]?.fire("mute");
    expect(voice.snapshot.muted).toBe(true);
    expect(tracks[0]?.enabled).toBe(false);
    expect(told.at(-1)).toMatchObject({ state: "live", muted: true });
    vi.advanceTimersByTime(10 * MIC_MUTED_PAUSE_MS);
    expect(voice.snapshot.phase).toBe("live");
    expect(calls.some((call) => call.method === "session.pause")).toBe(false);

    // A change WebKit reports again (the session already muted) changes nothing.
    press(media, false);
    expect(voice.snapshot.muted).toBe(true);
    tracks[0]?.fire("unmute");
    press(media, true);
    expect(voice.snapshot.muted).toBe(false);
    expect(tracks[0]?.enabled).toBe(true);
    expect(told.at(-1)).toMatchObject({ state: "live", muted: false });
    press(media, true);
    expect(voice.snapshot.muted).toBe(false);
    await voice.end("ended by you");
  });

  it("does not pause when the track's mute comes before the press", async () => {
    bbShell();
    const media = fakeMediaSession(WEBKIT);
    const { voice, calls, tracks } = await liveIn("mobile", media);
    tracks[0]?.fire("mute");
    vi.advanceTimersByTime(MIC_MUTED_PAUSE_MS - 100);
    press(media, false);
    vi.advanceTimersByTime(10 * MIC_MUTED_PAUSE_MS);
    expect(voice.snapshot).toMatchObject({ phase: "live", muted: true });
    expect(calls.some((call) => call.method === "session.pause")).toBe(false);
    await voice.end("ended by you");
  });

  it("does not pause for the Mute button's mute the shell holds, and one press unmutes it", async () => {
    bbShell();
    const media = fakeMediaSession(WEBKIT);
    const { voice, calls, tracks } = await liveIn("mobile", media);
    voice.toggleMute();
    tracks[0]?.fire("mute");
    vi.advanceTimersByTime(10 * MIC_MUTED_PAUSE_MS);
    expect(voice.snapshot).toMatchObject({ phase: "live", muted: true });
    expect(calls.some((call) => call.method === "session.pause")).toBe(false);
    press(media, true);
    expect(voice.snapshot.muted).toBe(false);
    await voice.end("ended by you");
  });

  it("still pauses a muted session for a call, when bb shell says one began", async () => {
    const { window } = bbShell();
    const { voice, calls } = await liveIn("mobile", fakeMediaSession(WEBKIT));
    voice.toggleMute();
    window.interruption(false);
    expect(voice.snapshot).toMatchObject({ phase: "paused", pausedBy: "interruption" });
    expect(calls.find((call) => call.method === "session.pause")?.input).toMatchObject({ kind: "interruption" });
    window.interruption(true);
    await flush();
    expect(voice.snapshot.phase).toBe("live");
    await voice.end("ended by you");
  });

  it("toggles for a press with no state, ignores one while paused, and is cleared at End", async () => {
    const media = fakeMediaSession(WEBKIT);
    const { voice, tracks } = await liveIn("browser", media);
    expect(typeof media.handlers.get("togglemicrophone")).toBe("function");
    press(media, undefined);
    expect(voice.snapshot.muted).toBe(true);
    expect(tracks[0]?.enabled).toBe(false);
    press(media, undefined);
    expect(voice.snapshot.muted).toBe(false);
    tracks[0]?.fire("ended");
    expect(voice.snapshot.phase).toBe("paused");
    press(media, false);
    expect(voice.snapshot.muted).toBe(false);
    await voice.end("ended by you");
    expect(media.handlers.get("togglemicrophone")).toBeNull();
  });

  // A call while the user had muted: the track stays muted after they unmute, and that is not their mute.
  it("pauses three seconds after an unmute that leaves the track muted, and not when its own unmute comes first", async () => {
    bbShell();
    const media = fakeMediaSession(WEBKIT);
    const { voice, calls, tracks } = await liveIn("mobile", media);
    press(media, false);
    tracks[0]?.fire("mute");
    press(media, true);
    tracks[0]?.fire("unmute");
    vi.advanceTimersByTime(10 * MIC_MUTED_PAUSE_MS);
    expect(voice.snapshot).toMatchObject({ phase: "live", muted: false });

    voice.toggleMute();
    tracks[0]?.fire("mute");
    // The Mute button again, then a call takes the microphone: the track stays muted when they unmute.
    voice.toggleMute();
    vi.advanceTimersByTime(MIC_MUTED_PAUSE_MS - 1);
    expect(voice.snapshot.phase).toBe("live");
    vi.advanceTimersByTime(1);
    expect(voice.snapshot).toMatchObject({ phase: "paused", pausedBy: "interruption" });
    expect(calls.find((call) => call.method === "session.pause")?.input).toMatchObject({ kind: "interruption" });
    await voice.end("ended by you");
  });

  it("lets a press for the state the session is in leave a running wait alone", async () => {
    const media = fakeMediaSession(WEBKIT);
    const { voice, tracks } = await liveIn("mobile", media);
    tracks[0]?.fire("mute");
    vi.advanceTimersByTime(MIC_MUTED_PAUSE_MS - 1_000);
    press(media, true);
    vi.advanceTimersByTime(1_000);
    expect(voice.snapshot).toMatchObject({ phase: "paused", pausedBy: "interruption" });
    await voice.end("ended by you");
  });

  it("does not pause when the user mutes while a mute's wait runs, nor when the track unmuted meanwhile", async () => {
    const { voice, tracks } = await liveIn("desktop", fakeMediaSession(WEBKIT));
    tracks[0]?.fire("mute");
    voice.toggleMute();
    vi.advanceTimersByTime(10 * MIC_MUTED_PAUSE_MS);
    expect(voice.snapshot).toMatchObject({ phase: "live", muted: true });
    voice.toggleMute();
    // The unmute found the track still muted and waits; the track's mute goes without its event.
    if (tracks[0] !== undefined) tracks[0].muted = false;
    vi.advanceTimersByTime(MIC_MUTED_PAUSE_MS);
    expect(voice.snapshot).toMatchObject({ phase: "live", muted: false });
    await voice.end("ended by you");
  });
});

describe("the setting: a headphone mute press pauses the session", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const WEBKIT = ["play", "pause", "hangup", "togglemicrophone"];
  const press = (media: ReturnType<typeof fakeMediaSession>, isActivating: unknown) => media.handlers.get("togglemicrophone")?.({ action: "togglemicrophone", isActivating });
  const asks = (calls: { method: string }[], method: string) => calls.filter((call) => call.method === method).length;

  it("off (the default), a press only mutes, and the next unmutes", async () => {
    bbShell();
    const media = fakeMediaSession(WEBKIT);
    const { voice, calls } = await liveIn("mobile", media);
    voice.setPressPauses(true);
    voice.setPressPauses(false);
    press(media, false);
    expect(voice.snapshot).toMatchObject({ phase: "live", muted: true });
    expect(asks(calls, "session.pause")).toBe(0);
    press(media, true);
    expect(voice.snapshot).toMatchObject({ phase: "live", muted: false });
    await voice.end("ended by you");
  });

  // WebKit calls togglemicrophone only while the page captures: the pause keeps the microphone, switched off, so the
  // next press still reaches the page and picks the session up.
  it("on, a press pauses as the Pause button does, holding the microphone switched off, and the next press resumes", async () => {
    const { told } = bbShell();
    const media = fakeMediaSession(WEBKIT);
    const { voice, calls, tracks } = await liveIn("mobile", media);
    voice.setPressPauses(true);
    press(media, false);
    tracks[0]?.fire("mute");
    expect(voice.snapshot).toMatchObject({ phase: "paused", pausedBy: "user", muted: false });
    expect(calls.find((call) => call.method === "session.pause")?.input).toEqual({ sessionId: "vp_1", reason: "paused from your headphones", pauseId: "pause_1", kind: "user" });
    expect(legs[0]?.closed).toBe(true);
    expect(tracks[0]).toMatchObject({ stopped: false, enabled: false });
    // The shell keeps the capture's mute, so the next press is an unmute.
    expect(told.at(-1)).toMatchObject({ state: "paused", muted: true });
    // The held track's mute is no interruption, and bb coming back does not pick a pause of the user's up.
    vi.advanceTimersByTime(10 * MIC_MUTED_PAUSE_MS);
    page.show("hidden");
    page.show("visible");
    await flush();
    expect(voice.snapshot.phase).toBe("paused");
    expect(asks(calls, "session.pause")).toBe(1);
    expect(asks(calls, "session.resume")).toBe(0);
    // A repeated mute report changes nothing.
    press(media, false);
    expect(voice.snapshot.phase).toBe("paused");

    press(media, true);
    tracks[0]?.fire("unmute");
    await flush();
    expect(voice.snapshot).toMatchObject({ phase: "live", pausedBy: null, muted: false });
    expect(asks(calls, "session.resume")).toBe(1);
    // The same microphone, on again, on a new leg: no second ask.
    expect(tracks).toHaveLength(1);
    expect(tracks[0]).toMatchObject({ stopped: false, enabled: true });
    expect(legs).toHaveLength(2);
    expect(told.at(-1)).toMatchObject({ state: "live", muted: false });
    vi.advanceTimersByTime(10 * MIC_MUTED_PAUSE_MS);
    expect(voice.snapshot.phase).toBe("live");

    // The held microphone is watched again once live: a call that takes it still pauses.
    tracks[0]?.fire("mute");
    vi.advanceTimersByTime(MIC_MUTED_PAUSE_MS);
    expect(voice.snapshot).toMatchObject({ phase: "paused", pausedBy: "interruption" });
    await voice.end("ended by you");
  });

  it("on, a press with no state toggles: it pauses, and the next resumes", async () => {
    const media = fakeMediaSession(WEBKIT);
    const { voice, calls } = await liveIn("browser", media);
    voice.setPressPauses(true);
    press(media, undefined);
    expect(voice.snapshot.phase).toBe("paused");
    press(media, undefined);
    await flush();
    expect(voice.snapshot.phase).toBe("live");
    expect(asks(calls, "session.resume")).toBe(1);
    await voice.end("ended by you");
  });

  it("on, the Mute button's mute, which the shell echoes as a press, stays a mute, and a press unmutes it", async () => {
    const { told } = bbShell();
    const media = fakeMediaSession(WEBKIT);
    const { voice, calls } = await liveIn("mobile", media);
    voice.setPressPauses(true);
    voice.toggleMute();
    press(media, false);
    expect(voice.snapshot).toMatchObject({ phase: "live", muted: true });
    expect(asks(calls, "session.pause")).toBe(0);
    expect(told.at(-1)).toMatchObject({ state: "live", muted: true });
    press(media, true);
    expect(voice.snapshot).toMatchObject({ phase: "live", muted: false });
    await voice.end("ended by you");
  });

  it("on, Resume on the card picks a press pause up on the held microphone, and the shell's unmute echo changes nothing", async () => {
    const { told } = bbShell();
    const media = fakeMediaSession(WEBKIT);
    const { voice, calls, tracks } = await liveIn("mobile", media);
    voice.setPressPauses(true);
    press(media, false);
    const resuming = voice.resume();
    expect(told.at(-1)).toMatchObject({ state: "paused", muted: false });
    press(media, true);
    await resuming;
    await flush();
    expect(voice.snapshot).toMatchObject({ phase: "live", muted: false });
    expect(asks(calls, "session.resume")).toBe(1);
    expect(tracks).toHaveLength(1);
    expect(tracks[0]?.enabled).toBe(true);
    await voice.end("ended by you");
    expect(tracks[0]?.stopped).toBe(true);
  });

  it("on, the card's Pause still lets the microphone go, and a press does not pick it up", async () => {
    const { told } = bbShell();
    const media = fakeMediaSession(WEBKIT);
    const { voice, calls, tracks } = await liveIn("mobile", media);
    voice.setPressPauses(true);
    voice.pauseByUser();
    expect(tracks[0]?.stopped).toBe(true);
    expect(told.at(-1)).toMatchObject({ state: "paused", muted: false });
    press(media, true);
    await flush();
    expect(voice.snapshot.phase).toBe("paused");
    expect(asks(calls, "session.resume")).toBe(0);
    await voice.end("ended by you");
  });

  it("lets the held microphone go when its track ends, and stays paused for Resume, which asks for a new one", async () => {
    const { told } = bbShell();
    const media = fakeMediaSession(WEBKIT);
    const { voice, calls, tracks } = await liveIn("mobile", media);
    voice.setPressPauses(true);
    press(media, false);
    tracks[0]?.fire("ended");
    expect(tracks[0]?.stopped).toBe(true);
    expect(voice.snapshot).toMatchObject({ phase: "paused", pausedBy: "user" });
    expect(told.at(-1)).toMatchObject({ state: "paused", muted: false });
    press(media, true);
    await flush();
    expect(asks(calls, "session.resume")).toBe(0);
    await voice.resume();
    await flush();
    expect(voice.snapshot.phase).toBe("live");
    expect(tracks).toHaveLength(2);
    await voice.end("ended by you");
  });

  it("stops the held microphone at End, and when the server ends the session", async () => {
    const media = fakeMediaSession(WEBKIT);
    const first = await liveIn("mobile", media);
    first.voice.setPressPauses(true);
    press(media, false);
    await first.voice.end("ended by you");
    expect(first.tracks[0]?.stopped).toBe(true);
    expect(first.voice.snapshot.phase).toBe("idle");

    const second = await liveIn("mobile", fakeMediaSession(WEBKIT));
    second.voice.setPressPauses(true);
    const media2 = (globalThis.navigator as unknown as { mediaSession: ReturnType<typeof fakeMediaSession> }).mediaSession;
    press(media2, false);
    second.voice.onSignal({ type: "state", sessionId: "vp_1", state: "ended", reason: "paused too long" });
    expect(second.tracks[0]?.stopped).toBe(true);
    expect(second.voice.snapshot.phase).toBe("idle");
  });
});

describe("the Media Session", () => {
  it("shows the session on the lock screen, and play, pause and hang up control it", async () => {
    const media = fakeMediaSession();
    const { voice, calls, tracks } = await liveIn("mobile", media);
    expect(media.metadata).toEqual({ title: "Voice Pilot" });
    expect(media.playbackState).toBe("playing");
    voice.focus("thr_a");
    voice.titled("thr_a", "Fix the login test");
    expect(media.metadata).toEqual({ title: "Voice Pilot", artist: "Fix the login test" });

    media.handlers.get("pause")?.();
    expect(voice.snapshot.muted).toBe(true);
    expect(tracks[0]?.enabled).toBe(false);
    expect(media.playbackState).toBe("paused");
    media.handlers.get("play")?.();
    expect(voice.snapshot.muted).toBe(false);
    expect(media.playbackState).toBe("playing");

    // Play picks a paused session up.
    tracks[0]?.fire("ended");
    expect(voice.snapshot.phase).toBe("paused");
    expect(media.playbackState).toBe("paused");
    media.handlers.get("play")?.();
    await flush();
    expect(voice.snapshot.phase).toBe("live");

    media.handlers.get("hangup")?.();
    await flush();
    expect(voice.snapshot.phase).toBe("idle");
    expect(calls.find((call) => call.method === "session.end")?.input).toEqual({ sessionId: "vp_1", reason: "ended by you" });
    expect(media.metadata).toBeNull();
    expect(media.playbackState).toBe("none");
    expect([...media.handlers.values()].every((handler) => handler === null)).toBe(true);
  });
});
