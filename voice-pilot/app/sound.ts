// One sound connection for one Talk: the microphone into the plugin's sound socket and the socket onto the
// loudspeaker, through the two processors of shared/worklets.ts. The server holds the session with the voice
// service; this window only carries sound and says how much of each reply it has played (shared/sound.ts).
// The Web Audio set-up is the one the device test of 2026-12-31 proved on a Mac and a phone.
import { DOWN_HEADER_BYTES, PLUGIN_HTTP, type Played, SOUND_RATE, SOUND_ROUTE, type ToWindow, WORKLETS_ROUTE, soundQuery } from "../shared/sound";

export interface Sound {
  /** Inside the tap, before anything is awaited: makes the sound context and starts it. */
  prime(): void;
  /**
   * The microphone into the socket and the socket into the loudspeaker. Resolves when the server said "ready";
   * rejects when the socket closed or the processors could not load before that, when the sound was closed, and
   * when "ready" has not come within READY_WAIT_MS. `onLost` when the socket closes after it was up, with the
   * code it closed with: 1000 when the server closed it, having ended the session. Once per sound.
   */
  open(a: { stream: MediaStream; sessionId: string; ticket: string; onLost(code: number): void }): Promise<void>;
  /** Lets go of everything: the socket, the nodes, the context. Safe at any moment, more than once. */
  close(): void;
}

/**
 * How long a sound connection has to come up, from `open` to the server's "ready". Shorter than the ten seconds
 * the server gives it: a connection that hangs fails here first, with the sentence that says what to do.
 */
export const READY_WAIT_MS = 8_000;

/** How much of a reply the player keeps before it plays it: 120 ms, as in the device test. */
const JITTER_SAMPLES = 2880;

const CLOSED = "The sound connection was closed before it came up.";

/** A frame of the microphone as it goes up: 16-bit samples, low byte first, what is too loud clamped. */
export function upFrame(samples: Float32Array): ArrayBuffer {
  const frame = new ArrayBuffer(samples.length * 2);
  const view = new DataView(frame);
  for (let i = 0; i < samples.length; i += 1) {
    const value = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(i * 2, value < 0 ? value * 0x8000 : value * 0x7fff, true);
  }
  return frame;
}

/** A frame as it comes down: its reply's number, and that reply's sound as the player takes it. */
export function downFrame(frame: ArrayBuffer): { reply: number; samples: Float32Array } {
  const view = new DataView(frame);
  const samples = new Float32Array(Math.floor((frame.byteLength - DOWN_HEADER_BYTES) / 2));
  for (let i = 0; i < samples.length; i += 1) samples[i] = view.getInt16(DOWN_HEADER_BYTES + i * 2, true) / 0x8000;
  return { reply: view.getUint32(0, true), samples };
}

/** Where the sound socket is: on the page's own host, behind bb's sign-in, secure where the page is. */
export function soundAddress(page: Pick<Location, "protocol" | "host">, sessionId: string, ticket: string): string {
  return `${page.protocol === "https:" ? "wss:" : "ws:"}//${page.host}${PLUGIN_HTTP}${SOUND_ROUTE}${soundQuery(sessionId, ticket)}`;
}

/** What the server said in a text frame; throws for anything this version does not know. */
function told(text: string): ToWindow {
  const said = JSON.parse(text) as { t?: unknown; reply?: unknown };
  if (said.t === "ready") return { t: "ready" };
  if ((said.t === "end" || said.t === "hold" || said.t === "resume" || said.t === "cut") && typeof said.reply === "number") return { t: said.t, reply: said.reply };
  throw new Error("The server said something this version does not know.");
}

function makeContext(): AudioContext | null {
  const Context = globalThis.AudioContext ?? (globalThis as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (Context === undefined) return null;
  try {
    return new Context({ sampleRate: SOUND_RATE, latencyHint: "interactive" });
  } catch {
    // A browser that runs no context at the wire's rate: the processors bring its own rate to 24 kHz.
    return new Context();
  }
}

export function makeSound(): Sound {
  let context: AudioContext | null = null;
  let socket: WebSocket | null = null;
  let nodes: AudioNode[] = [];
  let closed = false;
  /** Whether the server said "ready" and the socket has not closed since: only then does sound flow. */
  let up = false;
  /** Fails the `open` that is still waiting; null when none is. */
  let waiting: ((error: Error) => void) | null = null;

  /** Everything from the processors to the socket. `ready` answers whether the `open` was still waiting for it. */
  async function join({ stream, sessionId, ticket, onLost }: Parameters<Sound["open"]>[0], ready: () => boolean): Promise<void> {
    if (context === null) throw new Error("This window has no sound context to play and listen with.");
    const ctx = context;
    await ctx.audioWorklet.addModule(PLUGIN_HTTP + WORKLETS_ROUTE);
    // Starting a microphone can suspend the sound on a phone.
    if (!closed && ctx.state !== "running") await ctx.resume();
    if (closed) return;

    const source = ctx.createMediaStreamSource(stream);
    const capture = new AudioWorkletNode(ctx, "vp-capture", { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 1, channelCountMode: "explicit" });
    // Some browsers do not run a node that leads nowhere: the capture reaches the loudspeaker through a gain of 0.
    const silent = ctx.createGain();
    silent.gain.value = 0;
    source.connect(capture);
    capture.connect(silent);
    silent.connect(ctx.destination);
    const player = new AudioWorkletNode(ctx, "vp-player", {
      numberOfInputs: 0,
      numberOfOutputs: 1,
      outputChannelCount: [1],
      processorOptions: { jitterSamples: JITTER_SAMPLES, reportEveryQuanta: Math.max(1, Math.round((0.1 * ctx.sampleRate) / 128)) },
    });
    player.connect(ctx.destination);
    nodes = [source, capture, silent, player];

    const ws = new WebSocket(soundAddress(location, sessionId, ticket));
    ws.binaryType = "arraybuffer";
    socket = ws;
    ws.onmessage = ({ data }: MessageEvent<unknown>) => {
      try {
        if (typeof data !== "string") {
          const { reply, samples } = downFrame(data as ArrayBuffer);
          player.port.postMessage({ type: "audio", reply, samples }, [samples.buffer]);
          return;
        }
        const said = told(data);
        if (said.t === "ready") up = up || ready();
        else player.port.postMessage({ type: said.t, reply: said.reply });
      } catch (error) {
        console.warn("[voice-pilot] a frame of the sound connection could not be read", error);
      }
    };
    ws.onclose = ({ code }) => {
      if (!up) {
        waiting?.(new Error(`The sound connection closed before it came up (code ${code}).`));
        return;
      }
      up = false;
      onLost(code);
    };
    // Nothing is sent before "ready": until then the connection is not the session's.
    capture.port.onmessage = ({ data }: MessageEvent<Float32Array>) => {
      if (up) ws.send(upFrame(data));
    };
    player.port.onmessage = ({ data }: MessageEvent<{ reply: number; played: number; state: Played["state"] }>) => {
      // The player counts what it hands the browser, which is at the loudspeaker `late` ms after (half a second at
      // most, none where the browser tells none): a hold and a cut say that much less, and a reply's end that much later.
      const late = Number.isFinite(ctx.outputLatency) ? Math.min(Math.max(ctx.outputLatency, 0), 0.5) * 1000 : 0;
      const counted = data.played / (SOUND_RATE / 1000);
      const say = (ms: number): void => {
        if (up) ws.send(JSON.stringify({ t: "played", reply: data.reply, ms, state: data.state } satisfies Played));
      };
      if (data.state === "ended" && late > 0) setTimeout(() => say(counted), late);
      else say(data.state === "playing" || data.state === "ended" ? counted : Math.max(0, counted - late));
    };
  }

  return {
    prime() {
      if (closed || context !== null) return;
      try {
        context = makeContext();
      } catch (error) {
        // The tap must not fail for it: `open` says there is no context, and the Talk fails with a sentence.
        console.warn("[voice-pilot] the browser made no sound context", error);
      }
      // A browser that refuses (it does outside a tap) is said in the console: nothing else would say why a
      // session is silent.
      context?.resume().catch((error: unknown) => console.warn("[voice-pilot] the browser did not start the sound", error));
    },
    open(a) {
      return new Promise<void>((resolve, reject) => {
        const settle = (tell: () => void): void => {
          clearTimeout(limit);
          waiting = null;
          tell();
        };
        waiting = (error) => settle(() => reject(error));
        const limit = setTimeout(() => waiting?.(new Error(`The sound connection had not come up after ${READY_WAIT_MS / 1000} seconds.`)), READY_WAIT_MS);
        if (closed) {
          waiting(new Error(CLOSED));
          return;
        }
        const ready = (): boolean => {
          if (waiting === null) return false;
          settle(resolve);
          return true;
        };
        join(a, ready).catch((error: unknown) => waiting?.(error as Error));
      });
    },
    close() {
      closed = true;
      up = false;
      waiting?.(new Error(CLOSED));
      if (socket !== null) {
        socket.onmessage = null;
        socket.onclose = null;
        // 1000 says the window let go itself: the server waits for its word of why before it calls the connection lost.
        socket.close(1000);
      }
      socket = null;
      for (const node of nodes) node.disconnect();
      nodes = [];
      // A context that is closed already refuses to be closed again, and there is nothing to do about that.
      context?.close().catch(() => undefined);
      context = null;
    },
  };
}
