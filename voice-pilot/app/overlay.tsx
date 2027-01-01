// The window's holder: its one Controller, what the window knows of the session, and the card in bb's toast stack.
// bb mounts the overlay once in every window; the Controller is made with it and released when it goes, which is
// no End of the user's. Only what the server says of this window's own session is kept, and the card is never put
// away between two things it says: bb's stack drops a card shown again while it is being dismissed.
// AGENTS.md's Orientation table says the rest.
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { useBbContext, useBbNavigate, useRealtime, useRealtimeConnectionState, useRpc } from "@get-bb/plugin-sdk/app";

import { usePortalScopeProps } from "@/lib/portal-scope";

import type { rpcContract } from "../shared/contract";
import { type EndReason, SESSION_CHANNEL, type SessionView, SessionViewSchema, type Signal, SignalSchema } from "../shared/protocol";
import { type Card, type CardControls, CardRow, type VoiceState, cardOf } from "./card";
import { Controller, type ControllerDeps, type DeviceState, reasonOf } from "./controller";
import { stopsWhenHidden, windowClient } from "./platform";
import { makeSound } from "./sound";

type RpcContract = typeof rpcContract;

/** What a Controller reaches the device through. */
export type Device = Pick<ControllerDeps, "makeSound" | "media" | "onHidden" | "keepAwake">;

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
 * session ended. The Controller has no reason for a session the server ended without this window hearing why (the
 * server closed its sound, or answered its sign of life "not live" and no more): it is `gone` until the server says why.
 */
function known(before: VoiceState, device: DeviceState, word: EndReason | null, view: SessionView | null): VoiceState {
  if (device.kind !== "idle") return { device, ended: null, view, gone: null };
  if (word !== null) return { device, ended: word, view, gone: null };
  if (before.device.kind === "holding") return { device, ended: null, view, gone: { sessionId: before.device.sessionId } };
  // The device did nothing new: what the server said of a session that was gone, or that it is still asked, stands.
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

/** The server's reason for a session that was gone, if the window still has no other word of it. */
function explained(sessionId: string, reason: EndReason): void {
  if (state.gone?.sessionId === sessionId) show({ ...state, ended: reason, gone: null });
}

/** Whether this window's device holds the session `sessionId`. */
function holds(sessionId: string): boolean {
  return state.device.kind === "holding" && state.device.sessionId === sessionId;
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

/** Calls `listener` whenever this page leaves the screen, until the function it returns is called. */
export function onHidden(listener: () => void): () => void {
  const changed = (): void => {
    if (document.visibilityState === "hidden") listener();
  };
  document.addEventListener("visibilitychange", changed);
  return () => document.removeEventListener("visibilitychange", changed);
}

/** Keeps the screen on until the function it returns is called. A browser that cannot or will not changes nothing. */
export function keepAwake(): () => void {
  const lock = navigator.wakeLock?.request("screen").catch((error: unknown) => {
    console.warn("[voice-pilot] the browser did not keep the screen on", error);
    return null;
  });
  return () => void lock?.then((held) => held?.release());
}

const BROWSER: Device = {
  makeSound,
  // Read at each Talk: a page that is not served securely has no `mediaDevices`, and that is a Talk's failure.
  media: { getUserMedia: (constraints) => navigator.mediaDevices.getUserMedia(constraints) },
  onHidden,
  keepAwake,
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
  const navigate = useBbNavigate();
  // The thread this window shows, or none: the Controller reads it at a Talk and whenever it tells the server.
  const { threadId } = useBbContext();
  const onScreen = useRef(threadId);
  onScreen.current = threadId;

  useEffect(() => {
    const made = new Controller({
      ...device,
      rpc: { call: (method, input) => latestRpc.current.call(method as never, input as never) },
      holderId: HOLDER_ID,
      client: windowClient(),
      stopsWhenHidden: stopsWhenHidden(windowClient()),
      threadOnScreen: () => onScreen.current,
      onChange: () => sync(),
    });
    controller = made;
    sync();
    return () => {
      // The microphone and the sound are this copy's, so its session goes with it: as a connection that was lost,
      // since the user tapped no End.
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
    if (signal.data.kind === "show") {
      // T-5: every window is told, and only the one that holds that session shows the thread.
      if (holds(signal.data.sessionId)) navigate.toThread(signal.data.threadId);
      return;
    }
    if (signal.data.kind === "view") pushed.current += 1;
    heard(signal.data);
  });

  // T-1: the server is told each change of the thread this window shows while it holds a session, and again when
  // the connection comes back, since a report made without one is lost. The Controller tells the first itself,
  // as it comes to hold.
  useEffect(() => controller?.screen(), [threadId, reconnects]);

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

  // A session the server no longer has, with no word of why: the server is asked, now and whenever the connection
  // comes back, until it gives the reason. It answers from the sessions it keeps, and counts no sign of life for
  // a session that is over.
  const gone = useVoice().gone?.sessionId ?? null;
  useEffect(() => {
    if (gone === null) return;
    let current = true;
    rpc
      .call("session.alive", { sessionId: gone })
      .then((answer) => {
        // Read as far as it can be: a server from before it gave a reason gives none.
        const reason = current ? reasonOf((answer as { reason?: unknown } | null)?.reason) : null;
        if (reason !== null) explained(gone, reason);
      })
      .catch((error: unknown) => console.warn("[voice-pilot] why the session ended could not be read", error));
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
