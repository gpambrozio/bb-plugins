// The device's side of a session, one per window: the microphone, the call's leg, the audio element, and
// Talk, End and Mute. The server decides what a session is; this decides what the device does, and does it first.
//
// - Talk starts the audio element inside the tap, before anything is awaited: a browser tab and the phone app
//   play nothing from an element that was started later. Then the microphone, the leg's offer, the server's
//   answer to it (`session.start`), and the leg's connection. The window is starting until that connection is
//   up, whatever the server already says of the session: until then no sound flows either way (SE-6).
// - End and Mute act on the device and only then tell the server (SE-5, M-1), so that they hold whatever the
//   network does. A control that never arrives is the server's to notice: it ends a session whose window has
//   gone quiet (the sign of life below).
// - Everything this window asks is numbered from one count, a Talk included, and the server applies only the
//   newest (P-9). Until a Talk is answered its number is its only name, and End gives it up by that number
//   (`session.cancel`); an answer that comes after End is thrown away, and its session ended.
// - Nothing the server sends unmutes (M-1) or starts anything: a signal can only mute, or end what is held.
//
// A start that fails leaves nothing open on the device, and shows one sentence (SE-3): the microphone's, the
// server's own when the server refused, the one for a call that could not connect from this window, or a plain
// one. Whatever else is known goes to the console. A Talk the server was asked for is given up there, as a start
// that failed unless it was the user's End, so that a session made for it is not logged "ended by you".
//
// A session that was held and is over is no failure: the window is idle again, and `ended()` says why it ended.
// The window knows its own endings before the server says anything: "ended by you" at the user's End, and "the
// connection was lost" when this window lost the call itself or is going (`release`), which it tells the server
// as that and not as the user's End. The server's reason for that session, when it comes, has the last word.
import type { CancelInput, IntentInput, StartInput } from "../shared/contract";
import type { Client, EndReason, Signal } from "../shared/protocol";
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

/** What a start shows when the server made the call and this window's connection to it did not come up. */
const COULD_NOT_CONNECT = "The call could not connect from this window. Check the network and tap Talk again.";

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
  /** The sessions the server said had ended while the Talk was starting, and why. One may be its own. */
  readonly endedMeanwhile: Map<string, EndReason>;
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
 * The server's sentence for a Talk it refused, or null when the start failed some other way. The server refuses
 * a Talk that could not start with a sentence meant for the user (`server/rpc.ts`), and bb's app hands that on
 * as the error's message, with the refusal's code (bb 0.52.1, `useRpc().call`). Anything else (a crash in the
 * server, no network, an answer that never came) has no sentence to show, least of all its own.
 */
function refusalSentence(error: unknown): string | null {
  const { code, message } = (error ?? {}) as { code?: unknown; message?: unknown };
  if (code !== "conflict" || typeof message !== "string") return null;
  const sentence = message.trim();
  return sentence === "" ? null : sentence;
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
  /** The session this window's last Talk became, once it was held: the one whose ending is this window's own. */
  private session: string | null = null;
  /** Why that session ended; null while it has not, or while this window does not know. */
  private endedWhy: EndReason | null = null;
  /** How many Unmutes the user has tapped: a word of the server's from before the newest one is stale (M-1). */
  private unmutes = 0;

  constructor(private readonly deps: ControllerDeps) {}

  state(): DeviceState {
    return this.current;
  }

  /**
   * Why this window's last session ended: "ended by you" from the moment of the user's End, "the connection was
   * lost" when the window lost the call itself, and the server's reason for that session once it says one. Null
   * before any session, while one is starting or held, after a start that failed, and until the server's word
   * arrives for a session it ended without this window hearing why. `onChange` is called when it changes.
   */
  ended(): EndReason | null {
    return this.endedWhy;
  }

  /** Must be called inside the tap: it starts the audio element before anything is awaited. */
  talk(): Promise<void> {
    if (this.current.kind === "starting" || this.current.kind === "holding") return Promise.resolve();
    const audio = (this.audio ??= this.deps.makeAudio());
    audio.autoplay = true;
    play(audio);
    const talk: Talk = { intent: this.nextIntent(), stream: null, leg: null, asked: false, endedMeanwhile: new Map() };
    this.talking = talk;
    // The session before this one is done with: its ending is not this Talk's, and a late word of it changes nothing.
    this.session = null;
    this.endedWhy = null;
    this.set({ kind: "starting" });
    return this.start(talk, audio);
  }

  /**
   * Stops the microphone and the sound first, then tells the server. The window knows this ending without the
   * server's word, so `ended()` says "ended by you" from here on; what the server made of it may still correct it.
   */
  end(): void {
    if (this.current.kind !== "starting" && this.current.kind !== "holding") return;
    this.endedWhy = "ended by you";
    this.stop({ kind: "idle" }, "the user's End");
  }

  /**
   * The window's copy of the plugin is going (it was reloaded, disabled or removed), and the microphone and the
   * sound go with it. That is no End of the user's: a held session is let go and the server told the call was
   * lost, as when its connection fails. A Talk that is still starting has no session to call lost, and is given
   * up by its number, as a start that failed.
   */
  release(): void {
    const talk = this.talking;
    if (talk === null) return;
    if (this.current.kind === "holding") this.lost(talk);
    else this.stop({ kind: "idle" }, "failed");
  }

  /** Asks the server now, and not at the next sign of life, whether it still has the session this window holds. */
  check(): void {
    if (this.current.kind === "holding") void this.alive(this.current.sessionId);
  }

  /** Mutes or unmutes the microphone first, then tells the server. There is no mute before a session is held. */
  setMuted(muted: boolean): void {
    const state = this.current;
    if (state.kind !== "holding" || state.muted === muted) return;
    this.enableMicrophone(!muted);
    if (!muted) this.unmutes += 1;
    this.set({ ...state, muted });
    this.tell("session.intent", { sessionId: state.sessionId, seq: this.nextIntent(), action: muted ? "mute" : "unmute" } satisfies IntentInput);
  }

  /** What the server told the windows. Only what is about this window's own session does anything. */
  onSignal(signal: Signal): void {
    const state = this.current;
    if (signal.kind === "view") {
      const { view } = signal;
      if (view.phase.kind !== "ended") return;
      if (state.kind === "starting") {
        // It may be the session of the Talk now starting, whose id the answer has not brought yet.
        this.talking?.endedMeanwhile.set(view.sessionId, view.phase.reason);
      } else if (view.sessionId === this.session) {
        // The server ended it and says why to every window; there is nothing to tell it. A window that had let
        // the session go already (its own End, a lost connection) learns here what the server made of it.
        this.endedAs(view.phase.reason);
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
      if (!current()) return;
      const sentence = refusalSentence(error);
      if (sentence !== null) {
        // The server refused it, and holds nothing of it.
        this.letGo({ kind: "failed", message: sentence });
        return;
      }
      // Anything else can come after the server took the Talk (an answer lost on its way, or too late), and
      // would leave a call open and paid for until the server misses this window. So the Talk is given up
      // there, which does nothing where there is none.
      console.warn("[voice-pilot] the server did not start a session", error);
      this.stop({ kind: "failed", message: COULD_NOT_START }, "failed");
      return;
    }
    if (!current()) {
      // AC-SE-1: the answer came after End. It is thrown away, and its session is ended by its own id, in
      // case the word to give the Talk up did not arrive before the session was made.
      this.tell("session.intent", { sessionId: started.sessionId, seq: this.nextIntent(), action: "end" } satisfies IntentInput);
      return;
    }
    // Ended at the server before its answer arrived here (another window's Talk took over).
    if (this.endedBeforeHeld(talk, started.sessionId)) return;

    // The window stays starting until the leg's connection is up (SE-6). End closes the leg, which ends the wait.
    try {
      await talk.leg.accept(started.answerSdp);
    } catch (error) {
      if (current()) {
        // The server made the session for this Talk, so it is told to give the Talk up: nobody ended it.
        console.warn("[voice-pilot] the call could not connect from this window", error);
        this.stop({ kind: "failed", message: COULD_NOT_CONNECT }, "failed");
      }
      return;
    }
    if (!current()) return;
    // Or while the leg took the answer: the answer and the word of the take-over come moments apart.
    if (this.endedBeforeHeld(talk, started.sessionId)) return;

    this.session = started.sessionId;
    this.set({ kind: "holding", sessionId: started.sessionId, muted: false });
    this.signOfLife = setInterval(() => void this.alive(started.sessionId), ALIVE_EVERY_MS);
  }

  /**
   * Whether the server said the Talk's session had ended while the Talk was still starting. If so the session
   * is not held: the device lets go, and the server, which ended it, is told nothing.
   */
  private endedBeforeHeld(talk: Talk, sessionId: string): boolean {
    const reason = talk.endedMeanwhile.get(sessionId);
    if (reason === undefined) return false;
    this.endedAs(reason);
    return true;
  }

  /** The leg's connection failed. With no sound either way there is no session to hold on this device. */
  private lost(talk: Talk): void {
    if (this.talking !== talk) return;
    const state = this.current;
    if (state.kind !== "holding") {
      // A start that failed: the Talk is given up at the server like any other that got no further.
      console.warn("[voice-pilot] the call's connection failed before its session was held");
      this.stop({ kind: "failed", message: COULD_NOT_CONNECT }, "failed");
      return;
    }
    // The session was held and is over, which this window knows before the server does. The server is told
    // what happened, so that it does not record an End the user never tapped.
    this.endedAs("the connection was lost");
    this.tell("session.intent", { sessionId: state.sessionId, seq: this.nextIntent(), action: "lost" } satisfies IntentInput);
  }

  /**
   * This window's session ended, for `reason`. Whatever of it is still open on the device is let go, and the
   * window is told once: of the idle state and the reason together, or of the reason alone when the device had
   * let go before and the reason is news.
   */
  private endedAs(reason: EndReason): void {
    const news = this.endedWhy !== reason;
    this.endedWhy = reason;
    if (this.talking !== null) this.letGo({ kind: "idle" });
    else if (news) this.deps.onChange(this.current);
  }

  /**
   * The device stops, and only then is the server told (SE-5): a held session is ended by its id, and a Talk
   * that has none yet is given up by its number, with the word that it failed when the user did not end it.
   */
  private stop(next: DeviceState, why: "the user's End" | "failed"): void {
    const state = this.current;
    const talk = this.talking;
    this.letGo(next);
    if (state.kind === "holding") {
      this.tell("session.intent", { sessionId: state.sessionId, seq: this.nextIntent(), action: "end" } satisfies IntentInput);
    } else if (talk?.asked === true) {
      const given = { holderId: this.deps.holderId, intent: talk.intent };
      this.tell("session.cancel", (why === "failed" ? { ...given, reason: "failed" } : given) satisfies CancelInput);
    }
  }

  /** Lets go of everything on the device and shows `next`. The server is told nothing: see `stop`. */
  private letGo(next: DeviceState): void {
    this.closeDevice();
    this.set(next);
  }

  /** The microphone first, then the sound, the leg and the sign of life. */
  private closeDevice(): void {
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

  /**
   * Shows the server this window still holds the session, and lets go of a session the server no longer has. The
   * answer also says whether the server has the microphone muted: a mute by voice is told once, on a channel
   * that can lose it, so a window the server calls muted mutes here, unless the user has unmuted since this was
   * asked. Nothing unmutes from it (M-1).
   */
  private async alive(sessionId: string): Promise<void> {
    const unmutes = this.unmutes;
    let answer: { live: boolean; muted?: boolean };
    try {
      answer = await this.deps.rpc.call("session.alive", { sessionId });
    } catch (error) {
      // One missed is not an ending. The server ends a session it stops hearing from, and says so.
      console.warn("[voice-pilot] session.alive did not reach the server", error);
      return;
    }
    const state = this.current;
    if (state.kind !== "holding" || state.sessionId !== sessionId) return;
    if (!answer.live) {
      this.letGo({ kind: "idle" });
    } else if (answer.muted === true && !state.muted && this.unmutes === unmutes) {
      this.enableMicrophone(false);
      this.set({ ...state, muted: true });
    }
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
