// The page's side of a live run without a microphone (scripts/live.ts): what a browser page is given before bb's
// app loads, so that the plugin's own code runs unchanged against a microphone that is a Web Audio stream.
//
// `fakeMicrophone` is handed to Playwright's `addInitScript`, which sends the function's text to the page: it
// must stand alone, with nothing from this module's scope in it. It leaves on `window.__live`:
//
// - `speak(base64Wav)`: plays a clip into the microphone, and resolves with its length in seconds;
// - `starts`: every sound context the page made or told to run, and whether it was inside a tap (SE-1: the
//   sound must start there);
// - `echo(gain)`: from then on what the page plays also reaches the microphone, that loud. Off (0) by default;
// - `level()`: how loud what the page plays is right now, as a peak between 0 and 1;
// - `faults`: what went wrong in the hooks below, which never throw into the page;
// - `tape.start()` and `tape.stop()`: a recording of both sides of a session, since a headless page's video has
//   no sound. `stop` resolves with the recording (WebM, Opus) as base64 and the time it began.
//
// The tape hears the voice where the page plays it. The plugin plays replies through Web Audio, into its own
// sound context's loudspeaker, so every connection a page makes to a context's `destination` is also made to a
// stream of that context, and that stream is brought into the tape. Nothing the page does is changed by it.
//
// The microphone hears a faint hiss between clips. A real one always hears a little of the room, and the voice
// service's turn detection was seen to hold back or join short words when the gaps between them were digital
// silence.

/** One start of the page's sound: a sound context it made, or told to run. */
export interface SoundStart {
  /** When, in epoch milliseconds. */
  t: number;
  how: "made" | "resumed";
  /** The context's own rate: the plugin asks for 24,000 samples a second, which tells its context from bb's own. */
  rate: number;
  /** Whether the page had a tap of the user's to show for it. */
  inTap: boolean;
  /** The name of the error the browser refused a `resume` with; null when it ran. */
  refused: string | null;
}

/** What `fakeMicrophone` leaves on `window.__live`. */
export interface LivePage {
  starts: SoundStart[];
  faults: string[];
  speak(base64Wav: string): Promise<number>;
  echo(gain: number): void;
  level(): number;
  tape: {
    start(): Promise<number>;
    stop(): Promise<{ startedAt: number; base64: string }>;
  };
}

export function fakeMicrophone(): void {
  // bb's own frames only: the page, not what it embeds.
  if (window.top !== window) return;
  const RATE = 48_000;
  /** The hiss between clips: far below speech, and never digital silence. */
  const NOISE_FLOOR = 0.002;

  /** The browser's own sound context, before the page's is watched below. */
  const Native = window.AudioContext;
  const audio = new Native({ sampleRate: RATE });
  const microphone = audio.createMediaStreamDestination();
  /** Both sides of a session, mixed: what is spoken into the microphone and what the page plays back. */
  const tape = audio.createMediaStreamDestination();
  // Silence, always: a recorder starts only once its stream carries sound frames, and one that is fed only while
  // somebody speaks would lose the pauses between.
  const silence = audio.createConstantSource();
  silence.offset.value = 0;
  silence.connect(tape);
  silence.start();

  const hiss = audio.createBuffer(1, RATE, RATE);
  const samples = hiss.getChannelData(0);
  for (let i = 0; i < samples.length; i += 1) samples[i] = (Math.random() * 2 - 1) * NOISE_FLOOR;
  const floor = audio.createBufferSource();
  floor.buffer = hiss;
  floor.loop = true;
  floor.connect(microphone);
  floor.start();

  /** Everything the page plays, from whichever of its sound contexts. */
  const played = audio.createGain();
  played.connect(tape);
  /** The made-up echo: what the page plays, back into the microphone. Silent until `echo` is called. */
  const echoed = audio.createGain();
  echoed.gain.value = 0;
  played.connect(echoed);
  echoed.connect(microphone);
  const meter = audio.createAnalyser();
  meter.fftSize = 2048;
  played.connect(meter);
  const metered = new Float32Array(meter.fftSize);
  void audio.resume();

  // A stream of its own for each Talk, as a microphone gives: stopping one leaves the next one live.
  navigator.mediaDevices.getUserMedia = async () => new MediaStream(microphone.stream.getAudioTracks().map((track) => track.clone()));

  const faults: string[] = [];
  /** A step of a hook that is this file's own: when it fails the page must not learn of it, and the run must. */
  const quietly = (what: string, step: () => void): void => {
    try {
      step();
    } catch (error) {
      faults.push(`${what}: ${String(error)}`);
    }
  };

  const starts: SoundStart[] = [];
  const started = (how: SoundStart["how"], context: AudioContext): SoundStart => {
    const entry: SoundStart = { t: Date.now(), how, rate: context.sampleRate, inTap: navigator.userActivation.isActive, refused: null };
    starts.push(entry);
    return entry;
  };
  window.AudioContext = class extends Native {
    constructor(options?: AudioContextOptions) {
      super(options);
      started("made", this);
    }
  };
  const resume = Native.prototype.resume;
  Native.prototype.resume = function (this: AudioContext) {
    const running = resume.apply(this);
    if (this === audio) return running;
    const entry = started("resumed", this);
    running.catch((error: unknown) => {
      const name = (error as { name?: unknown } | null)?.name;
      // Closed again before it ran: not a refusal.
      if (name !== "InvalidStateError") entry.refused = typeof name === "string" ? name : "Error";
    });
    return running;
  };

  // The page's loudspeaker, tapped: one stream for each of its sound contexts, heard by `played`.
  const taps = new WeakMap<BaseAudioContext, MediaStreamAudioDestinationNode>();
  const connect = AudioNode.prototype.connect as (this: AudioNode, ...args: unknown[]) => unknown;
  const disconnect = AudioNode.prototype.disconnect as (this: AudioNode, ...args: unknown[]) => void;
  /** Whether a connection leads from a node of the page's to the loudspeaker of that node's own sound context. */
  const toLoudspeaker = (node: AudioNode, to: unknown): boolean => node.context !== audio && node.context instanceof Native && to === node.context.destination;
  AudioNode.prototype.connect = function (this: AudioNode, ...args: unknown[]) {
    const made = connect.apply(this, args);
    if (toLoudspeaker(this, args[0])) {
      quietly("tapping what the page plays", () => {
        const context = this.context as AudioContext;
        let tap = taps.get(context);
        if (tap === undefined) {
          tap = context.createMediaStreamDestination();
          taps.set(context, tap);
          audio.createMediaStreamSource(tap.stream).connect(played);
        }
        connect.call(this, tap, args[1] ?? 0);
      });
    }
    return made;
  } as typeof AudioNode.prototype.connect;
  AudioNode.prototype.disconnect = function (this: AudioNode, ...args: unknown[]) {
    disconnect.apply(this, args);
    // Taken off the loudspeaker alone: off its tap too. Every other way of disconnecting takes the tap with it.
    const tap = taps.get(this.context);
    if (tap !== undefined && toLoudspeaker(this, args[0])) quietly("letting go of a tap", () => disconnect.call(this, tap, ...args.slice(1, 2)));
  } as typeof AudioNode.prototype.disconnect;

  let recorder: MediaRecorder | null = null;
  let recorderStartedAt = 0;
  const chunks: Blob[] = [];

  const live: LivePage = {
    starts,
    faults,
    async speak(base64Wav) {
      await audio.resume();
      const bytes = Uint8Array.from(atob(base64Wav), (char) => char.charCodeAt(0));
      const clip = await audio.decodeAudioData(bytes.buffer);
      const source = audio.createBufferSource();
      source.buffer = clip;
      source.connect(microphone);
      source.connect(tape);
      source.start();
      return clip.duration;
    },
    echo(gain) {
      if (!(gain >= 0 && gain <= 1)) throw new Error(`An echo is between 0 (none) and 1 (as loud as it was played): ${gain}.`);
      echoed.gain.value = gain;
    },
    level() {
      meter.getFloatTimeDomainData(metered);
      return metered.reduce((peak, sample) => Math.max(peak, Math.abs(sample)), 0);
    },
    tape: {
      async start() {
        if (recorder !== null) throw new Error("The tape is already running.");
        await audio.resume();
        const made = new MediaRecorder(tape.stream, { mimeType: "audio/webm;codecs=opus" });
        recorder = made;
        made.ondataavailable = (event) => {
          if (event.data.size > 0) chunks.push(event.data);
        };
        await new Promise<void>((resolve, reject) => {
          const tooLate = setTimeout(() => reject(new Error("The tape did not start within five seconds.")), 5_000);
          made.onstart = () => {
            clearTimeout(tooLate);
            recorderStartedAt = Date.now();
            resolve();
          };
          made.start(1_000);
        });
        return recorderStartedAt;
      },
      async stop() {
        const made = recorder;
        if (made === null) throw new Error("The tape was never started.");
        if (made.state !== "inactive") {
          await new Promise<void>((resolve) => {
            made.onstop = () => resolve();
            made.stop();
          });
        }
        const blob = new Blob(chunks, { type: "audio/webm" });
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result));
          reader.onerror = () => reject(new Error("The tape could not be read."));
          reader.readAsDataURL(blob);
        });
        return { startedAt: recorderStartedAt, base64: dataUrl.slice(dataUrl.indexOf(",") + 1) };
      },
    },
  };
  (window as unknown as { __live: LivePage }).__live = live;
}
