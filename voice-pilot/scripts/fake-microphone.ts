// The page's side of a live run without a microphone (scripts/live.ts): what a browser page is given before bb's
// app loads, so that the plugin's own code runs unchanged against a microphone that is a Web Audio stream.
//
// `fakeMicrophone` is handed to Playwright's `addInitScript`, which sends the function's text to the page: it
// must stand alone, with nothing from this module's scope in it. It leaves on `window.__live`:
//
// - `speak(base64Wav)`: plays a clip into the microphone, and resolves with its length in seconds;
// - `events`: what the voice service sent on the call's data channel, with the time each arrived;
// - `plays`: every start of an audio element, and whether it was inside a tap (SE-1: the sound must start there);
// - `tape.start()` and `tape.stop()`: a recording of both sides of the call, since a headless page's video has no
//   sound. `stop` resolves with the recording (WebM, Opus) as base64 and the time it began.
//
// The microphone hears a faint hiss between clips. A real one always hears a little of the room, and the voice
// service's turn detection was seen to hold back or join short words when the gaps between them were digital
// silence.

/** One event of the call's data channel, as the page's hook kept it. */
export interface DataChannelEvent {
  /** When it arrived, in epoch milliseconds. */
  t: number;
  type: string;
  transcript?: string;
  name?: string;
  /** The reply it is about, wherever the service names it. */
  responseId?: string;
  /** The whole event, for the few kinds a run reads more of: the session, a reply's start and end, an error. */
  detail?: Record<string, unknown>;
}

/** One start of an audio element. */
export interface AudioPlay {
  t: number;
  /** Whether the page had a tap of the user's to show for it when it was asked to play. */
  inTap: boolean;
  /** The name of the error the browser refused it with; null when it played. */
  refused: string | null;
}

/** What `fakeMicrophone` leaves on `window.__live`. */
export interface LivePage {
  events: DataChannelEvent[];
  plays: AudioPlay[];
  speak(base64Wav: string): Promise<number>;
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

  const audio = new AudioContext({ sampleRate: RATE });
  const microphone = audio.createMediaStreamDestination();
  /** Both sides of the call, mixed: what is spoken into the microphone and what the voice says back. */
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
  void audio.resume();

  // A stream of its own for each Talk, as a microphone gives: stopping one leaves the next one live.
  navigator.mediaDevices.getUserMedia = async () => new MediaStream(microphone.stream.getAudioTracks().map((track) => track.clone()));

  const events: DataChannelEvent[] = [];
  const createDataChannel = RTCPeerConnection.prototype.createDataChannel;
  RTCPeerConnection.prototype.createDataChannel = function (this: RTCPeerConnection, ...args: Parameters<typeof createDataChannel>) {
    const channel = createDataChannel.apply(this, args);
    channel.addEventListener("message", (message) => {
      try {
        const event = JSON.parse(String(message.data)) as { type: string; transcript?: string; name?: string; response_id?: string; response?: { id?: string } };
        const whole = /^(?:session\.|error$|response\.created$|response\.done$)/u.test(event.type);
        events.push({
          t: Date.now(),
          type: event.type,
          transcript: event.transcript,
          name: event.name,
          responseId: event.response_id ?? event.response?.id,
          ...(whole ? { detail: event as Record<string, unknown> } : {}),
        });
      } catch {
        // Not an event: nothing to keep.
      }
    });
    // The voice coming back joins the tape. The plugin plays the same stream on its audio element, which is what
    // makes a remote stream sound in Web Audio at all.
    this.addEventListener("track", (event) => {
      const stream = event.streams[0] ?? new MediaStream([event.track]);
      audio.createMediaStreamSource(stream).connect(tape);
    });
    return channel;
  };

  const plays: AudioPlay[] = [];
  const play = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function (this: HTMLMediaElement) {
    const entry: AudioPlay = { t: Date.now(), inTap: navigator.userActivation.isActive, refused: null };
    plays.push(entry);
    const started = play.apply(this);
    started.catch((error: unknown) => {
      const name = (error as { name?: unknown } | null)?.name;
      // Stopped again before it began: not a refusal.
      if (name !== "AbortError") entry.refused = typeof name === "string" ? name : "Error";
    });
    return started;
  };

  let recorder: MediaRecorder | null = null;
  let recorderStartedAt = 0;
  const chunks: Blob[] = [];

  const live: LivePage = {
    events,
    plays,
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
