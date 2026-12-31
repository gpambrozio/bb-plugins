// The window's holder: its one Controller, what the window knows of the session, and the card in bb's toast stack.
//
// bb mounts the overlay once in every window, whatever page is open. It makes the Controller when it mounts and
// lets its session go when it goes (the plugin was reloaded, disabled or removed), since the microphone and the
// sound are this copy's: the server is told the call was lost, which is no End of the user's. What the window
// knows is kept at module level, one for each load of the plugin, so that the Voice page, the header's button and
// the palette's command act on the same Controller.
//
// Of what the server says, only what is about this window's own session is kept: another window's session, or a
// late word of a session this window held before, changes nothing here.
//
// The card is never put away between two things it says: bb's stack drops a card that is shown again while it is
// being dismissed. So an ending is shown in place, and a session the server no longer has, with no word of why,
// reads "Voice ended." in place until the session log gives the reason.
//
// The card is a toast in bb's own stack (the `sonner` bb hands its plugins): it does not time out, and while the
// window is starting or holding a session it cannot be put away (SE-2). Its row of buttons is drawn by bb, outside
// this plugin's part of the page, so the row brings the plugin's scope for its styles, and it reads the holder
// itself: bb keeps what a toast showed in its notification list, and a row left there must not act on a state
// that is gone.
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { useRealtime, useRealtimeConnectionState, useRpc } from "@get-bb/plugin-sdk/app";

import { usePortalScopeProps } from "@/lib/portal-scope";

import type { rpcContract } from "../shared/contract";
import { type EndReason, EndReasonSchema, SESSION_CHANNEL, type SessionView, SessionViewSchema, type Signal, SignalSchema } from "../shared/protocol";
import { type Card, type CardControls, CardRow, type VoiceState, cardOf } from "./card";
import { Controller, type ControllerDeps, type DeviceState } from "./controller";
import { windowClient } from "./platform";
import { makeLeg } from "./webrtc";

type RpcContract = typeof rpcContract;

/** What a Controller reaches the device through. */
export type Device = Pick<ControllerDeps, "makeLeg" | "media" | "makeAudio">;

/** This load's own id. A reload mounts the new copy before the old one unmounts, and neither may pass for the other. */
const LOAD_ID = `${Math.random().toString(36).slice(2, 10)}${Math.random().toString(36).slice(2, 10)}`;

/** This window's name for itself at the server. */
export const HOLDER_ID = `window-${LOAD_ID}`;

/** The card's id in bb's toast stack: showing it again with the same id changes it in place. */
export const CARD_ID = `voice-pilot-card-${LOAD_ID}`;

const NOTHING: VoiceState = { device: { kind: "idle" }, ended: null, view: null, gone: null };

/** The window's Controller, while the overlay is mounted. */
let controller: Controller | null = null;
let state: VoiceState = NOTHING;
/** The session this window's device holds or last held. */
let ownSession: string | null = null;
const listeners = new Set<() => void>();

/** Shows `next` to whoever draws the state, when anything of it changed. */
function show(next: VoiceState): void {
  if (next.device === state.device && next.ended === state.ended && next.view === state.view && next.gone === state.gone) return;
  state = next;
  for (const listener of listeners) listener();
}

/**
 * What the window knows once its device does `device` and its Controller gives `word` as the reason its last
 * session ended. The Controller has no reason for a session the server turned out not to have any more (its sign
 * of life was answered "not live"): that session is `gone` until the log gives its reason.
 */
function known(before: VoiceState, device: DeviceState, word: EndReason | null, view: SessionView | null): VoiceState {
  if (device.kind !== "idle") return { device, ended: null, view, gone: null };
  if (word !== null) return { device, ended: word, view, gone: null };
  if (before.device.kind === "holding") return { device, ended: null, view, gone: { sessionId: before.device.sessionId } };
  // The device did nothing new: what the log said of a session that was gone, or that it is still asked, stands.
  return { device, ended: before.ended, view, gone: before.gone };
}

/** Reads the Controller again. */
function sync(view = state.view): void {
  const device = controller?.state() ?? NOTHING.device;
  if (device.kind === "holding") ownSession = device.sessionId;
  show(known(state, device, controller?.ended() ?? null, view));
}

/**
 * Whether a view is about this window's own session. While the device holds a session, that one alone; otherwise
 * a session this window is named the holder of (a Talk that is starting has no id here yet), or the one it held last.
 */
function own(view: SessionView): boolean {
  const { device } = state;
  if (device.kind === "holding") return view.sessionId === device.sessionId;
  return view.holderId === HOLDER_ID || view.sessionId === ownSession;
}

/** What the server told the windows. The Controller acts on what is about its own session, and only that is kept. */
function heard(signal: Signal): void {
  controller?.onSignal(signal);
  sync(signal.kind === "view" && own(signal.view) ? signal.view : state.view);
}

/** The log's reason for a session that was gone, if the window still has no other word of it. */
function logged(sessionId: string, reason: EndReason): void {
  if (state.gone?.sessionId === sessionId) show({ ...state, ended: reason, gone: null });
}

/** Why the session log says `sessionId` ended, as far as its answer can be read; null when it gives no reason. */
function loggedReason(sessions: unknown, sessionId: string): EndReason | null {
  if (!Array.isArray(sessions)) return null;
  const row: unknown = sessions.find((session: unknown) => (session as { id?: unknown } | null)?.id === sessionId);
  const reason = EndReasonSchema.safeParse((row as { reason?: unknown } | null | undefined)?.reason);
  return reason.success ? reason.data : null;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** What this window knows of the session, kept current. */
export function useVoice(): VoiceState {
  return useSyncExternalStore(subscribe, () => state);
}

/** This window's card, kept current; null when it has none. */
export function useCard(): Card | null {
  return cardOf(useVoice());
}

function held(): Controller {
  if (controller === null) throw new Error("Voice Pilot cannot be reached in this window: its overlay is not mounted.");
  return controller;
}

/** Talk. Call it inside the tap, with nothing awaited before it: the sound must start there. */
export function talk(): void {
  held()
    .talk()
    .catch((error: unknown) => console.error("[voice-pilot] Talk failed in a way it has no sentence for", error));
}

export function end(): void {
  held().end();
}

export function setMuted(muted: boolean): void {
  held().setMuted(muted);
}

/** Talk in a window that holds nothing, End in one that is starting or holding (SE-1). Call it inside the tap. */
export function talkOrEnd(): void {
  const { kind } = held().state();
  if (kind === "starting" || kind === "holding") end();
  else talk();
}

export const controls: CardControls = { talk, end, setMuted };

const BROWSER: Device = {
  makeLeg,
  // Read at each Talk: a page that is not served securely has no `mediaDevices`, and that is a Talk's failure.
  media: { getUserMedia: (constraints) => navigator.mediaDevices.getUserMedia(constraints) },
  makeAudio: () => new Audio(),
};

/** Counts the times the realtime connection has come back. */
export function useReconnects(): number {
  const connection = useRealtimeConnectionState();
  const previous = useRef(connection);
  const [count, setCount] = useState(0);
  useEffect(() => {
    if (previous.current !== "connected" && connection === "connected") setCount((value) => value + 1);
    previous.current = connection;
  }, [connection]);
  return count;
}

/** The card's row as bb's toast draws it. */
function ToastRow() {
  const card = useCard();
  const scope = usePortalScopeProps();
  if (card === null) return null;
  return (
    <div {...scope}>
      <CardRow card={card} controls={controls} />
    </div>
  );
}

/**
 * Renders nothing itself: the card is the whole surface. `device` is the browser's own unless a test hands in
 * another.
 */
export function VoiceOverlay({ device = BROWSER }: { device?: Device }) {
  const rpc = useRpc<RpcContract>();
  // The Controller outlives a render, and calls whichever client the latest one was given.
  const latestRpc = useRef(rpc);
  latestRpc.current = rpc;
  const reconnects = useReconnects();
  /** Counts the views the server pushed, so that an answer asked for before one cannot replace it. */
  const pushed = useRef(0);

  useEffect(() => {
    const made = new Controller({
      ...device,
      rpc: { call: (method, input) => latestRpc.current.call(method as never, input as never) },
      holderId: HOLDER_ID,
      client: windowClient(),
      threadOnScreen: () => null,
      onChange: () => sync(),
    });
    controller = made;
    sync();
    return () => {
      // The microphone and the sound are this copy's, so its session goes with it: as a call that was lost, since
      // the user tapped no End.
      made.release();
      if (controller !== made) return;
      controller = null;
      ownSession = null;
      show(NOTHING);
    };
  }, [device]);

  useRealtime(SESSION_CHANNEL, (payload) => {
    const signal = SignalSchema.safeParse(payload);
    if (!signal.success) {
      console.warn("[voice-pilot] a signal this version cannot read was left unread", signal.error);
      return;
    }
    if (signal.data.kind === "view") pushed.current += 1;
    heard(signal.data);
  });

  // A signal published while the window was not connected is gone, so the session is read on mount and again
  // whenever the connection comes back. The server answers the session there now is, or none: never one that
  // ended. So an answer that is not about the session this window holds does not say what became of that one (a
  // read made before the session existed answers none as well): the server is asked at once whether it still has
  // it, and the window lets go on that answer, not on this one.
  useEffect(() => {
    let current = true;
    const asked = pushed.current;
    rpc
      .call("session.view", {})
      .then((answer) => {
        if (!current || pushed.current !== asked) return;
        const view = SessionViewSchema.nullable().safeParse(answer);
        if (!view.success) {
          console.warn("[voice-pilot] a session this version cannot read was left unread", view.error);
          return;
        }
        const { device } = state;
        if (device.kind === "holding" && view.data?.sessionId !== device.sessionId) controller?.check();
        else if (view.data === null) sync(null);
        else heard({ kind: "view", view: view.data });
      })
      .catch((error: unknown) => console.warn("[voice-pilot] the session could not be read", error));
    return () => {
      current = false;
    };
  }, [rpc, reconnects]);

  // A session the server no longer has, with no word of why: the log is asked, now and whenever the connection
  // comes back, until it gives the reason.
  const gone = useVoice().gone?.sessionId ?? null;
  useEffect(() => {
    if (gone === null) return;
    let current = true;
    rpc
      .call("log.sessions", {})
      .then((sessions) => {
        const reason = current ? loggedReason(sessions, gone) : null;
        if (reason !== null) logged(gone, reason);
      })
      .catch((error: unknown) => console.warn("[voice-pilot] the session log could not be read", error));
    return () => {
      current = false;
    };
  }, [rpc, reconnects, gone]);

  const card = useCard();
  const title = card?.title ?? null;
  const session = card?.kind === "session";
  useEffect(() => {
    if (title === null) {
      toast.dismiss(CARD_ID);
      return;
    }
    toast(title, { id: CARD_ID, duration: Infinity, dismissible: !session, description: <ToastRow /> });
  }, [title, session]);

  // Unmounted (the plugin was reloaded, disabled or removed): the card goes with it.
  useEffect(() => () => void toast.dismiss(CARD_ID), []);

  return null;
}
