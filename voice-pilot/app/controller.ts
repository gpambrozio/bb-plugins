/**
 * The voice session as this window sees it: one controller per window, so the palette command, the header
 * button, the Voice page and the toast share it, and it outlives navigation (the toast is an app overlay,
 * which also holds the call). Adapted from firstmate-voice's controller. The window tells the server which
 * thread is on its screen (for "this thread"), and shows a thread when the voice asks for one.
 *
 * Talk unlocks audio inside the tap, before anything is awaited (a browser tab and the mobile app play
 * nothing otherwise), asks for the microphone with echo cancellation, makes the offer, and lets the bb
 * server do the SDP exchange. Mute disables the microphone track; End tells the server, which hangs up.
 * The server asks for a renewal near the hour's cap and announces the end. In bb's mobile app, which is
 * suspended when it leaves the screen, leaving it pauses the session: the microphone and the call go, the
 * server keeps the session, and coming back makes a new leg on a new microphone stream (`session.resume`),
 * the way a renewal does; Resume does the same by hand when that fails. Talk also names the window's bb client
 * and, in bb's desktop app, its machine (`app/machine.ts`), where the server runs the voice hooks.
 *
 * In every client, the microphone itself is watched: a track that ends, or stays muted for `MIC_MUTED_PAUSE_MS`
 * (a phone call, another app's audio), pauses the session the same way, as an interruption, and coming back picks
 * it up. In bb shell (`app/platform.ts`), which keeps audio going off the screen, leaving the screen pauses
 * nothing; the shell is told the session's state, and the end of an interruption picks the session up while still
 * away, or else coming back does. Where the page has a Media Session, the lock screen and headphones show the
 * session and play, pause and hang up control it. Its `togglemicrophone` mutes; with the setting "Headphone mute
 * pauses the session" it pauses instead, holding the microphone so that the next press can pick the session up.
 * A pause the user asks for (that press, or the card's Pause) has the voice say "Pausing" on the call first
 * (`sayPausing`), and every call reports its audio to the debug log a few seconds in (`reportCallAudio`).
 */
import type { PluginRpcClient } from "@get-bb/plugin-sdk/app";

import type { rpcContract } from "../server";
import type { SessionSignal } from "../server/session";
import { ALIVE_EVERY_MS } from "../shared/channel";
import { SHELL_INTERRUPTION_EVENT, shellKeepsAudio, tellShell, voicePlatform, type ShellAudioState } from "./platform";
import { openLeg, type Leg, type LegPlayback, type RealtimeEvent, type SpeakingState } from "./webrtc";

type Rpc = PluginRpcClient<typeof rpcContract>;

export type VoicePhase = "idle" | "connecting" | "live" | "paused" | "resuming" | "ending";

export interface VoiceState {
  phase: VoicePhase;
  muted: boolean;
  speaking: SpeakingState;
  /** Why the last session ended, or why Talk failed, for the pill; null when there is nothing to say. */
  note: string | null;
  /** What the voice last opened in this window, for the session card; null when nothing yet. */
  opened: { label: string; ok: boolean } | null;
  /** Why the session is paused; null while it is not. */
  pausedBy: PauseKind | null;
}

const IDLE: VoiceState = { phase: "idle", muted: false, speaking: { user: false, voice: false }, note: null, opened: null, pausedBy: null };

/** Opens a web link from this window: true when bb took it. */
export type LinkOpener = (url: string) => boolean;

type WakeLock = { release(): Promise<void> };

/** How long the microphone may stay muted by the system (a call, another app's audio) before the session pauses. */
export const MIC_MUTED_PAUSE_MS = 3_000;

/** The longest the voice's "Pausing" may keep a paused session's call: it is let go then, said or not. */
export const PAUSE_CUE_MAX_MS = 2_500;
/** Once OpenAI says the cue's audio is over, a moment for the device to play the last of it. */
export const PAUSE_CUE_TAIL_MS = 250;
/** What the voice is asked to say as the user pauses: with no conversation, nothing else to go on. */
export const PAUSE_CUE_INSTRUCTIONS = 'Say exactly one word, "Pausing", calmly. Say nothing before or after it.';
/** How long into a call the window reports its audio to the debug log. */
export const CALL_AUDIO_REPORT_MS = 4_000;

/**
 * Why a session is paused: its microphone was taken (a call, another app's audio, the microphone gone), the user
 * tapped Pause, or bb left the screen.
 */
export type PauseKind = "interruption" | "away" | "user";

/** The page's window, where there is one: tests and older clients may have none. */
function pageWindow(): Window | null {
  return typeof window === "undefined" ? null : window;
}

/** The page's Media Session, where it has one. */
function mediaSession(): MediaSession | null {
  try {
    return (globalThis.navigator as Navigator | undefined)?.mediaSession ?? null;
  } catch {
    return null;
  }
}

export class VoiceController {
  private state: VoiceState = IDLE;
  private readonly listeners = new Set<() => void>();
  private rpc: Rpc | null = null;
  /** This window's bb machine, for the voice hooks; null until the overlay hands it over. */
  private machine: (() => Promise<string | null>) | null = null;
  /** Shows a thread in this window, when the voice asks; handed over by the overlay. */
  private navigate: ((threadId: string) => void) | null = null;
  /** Opens a link from this window, when the voice asks; handed over by the overlay. */
  private openLink: LinkOpener | null = null;
  /** The thread on this window's screen, as the overlay last said. */
  private focusedThread: string | null = null;
  /** Its title, once the overlay has read it, for the lock screen and the shell. */
  private focusedTitle: string | null = null;
  private sessionId: string | null = null;
  private stream: MediaStream | null = null;
  private leg: Leg | null = null;
  private audio: HTMLAudioElement | null = null;
  private wakeLock: WakeLock | null = null;
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  /**
   * Which Talk is current. Every await in a connection or a renewal checks it, so an End (or a new Talk)
   * while one is pending leaves that attempt to clean up its own microphone, leg and server session.
   */
  private attempt = 0;
  /** The pauses this window asked for whose "paused" has not come back yet, and how many it has asked for. */
  private readonly ownPauses = new Set<string>();
  private pauses = 0;
  /**
   * How many pauses and resumes this window has asked for in this session: each goes with its number, retries and
   * rollbacks too, and the server leaves one alone that comes after a newer one (`VoiceSession.inOrder`).
   */
  private intents = 0;
  /** The attempt whose microphone is held off until the server has the thread on screen (`holdForFocus`). */
  private micHeldFor: number | null = null;
  /** Numbers the changes of the thread on screen, in order; each report of it to the server carries its number. */
  private focusSeq = 0;
  /** The newest of those the server has acknowledged: the microphone is on only while it is the newest of all. */
  private focusAcked = 0;
  /** Takes the listeners off the current microphone track. */
  private readonly micWatch: (() => void)[] = [];
  private micMuteTimer: ReturnType<typeof setTimeout> | null = null;
  /** Starts the wait again for each watched track still muted: called when the user unmutes. */
  private readonly micRearm: (() => void)[] = [];
  /** What the shell was last told, so it hears each change once; null when it has heard of no session. */
  private toldShell: string | null = null;
  /** Whether this session's Media Session handlers are set, and the thread its metadata names. */
  private media: { title: string | null } | null = null;
  /** The owner's setting: a headphone mute press pauses the session instead of muting it. */
  private pressPauses = false;
  /** The microphone lost while this attempt's call was being made (`ended`: its track ended): the start pauses once live. */
  private lostWhileConnecting: { attempt: number; reason: string; ended: boolean } | null = null;
  /** The voice's "Pausing" under way on the paused session's last leg; `finish` lets that leg go. */
  private cue: { finish(how: string): void } | null = null;
  /**
   * bb's mobile app leaving the screen pauses a live session, unless bb shell keeps audio going, and coming back
   * picks up a paused one (a pause for an interruption too, in any client). A pause the user asked for waits for
   * their Resume.
   */
  private readonly onVisibility = () => {
    if (document.visibilityState === "hidden") {
      if (voicePlatform() !== "mobile" || shellKeepsAudio()) return;
      if (this.state.phase === "connecting") void this.end("bb left the screen");
      else if (this.state.phase === "live" || this.state.phase === "resuming") this.pause("bb left the screen");
    } else if (this.state.phase === "paused" && this.state.pausedBy !== "user") void this.resume();
    // Back on the screen: a pause or an end the window missed meanwhile is caught up now.
    else if (this.state.phase === "live" || this.state.phase === "paused") void this.beat();
  };
  /**
   * bb shell says an interruption (a call, another app's audio) began: a live session pauses for it, as when the
   * microphone watch sees one, which a muted session's watch cannot. When it is over, a session it paused is
   * picked up while still away.
   */
  private readonly onInterruption = (event: Event) => {
    const detail = (event as CustomEvent<{ ended?: unknown } | null>).detail;
    if (detail?.ended === false) {
      if (this.state.phase === "live") this.pause("a call or another app took the microphone", true, "interruption");
      return;
    }
    if (detail?.ended !== true) return;
    if (this.state.phase !== "paused" || this.state.pausedBy !== "interruption") return;
    // Off the screen, only where the shell keeps audio going: a new call started there without it (the owner's
    // setting off, or bb's own app) cannot be heard. bb coming back picks it up instead (astra review 2, pass 1,
    // finding 12).
    if (isHidden() && voicePlatform() === "mobile" && !shellKeepsAudio()) return;
    void this.resume();
  };

  /**
   * The page came back from the back-forward cache: the shell has dropped what it was told, so it is told again;
   * the server is asked where the session stands (astra review 2, pass 1, findings 6 and 11).
   */
  private readonly onPageShow = (event: Event) => {
    if (!(event as PageTransitionEvent).persisted) return;
    this.toldShell = null;
    this.outside();
    if (this.active) void this.beat();
  };

  /** The overlay hands its RPC client over once mounted; commands and buttons use it. */
  attach(rpc: Rpc, machine?: () => Promise<string | null>, navigate?: (threadId: string) => void, openLink?: LinkOpener): void {
    this.rpc = rpc;
    if (machine !== undefined) this.machine = machine;
    if (navigate !== undefined) this.navigate = navigate;
    if (openLink !== undefined) this.openLink = openLink;
  }

  /**
   * The overlay holding this controller mounted; the function it answers is its unmount. Once no overlay holds it
   * (the plugin turned off, removed or reloaded: a reload's new copy has a controller of its own), its call, its
   * microphone, its heartbeat and its headphone handlers go, and the server is told the session ended where it can
   * still hear. A headphone press's pause kept its microphone captured after a disable, with nothing left to let
   * it go but closing the page (astra review 2, pass 2, finding 29). An unmount followed at once by a mount (React's
   * own check) is no removal.
   */
  mounted(): () => void {
    this.mounts += 1;
    return () => {
      this.mounts -= 1;
      setTimeout(() => {
        if (this.mounts === 0) this.dispose();
      }, 0);
    };
  }

  private mounts = 0;

  private dispose(): void {
    const sessionId = this.sessionId;
    if (sessionId !== null) void this.rpc?.call("session.end", { sessionId, reason: "Voice Pilot stopped in the window holding the call" }).catch(() => null);
    if (this.active || this.stream !== null || this.leg !== null) this.teardown("Voice Pilot stopped in this window.");
  }

  /** The setting "Headphone mute pauses the session", as the overlay last read it. */
  setPressPauses(on: boolean): void {
    this.pressPauses = on;
  }

  /** The thread on this window's screen changed: the live session hears of it. */
  focus(threadId: string | null): void {
    if (threadId === this.focusedThread) return;
    this.focusedThread = threadId;
    this.focusedTitle = null;
    const focusSeq = ++this.focusSeq;
    // Until the server has this thread, "this thread" there is the one of before: the microphone is off meanwhile, so
    // nothing said now is taken as about it (astra review 2, pass 5, finding 40). The heartbeat tells it again.
    this.applyMic();
    this.outside();
    const sessionId = this.sessionId;
    // Paused or picking up too: the next call's tools act on the thread on screen from its first turn (astra
    // review 2, pass 1, finding 1).
    const { phase } = this.state;
    if (sessionId !== null && (phase === "connecting" || phase === "live" || phase === "paused" || phase === "resuming")) {
      void this.rpc
        ?.call("session.focus", { sessionId, threadId, focusSeq })
        .then(() => this.focusAcknowledged(sessionId, focusSeq))
        .catch(() => null);
    }
  }

  /** The server took report `focusSeq` of the thread on screen for session `sessionId`. */
  private focusAcknowledged(sessionId: string, focusSeq: number): void {
    if (sessionId !== this.sessionId || focusSeq <= this.focusAcked) return;
    this.focusAcked = focusSeq;
    this.applyMic();
  }

  /**
   * The microphone is on only while the session is live, not muted, its call's start is over (`holdForFocus`) and the
   * server has the thread on screen now: "stop this thread" said after a move it had not heard of once stopped the
   * thread of before (astra review 2, passes 4 and 5, findings 20 and 40).
   */
  private applyMic(): void {
    const on = this.state.phase === "live" && !this.state.muted && this.micHeldFor !== this.attempt && this.focusAcked >= this.focusSeq;
    for (const track of this.stream?.getAudioTracks() ?? []) track.enabled = on;
  }

  /** The title of a thread the overlay read: shown on the lock screen and told to the shell while it is on screen. */
  titled(threadId: string, title: string | null): void {
    if (threadId !== this.focusedThread || title === this.focusedTitle) return;
    this.focusedTitle = title;
    this.outside();
  }

  get snapshot(): VoiceState {
    return this.state;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private set(next: Partial<VoiceState>): void {
    this.state = { ...this.state, ...next };
    for (const listener of this.listeners) listener();
    this.outside();
  }

  /** What lives outside the page follows the state: bb shell, and the Media Session. */
  private outside(): void {
    this.tellShellState();
    this.syncMedia();
  }

  /** bb shell hears the session's state, mute and title whenever one changes; nothing where there is no shell. */
  private tellShellState(): void {
    const { phase } = this.state;
    const state: ShellAudioState["state"] | null =
      phase === "live" ? "live" : phase === "paused" || phase === "resuming" ? "paused" : phase === "connecting" ? null : "ended";
    if (state === null || (state === "ended" && this.toldShell === null)) return;
    // A press pause holds the microphone muted: the shell keeps the capture's mute, so the next press unmutes it.
    const muted = this.state.muted || this.holdsMic();
    // The shell refuses a report whose title is over its limit, mute and end included (astra review 2, pass 1,
    // finding 11).
    const message: ShellAudioState = { id: "voice-pilot", state, muted, title: shellTitle(this.focusedTitle) };
    const key = JSON.stringify(message);
    if (key === this.toldShell) return;
    this.toldShell = state === "ended" ? null : key;
    tellShell(message);
  }

  /** The lock screen and headphones: "Voice Pilot" and the thread on screen, with play, pause and hang up. */
  private syncMedia(): void {
    const session = mediaSession();
    if (session === null) return;
    try {
      if (!this.active) {
        if (this.media === null) return;
        this.media = null;
        session.metadata = null;
        session.playbackState = "none";
        for (const action of MEDIA_ACTIONS) setMediaAction(session, action, null);
        return;
      }
      if (this.media === null) {
        this.media = { title: null };
        setMediaAction(session, "play", () => this.mediaPlay());
        setMediaAction(session, "pause", () => this.mediaPause());
        setMediaAction(session, "hangup", () => void this.end("ended by you"));
        setMediaAction(session, "togglemicrophone", (details) => this.mediaToggleMicrophone(details));
        this.setMetadata(session);
      } else if (this.media.title !== this.focusedTitle) this.setMetadata(session);
      session.playbackState = this.state.phase === "live" && !this.state.muted ? "playing" : "paused";
    } catch {
      // A Media Session that refuses something leaves the session as it is.
    }
  }

  private setMetadata(session: MediaSession): void {
    const Metadata = (globalThis as { MediaMetadata?: typeof MediaMetadata }).MediaMetadata;
    this.media = { title: this.focusedTitle };
    if (typeof Metadata !== "function") return;
    session.metadata = new Metadata({ title: "Voice Pilot", ...(this.focusedTitle === null ? {} : { artist: this.focusedTitle }) });
  }

  /** Play: picks a paused session up, or unmutes. */
  private mediaPlay(): void {
    if (this.state.phase === "paused") void this.resume();
    else if (this.state.phase === "live" && this.state.muted) this.toggleMute();
  }

  /**
   * The page-wide microphone mute changed (`togglemicrophone`, `isActivating` false for muted): in bb shell, an
   * AirPods stem press or the shell holding the session's own mute; in a browser, its own mute controls, where it
   * calls this at all. The same mute as the Mute button, and never an interruption: the track's `mute` that comes
   * with it does not pause the session. A state the session is already in changes nothing; with no `isActivating`
   * it toggles.
   *
   * With "Headphone mute pauses the session" on, a mute of an unmuted session pauses it instead, as the Pause button
   * does, but holding the microphone (`pause`'s `hold`): WebKit calls this only while the page captures, so a
   * stopped microphone would never hear the next press, which unmutes and so picks the session up. An already
   * muted session (the Mute button, whose mute the shell echoes here) stays merely muted.
   */
  private mediaToggleMicrophone(details: MediaSessionActionDetails | undefined): void {
    const raw = (details as { isActivating?: unknown } | undefined)?.isActivating;
    const activating = typeof raw === "boolean" ? raw : null;
    if (this.state.phase === "paused") {
      if (this.holdsMic() && activating !== false) void this.resume();
      return;
    }
    if (this.state.phase !== "live") return;
    // A call with no state is a toggle.
    const muted = activating === null ? !this.state.muted : !activating;
    if (muted && !this.state.muted && this.pressPauses) this.pause("paused from your headphones", true, "user", true, true);
    else this.setMuted(muted);
  }

  /** Pause: mutes, as the Mute button does. */
  private mediaPause(): void {
    if (this.state.phase === "live" && !this.state.muted) this.toggleMute();
  }

  /** A session is up here: connecting, live, or paused while bb was off the phone's screen. */
  get active(): boolean {
    const { phase } = this.state;
    return phase === "connecting" || phase === "live" || phase === "paused" || phase === "resuming";
  }

  /** Talk, or End when a session is already up. */
  toggle(): void {
    if (this.active) void this.end("ended by you");
    else this.talk();
  }

  /** Must run inside the tap or key press: the audio element is started before anything is awaited. */
  talk(): void {
    if (this.active || this.state.phase === "ending") return;
    const rpc = this.rpc;
    if (rpc === null) {
      this.set({ note: "Voice Pilot is still loading. Try again in a moment." });
      return;
    }
    const audio = (this.audio ??= new Audio());
    audio.autoplay = true;
    const played = { refused: null as string | null };
    void audio.play().catch((error: unknown) => (played.refused = errorName(error)));
    this.set({ phase: "connecting", muted: false, note: null, opened: null, speaking: { user: false, voice: false } });
    this.attempt += 1;
    // From Talk on, not from live: bb's phone app leaving the screen while it connects ends the attempt, where a
    // listener added once live missed it and the session ran on until its heartbeat ran out (astra pass 2, 19).
    document.addEventListener("visibilitychange", this.onVisibility);
    pageWindow()?.addEventListener?.(SHELL_INTERRUPTION_EVENT, this.onInterruption);
    pageWindow()?.addEventListener?.("pageshow", this.onPageShow);
    this.lostWhileConnecting = null;
    this.intents = 0;
    void this.connect(rpc, audio, this.attempt, played);
  }

  private async connect(rpc: Rpc, audio: HTMLAudioElement, attempt: number, played: { refused: string | null }): Promise<void> {
    let stream: MediaStream | null = null;
    let leg: Leg | null = null;
    let made: string | null = null;
    const current = () => attempt === this.attempt && this.state.phase === "connecting";
    // Looked up beside the microphone prompt, so it adds no wait; a lookup that fails runs no hooks.
    const client = voicePlatform();
    const machine = client === "desktop" && this.machine !== null ? this.machine().catch(() => null) : Promise.resolve(null);
    /** This attempt's own microphone, leg and server session, whatever became of the controller since. */
    const abandon = async (reason: string) => {
      leg?.close();
      for (const track of stream?.getTracks() ?? []) track.stop();
      if (made !== null) await rpc.call("session.end", { sessionId: made, reason }).catch(() => null);
    };
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      if (!current()) return void (await abandon("ended while connecting"));
      // The controller holds the microphone and the leg from the moment they exist, so an End while the
      // server is still making the call lets them go at once (review pass 3).
      this.stream = stream;
      this.holdForFocus(stream, attempt);
      this.watchMic(stream, attempt);
      leg = await this.newLeg(stream, audio);
      if (!current()) return void (await abandon("ended while connecting"));
      this.leg = leg;
      // A start ends any other session, another device's included: an End during the lookup must stop it here
      // (astra review pass 2, finding 18).
      const hostId = await machine;
      if (!current()) return void (await abandon("ended while connecting"));
      const startedIn = this.focusedThread;
      const startedSeq = this.focusSeq;
      const started = await rpc.call("session.start", { sdp: leg.offer, hostId, client, threadId: startedIn });
      made = started.sessionId;
      if (!current()) return void (await abandon("ended while connecting"));
      this.sessionId = started.sessionId;
      this.focusAcknowledged(started.sessionId, startedSeq);
      await leg.accept(started.answerSdp);
      await leg.connected();
      if (!current()) return void (await abandon("ended while connecting"));
      await this.confirmFocus(rpc, started.sessionId, current);
      if (!current()) return void (await abandon("ended while connecting"));
      this.micHeldFor = null;
      this.set({ phase: "live" });
      this.applyMic();
      this.startBeat();
      // The microphone was lost while the call was being made (its track ended, or the system kept it muted):
      // the watch's pause could not take hold then, and the session went live and deaf (astra review 2, pass 1,
      // finding 4). It pauses now, as an interruption, and picks up on a new microphone.
      const lost = this.micLostSince(attempt, stream);
      if (lost !== null) return this.pause(lost, true, "interruption");
      this.reportCallAudio(leg, stream, audio, attempt, started.sessionId, "start", played, false);
      // Left the screen just as it connected: paused now, not at the heartbeat's end.
      if (voicePlatform() === "mobile" && !shellKeepsAudio() && document.visibilityState === "hidden") return this.pause("bb left the screen");
      await this.keepAwake(attempt);
    } catch (error) {
      // The server made the call but this side cannot hold it: hang it up now, not at the heartbeat's end.
      await abandon("the device could not connect");
      if (attempt === this.attempt) this.teardown(talkFailure(error));
    }
  }

  /**
   * Lets the microphone and the call go and keeps the session: the server is told (`tell`), unless it is
   * the one that paused it. A phone suspended before the word got out is paused there all the same, when its
   * heartbeat stops. `hold` keeps the microphone captured but switched off (a headphone press's pause, so the next
   * press reaches the page): nothing leaves the device, and there is no call.
   *
   * `cue` (a pause the user asked for) has the voice say "Pausing" first: the microphone is off at once, and the live
   * call's leg is kept until that has played (`sayPausing`); the server, told so, hangs the call up after it.
   */
  pause(reason: string, tell = true, kind: PauseKind = "away", hold = false, cue = false): void {
    const sessionId = this.sessionId;
    if (sessionId === null || (this.state.phase !== "live" && this.state.phase !== "resuming")) return;
    this.attempt += 1;
    const cueLeg = cue && this.state.phase === "live" ? this.leg : null;
    // The cue's leg and (unless held) its microphone, switched off now and let go once it has played.
    let cueStream: MediaStream | null = null;
    if (cueLeg !== null) {
      this.leg = null;
      if (!hold) {
        cueStream = this.stream;
        this.stream = null;
        for (const track of cueStream?.getAudioTracks() ?? []) track.enabled = false;
      }
    }
    this.release(hold, cueLeg !== null);
    this.set({ phase: "paused", pausedBy: kind, speaking: { user: false, voice: false }, note: null });
    // Still checked while paused: an end (or a resume elsewhere) the window misses would otherwise leave it paused,
    // a held microphone with it (astra review 2, pass 1, finding 6).
    this.startBeat();
    const cueing = cueLeg !== null && this.sayPausing(cueLeg, cueStream, sessionId);
    if (!tell) return;
    this.tellPaused(sessionId, reason, kind, cueing);
  }

  /**
   * Tells the server the session is paused here. The server's "paused" for it can come after bb is back and a
   * resume has begun: tagged, it is known as this pause's answer and leaves that resume alone (astra review pass 3,
   * finding 22). An interruption and the user's Pause pause a session in any client; leaving the screen, only the
   * phone's.
   */
  private tellPaused(sessionId: string, reason: string, kind: PauseKind, cue = false): void {
    const pauseId = `pause_${++this.pauses}`;
    this.ownPauses.add(pauseId);
    void this.rpc?.call("session.pause", { sessionId, reason, pauseId, kind, intent: ++this.intents, ...(cue ? { cue: true } : {}) }).catch(() => null);
  }

  /**
   * The voice says "Pausing" on the paused session's last leg, straight over its data channel (the quickest way to
   * the call, and the audio comes on the path already playing): what was under way is cut, and an out-of-band
   * response with no conversation (`input: []`) and no tools is asked for. The leg (and `stream`, a microphone not
   * held) is let go when OpenAI says the cue's audio is over, after `PAUSE_CUE_TAIL_MS`, when it is refused or cut,
   * or after `PAUSE_CUE_MAX_MS` at most, so the call cannot go on talking. Answers whether it was asked for.
   */
  private sayPausing(leg: Leg, stream: MediaStream | null, sessionId: string): boolean {
    const asked = Date.now();
    const times: { started: number | null; audio: number | null } = { started: null, audio: null };
    let responseId: string | null = null;
    let limit: ReturnType<typeof setTimeout> | null = null;
    let tail: ReturnType<typeof setTimeout> | null = null;
    let unwatch = () => undefined as unknown;
    const cue = {
      finish: (how: string) => {
        if (this.cue !== cue) return;
        this.cue = null;
        if (limit !== null) clearTimeout(limit);
        if (tail !== null) clearTimeout(tail);
        unwatch();
        leg.close();
        for (const track of stream?.getTracks() ?? []) track.stop();
        // Paused (or picking up, before the new leg plays): the audio element lets the closed leg go.
        if (this.audio !== null) this.audio.srcObject = null;
        const after = (at: number | null) => (at === null ? null : at - asked);
        const facts = { how, startedMs: after(times.started), audioMs: after(times.audio), endedMs: Date.now() - asked, hidden: isHidden() };
        void this.rpc?.call("session.report", { sessionId, what: "pause-cue", facts }).catch(() => null);
      },
    };
    this.cue = cue;
    unwatch = leg.watch((event) => {
      const response = event.response as { id?: unknown; status?: unknown; metadata?: { vp_cue?: unknown } | null } | undefined;
      const ours = responseId !== null && (event.response_id === responseId || event.response_id === undefined);
      if (event.type === "response.created" && response?.metadata?.vp_cue === "pausing" && typeof response.id === "string") {
        responseId = response.id;
        times.started = Date.now();
      } else if (event.type === "output_audio_buffer.started" && ours) times.audio ??= Date.now();
      else if (event.type === "output_audio_buffer.stopped" && ours) tail ??= setTimeout(() => cue.finish("said"), PAUSE_CUE_TAIL_MS);
      else if (event.type === "output_audio_buffer.cleared" && ours) cue.finish("cut off");
      else if (event.type === "response.done" && responseId !== null && response?.id === responseId && response.status !== "completed") cue.finish(`not said (${String(response.status)})`);
      else if (event.type === "error" && cueError(event)) cue.finish("refused");
    });
    // Whatever the voice was saying stops; a cancel with nothing under way is refused, harmlessly.
    leg.send({ type: "response.cancel", event_id: "cue_cancel" });
    leg.send({ type: "output_audio_buffer.clear", event_id: "cue_clear" });
    const sent = leg.send({
      type: "response.create",
      event_id: "cue_say",
      response: { conversation: "none", input: [], instructions: PAUSE_CUE_INSTRUCTIONS, tool_choice: "none", metadata: { vp_cue: "pausing" } },
    });
    if (!sent) {
      cue.finish("not sent: the data channel was closed");
      return false;
    }
    limit = setTimeout(() => cue.finish("let go at the limit"), PAUSE_CUE_MAX_MS);
    return true;
  }

  /**
   * The card's Pause: the session pauses as for any other reason (the microphone and the call go, the threads are
   * still followed, half an hour paused ends it), and only Resume picks it up, not bb coming back on the screen.
   */
  pauseByUser(): void {
    this.pause("paused by you", true, "user", false, true);
  }

  /**
   * Watches this attempt's microphone: a track that ends, or that the system keeps muted for `MIC_MUTED_PAUSE_MS`
   * (a phone call, another app's audio), pauses the session as an interruption. Without it, a call left the
   * session live and deaf. The Mute button disables the track, which mutes nothing here.
   */
  private watchMic(stream: MediaStream, attempt: number): void {
    for (const track of stream.getAudioTracks()) {
      if (typeof track.addEventListener !== "function") continue;
      const ended = () => this.micLost(attempt, "the microphone stopped", true);
      const muted = () => {
        this.clearMicMute();
        // The user's own mute, which bb shell holds as the capture's mute (a stem press, or the Mute button), is no
        // interruption: the session stays live, muted. The track's `mute` can come before the press says so, so the
        // wait checks again at its end.
        if (this.state.muted) return;
        this.micMuteTimer = setTimeout(() => {
          this.micMuteTimer = null;
          if (!this.state.muted && track.muted === true) this.micLost(attempt, "a call or another app took the microphone");
        }, MIC_MUTED_PAUSE_MS);
      };
      const unmuted = () => this.clearMicMute();
      track.addEventListener("ended", ended);
      track.addEventListener("mute", muted);
      track.addEventListener("unmute", unmuted);
      this.micWatch.push(() => {
        track.removeEventListener("ended", ended);
        track.removeEventListener("mute", muted);
        track.removeEventListener("unmute", unmuted);
      });
      // Handed over already muted (the system still holds the microphone): the same wait.
      if (track.muted === true) muted();
      // Unmuted by the user while the track stays muted: the mute was not only theirs (a call), so the same wait.
      this.micRearm.push(() => {
        if (track.muted === true) muted();
      });
    }
  }

  private clearMicMute(): void {
    if (this.micMuteTimer !== null) clearTimeout(this.micMuteTimer);
    this.micMuteTimer = null;
  }

  /**
   * The microphone was taken from this attempt: paused as an interruption, if it is still the current one. While
   * the call is still being made there is nothing to pause yet: it is kept, and the start pauses once live.
   */
  private micLost(attempt: number, reason: string, ended = false): void {
    this.clearMicMute();
    if (attempt !== this.attempt) return;
    if (this.state.phase === "connecting") this.lostWhileConnecting = { attempt, reason, ended };
    else this.pause(reason, true, "interruption");
  }

  /**
   * Why this attempt's microphone is gone, now that its call is up; null while it still captures. A track that
   * ended stays lost; one the system muted counts only while it still is: released before the call was up, its
   * interruption-ended had come and gone, and the pause left a working microphone behind Resume (astra review 2,
   * pass 2, finding 21).
   */
  private micLostSince(attempt: number, stream: MediaStream): string | null {
    const kept = this.lostWhileConnecting;
    this.lostWhileConnecting = null;
    const stillMuted = stream.getAudioTracks().some((track) => track.muted === true);
    if (kept !== null && kept.attempt === attempt && (kept.ended || stillMuted)) return kept.reason;
    if (stream.getAudioTracks().some((track) => track.readyState === "ended")) return "the microphone stopped";
    return null;
  }

  /**
   * The new call's microphone stays switched off until the server has the thread on screen (`confirmFocus`): the leg
   * carries audio as soon as it connects, and "stop this thread", said while a Talk connected after a move to another
   * thread, once stopped the thread of before (astra review 2, pass 4, finding 20). For attempt `attempt` only.
   */
  private holdForFocus(stream: MediaStream, attempt: number): void {
    this.micHeldFor = attempt;
    for (const track of stream.getAudioTracks()) track.enabled = false;
  }

  /**
   * Before a call goes live, the server has the newest thread on screen: a thread opened while a Talk connected once
   * reached the server only at the next heartbeat, and when telling it failed the call went live all the same (astra
   * review 2, passes 2 and 3, finding 20). Throws when the server cannot be told: the start ends, offering Talk again,
   * and a resume goes back to paused.
   * Asks until the server has the newest thread on screen, for as long as the start or the resume that asks is
   * `current`: one ended meanwhile once kept asking for ever, as bb answers for a session it no longer has (astra
   * review 2, pass 6, finding 47). A failure ends it only when its report is still the newest one unconfirmed: an
   * older report failing after a newer one was confirmed once ended a Talk on the right thread, and so did one whose
   * number a move's own report had already got confirmed (passes 6 and 7, finding 48).
   */
  private async confirmFocus(rpc: Rpc, sessionId: string, current: () => boolean): Promise<void> {
    while (current() && this.focusAcked < this.focusSeq) {
      const focusSeq = this.focusSeq;
      try {
        await rpc.call("session.focus", { sessionId, threadId: this.focusedThread, focusSeq });
      } catch (error) {
        // Not the newest, or already taken from another report of the same number (a move's own, sent beside this
        // one): nothing is lost (astra review 2, passes 6 and 7, finding 48).
        if (!current() || focusSeq < this.focusSeq || this.focusAcked >= focusSeq) continue;
        throw new Error(`bb could not be told which thread is on screen (${error instanceof Error ? error.message : String(error)}).`);
      }
      this.focusAcknowledged(sessionId, focusSeq);
    }
  }

  /** Back on the screen, or Resume tapped: a new microphone stream and leg for the paused session. */
  async resume(): Promise<void> {
    const rpc = this.rpc;
    const sessionId = this.sessionId;
    const audio = this.audio;
    if (rpc === null || sessionId === null || audio === null || this.state.phase !== "paused") return;
    // A press pause's microphone, still captured: the new leg takes it, with no second ask.
    const held = this.holdsMic() ? this.stream : null;
    // A "Pausing" still playing is cut: its leg goes before the new one comes.
    this.cue?.finish("picked up again");
    this.attempt += 1;
    const attempt = this.attempt;
    const played = { refused: null as string | null };
    void audio.play().catch((error: unknown) => (played.refused = errorName(error)));
    const pausedBy = this.state.pausedBy ?? "interruption";
    this.stopBeat();
    this.set({ phase: "resuming", note: null });
    const current = () => attempt === this.attempt && this.sessionId === sessionId && this.state.phase === "resuming";
    /** The server made the new call: a failure after it puts the session back to paused there. */
    let made = false;
    let stream: MediaStream | null = null;
    let leg: Leg | null = null;
    const drop = () => {
      leg?.close();
      // A held microphone a newer attempt took over is that attempt's now.
      if (stream !== this.stream) for (const track of stream?.getTracks() ?? []) track.stop();
    };
    try {
      stream = held ?? (await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }));
      // An obsolete Resume (a newer one since) neither holds nor releases anything but its own stream: it once took
      // the hold off the newer one, which went live with its microphone switched off (astra review 2, pass 5,
      // finding 41).
      if (!current()) return drop();
      this.holdForFocus(stream, attempt);
      this.stream = stream;
      this.watchMic(stream, attempt);
      leg = await this.newLeg(stream, audio);
      if (!current()) return drop();
      this.leg = leg;
      const resumedIn = this.focusedThread;
      const resumedSeq = this.focusSeq;
      const { answerSdp } = await rpc.call("session.resume", { sessionId, sdp: leg.offer, threadId: resumedIn, intent: ++this.intents, focusSeq: resumedSeq });
      made = true;
      this.focusAcknowledged(sessionId, resumedSeq);
      if (!current()) return drop();
      await leg.accept(answerSdp);
      await leg.connected();
      if (!current()) return;
      await this.confirmFocus(rpc, sessionId, current);
      if (!current()) return;
      this.micHeldFor = null;
      this.set({ phase: "live", pausedBy: null });
      this.applyMic();
      this.startBeat();
      this.reportCallAudio(leg, stream, audio, attempt, sessionId, "resume", played, held !== null);
      await this.keepAwake(attempt);
    } catch (error) {
      if (!current()) return drop();
      if (this.leg === leg) this.leg = null;
      if (this.stream === stream) this.stream = null;
      drop();
      // The server made the new call and took the session for live, but this device could not connect to it: the
      // session is paused there again, as it was, so the card's Resume is a real one and a desktop's session is not
      // ended at the heartbeat's end (astra review 2, pass 1, finding 5). Like every pause it is numbered, so arriving
      // after a later Resume it leaves that Resume's call alone (passes 2 and 3, findings 5 and 30).
      if (made) this.tellPaused(sessionId, "the device could not connect to the new call", pausedBy);
      const { live } = await rpc.call("session.alive", { sessionId, threadId: this.focusedThread, focusSeq: this.focusSeq }).catch(() => ({ live: true }));
      if (!current()) return;
      if (!live) this.teardown("Voice ended while bb was away.");
      else {
        this.set({ phase: "paused", pausedBy, note: `Could not pick the session up: ${talkFailure(error).replace(/^Voice could not start: /u, "")} Tap Resume to try again.` });
        this.startBeat();
      }
    }
  }

  /**
   * The call's side of this window: the heartbeat, the leg, the microphone, the audio and the wake lock. With
   * `holdMic`, the microphone stays captured, switched off (`holdMic`); with `keepAudio`, the audio element keeps
   * playing the leg a pause's "Pausing" was handed (`sayPausing`).
   */
  private release(holdMic = false, keepAudio = false): void {
    // A "Pausing" still playing when the session ends or a call is let go: cut.
    this.cue?.finish("cut: the session went on without it");
    this.stopBeat();
    this.unwatchMic();
    this.leg?.close();
    this.leg = null;
    if (holdMic && this.stream !== null) this.holdMic(this.stream);
    else this.stopMic();
    // The cue's leg still plays into the audio element; it lets it go itself.
    if (this.audio !== null && !keepAudio) this.audio.srcObject = null;
    void this.wakeLock?.release().catch(() => undefined);
    this.wakeLock = null;
  }

  private unwatchMic(): void {
    for (const unwatch of this.micWatch.splice(0)) unwatch();
    this.micRearm.splice(0);
    this.clearMicMute();
  }

  private stopMic(): void {
    for (const track of this.stream?.getTracks() ?? []) track.stop();
    this.stream = null;
  }

  /**
   * Keeps a press pause's microphone captured and switched off, so WebKit still hands the page the next press: its
   * tracks are disabled (nothing is sent, and there is no leg to send on) and their `mute`, the capture's mute the
   * shell holds, is no interruption. A track that ends lets the hold go: the session stays paused for Resume.
   */
  private holdMic(stream: MediaStream): void {
    for (const track of stream.getAudioTracks()) {
      track.enabled = false;
      if (typeof track.addEventListener !== "function") continue;
      const ended = () => {
        if (this.stream !== stream || !this.holdsMic()) return;
        this.unwatchMic();
        this.stopMic();
        this.outside();
      };
      track.addEventListener("ended", ended);
      this.micWatch.push(() => track.removeEventListener("ended", ended));
    }
  }

  /** Paused with the microphone held (a headphone press's pause): the next press picks the session up. */
  private holdsMic(): boolean {
    return this.state.phase === "paused" && this.stream !== null;
  }

  /**
   * A few seconds into a call (a start or a resume), what the device does with its audio, for the debug log: whether
   * the page is hidden, whether the audio element plays, and the leg's packets and audio energy each way. A resume
   * made while bb shell was in the background once connected, and OpenAI spoke into it, with nothing heard: this says
   * which way the audio stopped next time.
   */
  private reportCallAudio(leg: Leg, stream: MediaStream, audio: HTMLAudioElement, attempt: number, sessionId: string, why: "start" | "resume" | "renew", played: { refused: string | null }, heldMic: boolean): void {
    const hiddenAtStart = isHidden();
    setTimeout(() => {
      if (attempt !== this.attempt || this.leg !== leg || this.state.phase !== "live") return;
      void (async () => {
        const track = stream.getAudioTracks()[0];
        const facts: Record<string, string | number | boolean | null> = {
          why,
          heldMic,
          hiddenAtStart,
          hidden: isHidden(),
          muted: this.state.muted,
          playRefused: played.refused,
          // The play of the stream the leg attached, which is the one that matters: the earlier play was of no
          // stream yet (astra review 2, pass 1, finding 13).
          ...legPlayback(leg.playback()),
          audioPaused: typeof audio.paused === "boolean" ? audio.paused : null,
          audioReadyState: typeof audio.readyState === "number" ? audio.readyState : null,
          micEnabled: track?.enabled ?? null,
          micMuted: track?.muted ?? null,
          micState: track?.readyState ?? null,
        };
        Object.assign(facts, legAudioStats(await leg.stats()));
        void this.rpc?.call("session.report", { sessionId, what: "call-audio", facts }).catch(() => null);
      })();
    }, CALL_AUDIO_REPORT_MS);
  }

  private newLeg(stream: MediaStream, audio: HTMLAudioElement, microphone = true): Promise<Leg> {
    return openLeg({
      stream,
      audio,
      microphone,
      onSpeaking: (speaking) => this.set({ speaking: { ...this.state.speaking, ...speaking } }),
      onFailed: () => {
        if (this.state.phase !== "live") return;
        // A phone call can mute the microphone and fail the peer together (bb shell's contract): within the mute's
        // wait that once ended the session, with nothing left to pick up (astra review 2, pass 3, finding 32). It is
        // an interruption, and picks up as one.
        if (this.micInterrupted()) this.pause("a call or another app took the microphone", true, "interruption");
        else void this.end("the audio connection dropped");
      },
    });
  }

  /** Whether the system holds the microphone now (muted by it, not by the user, or ended): an interruption. */
  private micInterrupted(): boolean {
    if (this.state.muted && this.micMuteTimer === null) return false;
    return this.micMuteTimer !== null || (this.stream?.getAudioTracks().some((track) => track.muted === true || track.readyState === "ended") ?? false);
  }

  private startBeat(): void {
    this.stopBeat();
    this.heartbeat = setInterval(() => void this.beat(), ALIVE_EVERY_MS);
  }

  private stopBeat(): void {
    if (this.heartbeat !== null) clearInterval(this.heartbeat);
    this.heartbeat = null;
  }

  /**
   * Tells the server this window still holds the session, and follows where the server says it stands: a signal
   * lost while bb's link was down (a phone suspended, say) once left the two apart (astra review 2, pass 1,
   * finding 6). A session the server no longer has is over here too; one it paused, that is live here, pauses; one
   * paused here, that the server still takes for live, is paused there again.
   */
  private async beat(): Promise<void> {
    const sessionId = this.sessionId;
    if (sessionId === null || this.rpc === null) return;
    const phase = this.state.phase;
    const attempt = this.attempt;
    try {
      const focusSeq = this.focusSeq;
      const { live, paused, pausedFor } = await this.rpc.call("session.alive", { sessionId, threadId: this.focusedThread, muted: this.state.muted, focusSeq });
      // The heartbeat carries the thread on screen too: taken, it is acknowledged like a focus report.
      if (live) this.focusAcknowledged(sessionId, focusSeq);
      // Only on the state the question was asked in, and with no pause or resume since: the phase alone came back the
      // same after a pause and a resume, and a "paused" from before them closed the resume's new call (astra review 2,
      // pass 2, finding 6).
      if (this.sessionId !== sessionId || this.state.phase !== phase || this.attempt !== attempt) return;
      if (!live) this.teardown("The voice session ended.");
      else if (paused === true && phase === "live") {
        // Paused as the server paused it: an absence pause (a phone suspended before it could say it left) is picked
        // up on this same return to the screen, whose visibility event has already run; a pause of the user's waits
        // for their Resume (finding 22).
        this.pause("paused while this window was out of touch", false, pausedFor ?? "away");
        this.pickUpIfBack();
      } else if (paused === false && phase === "paused" && this.cue === null) this.tellPaused(sessionId, "paused here while bb's link was down", this.state.pausedBy ?? "interruption");
    } catch {
      // A missed beat is not an end; the server ends a session it stops hearing from.
    }
  }

  /**
   * A pause the server made for this window's absence (a phone suspended before it said it left), learned while the
   * window is on its screen, by the heartbeat or by the server's signal: picked up now, as coming back would have.
   * A pause of the user's waits for their Resume; one for an interruption, for the interruption's end.
   */
  private pickUpIfBack(): void {
    if (this.state.phase === "paused" && this.state.pausedBy === "away" && !isHidden()) void this.resume();
  }

  /** The screen stays on while talking, where the device allows it; nothing breaks where it does not. */
  private async keepAwake(attempt: number): Promise<void> {
    if (voicePlatform() === "desktop") return;
    try {
      const nav = navigator as unknown as { wakeLock?: { request(type: "screen"): Promise<WakeLock> } };
      const lock = (await nav.wakeLock?.request("screen")) ?? null;
      // Ended while the lock was being granted: let it go rather than hold the screen on for nothing.
      if (attempt !== this.attempt) void lock?.release().catch(() => undefined);
      else this.wakeLock = lock;
    } catch {
      // No wake lock here; the session works without it.
    }
  }

  toggleMute(): void {
    this.setMuted(!this.state.muted);
  }

  /**
   * Mutes or unmutes the microphone (the track is disabled, which fires no `mute`); nothing when already so. An
   * unmute while a track is still muted by the system starts the interruption wait: that mute was not the user's.
   */
  private setMuted(muted: boolean): void {
    if (muted === this.state.muted) return;
    this.set({ muted });
    // While the server does not have the thread on screen, the microphone stays off whatever the button says.
    this.applyMic();
    if (!muted) for (const rearm of this.micRearm) rearm();
  }

  async end(reason: string): Promise<void> {
    if (!this.active) return;
    const sessionId = this.sessionId;
    const attempt = this.attempt;
    this.set({ phase: "ending" });
    // The microphone stops and the leg closes now, not once bb answers: a stalled answer once left the
    // microphone feeding OpenAI after End (review pass 3). The server hangs the call up when it hears.
    this.release();
    if (sessionId !== null) await this.rpc?.call("session.end", { sessionId, reason }).catch(() => null);
    // The server's "ended" signal can arrive first and a new Talk begin before this answer does: that new
    // session is not this End's to tear down.
    // It says why it ended, as the server's own "ended" does, so the pill stays to offer Talk again.
    if (attempt === this.attempt) this.teardown(`Voice ended: ${reason}.`);
  }

  /** What the server said on the session channel. */
  onSignal(signal: SessionSignal): void {
    if (signal.sessionId !== this.sessionId) return;
    if (signal.type === "renew") void this.renew();
    else if (signal.type === "open") {
      this.navigate?.(signal.threadId);
      const ok = this.navigate !== null;
      if (signal.label !== undefined) this.set({ opened: { label: signal.label, ok } });
      // The voice says it showed the thread only once this window says so (astra review 2, pass 3, finding 27).
      void this.rpc?.call("session.opened", { sessionId: signal.sessionId, openId: signal.openId, ok }).catch(() => null);
    } else if (signal.type === "open-link") {
      let ok = false;
      try {
        ok = this.openLink?.(signal.url) ?? false;
      } catch {
        ok = false;
      }
      this.set({ opened: { label: signal.label, ok } });
      // The voice says it opened only once this window says so (astra review 2, pass 2, finding 27).
      void this.rpc?.call("session.opened", { sessionId: signal.sessionId, openId: signal.openId, ok }).catch(() => null);
    } else if (signal.type === "mute") {
      // The voice was asked to mute: the same mute as the Mute button, and never an unmute. The server waits to
      // hear the microphone is off before the voice says so.
      if (this.state.phase === "live" && !this.state.muted) this.toggleMute();
      const muted = this.state.phase === "live" && this.state.muted;
      void this.rpc?.call("session.muted", { sessionId: signal.sessionId, muted }).catch(() => null);
    } else if (signal.state === "paused") {
      // The answer to a pause this window made is not news; a pause of the server's own still pauses.
      if (signal.pauseId !== undefined && this.ownPauses.delete(signal.pauseId)) return;
      // With the server's kind, and the same rule as the heartbeat's: this signal can come just as the window is back,
      // after the visibility event that would have picked it up (astra review 2, pass 3, finding 22).
      this.pause(signal.reason ?? "paused", false, signal.kind ?? "away");
      this.pickUpIfBack();
    }
    else if (signal.state === "ended") this.teardown(signal.reason === undefined ? "The voice session ended." : `Voice ended: ${signal.reason}.`);
  }

  /**
   * A second leg on the same microphone for the server's new call. The server retires the old call only once
   * this side says the new leg connected (`session.renewed`); when it cannot, the session ends here and now
   * rather than living on with no audio.
   */
  private async renew(): Promise<void> {
    const rpc = this.rpc;
    const sessionId = this.sessionId;
    const audio = this.audio;
    const stream = this.stream;
    const attempt = this.attempt;
    if (rpc === null || sessionId === null || audio === null || stream === null || this.state.phase !== "live") return;
    let next: Leg | null = null;
    const current = () => attempt === this.attempt && this.sessionId === sessionId && this.state.phase === "live";
    try {
      // The old leg keeps the microphone until the switch: one leg hears each word, never both (astra review 2, pass 5,
      // finding 42); what is said meanwhile goes to the new call through the server.
      next = await this.newLeg(stream, audio, false);
      const { answerSdp } = await rpc.call("session.renew", { sessionId, sdp: next.offer });
      await next.accept(answerSdp);
      await next.connected();
      if (!current()) {
        next.close();
        return;
      }
      await rpc.call("session.renewed", { sessionId });
      // The session may have ended, and a new Talk begun, while the acknowledgement was on its way: then
      // this renewal's leg is obsolete, and it closes only itself.
      if (!current()) {
        next.close();
        return;
      }
      const old = this.leg;
      this.leg = next;
      old?.close();
      await next.useMicrophone(true);
      // Each connected leg is reported, a renewal's too (astra review 2, pass 1, finding 13).
      this.reportCallAudio(next, stream, audio, attempt, sessionId, "renew", { refused: null }, false);
    } catch {
      next?.close();
      if (current()) await this.end("the renewal could not connect");
    }
  }

  private teardown(note: string): void {
    this.attempt += 1;
    document.removeEventListener("visibilitychange", this.onVisibility);
    pageWindow()?.removeEventListener?.(SHELL_INTERRUPTION_EVENT, this.onInterruption);
    pageWindow()?.removeEventListener?.("pageshow", this.onPageShow);
    this.release();
    this.sessionId = null;
    this.set({ ...IDLE, note });
  }

  dismiss(): void {
    this.set({ note: null });
  }
}

const MEDIA_ACTIONS = ["play", "pause", "hangup", "togglemicrophone"] as const;

/** Sets or clears one Media Session action; one the browser does not know (`hangup`, `togglemicrophone`) is skipped. */
function setMediaAction(session: MediaSession, action: (typeof MEDIA_ACTIONS)[number], handler: MediaSessionActionHandler | null): void {
  try {
    session.setActionHandler(action as MediaSessionAction, handler);
  } catch {
    // Not an action this browser knows.
  }
}

/** The longest title bb shell takes in a report; a longer one makes it refuse the whole report. */
export const SHELL_TITLE_MAX = 200;

/** The title the shell is told: the thread on screen, cut to what the shell takes, or "Voice Pilot". */
export function shellTitle(title: string | null): string {
  const text = title?.trim() || "Voice Pilot";
  return text.length > SHELL_TITLE_MAX ? `${text.slice(0, SHELL_TITLE_MAX - 1)}…` : text;
}

/** What the leg's own play of its stream did, for the debug log. */
function legPlayback(playback: LegPlayback): Record<string, string | boolean | null> {
  return { trackPlayed: playback.played, trackPlayRefused: playback.refused };
}

/** Whether the page is off the screen; false where there is no document. */
function isHidden(): boolean {
  return typeof document !== "undefined" && document.visibilityState === "hidden";
}

function errorName(error: unknown): string {
  const name = (error as { name?: unknown } | null)?.name;
  return typeof name === "string" ? name.slice(0, 60) : "Error";
}

/** An error OpenAI sent about the cue's own request. */
function cueError(event: RealtimeEvent): boolean {
  return (event.error as { event_id?: unknown } | undefined)?.event_id === "cue_say";
}

/** The leg's audio each way, from its statistics: packets, and the energy of what was played and captured. */
export function legAudioStats(report: RTCStatsReport | null): Record<string, number | null> {
  const facts: Record<string, number | null> = {};
  const num = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? Math.round(value * 1000) / 1000 : null);
  if (report === null) return { stats: null };
  report.forEach((stat: { type?: unknown; kind?: unknown; [key: string]: unknown }) => {
    if (stat.kind !== undefined && stat.kind !== "audio") return;
    if (stat.type === "inbound-rtp") {
      facts.inPackets = num(stat.packetsReceived);
      facts.inSamples = num(stat.totalSamplesReceived);
      facts.inEnergy = num(stat.totalAudioEnergy);
      facts.inLevel = num(stat.audioLevel);
    } else if (stat.type === "outbound-rtp") {
      facts.outPackets = num(stat.packetsSent);
    } else if (stat.type === "media-source") {
      facts.micEnergy = num(stat.totalAudioEnergy);
      facts.micLevel = num(stat.audioLevel);
    }
  });
  return facts;
}

/** A sentence for the pill when Talk fails. */
export function talkFailure(error: unknown): string {
  const name = (error as { name?: unknown } | null)?.name;
  if (name === "NotAllowedError") return "Voice Pilot needs the microphone. Allow it and tap Talk again.";
  if (name === "NotFoundError") return "There is no microphone to listen with.";
  const message = error instanceof Error ? error.message : String(error);
  return `Voice could not start: ${message}`;
}

/** The window's one controller. */
export const voice = new VoiceController();
