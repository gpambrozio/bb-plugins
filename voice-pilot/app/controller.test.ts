import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const legs: FakeLeg[] = [];
/** The next legs made fail to connect, when set: SDP or ICE failing after the server made the call. */
const nextLeg = { fail: null as Error | null, connecting: null as Promise<void> | null };
const platform = { value: "desktop" };

class FakeLeg {
  offer = `v=0 offer ${legs.length + 1}`;
  closed = false;
  fail: Error | null = nextLeg.fail;
  /** Whether its data channel is open: closed unless a test opens it, so only the cue's tests see it used. */
  channelOpen = false;
  readonly sent: Record<string, unknown>[] = [];
  private readonly listeners = new Set<(event: { type: string; [key: string]: unknown }) => void>();
  statsReport: unknown = null;
  /** Whether the microphone's audio goes out on it. */
  microphone = true;
  async useMicrophone(on: boolean): Promise<void> {
    this.microphone = on;
  }
  /** How the leg's own play of its stream went. */
  playbackState: { played: boolean | null; refused: string | null } = { played: null, refused: null };
  playback() {
    return { ...this.playbackState };
  }
  send(event: Record<string, unknown>): boolean {
    if (!this.channelOpen || this.closed) return false;
    this.sent.push(event);
    return true;
  }
  watch(listener: (event: { type: string; [key: string]: unknown }) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  /** An event from OpenAI on the data channel. */
  emit(event: { type: string; [key: string]: unknown }): void {
    for (const listener of [...this.listeners]) listener(event);
  }
  get watchers(): number {
    return this.listeners.size;
  }
  async stats(): Promise<unknown> {
    return this.statsReport;
  }
  async accept(): Promise<void> {
    if (this.fail !== null) throw this.fail;
  }
  /** What `connected` waits for first, when a test holds it. */
  connecting: Promise<void> | null = nextLeg.connecting;
  async connected(): Promise<void> {
    await this.connecting;
    if (this.fail !== null) throw this.fail;
  }
  close(): void {
    this.closed = true;
  }
  /** The peer failed, as WebRTC reports it. */
  onFailed: () => void = () => undefined;
}

vi.mock("./webrtc", () => ({
  openLeg: async (options: { onFailed(): void; microphone?: boolean }) => {
    const leg = new FakeLeg();
    leg.onFailed = options.onFailed;
    leg.microphone = options.microphone !== false;
    legs.push(leg);
    return leg;
  },
}));
vi.mock("./platform", async (original) => ({ ...(await original<typeof import("./platform")>()), voicePlatform: () => platform.value }));

const { ALIVE_EVERY_MS } = await import("../shared/channel");
const { CALL_AUDIO_REPORT_MS, MIC_MUTED_PAUSE_MS, PAUSE_CUE_INSTRUCTIONS, PAUSE_CUE_MAX_MS, PAUSE_CUE_TAIL_MS, SHELL_TITLE_MAX, VoiceController, legAudioStats, shellTitle } = await import("./controller");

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
  const resume: { fail: Error | null; live: boolean; paused?: boolean; pausedFor?: "away" | "interruption" | "user" } = { fail: null, live: true };
  let resumes = 0;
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
        resumes += 1;
        return { answerSdp: "resume answer", callRef: `call_${resumes}` };
      }
      if (method === "session.alive") {
        return { live: resume.live, ...(resume.paused === undefined ? {} : { paused: resume.paused }), ...(resume.pausedFor === undefined ? {} : { pausedFor: resume.pausedFor }) };
      }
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
  nextLeg.fail = null;
  nextLeg.connecting = null;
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
    const { rpc, calls } = fakeRpc();
    const voice = new VoiceController();
    const threads: string[] = [];
    const urls: string[] = [];
    voice.attach(rpc, undefined, (id) => threads.push(id), (url) => (urls.push(url), !url.includes("blocked")));
    voice.talk();
    asks[0]?.resolve(fakeStream().stream);
    await flush();
    voice.onSignal({ sessionId: "vp_1", type: "open-link", url: "https://github.com/acme/web/pull/20", label: "github.com/acme/web/pull/20", openId: "open_1" });
    expect(urls).toEqual(["https://github.com/acme/web/pull/20"]);
    expect(voice.snapshot.opened).toEqual({ label: "github.com/acme/web/pull/20", ok: true });
    voice.onSignal({ sessionId: "vp_1", type: "open-link", url: "https://example.com/blocked", label: "example.com/blocked", openId: "open_2" });
    expect(voice.snapshot.opened).toEqual({ label: "example.com/blocked", ok: false });
    // The server hears how each went, and the voice says it opened only then (astra review 2, pass 2, finding 27).
    expect(calls.filter((call) => call.method === "session.opened").map((call) => call.input)).toEqual([
      { sessionId: "vp_1", openId: "open_1", ok: true },
      { sessionId: "vp_1", openId: "open_2", ok: false },
    ]);
    voice.onSignal({ sessionId: "vp_1", type: "open", threadId: "thr_a", label: "Fix the login test", openId: "open_9" });
    expect(threads).toEqual(["thr_a"]);
    expect(voice.snapshot.opened).toEqual({ label: "Fix the login test", ok: true });
    // A thread shown is answered too (astra review 2, pass 3, finding 27).
    expect(calls.filter((call) => call.method === "session.opened").at(-1)?.input).toEqual({ sessionId: "vp_1", openId: "open_9", ok: true });
    // Another session's signal opens nothing here.
    voice.onSignal({ sessionId: "vp_other", type: "open-link", url: "https://example.com/x", label: "example.com/x", openId: "open_3" });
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

  // Astra review 2, pass 5, finding 42: both legs sent the microphone until the switch, so one sentence reached both
  // calls and was answered twice. The new leg takes the microphone only at the switch.
  it("gives a renewal's new leg the microphone only at the switch", async () => {
    const { rpc: base } = fakeRpc();
    let release = () => undefined as void;
    const rpc = {
      call: async (method: string, input: Record<string, unknown>) => {
        if (method === "session.renewed") await new Promise<void>((resolve) => (release = resolve));
        return (base as { call(method: string, input: Record<string, unknown>): Promise<unknown> }).call(method, input);
      },
    };
    const asks = pendingMicrophone();
    const voice = new VoiceController();
    voice.attach(rpc as never);
    voice.talk();
    asks[0]?.resolve(fakeStream().stream);
    await flush();
    voice.onSignal({ sessionId: "vp_1", type: "renew" });
    await flush();
    expect(legs[1]?.microphone).toBe(false);
    expect(legs[0]?.closed).toBe(false);
    release();
    await flush();
    expect(legs[0]?.closed).toBe(true);
    expect(legs[1]?.microphone).toBe(true);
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
    expect(calls.filter((call) => call.method === "session.focus").map((call) => call.input)).toEqual([{ sessionId: "vp_1", threadId: "thr_b", focusSeq: 2 }]);
    voice.onSignal({ sessionId: "vp_1", type: "open", threadId: "thr_c", openId: "open_1" });
    voice.onSignal({ sessionId: "vp_other", type: "open", threadId: "thr_d", openId: "open_2" });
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
    expect(calls.filter((call) => call.method === "session.pause")).toEqual([{ method: "session.pause", input: { sessionId: "vp_1", reason: "bb left the screen", pauseId: "pause_1", kind: "away", intent: 1 } }]);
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
    voice.onSignal({ sessionId: "vp_1", type: "state", state: "paused", reason: "the user paused", kind: "user" });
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
    expect(calls.find((call) => call.method === "session.pause")?.input).toEqual({ sessionId: "vp_1", reason: "bb left the screen", pauseId: "pause_1", kind: "away", intent: 1 });
    expect(calls.some((call) => call.method === "session.end")).toBe(false);

    page.show("visible");
    await flush();
    expect(voice.snapshot.phase).toBe("live");
    expect(calls.find((call) => call.method === "session.resume")?.input).toEqual({ sessionId: "vp_1", sdp: "v=0 offer 2", threadId: null, intent: 2, focusSeq: 0 });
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
    voice.onSignal({ sessionId: "vp_1", type: "state", state: "paused", reason: "paused by you", kind: "user" });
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
    fire(type: string, event: Record<string, unknown>) {
      for (const listener of listeners.get(type) ?? []) listener(event as unknown as Event);
    },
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
      intent: 1,
    });
    page.show("visible");
    await flush();
    expect(voice.snapshot.phase).toBe("live");
    expect(calls.find((call) => call.method === "session.resume")?.input).toEqual({ sessionId: "vp_1", sdp: "v=0 offer 2", threadId: null, intent: 2, focusSeq: 0 });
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
    expect(calls.find((call) => call.method === "session.pause")?.input).toEqual({ sessionId: "vp_1", reason: "bb left the screen", pauseId: "pause_1", kind: "away", intent: 1 });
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
    expect(calls.find((call) => call.method === "session.pause")?.input).toEqual({ sessionId: "vp_1", reason: "paused by you", pauseId: "pause_1", kind: "user", intent: 1 });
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
    expect(calls.find((call) => call.method === "session.pause")?.input).toEqual({ sessionId: "vp_1", reason: "paused from your headphones", pauseId: "pause_1", kind: "user", intent: 1 });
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

  // Astra review 2, pass 2, finding 29: a press pause holds the microphone; the plugin turned off while the server's
  // End was missed left it held, with its heartbeat and handlers, until the page closed.
  it("lets a held microphone, the heartbeat and the headphone handlers go once the overlay is removed for good", async () => {
    bbShell();
    const media = fakeMediaSession(WEBKIT);
    const { voice, calls, tracks } = await liveIn("mobile", media);
    const unmount = voice.mounted();
    voice.setPressPauses(true);
    press(media, false);
    expect(tracks[0]).toMatchObject({ stopped: false, enabled: false });
    // Unmounted and mounted again at once, as React checks effects: nothing goes.
    unmount();
    const again = voice.mounted();
    vi.advanceTimersByTime(0);
    expect(tracks[0]?.stopped).toBe(false);
    expect(voice.snapshot.phase).toBe("paused");
    again();
    vi.advanceTimersByTime(0);
    await flush();
    expect(tracks[0]?.stopped).toBe(true);
    expect(voice.snapshot.phase).toBe("idle");
    expect(media.handlers.get("togglemicrophone") ?? null).toBeNull();
    expect(calls.filter((call) => call.method === "session.end").map((call) => call.input)).toEqual([{ sessionId: "vp_1", reason: "Voice Pilot stopped in the window holding the call" }]);
    const beats = asks(calls, "session.alive");
    vi.advanceTimersByTime(10 * 60_000);
    await flush();
    expect(asks(calls, "session.alive")).toBe(beats);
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

// The owner asked to hear "Pausing" when they pause, from the headphones or the card.
describe("the voice's \"Pausing\" as the user pauses", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const WEBKIT = ["play", "pause", "hangup", "togglemicrophone"];
  const press = (media: ReturnType<typeof fakeMediaSession>, isActivating: unknown) => media.handlers.get("togglemicrophone")?.({ action: "togglemicrophone", isActivating });
  const audioOf = (voice: InstanceType<typeof VoiceController>) => (voice as unknown as { audio: { srcObject: unknown } }).audio;
  const reports = (calls: { method: string; input: Record<string, unknown> }[], what: string) => calls.filter((call) => call.method === "session.report" && call.input.what === what).map((call) => call.input.facts as Record<string, unknown>);
  /** OpenAI saying the cue on the leg: created, its audio, and the audio's end. */
  const say = (leg: FakeLeg, id = "resp_cue") => {
    leg.emit({ type: "response.created", response: { id, metadata: { vp_cue: "pausing" } } });
    leg.emit({ type: "output_audio_buffer.started", response_id: id });
    leg.emit({ type: "response.done", response: { id, status: "completed", metadata: { vp_cue: "pausing" } } });
    leg.emit({ type: "output_audio_buffer.stopped", response_id: id });
  };

  it("the card's Pause: the microphone is off at once, the call says only \"Pausing\", and the leg goes once it has played", async () => {
    const { voice, calls, tracks } = await liveIn("desktop");
    const leg = legs[0] as FakeLeg;
    leg.channelOpen = true;
    // What the leg plays, as its track arrived.
    audioOf(voice).srcObject = "the call's audio";
    voice.pauseByUser();
    expect(voice.snapshot).toMatchObject({ phase: "paused", pausedBy: "user" });
    expect(tracks[0]).toMatchObject({ enabled: false, stopped: false });
    expect(audioOf(voice).srcObject).toBe("the call's audio");
    // Whatever was under way is cut, then one out-of-band response with no conversation and no tools.
    expect(leg.sent).toEqual([
      { type: "response.cancel", event_id: "cue_cancel" },
      { type: "output_audio_buffer.clear", event_id: "cue_clear" },
      { type: "response.create", event_id: "cue_say", response: { conversation: "none", input: [], instructions: PAUSE_CUE_INSTRUCTIONS, tool_choice: "none", metadata: { vp_cue: "pausing" } } },
    ]);
    expect(PAUSE_CUE_INSTRUCTIONS).toContain('exactly one word, "Pausing"');
    // The server keeps the call up for it, and the session is paused there as here.
    expect(calls.find((call) => call.method === "session.pause")?.input).toEqual({ sessionId: "vp_1", reason: "paused by you", pauseId: "pause_1", kind: "user", intent: 1, cue: true });
    expect(leg.closed).toBe(false);

    // The end of what was cut is not the cue's.
    leg.emit({ type: "response.created", response: { id: "resp_cue", metadata: { vp_cue: "pausing" } } });
    leg.emit({ type: "output_audio_buffer.stopped", response_id: "resp_before" });
    leg.emit({ type: "output_audio_buffer.cleared", response_id: "resp_before" });
    vi.advanceTimersByTime(PAUSE_CUE_TAIL_MS);
    expect(leg.closed).toBe(false);
    say(leg);
    vi.advanceTimersByTime(PAUSE_CUE_TAIL_MS - 1);
    expect(leg.closed).toBe(false);
    vi.advanceTimersByTime(1);
    expect(leg.closed).toBe(true);
    expect(leg.watchers).toBe(0);
    expect(tracks[0]?.stopped).toBe(true);
    expect(audioOf(voice).srcObject).toBeNull();
    expect(reports(calls, "pause-cue")).toEqual([expect.objectContaining({ how: "said", hidden: false })]);
    expect(voice.snapshot.phase).toBe("paused");
    await voice.end("ended by you");
  });

  it("a headphone press with the setting on: the same cue, the microphone held, and the shell never told to unmute", async () => {
    const { told } = bbShell();
    const media = fakeMediaSession(WEBKIT);
    const { voice, calls, tracks } = await liveIn("mobile", media);
    voice.setPressPauses(true);
    const leg = legs[0] as FakeLeg;
    leg.channelOpen = true;
    const before = told.length;
    press(media, false);
    tracks[0]?.fire("mute");
    expect(voice.snapshot).toMatchObject({ phase: "paused", pausedBy: "user" });
    expect(leg.sent.map((event) => event.type)).toEqual(["response.cancel", "output_audio_buffer.clear", "response.create"]);
    expect(calls.find((call) => call.method === "session.pause")?.input).toMatchObject({ reason: "paused from your headphones", cue: true });
    say(leg);
    vi.advanceTimersByTime(PAUSE_CUE_TAIL_MS);
    expect(leg.closed).toBe(true);
    // The held microphone stays captured and off; the shell heard "paused, muted" and nothing that would unmute it.
    expect(tracks[0]).toMatchObject({ stopped: false, enabled: false });
    expect(told.slice(before)).toEqual([expect.objectContaining({ state: "paused", muted: true })]);
    // The next press still picks it up, on the held microphone.
    press(media, true);
    await flush();
    expect(voice.snapshot).toMatchObject({ phase: "live", muted: false });
    expect(tracks).toHaveLength(1);
    await voice.end("ended by you");
  });

  it("lets the leg go after the limit when OpenAI says nothing, and at once when it refuses or cuts the cue", async () => {
    const quiet = await liveIn("desktop");
    (legs[0] as FakeLeg).channelOpen = true;
    quiet.voice.pauseByUser();
    vi.advanceTimersByTime(PAUSE_CUE_MAX_MS - 1);
    expect(legs[0]?.closed).toBe(false);
    vi.advanceTimersByTime(1);
    expect(legs[0]?.closed).toBe(true);
    expect(reports(quiet.calls, "pause-cue")).toEqual([expect.objectContaining({ how: "let go at the limit", audioMs: null })]);
    await quiet.voice.end("ended by you");

    legs.length = 0;
    const refused = await liveIn("desktop");
    const leg = legs[0] as FakeLeg;
    leg.channelOpen = true;
    refused.voice.pauseByUser();
    // A refusal of the cancel (nothing was under way) is not the cue's.
    leg.emit({ type: "error", error: { code: "response_cancel_not_active", event_id: "cue_cancel" } });
    expect(leg.closed).toBe(false);
    leg.emit({ type: "error", error: { code: "invalid_value", event_id: "cue_say" } });
    expect(leg.closed).toBe(true);
    await refused.voice.end("ended by you");

    legs.length = 0;
    const cut = await liveIn("desktop");
    (legs[0] as FakeLeg).channelOpen = true;
    cut.voice.pauseByUser();
    (legs[0] as FakeLeg).emit({ type: "response.created", response: { id: "resp_cue", metadata: { vp_cue: "pausing" } } });
    // Another response's end is not the cue's.
    (legs[0] as FakeLeg).emit({ type: "response.done", response: { id: "resp_other", status: "cancelled" } });
    expect(legs[0]?.closed).toBe(false);
    (legs[0] as FakeLeg).emit({ type: "response.done", response: { id: "resp_cue", status: "cancelled" } });
    expect(legs[0]?.closed).toBe(true);
    await cut.voice.end("ended by you");
  });

  it("is cut when the session picks up or ends before it has played", async () => {
    const media = fakeMediaSession(WEBKIT);
    const { voice, tracks } = await liveIn("mobile", media);
    voice.setPressPauses(true);
    (legs[0] as FakeLeg).channelOpen = true;
    press(media, false);
    press(media, true);
    await flush();
    expect(legs[0]?.closed).toBe(true);
    expect(voice.snapshot.phase).toBe("live");
    // The new leg is not let go by the old cue's timers.
    vi.advanceTimersByTime(PAUSE_CUE_MAX_MS);
    expect(legs[1]?.closed).toBe(false);

    (legs[1] as FakeLeg).channelOpen = true;
    voice.pauseByUser();
    await voice.end("ended by you");
    expect(legs[1]?.closed).toBe(true);
    expect(tracks[0]?.stopped).toBe(true);
  });

  it("is not said for a pause Voice Pilot makes itself, or with the data channel closed", async () => {
    const interrupted = await liveIn("desktop");
    (legs[0] as FakeLeg).channelOpen = true;
    interrupted.tracks[0]?.fire("mute");
    vi.advanceTimersByTime(MIC_MUTED_PAUSE_MS);
    expect(interrupted.voice.snapshot).toMatchObject({ phase: "paused", pausedBy: "interruption" });
    expect((legs[0] as FakeLeg).sent).toEqual([]);
    expect(legs[0]?.closed).toBe(true);
    expect(interrupted.calls.find((call) => call.method === "session.pause")?.input.cue).toBeUndefined();
    await interrupted.voice.end("ended by you");

    legs.length = 0;
    const away = await liveIn("mobile");
    (legs[0] as FakeLeg).channelOpen = true;
    page.show("hidden");
    expect(away.voice.snapshot).toMatchObject({ phase: "paused", pausedBy: "away" });
    expect((legs[0] as FakeLeg).sent).toEqual([]);
    await away.voice.end("ended by you");

    legs.length = 0;
    page.show("visible");
    const closed = await liveIn("desktop");
    closed.voice.pauseByUser();
    expect(legs[0]?.closed).toBe(true);
    expect(closed.tracks[0]?.stopped).toBe(true);
    expect(closed.calls.find((call) => call.method === "session.pause")?.input.cue).toBeUndefined();
    await closed.voice.end("ended by you");
  });
});

// A resume made while bb shell was in the background connected, and OpenAI spoke into it, but nothing was heard: the
// window now says, a few seconds into each call, which way its audio goes.
describe("the window's audio, reported a few seconds into a call", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const reports = (calls: { method: string; input: Record<string, unknown> }[]) => calls.filter((call) => call.method === "session.report" && call.input.what === "call-audio").map((call) => call.input.facts as Record<string, unknown>);
  const statsOf = (...stats: Record<string, unknown>[]) => new Map(stats.map((stat, at) => [`s${at}`, stat]));

  it("after a start and after a resume, hidden or not, with the leg's packets and energy each way", async () => {
    const { voice, calls } = await liveIn("mobile");
    (legs[0] as FakeLeg).statsReport = statsOf(
      { type: "inbound-rtp", kind: "audio", packetsReceived: 210, totalSamplesReceived: 192000, totalAudioEnergy: 0.41234, audioLevel: 0.02 },
      { type: "outbound-rtp", kind: "audio", packetsSent: 200 },
      { type: "media-source", kind: "audio", totalAudioEnergy: 0, audioLevel: 0 },
      { type: "inbound-rtp", kind: "video", packetsReceived: 999 },
    );
    vi.advanceTimersByTime(CALL_AUDIO_REPORT_MS - 1);
    await flush();
    expect(reports(calls)).toEqual([]);
    vi.advanceTimersByTime(1);
    await flush();
    expect(reports(calls)).toEqual([
      expect.objectContaining({ why: "start", hidden: false, heldMic: false, playRefused: null, micEnabled: true, micState: null, inPackets: 210, inSamples: 192000, inEnergy: 0.412, outPackets: 200, micEnergy: 0, micLevel: 0 }),
    ]);

    voice.pause("bb left the screen", true, "away");
    page.visibilityState = "hidden";
    await voice.resume();
    await flush();
    vi.advanceTimersByTime(CALL_AUDIO_REPORT_MS);
    await flush();
    expect(reports(calls)[1]).toMatchObject({ why: "resume", hidden: true, stats: null });
    page.visibilityState = "visible";
    await voice.end("ended by you");
  });

  it("says nothing of a call that is no longer the one under way", async () => {
    const { voice, calls } = await liveIn("desktop");
    vi.advanceTimersByTime(CALL_AUDIO_REPORT_MS / 2);
    voice.pauseByUser();
    vi.advanceTimersByTime(CALL_AUDIO_REPORT_MS);
    await flush();
    expect(reports(calls)).toEqual([]);
    await voice.end("ended by you");
  });

  it("reads only audio from the statistics, and nothing when there are none", () => {
    expect(legAudioStats(null)).toEqual({ stats: null });
    expect(legAudioStats(new Map([["a", { type: "outbound-rtp", kind: "audio", packetsSent: Number.NaN }]]) as unknown as RTCStatsReport)).toEqual({ outPackets: null });
  });
});

describe("astra review 2, pass 1", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  // Finding 1: the thread on screen changed while paused, and the resumed call's first tool used the old one.
  it("tells the server the thread on screen while paused, and with the resume's offer", async () => {
    const { voice, calls } = await liveIn("desktop");
    voice.focus("thr_a");
    voice.pauseByUser();
    voice.focus("thr_b");
    expect(calls.filter((call) => call.method === "session.focus").map((call) => call.input.threadId)).toEqual(["thr_a", "thr_b"]);
    await voice.resume();
    await flush();
    expect(calls.find((call) => call.method === "session.resume")?.input).toMatchObject({ threadId: "thr_b" });
    await voice.end("ended by you");
  });

  /** A Talk whose start the test releases, with every microphone answered at once. */
  async function connecting() {
    platform.value = "desktop";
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
    const { rpc: base, calls } = fakeRpc();
    let release = () => undefined as void;
    const rpc = {
      call: async (method: string, input: Record<string, unknown>) => {
        if (method === "session.start") await new Promise<void>((resolve) => (release = resolve));
        return (base as { call(method: string, input: Record<string, unknown>): Promise<unknown> }).call(method, input);
      },
    };
    const voice = new VoiceController();
    voice.attach(rpc as never);
    voice.talk();
    await flush();
    expect(voice.snapshot.phase).toBe("connecting");
    return { voice, calls, tracks, release: async () => (release(), await flush()) };
  }

  // Finding 4: the microphone lost while the start was on its way was dropped, and the session went live and deaf.
  it("pauses, once the call is up, for a microphone that ended while it was being made", async () => {
    const { voice, calls, tracks, release } = await connecting();
    (tracks[0] as unknown as { readyState: string }).readyState = "ended";
    tracks[0]?.fire("ended");
    await release();
    expect(voice.snapshot.phase).toBe("paused");
    expect(voice.snapshot.pausedBy).toBe("interruption");
    expect(calls.find((call) => call.method === "session.pause")?.input).toMatchObject({ sessionId: "vp_1", reason: "the microphone stopped", kind: "interruption" });
    await voice.end("ended by you");
  });

  it("pauses, once the call is up, for a microphone the system kept muted while it was being made", async () => {
    const { voice, calls, tracks, release } = await connecting();
    tracks[0]?.fire("mute");
    vi.advanceTimersByTime(MIC_MUTED_PAUSE_MS);
    expect(voice.snapshot.phase).toBe("connecting");
    await release();
    expect(voice.snapshot.phase).toBe("paused");
    expect(calls.find((call) => call.method === "session.pause")?.input).toMatchObject({ reason: "a call or another app took the microphone", kind: "interruption" });
    await voice.end("ended by you");
  });

  // Finding 5: the server made the resumed call and the device could not connect; the server kept it live.
  it("puts the session back to paused on the server when the device cannot connect to the resumed call", async () => {
    const { voice, calls } = await liveIn("desktop");
    voice.pauseByUser();
    nextLeg.fail = new Error("ICE failed");
    await voice.resume();
    await flush();
    expect(voice.snapshot.phase).toBe("paused");
    expect(voice.snapshot.pausedBy).toBe("user");
    expect(voice.snapshot.note).toContain("Tap Resume to try again");
    const pauses = calls.filter((call) => call.method === "session.pause").map((call) => call.input);
    expect(pauses).toHaveLength(2);
    expect(pauses[1]).toMatchObject({ sessionId: "vp_1", kind: "user", reason: "the device could not connect to the new call" });
    // The server's answer to that pause is this window's own: it changes nothing.
    voice.onSignal({ sessionId: "vp_1", type: "state", state: "paused", reason: "x", pauseId: pauses[1]?.pauseId as string });
    expect(voice.snapshot.note).toContain("Tap Resume to try again");
    nextLeg.fail = null;
    await voice.end("ended by you");
  });

  it("does not tell the server of a pause when the resume never reached it", async () => {
    const { voice, calls, resume } = await liveIn("desktop");
    voice.pauseByUser();
    resume.fail = new Error("bb is unreachable");
    await voice.resume();
    await flush();
    expect(voice.snapshot.phase).toBe("paused");
    expect(calls.filter((call) => call.method === "session.pause")).toHaveLength(1);
    await voice.end("ended by you");
  });

  // Finding 6: a pause or an end the window missed left the two apart.
  it("pauses a live window the server paused while the signal was lost", async () => {
    const { voice, calls, resume } = await liveIn("mobile");
    resume.paused = true;
    resume.pausedFor = "user";
    vi.advanceTimersByTime(ALIVE_EVERY_MS);
    await flush();
    expect(voice.snapshot.phase).toBe("paused");
    expect(voice.snapshot.pausedBy).toBe("user");
    expect(calls.some((call) => call.method === "session.pause")).toBe(false);
    resume.paused = undefined;
    resume.pausedFor = undefined;
    await voice.end("ended by you");
  });

  it("ends a press-paused window, and lets its held microphone go, when the server ended the session meanwhile", async () => {
    const shell = bbShell();
    const media = fakeMediaSession(["play", "pause", "hangup", "togglemicrophone"]);
    const { voice, tracks, resume } = await liveIn("mobile", media);
    voice.setPressPauses(true);
    media.handlers.get("togglemicrophone")?.({ action: "togglemicrophone", isActivating: false });
    expect(voice.snapshot.phase).toBe("paused");
    expect(tracks[0]?.stopped).toBe(false);
    resume.live = false;
    vi.advanceTimersByTime(ALIVE_EVERY_MS);
    await flush();
    expect(voice.snapshot.phase).toBe("idle");
    expect(tracks[0]?.stopped).toBe(true);
    expect(shell.told.at(-1)).toMatchObject({ state: "ended" });
  });

  it("asks where the session stands on coming back to the screen, and pauses the server again when it missed the pause", async () => {
    const { voice, calls, resume } = await liveIn("desktop");
    voice.pauseByUser();
    resume.paused = false;
    const asked = calls.filter((call) => call.method === "session.alive").length;
    page.show("visible");
    await flush();
    expect(calls.filter((call) => call.method === "session.alive").length).toBe(asked + 1);
    expect(calls.filter((call) => call.method === "session.pause")).toHaveLength(2);
    expect(calls.filter((call) => call.method === "session.pause")[1]?.input).toMatchObject({ kind: "user" });
    expect(voice.snapshot.phase).toBe("paused");
    resume.paused = undefined;
    await voice.end("ended by you");
  });

  // Finding 11: a long title made the shell refuse the whole report; a page restored from the back-forward cache
  // was never told again.
  it("bounds the title the shell is told, and tells the shell again when the page comes back from the cache", async () => {
    expect(shellTitle("x".repeat(300))).toHaveLength(SHELL_TITLE_MAX);
    expect(shellTitle(null)).toBe("Voice Pilot");
    expect(shellTitle("  ")).toBe("Voice Pilot");
    const shell = bbShell();
    const { voice } = await liveIn("mobile");
    voice.focus("thr_a");
    voice.titled("thr_a", "t".repeat(500));
    expect(String(shell.told.at(-1)?.title).length).toBeLessThanOrEqual(SHELL_TITLE_MAX);
    const told = shell.told.length;
    shell.window.fire("pageshow", { persisted: false });
    expect(shell.told).toHaveLength(told);
    shell.window.fire("pageshow", { persisted: true });
    expect(shell.told).toHaveLength(told + 1);
    expect(shell.told.at(-1)).toEqual(shell.told.at(-2));
    await voice.end("ended by you");
    expect(shell.window.listening("pageshow")).toBe(0);
  });

  // Finding 12: the end of an interruption, off the screen, started a call that could not be heard there.
  it("waits for the screen to pick up an interrupted session where nothing keeps audio going off it", async () => {
    const window = fakeWindow({});
    const { voice, calls, tracks } = await liveIn("mobile");
    tracks[0]?.fire("ended");
    expect(voice.snapshot.phase).toBe("paused");
    page.visibilityState = "hidden";
    window.interruption(true);
    await flush();
    expect(voice.snapshot.phase).toBe("paused");
    expect(calls.some((call) => call.method === "session.resume")).toBe(false);
    page.show("visible");
    await flush();
    expect(voice.snapshot.phase).toBe("live");
    await voice.end("ended by you");
  });

  // Finding 13: the play that mattered, of the stream the leg attached, went unreported, and renewals not at all.
  it("reports the leg's own play of its stream, and a renewal's leg", async () => {
    const { voice, calls } = await liveIn("desktop");
    (legs[0] as FakeLeg).playbackState = { played: false, refused: "NotAllowedError" };
    vi.advanceTimersByTime(CALL_AUDIO_REPORT_MS);
    await flush();
    const reports = () => calls.filter((call) => call.method === "session.report" && call.input.what === "call-audio").map((call) => call.input.facts as Record<string, unknown>);
    expect(reports()[0]).toMatchObject({ why: "start", trackPlayed: false, trackPlayRefused: "NotAllowedError" });
    voice.onSignal({ sessionId: "vp_1", type: "renew" });
    await flush();
    (legs[1] as FakeLeg).playbackState = { played: true, refused: null };
    vi.advanceTimersByTime(CALL_AUDIO_REPORT_MS);
    await flush();
    expect(reports()[1]).toMatchObject({ why: "renew", trackPlayed: true, trackPlayRefused: null });
    await voice.end("ended by you");
  });
});

describe("astra review 2, pass 2", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  });
  afterEach(() => {
    vi.useRealTimers();
    nextLeg.fail = null;
  });

  /** A live session whose RPCs `held` wait for the test to answer them. */
  async function liveHeld(client: "mobile" | "desktop", held: string[]) {
    const harness = await liveIn(client);
    const waiting = new Map<string, () => void>();
    const base = harness.rpc as unknown as { call(method: string, input: Record<string, unknown>): Promise<unknown> };
    const call = base.call;
    base.call = async (method, input) => {
      if (held.includes(method)) await new Promise<void>((resolve) => waiting.set(method, resolve));
      return call(method, input);
    };
    return { ...harness, answer: async (method: string) => (waiting.get(method)?.(), await flush()) };
  }

  // Findings 5 and 30 (pass 3): a pause that reached the server after a later Resume's call connected hung that call
  // up. Every pause and resume goes with its number, in the order this window asked, rollbacks and retries included.
  it("numbers every pause and resume it asks for, the rollback of a failed resume included", async () => {
    const { voice, calls } = await liveIn("desktop");
    voice.pauseByUser();
    nextLeg.fail = new Error("ICE failed");
    await voice.resume();
    await flush();
    nextLeg.fail = null;
    await voice.resume();
    await flush();
    expect(voice.snapshot.phase).toBe("live");
    const asked = calls.filter((call) => call.method === "session.pause" || call.method === "session.resume").map((call) => [call.method, call.input.intent, call.input.reason ?? null]);
    expect(asked).toEqual([
      ["session.pause", 1, "paused by you"],
      ["session.resume", 2, null],
      ["session.pause", 3, "the device could not connect to the new call"],
      ["session.resume", 4, null],
    ]);
    await voice.end("ended by you");
  });

  // Finding 6: a heartbeat sent live, answered "paused" after a pause and a resume had brought the window back to
  // live, closed the resume's new leg.
  it("ignores a heartbeat's answer from before a pause and a resume", async () => {
    const { voice, calls, resume, answer } = await liveHeld("mobile", ["session.alive"]);
    // A heartbeat goes out live, and its answer is slow.
    vi.advanceTimersByTime(ALIVE_EVERY_MS);
    await flush();
    // Meanwhile a pause and a resume: the window is live again, on a new leg.
    voice.pauseByUser();
    await voice.resume();
    await flush();
    expect(voice.snapshot.phase).toBe("live");
    calls.splice(0);
    // The old answer comes: the server had the session paused when it read it.
    resume.paused = true;
    resume.pausedFor = "user";
    await answer("session.alive");
    expect(voice.snapshot.phase).toBe("live");
    expect(legs.at(-1)?.closed).toBe(false);
    expect(calls.filter((call) => call.method === "session.pause")).toEqual([]);
    resume.paused = undefined;
    resume.pausedFor = undefined;
    await voice.end("ended by you");
  });

  // Finding 20: a thread opened while the start was on its way reached the server only at the next heartbeat.
  it("tells the server the thread on screen once the start answers, before the call is live", async () => {
    platform.value = "desktop";
    vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: async () => fakeStream().stream } });
    const { rpc: base, calls } = fakeRpc();
    let release = () => undefined as void;
    let liveAtFocus: string | null = null;
    const voice = new VoiceController();
    const rpc = {
      call: async (method: string, input: Record<string, unknown>) => {
        if (method === "session.start") await new Promise<void>((resolve) => (release = resolve));
        if (method === "session.focus") liveAtFocus = voice.snapshot.phase;
        return (base as { call(method: string, input: Record<string, unknown>): Promise<unknown> }).call(method, input);
      },
    };
    voice.attach(rpc as never);
    voice.focus("thr_a");
    voice.talk();
    await flush();
    voice.focus("thr_b");
    expect(calls.filter((call) => call.method === "session.focus")).toEqual([]);
    release();
    await flush();
    expect(voice.snapshot.phase).toBe("live");
    expect(calls.find((call) => call.method === "session.start")?.input).toMatchObject({ threadId: "thr_a" });
    expect(calls.filter((call) => call.method === "session.focus").map((call) => call.input)).toEqual([{ sessionId: "vp_1", threadId: "thr_b", focusSeq: 2 }]);
    expect(liveAtFocus).toBe("connecting");
    await voice.end("ended by you");
  });

  // Finding 21: a microphone another app muted for three seconds during a slow start, and released before it ended,
  // still paused the session once live.
  it("stays live when the microphone the system muted during the start is back before the call is up", async () => {
    platform.value = "desktop";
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
    const { rpc: base, calls } = fakeRpc();
    let release = () => undefined as void;
    const rpc = {
      call: async (method: string, input: Record<string, unknown>) => {
        if (method === "session.start") await new Promise<void>((resolve) => (release = resolve));
        return (base as { call(method: string, input: Record<string, unknown>): Promise<unknown> }).call(method, input);
      },
    };
    const voice = new VoiceController();
    voice.attach(rpc as never);
    voice.talk();
    await flush();
    tracks[0]?.fire("mute");
    vi.advanceTimersByTime(MIC_MUTED_PAUSE_MS);
    tracks[0]?.fire("unmute");
    release();
    await flush();
    expect(voice.snapshot.phase).toBe("live");
    expect(calls.filter((call) => call.method === "session.pause")).toEqual([]);
    await voice.end("ended by you");
  });

  // Finding 22: back on the screen, the window learned the server had paused it for its absence and stopped there:
  // the visibility event that would have picked it up had already run.
  it("picks a session the server paused for its absence up on the same return, and leaves the user's own pause", async () => {
    const away = await liveIn("mobile");
    away.resume.paused = true;
    away.resume.pausedFor = "away";
    page.show("visible");
    await flush();
    expect(away.voice.snapshot.phase).toBe("live");
    expect(away.calls.filter((call) => call.method === "session.resume")).toHaveLength(1);
    expect(away.calls.filter((call) => call.method === "session.pause")).toEqual([]);
    away.resume.paused = undefined;
    away.resume.pausedFor = undefined;
    await away.voice.end("ended by you");

    const own = await liveIn("mobile");
    own.resume.paused = true;
    own.resume.pausedFor = "user";
    page.show("visible");
    await flush();
    expect(own.voice.snapshot).toMatchObject({ phase: "paused", pausedBy: "user" });
    expect(own.calls.filter((call) => call.method === "session.resume")).toEqual([]);
    own.resume.paused = undefined;
    own.resume.pausedFor = undefined;
    await own.voice.end("ended by you");
  });
});

describe("astra review 2, pass 3", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  });
  afterEach(() => {
    vi.useRealTimers();
    nextLeg.fail = null;
  });

  // Finding 22: the server's absence pause, broadcast as the phone came back, paused the window after its visibility
  // event had run, and its heartbeat's answer was set aside; the phone stayed paused on screen.
  it("picks up an absence pause the server broadcasts while the window is on screen, and leaves the user's own", async () => {
    const away = await liveIn("mobile");
    away.voice.onSignal({ sessionId: "vp_1", type: "state", state: "paused", reason: "the app stopped answering", kind: "away" });
    await flush();
    expect(away.voice.snapshot.phase).toBe("live");
    expect(away.calls.filter((call) => call.method === "session.resume")).toHaveLength(1);
    await away.voice.end("ended by you");

    const own = await liveIn("mobile");
    own.voice.onSignal({ sessionId: "vp_1", type: "state", state: "paused", reason: "paused by you", kind: "user" });
    await flush();
    expect(own.voice.snapshot).toMatchObject({ phase: "paused", pausedBy: "user" });
    expect(own.calls.filter((call) => call.method === "session.resume")).toEqual([]);
    await own.voice.end("ended by you");
  });

  // Finding 20: when telling the server about a thread opened during the start failed, the call went live on the
  // thread of before.
  it("does not go live when the server cannot be told the thread on screen, and offers Talk again", async () => {
    platform.value = "desktop";
    vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: async () => fakeStream().stream } });
    const { rpc: base, calls } = fakeRpc();
    let release = () => undefined as void;
    const rpc = {
      call: async (method: string, input: Record<string, unknown>) => {
        if (method === "session.start") await new Promise<void>((resolve) => (release = resolve));
        if (method === "session.focus") throw new Error("bb is unreachable");
        return (base as { call(method: string, input: Record<string, unknown>): Promise<unknown> }).call(method, input);
      },
    };
    const voice = new VoiceController();
    voice.attach(rpc as never);
    voice.focus("thr_a");
    voice.talk();
    await flush();
    voice.focus("thr_b");
    release();
    await flush();
    expect(voice.snapshot.phase).toBe("idle");
    expect(voice.snapshot.note).toContain("which thread is on screen");
    expect(calls.find((call) => call.method === "session.end")?.input).toMatchObject({ sessionId: "vp_1" });
    expect(legs.at(-1)?.closed).toBe(true);
  });

  // Finding 32: a phone call can mute the microphone and fail the peer together; within the three-second mute wait,
  // the failure ended the session, with nothing left to pick up.
  it("pauses for the interruption, not ends, when the peer fails while the system holds the microphone", async () => {
    const { voice, calls, tracks } = await liveIn("mobile");
    tracks[0]?.fire("mute");
    legs[0]?.onFailed();
    await flush();
    expect(voice.snapshot).toMatchObject({ phase: "paused", pausedBy: "interruption" });
    expect(calls.some((call) => call.method === "session.end")).toBe(false);
    expect(calls.find((call) => call.method === "session.pause")?.input).toMatchObject({ kind: "interruption" });
    await voice.end("ended by you");
    // With the microphone working, a failed peer still ends it.
    const plain = await liveIn("desktop");
    legs.at(-1)?.onFailed();
    await flush();
    expect(plain.voice.snapshot.phase).toBe("idle");
    expect(plain.calls.find((call) => call.method === "session.end")?.input).toMatchObject({ reason: "the audio connection dropped" });
  });
});

describe("astra review 2, pass 4", () => {
  // Finding 20: the card waited for the server to have the thread on screen, but the microphone was on as soon as the
  // leg connected, so "stop this thread", said while a Talk connected after a move to another thread, stopped the
  // thread of before. The same on Resume.
  it("keeps the microphone off until the server has the thread on screen, at Talk and at Resume", async () => {
    platform.value = "desktop";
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
    const { rpc: base } = fakeRpc();
    let startGate: (() => void) | null = null;
    let focusGate: (() => void) | null = null;
    const resumeGate: { hold: boolean; release?: () => void } = { hold: false };
    const rpc = {
      call: async (method: string, input: Record<string, unknown>) => {
        if (method === "session.start") await new Promise<void>((resolve) => (startGate = resolve));
        if (method === "session.focus") await new Promise<void>((resolve) => (focusGate = resolve));
        if (method === "session.resume" && resumeGate.hold) await new Promise<void>((resolve) => (resumeGate.release = resolve));
        return (base as { call(method: string, input: Record<string, unknown>): Promise<unknown> }).call(method, input);
      },
    };
    const voice = new VoiceController();
    voice.attach(rpc as never);
    voice.focus("thr_a");
    voice.talk();
    await flush();
    voice.focus("thr_b");
    (startGate as (() => void) | null)?.();
    await flush();
    // Connected, the server not yet told about B: nothing the user says reaches the call.
    expect(voice.snapshot.phase).toBe("connecting");
    expect(focusGate).not.toBeNull();
    expect(tracks[0]?.enabled).toBe(false);
    // Unmuting meanwhile does not switch it on early.
    voice.toggleMute();
    voice.toggleMute();
    expect(tracks[0]?.enabled).toBe(false);
    (focusGate as (() => void) | null)?.();
    await flush();
    expect(voice.snapshot.phase).toBe("live");
    expect(tracks[0]?.enabled).toBe(true);

    voice.pauseByUser();
    focusGate = null;
    resumeGate.hold = true;
    const resuming = voice.resume();
    await flush();
    voice.focus("thr_c");
    resumeGate.release?.();
    await flush();
    expect(voice.snapshot.phase).toBe("resuming");
    expect(tracks).toHaveLength(2);
    expect(tracks[1]?.enabled).toBe(false);
    (focusGate as (() => void) | null)?.();
    await flush();
    expect(voice.snapshot.phase).toBe("live");
    expect(tracks[1]?.enabled).toBe(true);
    await resuming;
    await voice.end("ended by you");
  });

  // Pass 5, finding 40: once live, a move to another thread whose report failed left the microphone on, and "stop this
  // thread" stopped the thread of before. The microphone is off until the server has the new thread, by its report or
  // the next heartbeat, and an older report does not undo that.
  it("switches the microphone off on a move until the server has the new thread, then on again", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    try {
      platform.value = "desktop";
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
      const { rpc: base, calls } = fakeRpc();
      const failing = { focus: false };
      const rpc = {
        call: async (method: string, input: Record<string, unknown>) => {
          if (method === "session.focus" && failing.focus) {
            calls.push({ method, input });
            throw new Error("bb is unreachable");
          }
          return (base as { call(method: string, input: Record<string, unknown>): Promise<unknown> }).call(method, input);
        },
      };
      const voice = new VoiceController();
      voice.attach(rpc as never);
      voice.focus("thr_a");
      voice.talk();
      await flush();
      expect(voice.snapshot.phase).toBe("live");
      expect(tracks[0]?.enabled).toBe(true);
      failing.focus = true;
      voice.focus("thr_b");
      await flush();
      expect(voice.snapshot.phase).toBe("live");
      expect(tracks[0]?.enabled).toBe(false);
      // The heartbeat carries the move, and its answer switches the microphone back on.
      await vi.advanceTimersByTimeAsync(ALIVE_EVERY_MS);
      await flush();
      expect(calls.filter((call) => call.method === "session.alive").at(-1)?.input).toMatchObject({ threadId: "thr_b", focusSeq: 2 });
      expect(tracks[0]?.enabled).toBe(true);
      await voice.end("ended by you");
    } finally {
      vi.useRealTimers();
    }
  });

  // Pass 5, finding 41: a Resume overtaken by a newer one took the newer one's hold off its microphone, and the newer
  // one went live, unmuted, with its microphone switched off.
  it("lets an overtaken Resume leave the newer one's microphone alone", async () => {
    const { voice, calls } = await liveIn("mobile");
    const asks = pendingMicrophone();
    voice.pauseByUser();
    const first = voice.resume();
    await flush();
    voice.pause("bb left the screen");
    const second = voice.resume();
    await flush();
    // The older microphone comes just after the newer one, while the newer Resume is still connecting.
    const newer = fakeStream();
    const older = fakeStream();
    asks[1]?.resolve(newer.stream);
    asks[0]?.resolve(older.stream);
    await Promise.all([first, second]);
    await flush();
    expect(voice.snapshot).toMatchObject({ phase: "live", muted: false });
    expect(newer.track.enabled).toBe(true);
    expect(older.track.stopped).toBe(true);
    expect(calls.filter((call) => call.method === "session.resume")).toHaveLength(1);
    await voice.end("ended by you");
  });
});

describe("astra review 2, pass 6", () => {
  /** A controller whose rpc runs `hook` first, for each call. */
  function withRpc(hook: (method: string, input: Record<string, unknown>) => Promise<void> | void) {
    platform.value = "desktop";
    vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: async () => fakeStream().stream } });
    const { rpc: base, calls } = fakeRpc();
    const rpc = {
      call: async (method: string, input: Record<string, unknown>) => {
        await hook(method, input);
        return (base as { call(method: string, input: Record<string, unknown>): Promise<unknown> }).call(method, input);
      },
    };
    const voice = new VoiceController();
    voice.attach(rpc as never);
    return { voice, calls };
  }

  // Finding 47: a Talk ended while it asked the server which thread is on screen kept asking for ever: bb answers for
  // a session it no longer has, and the controller, no longer holding it, let each answer go.
  it("stops asking which thread is on screen once the Talk that asked has ended", async () => {
    let startGate = () => undefined as void;
    const focusGates: (() => void)[] = [];
    const { voice, calls } = withRpc(async (method) => {
      if (method === "session.start") await new Promise<void>((resolve) => (startGate = resolve));
      if (method === "session.focus") await new Promise<void>((resolve) => focusGates.push(resolve));
    });
    voice.focus("thr_a");
    voice.talk();
    await flush();
    voice.focus("thr_b");
    startGate();
    await flush();
    expect(focusGates).toHaveLength(1);
    await voice.end("ended by you");
    for (let answer = 0; answer < 3; answer += 1) {
      focusGates.at(-1)?.();
      await flush();
    }
    expect(calls.filter((call) => call.method === "session.focus")).toHaveLength(1);
    expect(voice.snapshot.phase).toBe("idle");
  });

  // Finding 48: A, then B, then A again while Talk connected; the server had the newest, A, and the report of B failing
  // late still ended the Talk.
  it("goes live when an older report of the thread on screen fails after a newer one was taken", async () => {
    let startGate = () => undefined as void;
    let failB = () => undefined as void;
    const { voice } = withRpc(async (method, input) => {
      if (method === "session.start") await new Promise<void>((resolve) => (startGate = resolve));
      if (method === "session.focus" && input.threadId === "thr_b") {
        await new Promise<void>((resolve) => (failB = resolve));
        throw new Error("bb is unreachable");
      }
    });
    voice.focus("thr_a");
    voice.talk();
    await flush();
    voice.focus("thr_b");
    startGate();
    await flush();
    voice.focus("thr_a");
    await flush();
    failB();
    await flush();
    expect(voice.snapshot.phase).toBe("live");
    expect(voice.snapshot.note ?? "").not.toContain("which thread is on screen");
    await voice.end("ended by you");
  });

  // Pass 7, finding 48: a move after the session was made and before its leg connected sent the same report twice,
  // from the move and from the start; the move's was taken, and the start's failing ended the Talk all the same.
  it("goes live when a report the server already took fails the second time it is sent", async () => {
    let connect = () => undefined as void;
    nextLeg.connecting = new Promise<void>((resolve) => (connect = resolve));
    let reports = 0;
    let takeFirst = () => undefined as void;
    let failSecond = () => undefined as void;
    const { voice, calls } = withRpc(async (method) => {
      if (method !== "session.focus") return;
      const report = ++reports;
      if (report === 1) await new Promise<void>((resolve) => (takeFirst = resolve));
      if (report === 2) {
        await new Promise<void>((resolve) => (failSecond = resolve));
        throw new Error("bb is unreachable");
      }
    });
    voice.focus("thr_a");
    voice.talk();
    await flush();
    voice.focus("thr_b");
    await flush();
    connect();
    await flush();
    expect(reports).toBe(2);
    takeFirst();
    await flush();
    failSecond();
    await flush();
    expect(voice.snapshot.phase).toBe("live");
    expect(calls.some((call) => call.method === "session.end")).toBe(false);
    await voice.end("ended by you");
  });
});
