// Plain stand-ins for everything a window's Controller reaches outside through: the sound connection, the
// microphone and the server's RPCs. No test of the window makes a connection, opens a microphone or plays a sound.
import type { ControllerDeps } from "../controller";
import type { Sound } from "../sound";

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

export class FakeSound implements Sound {
  /** Whether its sound context was made and started. */
  primed = false;
  /** What it was opened with; null until it was. */
  options: Parameters<Sound["open"]>[0] | null = null;
  closed = false;
  /**
   * Set to make `open` wait on a test, or fail: a real sound's `open` settles when the server said "ready", or
   * the connection could not come up. Left alone, it is up at once.
   */
  opening: Promise<void> = Promise.resolve();

  prime(): void {
    this.primed = true;
  }

  async open(options: Parameters<Sound["open"]>[0]): Promise<void> {
    this.options = options;
    await this.opening;
  }

  close(): void {
    this.closed = true;
  }

  /** The socket closes: as when the network under it goes, or with 1000 as when the server closes it. */
  lose(code = 1006): void {
    if (this.options === null) throw new Error("A sound that was never opened has no connection to lose.");
    this.options.onLost(code);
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

/** A device for a window's Controller with nothing real in it, and what a test reads of it afterwards. */
export class FakeDevice {
  readonly microphone = new FakeMicrophone();
  /** Every sound connection the window made, oldest first: one for each Talk. */
  readonly sounds: FakeSound[] = [];
  /** Set to make the microphone refuse, as the device does: an error named as the browser names it. */
  microphoneFails: Error | null = null;
  /** How many times the window is keeping the screen on at this moment. */
  awake = 0;
  private readonly hiddenListeners = new Set<() => void>();

  readonly parts: Pick<ControllerDeps, "makeSound" | "media" | "onHidden" | "keepAwake"> = {
    makeSound: () => {
      const sound = new FakeSound();
      this.sounds.push(sound);
      return sound;
    },
    media: {
      getUserMedia: async () => {
        if (this.microphoneFails !== null) throw this.microphoneFails;
        return this.microphone.stream();
      },
    },
    onHidden: (listener) => {
      this.hiddenListeners.add(listener);
      return () => this.hiddenListeners.delete(listener);
    },
    keepAwake: () => {
      this.awake += 1;
      return () => {
        this.awake -= 1;
      };
    },
  };

  /** The page leaves the screen. */
  hide(): void {
    for (const listener of [...this.hiddenListeners]) listener();
  }

  /** Whether anything is still open on the device: a live microphone, or a sound connection. */
  open(): boolean {
    return this.microphone.tracks.some((track) => track.readyState === "live") || this.sounds.some((sound) => !sound.closed);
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
    ["session.alive", async () => ({ live: true, muted: false, reason: null })],
    ["session.screen", async () => ({ ok: true })],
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
