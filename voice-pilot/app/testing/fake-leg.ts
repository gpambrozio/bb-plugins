// Plain stand-ins for everything a window's Controller reaches outside through: the call's leg, the microphone,
// the audio element and the server's RPCs. No test of the window makes a connection, opens a microphone or
// plays a sound.
import type { ControllerDeps } from "../controller";
import type { Leg, LegOptions } from "../webrtc";

/** A promise a test settles when it likes. */
export function deferred<T>(): { promise: Promise<T>; resolve(value: T): void; reject(error: unknown): void } {
  let resolve: (value: T) => void = () => undefined;
  let reject: (error: unknown) => void = () => undefined;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

/** Lets everything that is ready to happen without the clock happen. */
export async function settled(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
}

export class FakeLeg implements Leg {
  /** What its offer was asked with; null until it was. */
  options: LegOptions | null = null;
  /** The answers it took, oldest first. */
  readonly answers: string[] = [];
  closed = false;
  /** Set to make `offer` fail, as where the browser has no WebRTC. */
  offerFails: Error | null = null;
  /**
   * Set to make `accept` wait on a test, or fail: a real leg's `accept` settles when its connection is up, or
   * could not come up. Left alone, the call connects at once.
   */
  accepting: Promise<void> = Promise.resolve();

  constructor(private readonly sdp: string) {}

  async offer(options: LegOptions): Promise<string> {
    this.options = options;
    if (this.offerFails !== null) throw this.offerFails;
    return this.sdp;
  }

  async accept(answerSdp: string): Promise<void> {
    await this.accepting;
    this.answers.push(answerSdp);
  }

  close(): void {
    this.closed = true;
  }

  /** The connection fails, as when the network under it goes. */
  lose(): void {
    if (this.options === null) throw new Error("A leg that made no offer has no connection to lose.");
    this.options.onLost();
  }
}

export class FakeTrack {
  readonly kind = "audio";
  enabled = true;
  readyState: "live" | "ended" = "live";

  stop(): void {
    this.readyState = "ended";
  }
}

/** The device's microphone: every stream it gave, by its tracks. */
export class FakeMicrophone {
  readonly tracks: FakeTrack[] = [];

  /** A stream with one live track, as the device gives one when it is allowed to. */
  stream(): MediaStream {
    const track = new FakeTrack();
    this.tracks.push(track);
    return { getTracks: () => [track], getAudioTracks: () => [track] } as unknown as MediaStream;
  }
}

/** An audio element, as far as the window uses one. */
export class FakeAudio {
  paused = true;
  autoplay = false;
  srcObject: unknown = null;

  play(): Promise<void> {
    this.paused = false;
    return Promise.resolve();
  }

  pause(): void {
    this.paused = true;
  }
}

/** A device for a window's Controller with nothing real in it, and what a test reads of it afterwards. */
export class FakeDevice {
  readonly microphone = new FakeMicrophone();
  readonly audio = new FakeAudio();
  /** Every leg the window made, oldest first. */
  readonly legs: FakeLeg[] = [];
  /** Set to make the microphone refuse, as the device does: an error named as the browser names it. */
  microphoneFails: Error | null = null;

  readonly parts: Pick<ControllerDeps, "makeLeg" | "media" | "makeAudio"> = {
    makeLeg: () => {
      const leg = new FakeLeg(`v=0 offer ${this.legs.length + 1}`);
      this.legs.push(leg);
      return leg;
    },
    media: {
      getUserMedia: async () => {
        if (this.microphoneFails !== null) throw this.microphoneFails;
        return this.microphone.stream();
      },
    },
    makeAudio: () => this.audio as unknown as HTMLAudioElement,
  };

  /** Whether anything is still open on the device: a live microphone, sound, or a leg. */
  open(): boolean {
    return this.microphone.tracks.some((track) => track.readyState === "live") || !this.audio.paused || this.legs.some((leg) => !leg.closed);
  }
}

/** An error as bb's app hands on a refusal of the plugin's server: the server's sentence, with a code. */
export function refusal(message: string): Error {
  return Object.assign(new Error(message), { code: "conflict", status: 409 });
}

/**
 * The plugin's server as a window calls it. A Talk (`session.start`) waits until the test answers it; the
 * controls and the sign of life are answered at once, as a server that is there answers them.
 */
export class FakeRpc {
  /** Called as each call is made, before it is answered: for what must already be so by then. */
  onCall: (method: string, input: unknown) => void = () => undefined;
  private readonly made: { method: string; input: unknown }[] = [];
  private readonly waiting: { method: string; resolve(value: unknown): void; reject(error: unknown): void }[] = [];
  private readonly standing = new Map<string, () => Promise<unknown>>([
    ["session.cancel", async () => ({ ok: true })],
    ["session.intent", async () => ({ ok: true })],
    ["session.alive", async () => ({ live: true, muted: false })],
  ]);

  call(method: string, input: unknown): Promise<unknown> {
    this.made.push({ method, input });
    this.onCall(method, input);
    const answer = this.standing.get(method);
    if (answer !== undefined) return answer();
    return new Promise((resolve, reject) => this.waiting.push({ method, resolve, reject }));
  }

  /** What `method` was called with, oldest first. */
  calls(method: string): unknown[] {
    return this.made.filter((call) => call.method === method).map((call) => call.input);
  }

  /** Every later call of `method` is answered with `value`, at once. */
  answers(method: string, value: unknown): void {
    this.standing.set(method, async () => value);
  }

  /** Every later call of `method` fails with `error`, at once. */
  fails(method: string, error: Error): void {
    this.standing.set(method, async () => {
      throw error;
    });
  }

  /** Answers the oldest call of `method` that still waits. */
  resolve(method: string, value: unknown): void {
    this.take(method).resolve(value);
  }

  /** Fails the oldest call of `method` that still waits. */
  reject(method: string, error: Error): void {
    this.take(method).reject(error);
  }

  private take(method: string) {
    const index = this.waiting.findIndex((call) => call.method === method);
    const [call] = index === -1 ? [] : this.waiting.splice(index, 1);
    if (call === undefined) throw new Error(`No call of ${method} is waiting for an answer.`);
    return call;
  }
}
