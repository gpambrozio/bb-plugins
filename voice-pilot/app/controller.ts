// The device's side of a session, one per window: the microphone, the call's leg, the audio element, and
// Talk, End and Mute. The server decides what a session is; this decides what the device does, and does it first.
//
// - Talk starts the audio element inside the tap, before anything is awaited: a browser tab and the phone app
//   play nothing from an element that was started later. Then the microphone, the leg's offer, and the
//   server's answer to it (`session.start`).
// - End and Mute act on the device and only then tell the server (SE-5, M-1), so that they hold whatever the
//   network does. A control that never arrives is the server's to notice: it ends a session whose window has
//   gone quiet (the sign of life below).
// - Everything this window asks is numbered from one count, a Talk included, and the server applies only the
//   newest (P-9). Until a Talk is answered its number is its only name, and End gives it up by that number
//   (`session.cancel`); an answer that comes after End is thrown away, and its session ended.
// - Nothing the server sends unmutes (M-1) or starts anything: a signal can only mute, or end what is held.
//
// A start that fails leaves nothing open on the device, and shows one sentence (SE-3): the microphone's, the
// server's own when the server refused, or a plain one. Whatever else is known goes to the console.
import type { CancelInput, IntentInput, StartInput } from "../shared/contract";
import { type Client, type Signal, endingSentence } from "../shared/protocol";
import { type Leg, play } from "./webrtc";

export type DeviceState =
  | { kind: "idle" }
  | { kind: "starting" }
  | { kind: "holding"; sessionId: string; muted: boolean }
  | { kind: "failed"; message: string };

export interface ControllerDeps {
  /**
   * The plugin's own RPCs, as bb's app calls them (`useRpc()`). Loosely typed so that a test can stand in for
   * it; what goes over it is typed where it is sent, from the contract's own input types.
   */
  rpc: { call(method: string, input: unknown): Promise<any> };
  makeLeg(): Leg;
  media: Pick<MediaDevices, "getUserMedia">;
  makeAudio(): HTMLAudioElement;
  /** This window's name for itself: a random id made once for each load of the window. */
  holderId: string;
  client: Client;
  threadOnScreen(): string | null;
  onChange(state: DeviceState): void;
}

export const MESSAGES = {
  denied: "Voice Pilot needs the microphone. Allow it and tap Talk again.",
  noMicrophone: "There is no microphone to listen with.",
};

/** What a start that failed shows when there is no better sentence for it. */
const COULD_NOT_START = "Voice Pilot could not start.";

/** How often the holding window shows the server it is still there. The server waits fifty seconds for it. */
export const ALIVE_EVERY_MS = 15_000;

const MICROPHONE: MediaStreamConstraints = { audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } };

/** One Talk, from the tap until its session is let go. */
interface Talk {
  /** Its number among everything this window asks: its name at the server until it has a session id. */
  readonly intent: number;
  stream: MediaStream | null;
  leg: Leg | null;
  /** Whether the server was asked for it. Only then is there anything to give up there. */
  asked: boolean;
  /** The sessions the server said had ended while the Talk was starting. One may be its own. */
  readonly endedMeanwhile: Set<string>;
}

/** The sentence for a microphone that could not be opened. */
function microphoneSentence(error: unknown): string {
  const name = (error as { name?: unknown } | null)?.name;
  if (name === "NotAllowedError") return MESSAGES.denied;
  if (name === "NotFoundError") return MESSAGES.noMicrophone;
  console.warn("[voice-pilot] the microphone could not be opened", error);
  return COULD_NOT_START;
}

/**
 * The sentence for a start the server did not answer. The server refuses a Talk that could not start with a
 * sentence meant for the user (`server/rpc.ts`), and bb's app hands that on as the error's message, with the
 * refusal's code (bb 0.52.1, `useRpc().call`). bb's own SDK client puts "HTTP 409: " in front of it, which is
 * taken off. Anything else (a crash in the server, no network) has no sentence to show, least of all its own.
 */
function refusalSentence(error: unknown): string {
  const { code, message } = (error ?? {}) as { code?: unknown; message?: unknown };
  if (code === "conflict" && typeof message === "string") {
    const sentence = message.replace(/^HTTP \d{3}: /u, "").trim();
    if (sentence !== "") return sentence;
  }
  console.warn("[voice-pilot] the server did not start a session", error);
  return COULD_NOT_START;
}

export class Controller {
  private current: DeviceState = { kind: "idle" };
  /** The Talk that is starting or whose session is held; null when the device holds nothing. */
  private talking: Talk | null = null;
  /** Made at the first Talk and kept: an element that was started inside a tap stays allowed to play. */
  private audio: HTMLAudioElement | null = null;
  /** The last number given to something this window asked. */
  private intents = 0;
  private signOfLife: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly deps: ControllerDeps) {}

  state(): DeviceState {
    return this.current;
  }

  /** Must be called inside the tap: it starts the audio element before anything is awaited. */
  talk(): Promise<void> {
    if (this.current.kind === "starting" || this.current.kind === "holding") return Promise.resolve();
    const audio = (this.audio ??= this.deps.makeAudio());
    audio.autoplay = true;
    play(audio);
    const talk: Talk = { intent: this.nextIntent(), stream: null, leg: null, asked: false, endedMeanwhile: new Set() };
    this.talking = talk;
    this.set({ kind: "starting" });
    return this.start(talk, audio);
  }

  /** Stops the microphone and the sound first, then tells the server. */
  end(): void {
    if (this.current.kind === "starting" || this.current.kind === "holding") this.stop({ kind: "idle" });
  }

  /** Mutes or unmutes the microphone first, then tells the server. There is no mute before a session is held. */
  setMuted(muted: boolean): void {
    const state = this.current;
    if (state.kind !== "holding" || state.muted === muted) return;
    this.enableMicrophone(!muted);
    this.set({ ...state, muted });
    this.tell("session.intent", { sessionId: state.sessionId, seq: this.nextIntent(), action: muted ? "mute" : "unmute" } satisfies IntentInput);
  }

  /** What the server told the windows. Only what is about this window's own session does anything. */
  onSignal(signal: Signal): void {
    const state = this.current;
    if (signal.kind === "view") {
      const { view } = signal;
      if (view.phase.kind !== "ended") return;
      if (state.kind === "holding" && view.sessionId === state.sessionId) {
        // The server ended it and says why to every window; there is nothing to tell it.
        this.letGo({ kind: "idle" });
      } else if (state.kind === "starting") {
        // It may be the session of the Talk now starting, whose id the answer has not brought yet.
        this.talking?.endedMeanwhile.add(view.sessionId);
      }
      return;
    }
    // The voice was asked to mute. Never the other way round: only the user's own Unmute unmutes (M-1).
    if (state.kind !== "holding" || signal.sessionId !== state.sessionId || !signal.muted || state.muted) return;
    this.enableMicrophone(false);
    this.set({ ...state, muted: true });
  }

  /**
   * A Talk from the microphone to the held session. After each wait it checks that it is still the window's
   * Talk: End, or a failure, may have let it go meanwhile, and then whatever it was waiting for is not used.
   */
  private async start(talk: Talk, audio: HTMLAudioElement): Promise<void> {
    const current = (): boolean => this.talking === talk;

    let stream: MediaStream;
    try {
      stream = await this.deps.media.getUserMedia(MICROPHONE);
    } catch (error) {
      if (current()) this.letGo({ kind: "failed", message: microphoneSentence(error) });
      return;
    }
    if (!current()) {
      // End came while the device was still asking: the microphone it then gave goes straight back.
      for (const track of stream.getTracks()) track.stop();
      return;
    }
    talk.stream = stream;

    let offerSdp: string;
    try {
      talk.leg = this.deps.makeLeg();
      offerSdp = await talk.leg.offer({ stream, audio, onLost: () => this.lost(talk) });
    } catch (error) {
      // A leg that was closed meanwhile fails its offer for that reason alone.
      if (current()) {
        console.warn("[voice-pilot] the call's offer could not be made", error);
        this.letGo({ kind: "failed", message: COULD_NOT_START });
      }
      return;
    }
    if (!current()) return;

    let started: { sessionId: string; answerSdp: string };
    try {
      talk.asked = true;
      const input: StartInput = {
        holderId: this.deps.holderId,
        intent: talk.intent,
        client: this.deps.client,
        offerSdp,
        threadOnScreen: this.deps.threadOnScreen(),
        hostId: null,
      };
      started = await this.deps.rpc.call("session.start", input);
    } catch (error) {
      // After End the server refuses the Talk as ended, which is the ending that was asked for.
      // Otherwise the server refused it or could not be reached, and holds nothing that End could reach.
      if (current()) this.letGo({ kind: "failed", message: refusalSentence(error) });
      return;
    }
    if (!current()) {
      // AC-SE-1: the answer came after End. It is thrown away, and its session is ended by its own id, in
      // case the word to give the Talk up did not arrive before the session was made.
      this.tell("session.intent", { sessionId: started.sessionId, seq: this.nextIntent(), action: "end" } satisfies IntentInput);
      return;
    }
    if (talk.endedMeanwhile.has(started.sessionId)) {
      // Ended at the server before its answer arrived here (another window's Talk took over).
      this.letGo({ kind: "idle" });
      return;
    }

    try {
      await talk.leg.accept(started.answerSdp);
    } catch (error) {
      if (current()) {
        // The server made the session for this Talk, so it is told to give the Talk up.
        console.warn("[voice-pilot] the voice service's answer could not be taken", error);
        this.stop({ kind: "failed", message: COULD_NOT_START });
      }
      return;
    }
    if (!current()) return;

    this.set({ kind: "holding", sessionId: started.sessionId, muted: false });
    this.signOfLife = setInterval(() => void this.alive(started.sessionId), ALIVE_EVERY_MS);
  }

  /** The leg's connection failed. With no sound either way there is no session to hold on this device. */
  private lost(talk: Talk): void {
    if (this.talking !== talk) return;
    const message = this.current.kind === "holding" ? endingSentence("the connection was lost") : COULD_NOT_START;
    this.stop({ kind: "failed", message });
  }

  /**
   * The device stops, and only then is the server told (SE-5): a held session is ended by its id, and a Talk
   * that has none yet is given up by its number.
   */
  private stop(next: DeviceState): void {
    const state = this.current;
    const talk = this.talking;
    this.letGo(next);
    if (state.kind === "holding") {
      this.tell("session.intent", { sessionId: state.sessionId, seq: this.nextIntent(), action: "end" } satisfies IntentInput);
    } else if (talk?.asked === true) {
      this.tell("session.cancel", { holderId: this.deps.holderId, intent: talk.intent } satisfies CancelInput);
    }
  }

  /** Lets go of everything on the device and shows `next`. The server is told nothing: see `stop`. */
  private letGo(next: DeviceState): void {
    this.release();
    this.set(next);
  }

  /** The microphone first, then the sound, the leg and the sign of life. */
  private release(): void {
    const talk = this.talking;
    this.talking = null;
    for (const track of talk?.stream?.getTracks() ?? []) track.stop();
    if (this.audio !== null) {
      this.audio.pause();
      this.audio.srcObject = null;
    }
    talk?.leg?.close();
    if (this.signOfLife !== null) clearInterval(this.signOfLife);
    this.signOfLife = null;
  }

  /** Shows the server this window still holds the session, and lets go of a session the server no longer has. */
  private async alive(sessionId: string): Promise<void> {
    let live: boolean;
    try {
      ({ live } = await this.deps.rpc.call("session.alive", { sessionId }));
    } catch (error) {
      // One missed is not an ending. The server ends a session it stops hearing from, and says so.
      console.warn("[voice-pilot] session.alive did not reach the server", error);
      return;
    }
    if (live || this.current.kind !== "holding" || this.current.sessionId !== sessionId) return;
    this.letGo({ kind: "idle" });
  }

  /**
   * Tells the server what the device has already done. One that does not arrive changes nothing here: the
   * device has acted, and the server ends a session whose window it no longer hears from.
   */
  private tell(method: "session.intent" | "session.cancel", input: IntentInput | CancelInput): void {
    this.deps.rpc.call(method, input).catch((error: unknown) => console.warn(`[voice-pilot] ${method} did not reach the server`, error));
  }

  private enableMicrophone(enabled: boolean): void {
    for (const track of this.talking?.stream?.getAudioTracks() ?? []) track.enabled = enabled;
  }

  private nextIntent(): number {
    this.intents += 1;
    return this.intents;
  }

  private set(state: DeviceState): void {
    this.current = state;
    this.deps.onChange(state);
  }
}
