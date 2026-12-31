import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DOWN_HEADER_BYTES, PLUGIN_HTTP, SOUND_ROUTE, UP_FRAME_SAMPLES, WORKLETS_ROUTE } from "../shared/sound";
import { WORKLETS } from "../shared/worklets";
import { READY_WAIT_MS, downFrame, makeSound, soundAddress, upFrame } from "./sound";

/** A processor's port: what the window posted to it, and what it says back. */
class FakePort {
  onmessage: ((event: { data: unknown }) => void) | null = null;
  readonly posted: Array<{ message: unknown; transfer: unknown[] }> = [];

  postMessage(message: unknown, transfer: unknown[] = []): void {
    this.posted.push({ message, transfer });
  }

  /** The processor posts something. */
  says(data: unknown): void {
    this.onmessage?.({ data });
  }
}

class FakeNode {
  readonly to: unknown[] = [];
  disconnected = false;

  constructor(readonly what: string, readonly from: unknown = null) {}

  connect(target: unknown): void {
    this.to.push(target);
  }

  disconnect(): void {
    this.disconnected = true;
  }
}

class FakeWorklet extends FakeNode {
  static made: FakeWorklet[] = [];
  readonly port = new FakePort();

  constructor(readonly context: FakeContext, readonly processor: string, readonly options: Record<string, unknown>) {
    super(processor);
    FakeWorklet.made.push(this);
  }
}

/** The browser's sound context, as far as a sound connection uses it. */
class FakeContext {
  static made: FakeContext[] = [];
  /** Set to refuse a context of a chosen rate, as a browser that has only its own does. */
  static refusesOptions = false;
  /** Set to make loading the processors wait on a test, or fail. */
  static loading: Promise<void> = Promise.resolve();
  state = "suspended";
  /** The browser's delay from the context to the loudspeaker, in seconds. Not every browser tells one. */
  outputLatency?: number;
  readonly sampleRate: number;
  readonly destination = new FakeNode("destination");
  readonly modules: string[] = [];
  readonly gains: Array<FakeNode & { gain: { value: number } }> = [];
  resumes = 0;
  readonly audioWorklet = {
    addModule: async (address: string): Promise<void> => {
      this.modules.push(address);
      await FakeContext.loading;
    },
  };

  constructor(readonly options?: { sampleRate?: number; latencyHint?: string }) {
    if (options !== undefined && FakeContext.refusesOptions) throw new Error("NotSupportedError");
    this.sampleRate = options?.sampleRate ?? 48_000;
    FakeContext.made.push(this);
  }

  resume(): Promise<void> {
    this.resumes += 1;
    this.state = "running";
    return Promise.resolve();
  }

  close(): Promise<void> {
    this.state = "closed";
    return Promise.resolve();
  }

  createMediaStreamSource(stream: unknown): FakeNode {
    return new FakeNode("microphone", stream);
  }

  createGain(): FakeNode & { gain: { value: number } } {
    const gain = Object.assign(new FakeNode("gain"), { gain: { value: 1 } });
    this.gains.push(gain);
    return gain;
  }
}

class FakeSocket {
  static made: FakeSocket[] = [];
  readyState = 0;
  binaryType = "blob";
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  readonly sent: unknown[] = [];
  /** The code the window closed it with; null while it has not, or when it gave none. */
  closedWith: number | null = null;

  constructor(readonly address: string) {
    FakeSocket.made.push(this);
  }

  send(data: unknown): void {
    this.sent.push(data);
  }

  close(code?: number): void {
    this.closedWith = code ?? null;
    this.readyState = 3;
  }

  /** The server took the connection. */
  opens(): void {
    this.readyState = 1;
  }

  /** The server sends a frame: text, or sound. */
  says(data: unknown): void {
    this.onmessage?.({ data });
  }

  /** The connection closes, as the browser reports it. */
  closes(code = 1006): void {
    this.readyState = 3;
    this.onclose?.({ code });
  }
}

async function settled(): Promise<void> {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
}

/** Whether a promise has settled yet, and how. */
function watched(promise: Promise<void>): { outcome: "pending" | "resolved" | Error } {
  const seen: { outcome: "pending" | "resolved" | Error } = { outcome: "pending" };
  promise.then(
    () => {
      seen.outcome = "resolved";
    },
    (error: Error) => {
      seen.outcome = error;
    },
  );
  return seen;
}

/** A downward frame: the reply's number, then its samples as 16-bit sound. */
function down(reply: number, samples: number[]): ArrayBuffer {
  const frame = new ArrayBuffer(DOWN_HEADER_BYTES + samples.length * 2);
  const view = new DataView(frame);
  view.setUint32(0, reply, true);
  samples.forEach((sample, index) => view.setInt16(DOWN_HEADER_BYTES + index * 2, sample, true));
  return frame;
}

describe("the sound on the wire", () => {
  it("480 samples become 960 bytes of 16-bit sound, low byte first, and what is too loud is clamped", () => {
    const samples = new Float32Array(UP_FRAME_SAMPLES);
    samples.set([0, 1, -1, 0.5, -0.5, 2, -2]);
    const frame = upFrame(samples);
    expect(frame.byteLength).toBe(960);
    const view = new DataView(frame);
    expect([0, 1, 2, 3, 4, 5, 6].map((index) => view.getInt16(index * 2, true))).toEqual([0, 32767, -32768, 16383, -16384, 32767, -32768]);
    expect(view.getInt16(959 - 1, true)).toBe(0);
  });

  it("a downward frame is its reply's number and then that reply's sound", () => {
    const { reply, samples } = downFrame(down(70_000, [0, 16384, -32768, 32767]));
    expect(reply).toBe(70_000);
    expect(samples).toBeInstanceOf(Float32Array);
    expect([...samples]).toEqual([0, 0.5, -1, 32767 / 32768]);
  });

  it("a downward frame with nothing after its number carries no sound", () => {
    expect(downFrame(down(3, []))).toEqual({ reply: 3, samples: new Float32Array(0) });
  });

  it("the socket is on this page's own host, secure where the page is, with the session and its ticket", () => {
    expect(soundAddress({ protocol: "https:", host: "bb.example:8443" }, "s 1", "t&1")).toBe(
      "wss://bb.example:8443" + PLUGIN_HTTP + SOUND_ROUTE + "?session=s%201&ticket=t%261",
    );
    expect(soundAddress({ protocol: "http:", host: "127.0.0.1:48886" }, "s1", "t1")).toBe("ws://127.0.0.1:48886" + PLUGIN_HTTP + SOUND_ROUTE + "?session=s1&ticket=t1");
  });
});

describe("one sound connection", () => {
  const stream = { id: "the microphone" } as unknown as MediaStream;
  let onLost: ReturnType<typeof vi.fn<(code: number) => void>>;

  const context = (): FakeContext => {
    const made = FakeContext.made[0];
    if (made === undefined) throw new Error("No sound context was made.");
    return made;
  };
  const socket = (): FakeSocket => {
    const made = FakeSocket.made[0];
    if (made === undefined) throw new Error("No socket was made.");
    return made;
  };
  const worklet = (processor: string): FakeWorklet => {
    const made = FakeWorklet.made.find((node) => node.processor === processor);
    if (made === undefined) throw new Error("No " + processor + " node was made.");
    return made;
  };

  /** A sound that was primed and asked to open: its socket is made, and the server has not said "ready". */
  async function opening() {
    const sound = makeSound();
    sound.prime();
    const open = watched(sound.open({ stream, sessionId: "s1", ticket: "t1", onLost }));
    await settled();
    return { sound, open };
  }

  /** A sound whose connection is up. */
  async function up() {
    const made = await opening();
    socket().opens();
    socket().says(JSON.stringify({ t: "ready" }));
    await settled();
    expect(made.open.outcome).toBe("resolved");
    return made;
  }

  beforeEach(() => {
    FakeContext.made = [];
    FakeContext.refusesOptions = false;
    FakeContext.loading = Promise.resolve();
    FakeWorklet.made = [];
    FakeSocket.made = [];
    onLost = vi.fn<(code: number) => void>();
    vi.stubGlobal("AudioContext", FakeContext);
    vi.stubGlobal("AudioWorkletNode", FakeWorklet);
    vi.stubGlobal("WebSocket", FakeSocket);
    vi.stubGlobal("location", { protocol: "https:", host: "bb.example" });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe("prime", () => {
    it("makes the sound context at the wire's rate and starts it, at once", () => {
      const sound = makeSound();
      expect(FakeContext.made).toHaveLength(0);
      sound.prime();
      // Nothing was awaited: this is still inside the tap.
      expect(context().options).toEqual({ sampleRate: 24_000, latencyHint: "interactive" });
      expect(context().resumes).toBe(1);
      sound.prime();
      expect(FakeContext.made).toHaveLength(1);
    });

    it("takes the browser's own rate where it will not make one at 24 kHz", () => {
      FakeContext.refusesOptions = true;
      makeSound().prime();
      expect(context().options).toBeUndefined();
      expect(context().resumes).toBe(1);
    });

    it("uses the older name where the browser has no AudioContext", () => {
      vi.stubGlobal("AudioContext", undefined);
      vi.stubGlobal("webkitAudioContext", FakeContext);
      makeSound().prime();
      expect(context().resumes).toBe(1);
    });

    it("does not fail the tap in a browser with no Web Audio: the connection fails instead, before anything is opened", async () => {
      vi.stubGlobal("AudioContext", undefined);
      const sound = makeSound();
      expect(() => sound.prime()).not.toThrow();
      await expect(sound.open({ stream, sessionId: "s1", ticket: "t1", onLost })).rejects.toThrow("This window has no sound context to play and listen with.");
      expect(FakeSocket.made).toHaveLength(0);
    });

    it("does not fail the tap when the browser makes no context at all, and the console says why", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const tooMany = new Error("NotSupportedError: too many contexts");
      vi.stubGlobal("AudioContext", function Refusing() {
        throw tooMany;
      });
      const sound = makeSound();
      expect(() => sound.prime()).not.toThrow();
      expect(warn.mock.calls).toEqual([["[voice-pilot] the browser made no sound context", tooMany]]);
      await expect(sound.open({ stream, sessionId: "s1", ticket: "t1", onLost })).rejects.toThrow("This window has no sound context to play and listen with.");
    });

    it("says in the console when the browser will not start the sound, since nothing else would say why a session is silent", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const refused = new Error("NotAllowedError");
      vi.spyOn(FakeContext.prototype, "resume").mockRejectedValue(refused);
      makeSound().prime();
      await settled();
      expect(warn.mock.calls).toEqual([["[voice-pilot] the browser did not start the sound", refused]]);
    });
  });

  describe("open", () => {
    it("loads the two processors from the plugin's own route, and joins the microphone and the loudspeaker to them", async () => {
      const { open } = await opening();
      expect(context().modules).toEqual([PLUGIN_HTTP + WORKLETS_ROUTE]);

      const capture = worklet("vp-capture");
      expect(capture.options).toEqual({ numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 1, channelCountMode: "explicit" });
      // The microphone into the capture, and that through a gain of nothing to the loudspeaker, so that it runs.
      const [silent] = context().gains;
      expect(silent?.gain.value).toBe(0);
      expect(capture.to).toEqual([silent]);
      expect(silent?.to).toEqual([context().destination]);

      const player = worklet("vp-player");
      // 2880 samples are 120 ms kept before a reply plays; a report every tenth of a second at the context's rate.
      expect(player.options).toEqual({
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [1],
        processorOptions: { jitterSamples: 2880, reportEveryQuanta: 19 },
      });
      expect(player.to).toEqual([context().destination]);

      expect(socket().address).toBe("wss://bb.example" + PLUGIN_HTTP + SOUND_ROUTE + "?session=s1&ticket=t1");
      expect(socket().binaryType).toBe("arraybuffer");
      expect(open.outcome).toBe("pending");
    });

    it("joins the microphone it was given", async () => {
      const source = vi.spyOn(FakeContext.prototype, "createMediaStreamSource");
      await opening();
      expect(source.mock.calls).toEqual([[stream]]);
      expect((source.mock.results[0]?.value as FakeNode).to).toEqual([worklet("vp-capture")]);
    });

    it("reports about ten times a second at the browser's own rate too", async () => {
      FakeContext.refusesOptions = true;
      await opening();
      expect(context().sampleRate).toBe(48_000);
      expect(worklet("vp-player").options.processorOptions).toEqual({ jitterSamples: 2880, reportEveryQuanta: 38 });
    });

    it("starts the sound again when starting the microphone stopped it, as it can on a phone", async () => {
      const sound = makeSound();
      sound.prime();
      context().state = "suspended";
      void sound.open({ stream, sessionId: "s1", ticket: "t1", onLost });
      await settled();
      expect(context().resumes).toBe(2);

      FakeContext.made = [];
      const running = makeSound();
      running.prime();
      void running.open({ stream, sessionId: "s2", ticket: "t2", onLost });
      await settled();
      expect(context().resumes).toBe(1);
    });

    it('is up only once the server said "ready", and sends nothing of the microphone before', async () => {
      const { open } = await opening();
      socket().opens();
      worklet("vp-capture").port.says(new Float32Array(UP_FRAME_SAMPLES));
      await settled();
      expect(open.outcome).toBe("pending");
      expect(socket().sent).toEqual([]);

      socket().says(JSON.stringify({ t: "ready" }));
      await settled();
      expect(open.outcome).toBe("resolved");
      expect(onLost).not.toHaveBeenCalled();
    });

    it("fails when the socket closes before that, and that is no connection lost", async () => {
      const { open } = await opening();
      socket().closes(1008);
      await settled();
      expect((open.outcome as Error).message).toBe("The sound connection closed before it came up (code 1008).");
      expect(onLost).not.toHaveBeenCalled();
    });

    it("fails when the processors cannot be loaded, and opens no socket", async () => {
      const notFound = new Error("AbortError: Unable to load a worklet's module.");
      FakeContext.loading = Promise.reject(notFound);
      const { open } = await opening();
      expect(open.outcome).toBe(notFound);
      expect(FakeSocket.made).toHaveLength(0);
    });

    it("fails when the server has not said ready after eight seconds, before the server's own ten for it have passed", async () => {
      expect(READY_WAIT_MS).toBe(8_000);
      vi.useFakeTimers();
      const { open } = await opening();
      socket().opens();
      await vi.advanceTimersByTimeAsync(READY_WAIT_MS - 1);
      expect(open.outcome).toBe("pending");
      await vi.advanceTimersByTimeAsync(1);
      expect((open.outcome as Error).message).toBe("The sound connection had not come up after 8 seconds.");
      // A "ready" that comes all the same opens nothing: the microphone still goes nowhere.
      socket().says(JSON.stringify({ t: "ready" }));
      worklet("vp-capture").port.says(new Float32Array(UP_FRAME_SAMPLES));
      expect(socket().sent).toEqual([]);
    });
  });

  describe("while it is up", () => {
    it("sends each frame of the microphone as 960 bytes", async () => {
      await up();
      const frame = new Float32Array(UP_FRAME_SAMPLES);
      frame[1] = 1;
      worklet("vp-capture").port.says(frame);
      worklet("vp-capture").port.says(new Float32Array(UP_FRAME_SAMPLES));
      expect(socket().sent).toHaveLength(2);
      const [first] = socket().sent as ArrayBuffer[];
      expect(first?.byteLength).toBe(960);
      expect(new DataView(first as ArrayBuffer).getInt16(2, true)).toBe(32767);
    });

    it("hands a reply's sound to the player with its number, and gives the samples away", async () => {
      await up();
      socket().says(down(2, [16384, -16384]));
      const [{ message, transfer }] = worklet("vp-player").port.posted as [{ message: { type: string; reply: number; samples: Float32Array }; transfer: unknown[] }];
      expect(message.type).toBe("audio");
      expect(message.reply).toBe(2);
      expect([...message.samples]).toEqual([0.5, -0.5]);
      expect(transfer).toEqual([message.samples.buffer]);
    });

    it("passes the server's end, hold, resume and cut on to the player", async () => {
      await up();
      for (const t of ["end", "hold", "resume", "cut"]) socket().says(JSON.stringify({ t, reply: 4 }));
      expect(worklet("vp-player").port.posted.map((each) => each.message)).toEqual([
        { type: "end", reply: 4 },
        { type: "hold", reply: 4 },
        { type: "resume", reply: 4 },
        { type: "cut", reply: 4 },
      ]);
    });

    it("tells the server everything the player reports, in milliseconds", async () => {
      await up();
      const player = worklet("vp-player");
      player.port.says({ reply: 1, played: 2400, state: "playing" });
      player.port.says({ reply: 1, played: 3000, state: "held" });
      player.port.says({ reply: 1, played: 106_752, state: "cut" });
      player.port.says({ reply: 2, played: 48_000, state: "ended" });
      expect((socket().sent as string[]).map((text) => JSON.parse(text))).toEqual([
        { t: "played", reply: 1, ms: 100, state: "playing" },
        { t: "played", reply: 1, ms: 125, state: "held" },
        { t: "played", reply: 1, ms: 4448, state: "cut" },
        { t: "played", reply: 2, ms: 2000, state: "ended" },
      ]);
    });

    describe("the browser's output delay, which lies between what the player counts and the loudspeaker", () => {
      const said = (): unknown[] => (socket().sent as string[]).map((text) => JSON.parse(text));

      it("is taken off what a hold and a cut say was played, never below nothing, and not off a report that it plays", async () => {
        await up();
        context().outputLatency = 0.05;
        const player = worklet("vp-player");
        player.port.says({ reply: 1, played: 2400, state: "playing" });
        player.port.says({ reply: 1, played: 3000, state: "held" });
        player.port.says({ reply: 1, played: 106_752, state: "cut" });
        // Less was counted than the delay: nothing of it reached the loudspeaker.
        player.port.says({ reply: 2, played: 480, state: "cut" });
        expect(said()).toEqual([
          { t: "played", reply: 1, ms: 100, state: "playing" },
          { t: "played", reply: 1, ms: 75, state: "held" },
          { t: "played", reply: 1, ms: 4398, state: "cut" },
          { t: "played", reply: 2, ms: 0, state: "cut" },
        ]);
      });

      it("holds the word that a reply played out back for as long, at its whole figure: a session that ends on it must not lose its last sound", async () => {
        await up();
        vi.useFakeTimers();
        context().outputLatency = 0.2;
        worklet("vp-player").port.says({ reply: 2, played: 48_000, state: "ended" });
        vi.advanceTimersByTime(199);
        expect(said()).toEqual([]);
        vi.advanceTimersByTime(1);
        expect(said()).toEqual([{ t: "played", reply: 2, ms: 2000, state: "ended" }]);
      });

      it("says nothing late on a connection that was closed meanwhile", async () => {
        const { sound } = await up();
        vi.useFakeTimers();
        context().outputLatency = 0.2;
        const live = socket();
        worklet("vp-player").port.says({ reply: 2, played: 48_000, state: "ended" });
        sound.close();
        vi.advanceTimersByTime(1_000);
        expect(live.sent).toEqual([]);
      });

      it.each<[number | undefined, number]>([
        [undefined, 0],
        [Number.NaN, 0],
        [Number.POSITIVE_INFINITY, 0],
        [-0.1, 0],
        [0.5, 500],
        [3, 500],
      ])("a delay the browser gives as %s counts as %i ms: none where it tells none, and half a second at most", async (given, counted) => {
        await up();
        context().outputLatency = given;
        worklet("vp-player").port.says({ reply: 1, played: 24_000, state: "held" });
        expect(said()).toEqual([{ t: "played", reply: 1, ms: 1000 - counted, state: "held" }]);
      });
    });

    it('stays up when the server says "ready" again', async () => {
      await up();
      socket().says(JSON.stringify({ t: "ready" }));
      worklet("vp-capture").port.says(new Float32Array(UP_FRAME_SAMPLES));
      expect(socket().sent).toHaveLength(1);
    });

    it("leaves a frame it cannot read unread, and the console says so", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      await up();
      socket().says("not json");
      socket().says(JSON.stringify({ t: "louder", reply: 1 }));
      socket().says(JSON.stringify({ t: "cut" }));
      socket().says(new ArrayBuffer(2));
      expect(worklet("vp-player").port.posted).toEqual([]);
      expect(warn).toHaveBeenCalledTimes(4);
      expect(warn.mock.calls.every(([said]) => said === "[voice-pilot] a frame of the sound connection could not be read")).toBe(true);
    });

    it("says the connection is lost when the socket closes, once, with the code it closed with", async () => {
      await up();
      socket().closes(1006);
      expect(onLost.mock.calls).toEqual([[1006]]);
      // The microphone goes nowhere afterwards.
      worklet("vp-capture").port.says(new Float32Array(UP_FRAME_SAMPLES));
      expect(socket().sent).toEqual([]);
    });
  });

  describe("with the processors the server hands out", () => {
    type Processor = { port: FakePort; process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean };

    /**
     * The two processors of shared/worklets.ts, run as a browser's sound thread would at the context's rate, each
     * joined to the port of the node the window made for it: what one side posts, the other side hears.
     */
    function processors(): { capture: Processor; player: Processor } {
      const registered = new Map<string, new (options: unknown) => Processor>();
      class Base {
        readonly port = new FakePort();
      }
      new Function("AudioWorkletProcessor", "registerProcessor", "sampleRate", WORKLETS)(Base, (name: string, made: new (options: unknown) => Processor) => registered.set(name, made), context().sampleRate);
      const run = (name: string): Processor => {
        const node = worklet(name);
        const Made = registered.get(name);
        if (Made === undefined) throw new Error("No processor is registered as " + name + ".");
        const processor = new Made(node.options);
        node.port.postMessage = (message) => processor.port.onmessage?.({ data: message });
        processor.port.postMessage = (message) => node.port.says(message);
        return processor;
      };
      return { capture: run("vp-capture"), player: run("vp-player") };
    }

    it("the microphone goes up in frames of 960 bytes", async () => {
      await up();
      const { capture } = processors();
      const quantum = new Float32Array(128).fill(0.5);
      // 480 samples are a little under four of the sound thread's blocks at 24 kHz.
      for (let i = 0; i < 4; i += 1) capture.process([[quantum]], []);
      expect(socket().sent).toHaveLength(1);
      const [frame] = socket().sent as ArrayBuffer[];
      expect(frame?.byteLength).toBe(960);
      expect(new DataView(frame as ArrayBuffer).getInt16(958, true)).toBe(16383);
    });

    it("a reply is played, reported as it plays and at its end, and a cut is answered with what was played", async () => {
      await up();
      const { player } = processors();
      const said = (): Array<{ t: string; reply: number; ms: number; state: string }> => (socket().sent as string[]).map((text) => JSON.parse(text));
      const block = (): Float32Array => {
        const out = new Float32Array(128);
        player.process([], [[out]]);
        return out;
      };

      // 200 ms of reply 1, in frames of 40 ms, and the word that this was all of it.
      for (let i = 0; i < 5; i += 1) socket().says(down(1, new Array<number>(960).fill(16384)));
      socket().says(JSON.stringify({ t: "end", reply: 1 }));
      expect(Math.max(...block())).toBeCloseTo(0.5);
      expect(said()).toEqual([{ t: "played", reply: 1, ms: expect.closeTo(128 / 24, 0), state: "playing" }]);
      for (let i = 0; i < 40; i += 1) block();
      expect(said().at(-1)).toEqual({ t: "played", reply: 1, ms: 200, state: "ended" });

      // Reply 2 is held as it plays, and then cut: the window answers each, and is silent from the hold on.
      for (let i = 0; i < 5; i += 1) socket().says(down(2, new Array<number>(960).fill(16384)));
      block();
      socket().says(JSON.stringify({ t: "hold", reply: 2 }));
      expect(said().at(-1)).toMatchObject({ reply: 2, state: "held" });
      expect(Math.max(...block())).toBe(0);
      socket().says(JSON.stringify({ t: "cut", reply: 2 }));
      const cut = said().at(-1);
      expect(cut).toMatchObject({ reply: 2, state: "cut" });
      expect(cut?.ms).toBeGreaterThan(0);
      expect(cut?.ms).toBeLessThan(200);
      // What still arrives of a reply that was cut is dropped.
      socket().says(down(2, new Array<number>(4800).fill(16384)));
      expect(Math.max(...block())).toBe(0);
    });

    it.each([24_000, 48_000])("a reply held as it plays goes on from the same sample when resumed, and its whole length is reported at its end, in a context at %i Hz", async (rate) => {
      FakeContext.refusesOptions = rate !== 24_000;
      await up();
      expect(context().sampleRate).toBe(rate);
      const { player } = processors();
      const said = (): Array<{ t: string; reply: number; ms: number; state: string }> => (socket().sent as string[]).map((text) => JSON.parse(text));
      /** What the loudspeaker got in as many of the sound thread's blocks as last `ms` at this rate. */
      const play = (ms: number): number[] => {
        const heard: number[] = [];
        for (let i = 0; i < Math.ceil(((ms / 1000) * rate) / 128); i += 1) {
          const out = new Float32Array(128);
          player.process([], [[out]]);
          heard.push(...out);
        }
        return heard;
      };

      // 200 ms of reply 1 that rises all the way: a stretch played twice, or skipped, would show as a step.
      const STEP = 6;
      const rising = Array.from({ length: 4800 }, (_, index) => index * STEP);
      for (let i = 0; i < 5; i += 1) socket().says(down(1, rising.slice(i * 960, (i + 1) * 960)));
      socket().says(JSON.stringify({ t: "end", reply: 1 }));

      const before = play(60);
      socket().says(JSON.stringify({ t: "hold", reply: 1 }));
      const held = said().at(-1);
      expect(held).toMatchObject({ t: "played", reply: 1, state: "held" });
      expect(held?.ms).toBeGreaterThan(50);
      expect(held?.ms).toBeLessThan(70);
      // Held: silent at once, and nothing more of it is played or reported.
      expect(play(100).every((sample) => sample === 0)).toBe(true);
      expect(said().at(-1)).toEqual(held);

      socket().says(JSON.stringify({ t: "resume", reply: 1 }));
      const after = play(200);
      expect(said().at(-1)).toEqual({ t: "played", reply: 1, ms: 200, state: "ended" });
      expect(said().filter((each) => each.state === "ended")).toHaveLength(1);

      // What was heard, up to the reply's last sample: it never falls back and never jumps ahead.
      const heard = [...before, ...after];
      const top = Math.max(...heard);
      expect(top * 0x8000).toBeGreaterThanOrEqual(4798 * STEP);
      const sounded = heard.slice(0, heard.indexOf(top) + 1);
      const steps = sounded.slice(1).map((sample, index) => (sample - (sounded[index] ?? 0)) * 0x8000);
      expect(Math.min(...steps)).toBeGreaterThanOrEqual(0);
      expect(Math.max(...steps)).toBeLessThanOrEqual(STEP);
      // And it was played at the wire's speed: 200 ms of it, whatever the context's rate.
      expect(sounded.length / rate).toBeCloseTo(0.2, 2);
    });
  });

  describe("close", () => {
    it("lets go of the socket, the nodes and the context, and says nothing of them afterwards", async () => {
      const source = vi.spyOn(FakeContext.prototype, "createMediaStreamSource");
      const { sound } = await up();
      const live = socket();
      sound.close();
      // 1000 is the window letting go itself: the server waits for its word of why before it calls the connection lost.
      expect(live.closedWith).toBe(1000);
      expect(context().state).toBe("closed");
      // The microphone's own node too: one left joined keeps the microphone's sound running into nothing.
      expect(source.mock.results.map((made) => (made.value as FakeNode).disconnected)).toEqual([true]);
      expect(FakeWorklet.made.every((node) => node.disconnected)).toBe(true);
      expect(context().gains.every((node) => node.disconnected)).toBe(true);
      // Whatever still arrives is nobody's news.
      live.closes(1000);
      live.says(down(1, [1]));
      worklet("vp-capture").port.says(new Float32Array(UP_FRAME_SAMPLES));
      worklet("vp-player").port.says({ reply: 1, played: 24, state: "playing" });
      expect(onLost).not.toHaveBeenCalled();
      expect(live.sent).toEqual([]);
      expect(worklet("vp-player").port.posted).toEqual([]);
    });

    it("is safe more than once, and before anything was made", async () => {
      const untouched = makeSound();
      untouched.close();
      untouched.close();
      // A sound that was closed makes nothing afterwards.
      untouched.prime();
      expect(FakeContext.made).toHaveLength(0);
      await expect(untouched.open({ stream, sessionId: "s1", ticket: "t1", onLost })).rejects.toThrow("The sound connection was closed before it came up.");

      const { sound } = await up();
      sound.close();
      expect(() => sound.close()).not.toThrow();
    });

    it("ends the wait of a connection that is coming up", async () => {
      const { sound, open } = await opening();
      sound.close();
      await settled();
      expect((open.outcome as Error).message).toBe("The sound connection was closed before it came up.");
      expect(socket().closedWith).toBe(1000);
      expect(onLost).not.toHaveBeenCalled();
    });

    it("opens no socket when it was closed while the processors were loading", async () => {
      let loaded: () => void = () => undefined;
      FakeContext.loading = new Promise<void>((resolve) => {
        loaded = resolve;
      });
      const { sound, open } = await opening();
      sound.close();
      loaded();
      await settled();
      expect((open.outcome as Error).message).toBe("The sound connection was closed before it came up.");
      expect(FakeSocket.made).toHaveLength(0);
      expect(FakeWorklet.made).toHaveLength(0);
    });

    it("says nothing in the console when the browser reports the context already closed", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      vi.spyOn(FakeContext.prototype, "close").mockRejectedValue(new Error("InvalidStateError"));
      const { sound } = await up();
      sound.close();
      await settled();
      expect(warn).not.toHaveBeenCalled();
    });
  });
});
