// The device's side of a session, one per window: the microphone, the sound connection, and Talk, End and Mute.
// The server decides what a session is; this decides what the device does, and does it first (SE-5, M-1).
// Everything it asks is numbered from one count and the server applies only the newest (P-9); nothing the
// server sends unmutes or starts anything; a start that fails leaves nothing open and shows one sentence (SE-3).
// AGENTS.md's Orientation table says the rest.
import type { CancelInput, IntentInput, StartInput } from "../shared/contract";
import { type Client, END_REASONS, type EndReason, type Signal } from "../shared/protocol";
import type { Sound } from "./sound";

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
  /** One sound connection for each Talk. */
  makeSound(): Sound;
  media: Pick<MediaDevices, "getUserMedia">;
  /** Calls `listener` whenever the page leaves the screen, until the function it returns is called. */
  onHidden(listener: () => void): () => void;
  /** Keeps the screen on, where the browser can, until the function it returns is called. */
  keepAwake(): () => void;
  /** This window's name for itself: a random id made once for each load of the window. */
  holderId: string;
  client: Client;
  /** The page stops when it leaves the screen (platform.ts): a session it holds ends there, and it keeps its screen on. */
  stopsWhenHidden: boolean;
  threadOnScreen(): string | null;
  onChange(state: DeviceState): void;
}

export const MESSAGES = {
  denied: "Voice Pilot needs the microphone. Allow it and tap Talk again.",
  noMicrophone: "There is no microphone to listen with.",
};

/** What a start that failed shows when there is no better sentence for it. */
const COULD_NOT_START = "Voice Pilot could not start.";

/** What a start shows when the server made the session and this window's sound connection did not come up. */
const COULD_NOT_CONNECT = "The sound could not connect from this window. Check the network and tap Talk again.";

/** What a phone shows for a Talk that was still starting when its page left the screen. */
const LEFT_THE_SCREEN = "Voice Pilot stopped because the app left the screen. Tap Talk again.";

/** How often the holding window shows the server it is still there. The server waits fifty seconds for it. */
export const ALIVE_EVERY_MS = 15_000;

/** How long a Talk whose sound did not connect waits for the server to say whether it ended the session, and why. */
export const REASON_WAIT_MS = 3_000;

/** What `session.screen` takes: the thread this window shows, numbered by the window. */
type ScreenInput = { sessionId: string; seq: number; threadId: string | null };

const MICROPHONE: MediaStreamConstraints = { audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } };

/** One Talk, from the tap until its session is let go. */
interface Talk {
  /** Its number among everything this window asks: its name at the server until it has a session id. */
  readonly intent: number;
  stream: MediaStream | null;
  /** Made and primed inside the tap, opened once the server answered. */
  readonly sound: Sound;
  /** Whether the server was asked for it. Only then is there anything to give up there. */
  asked: boolean;
  /** The sessions the server said had ended before the Talk's answer came, and why. One may be its own. */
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

/** Why a session ended, from an answer of the server's; null for none, and for a reason this version does not know. */
export function reasonOf(told: unknown): EndReason | null {
  return END_REASONS.find((reason) => reason === told) ?? null;
}

export class Controller {
  private current: DeviceState = { kind: "idle" };
  /** The Talk that is starting or whose session is held; null when the device holds nothing. */
  private talking: Talk | null = null;
  /** The last number given to something this window asked. */
  private intents = 0;
  private signOfLife: ReturnType<typeof setInterval> | null = null;
  /** Stops listening for the page leaving the screen: set on a phone, while a Talk is starting or held. */
  private unhide: (() => void) | null = null;
  /** Lets the screen go dark again: set on a phone while it holds a session, which a screen that locks would end. */
  private sleep: (() => void) | null = null;
  /** The session the server answered this window's last Talk with: the one whose ending is this window's own. */
  private session: string | null = null;
  /** Why that session ended; null while it has not, or while this window does not know. */
  private endedWhy: EndReason | null = null;
  /** How many Unmutes the user has tapped: a word of the server's from before the newest one is stale (M-1). */
  private unmutes = 0;
  /** The last number given to a report of the thread on screen. */
  private screens = 0;
  /** The newest report did not reach the server: the screen is told again with the next sign of life. */
  private screenOwed = false;

  constructor(private readonly deps: ControllerDeps) {}

  state(): DeviceState {
    return this.current;
  }

  /**
   * Why this window's last session ended: "ended by you" from the moment of the user's End, "the connection was
   * lost" when the window lost its sound connection, and the server's reason for that session once it says one. Null
   * before any session, while one is starting or held, after a start that failed, and until the server's word
   * arrives for a session it ended without this window hearing why. `onChange` is called when it changes.
   */
  ended(): EndReason | null {
    return this.endedWhy;
  }

  /**
   * Must be called inside the tap: it makes and starts the sound context before anything is awaited, since a
   * browser tab and the phone app play nothing from one that was started later.
   */
  talk(): Promise<void> {
    if (this.current.kind === "starting" || this.current.kind === "holding") return Promise.resolve();
    const sound = this.deps.makeSound();
    sound.prime();
    const talk: Talk = { intent: this.nextIntent(), stream: null, sound, asked: false, endedMeanwhile: new Map() };
    this.talking = talk;
    if (this.deps.stopsWhenHidden) this.unhide = this.deps.onHidden(() => this.hidden(talk));
    // The session before this one is done with: its ending is not this Talk's, and a late word of it changes nothing.
    this.session = null;
    this.endedWhy = null;
    this.set({ kind: "starting" });
    return this.start(talk);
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
   * sound go with it. That is no End of the user's: a held session is let go and the server told the connection
   * was lost, as when its sound connection fails. A Talk that is still starting has no session to call lost, and
   * is given up by its number, as a start that failed.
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

  /**
   * Tells the server which thread this window shows now, or that it shows none: called when the window comes to
   * hold a session and whenever its screen changes. Numbered upward, so that the server keeps only the newest
   * (P-9). A window that holds no session tells nothing. The screen only ever proposes a target (T-4). A report
   * that does not arrive would leave "the selected thread" at a thread the window no longer shows, so while it
   * is the newest it is owed, and `alive` tells the screen again.
   */
  screen(): void {
    const state = this.current;
    if (state.kind !== "holding") return;
    this.screens += 1;
    const seq = this.screens;
    this.screenOwed = false;
    const unheard = (): void => {
      if (seq === this.screens) this.screenOwed = true;
    };
    this.tell("session.screen", { sessionId: state.sessionId, seq, threadId: this.deps.threadOnScreen() }, unheard);
  }

  /** Mutes or unmutes the microphone first, then tells the server. There is no mute before a session is held. */
  setMuted(muted: boolean): void {
    const state = this.current;
    if (state.kind !== "holding" || state.muted === muted) return;
    this.enableMicrophone(!muted);
    if (!muted) this.unmutes += 1;
    const unmutes = this.unmutes;
    this.set({ ...state, muted });
    // An Unmute that did not reach the server leaves the session muted there, where every frame of the microphone
    // becomes silence: the window mutes again and says so, unless the user has tapped since.
    const unheard = muted ? undefined : () => this.muteHere(state.sessionId, unmutes);
    this.tell("session.intent", { sessionId: state.sessionId, seq: this.nextIntent(), action: muted ? "mute" : "unmute" } satisfies IntentInput, unheard);
  }

  /** What the server told the windows. Only what is about this window's own session does anything. */
  onSignal(signal: Signal): void {
    const state = this.current;
    if (signal.kind === "view") {
      const { view } = signal;
      if (view.phase.kind !== "ended") return;
      if (view.sessionId === this.session) {
        // The server ended it and says why to every window; there is nothing to tell it. A Talk whose sound is
        // still connecting ends here at once, and a window that had let the session go already (its own End, a
        // lost connection, a sound that could not connect) learns what the server made of it. Only "the connection
        // was lost" after a start that failed is no news: that is the server's word for the Talk this window gave up.
        if (state.kind !== "failed" || view.phase.reason !== "the connection was lost") this.endedAs(view.phase.reason);
      } else if (state.kind === "starting") {
        // It may be the session of the Talk now starting, whose id the answer has not brought yet.
        this.talking?.endedMeanwhile.set(view.sessionId, view.phase.reason);
      }
      return;
    }
    // The voice was asked to mute. Never the other way round: only the user's own Unmute unmutes (M-1). A thread
    // to show is the window's to show (overlay.tsx): the device does nothing with it.
    if (signal.kind === "mute" && signal.muted) this.muteHere(signal.sessionId, this.unmutes);
  }

  /** Mutes the session this window holds, when it is `sessionId` and the user has not unmuted since `unmutes` was read. */
  private muteHere(sessionId: string, unmutes: number): void {
    const state = this.current;
    if (state.kind !== "holding" || state.sessionId !== sessionId || state.muted || this.unmutes !== unmutes) return;
    this.enableMicrophone(false);
    this.set({ ...state, muted: true });
  }

  /**
   * A Talk from the microphone to the held session: the microphone, the server's answer (`session.start`), the
   * sound connection. After each wait it checks that it is still the window's Talk: End, or a failure, may have
   * let it go meanwhile, and then whatever it was waiting for is not used.
   */
  private async start(talk: Talk): Promise<void> {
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

    let started: { sessionId: string; ticket: string };
    try {
      talk.asked = true;
      const input: StartInput = {
        holderId: this.deps.holderId,
        intent: talk.intent,
        client: this.deps.client,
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
      // would leave a session open and paid for until the server misses this window. So the Talk is given up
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
    // Ended at the server before its answer arrived here (another window's Talk took over): the session is not
    // held, the device lets go, and the server, which ended it, is told nothing.
    const reason = talk.endedMeanwhile.get(started.sessionId);
    if (reason !== undefined) {
      this.endedAs(reason);
      return;
    }
    this.session = started.sessionId;

    // The window stays starting until the server said "ready" on the sound connection: until then no sound
    // flows either way (SE-6). End closes the sound, which ends the wait, and so does a view that says the
    // session ended (`onSignal`).
    try {
      await talk.sound.open({ stream, sessionId: started.sessionId, ticket: started.ticket, onLost: (code) => this.lost(talk, code) });
    } catch (error) {
      if (!current()) return;
      // This Talk can no longer come to hold: the microphone and the sound go now, not after the question below.
      for (const track of stream.getTracks()) track.stop();
      talk.sound.close();
      // The server may have ended the session meanwhile, which closes the socket too: a Talk elsewhere took
      // over, say. Its view can arrive after that close, or never, so the server is asked: a session it ended
      // did not fail to connect, and reads as that ending. "The connection was lost" is its word for this very
      // failure, and is no news.
      const reason = await this.whyEnded(started.sessionId);
      if (!current()) return;
      if (reason !== null && reason !== "the connection was lost") {
        this.endedAs(reason);
        return;
      }
      // The server made the session for this Talk, so it is told to give the Talk up: nobody ended it. If the
      // server ends it after all, its view replaces the sentence (`onSignal`).
      console.warn("[voice-pilot] the sound could not connect from this window", error);
      this.stop({ kind: "failed", message: COULD_NOT_CONNECT }, "failed");
      return;
    }
    if (!current()) return;

    this.set({ kind: "holding", sessionId: started.sessionId, muted: false });
    if (this.deps.stopsWhenHidden) this.sleep = this.deps.keepAwake();
    this.signOfLife = setInterval(() => void this.alive(started.sessionId), ALIVE_EVERY_MS);
    // The first sign of life at once, not an interval later: the server counts its fifty seconds from the Talk,
    // and a session that ended while the sound connected is let go here and now.
    void this.alive(started.sessionId);
    // The thread on screen as the session begins: "the selected thread" has a meaning from its first request on.
    this.screen();
  }

  /**
   * Why the server says the session ended; null when it has not ended, when the server gives no reason, and when
   * it cannot be asked or has not answered within REASON_WAIT_MS: a window whose sound failed may have no network.
   */
  private whyEnded(sessionId: string): Promise<EndReason | null> {
    return new Promise((resolve) => {
      const limit = setTimeout(() => resolve(null), REASON_WAIT_MS);
      this.deps.rpc
        .call("session.alive", { sessionId })
        .then((answer: { live?: unknown; reason?: unknown } | null) => (answer?.live === false ? reasonOf(answer.reason) : null))
        .catch((error: unknown) => {
          console.warn("[voice-pilot] session.alive did not reach the server", error);
          return null;
        })
        .then((reason) => {
          clearTimeout(limit);
          resolve(reason);
        });
    });
  }

  /**
   * The sound connection of a held session closed, with `code`. With no sound either way there is no session to
   * hold on this device. 1000 is the server's own close of a session it ended: the window lets go with no reason
   * of its own and tells the server nothing, and whoever shows the ending asks for the reason.
   */
  private lost(talk: Talk, code?: number): void {
    const state = this.current;
    if (this.talking !== talk || state.kind !== "holding") return;
    if (code === 1000) {
      this.letGo({ kind: "idle" });
      return;
    }
    // Otherwise the session is over, which this window knows before the server does. The server is told what
    // happened, so that it does not record an End the user never tapped.
    this.endedAs("the connection was lost");
    this.tell("session.intent", { sessionId: state.sessionId, seq: this.nextIntent(), action: "lost" } satisfies IntentInput);
  }

  /**
   * A phone's page left the screen, where bb's app stops its microphone and its sound. Until pausing is built
   * the session ends there, so that no window shows Listening for a microphone nobody hears: the device lets go
   * first, and the server is told the window is away. A Talk still starting is given up as a start that failed.
   */
  private hidden(talk: Talk): void {
    if (this.talking !== talk) return;
    const state = this.current;
    if (state.kind !== "holding") {
      this.stop({ kind: "failed", message: LEFT_THE_SCREEN }, "failed");
      return;
    }
    this.endedAs("the app stopped answering");
    this.tell("session.intent", { sessionId: state.sessionId, seq: this.nextIntent(), action: "away" } satisfies IntentInput);
  }

  /**
   * This window's session ended, for `reason`. Whatever of it is still open on the device is let go, and the
   * window is told once: of the idle state and the reason together (also in place of the sentence of a start
   * that failed), or of the reason alone when the device had let go before and the reason is news.
   */
  private endedAs(reason: EndReason): void {
    const news = this.endedWhy !== reason;
    this.endedWhy = reason;
    if (this.talking !== null || this.current.kind === "failed") this.letGo({ kind: "idle" });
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

  /** The microphone first, then the sound and the sign of life. */
  private closeDevice(): void {
    const talk = this.talking;
    this.talking = null;
    for (const track of talk?.stream?.getTracks() ?? []) track.stop();
    talk?.sound.close();
    this.unhide?.();
    this.unhide = null;
    this.sleep?.();
    this.sleep = null;
    if (this.signOfLife !== null) clearInterval(this.signOfLife);
    this.signOfLife = null;
    // A report owed was owed to the session let go here: the next session is told the screen as it begins.
    this.screenOwed = false;
  }

  /**
   * Shows the server this window still holds the session, and lets go of a session the server no longer has:
   * with the server's reason for its ending when the answer gives one, and with none otherwise. The answer also
   * says whether the server has the microphone muted: a mute by voice is told once, on a channel that can lose
   * it, so a window the server calls muted mutes here, unless the user has unmuted since this was asked. Nothing
   * unmutes from it (M-1).
   */
  private async alive(sessionId: string): Promise<void> {
    // A report of the screen that was lost goes again now, as the screen is by now: `screen` tells nothing unless a session is held.
    if (this.screenOwed) this.screen();
    const unmutes = this.unmutes;
    let answer: { live: boolean; muted?: boolean; reason?: unknown };
    try {
      answer = await this.deps.rpc.call("session.alive", { sessionId });
    } catch (error) {
      // One missed is not an ending. The server ends a session it stops hearing from, and says so.
      console.warn("[voice-pilot] session.alive did not reach the server", error);
      return;
    }
    const state = this.current;
    if (state.kind !== "holding" || state.sessionId !== sessionId) return;
    if (answer.live) {
      if (answer.muted === true) this.muteHere(sessionId, unmutes);
      return;
    }
    const reason = reasonOf(answer.reason);
    if (reason === null) this.letGo({ kind: "idle" });
    else this.endedAs(reason);
  }

  /**
   * Tells the server what the device has already done. One that does not arrive changes nothing here but what
   * `unheard` does: the device has acted, and the server ends a session whose window it no longer hears from.
   */
  private tell(method: "session.intent" | "session.cancel" | "session.screen", input: IntentInput | CancelInput | ScreenInput, unheard?: () => void): void {
    this.deps.rpc.call(method, input).catch((error: unknown) => {
      console.warn(`[voice-pilot] ${method} did not reach the server`, error);
      unheard?.();
    });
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
