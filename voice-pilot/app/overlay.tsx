/**
 * The toast: a bb toast, in bb's own toast stack, while a session is connecting or live, with what is happening
 * (connecting, listening, hearing you, speaking, muted, paused), Mute or Unmute (Resume while paused) and End. When a session ends or Talk
 * fails it says why, with Talk again and Close. Otherwise there is no toast. It is an app overlay, mounted once
 * per window and drawing nothing itself, so it also hands the controller its RPC client, the server's session
 * signals, a way to show a thread in this window and the thread on its screen, and sends a debug-tab request
 * with no thread named to the Voice page. Adapted from firstmate-voice's pill.
 */
import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { useBbContext, useBbNavigate, useRealtime, useRpc, useSdk } from "@get-bb/plugin-sdk/app";

import type { rpcContract } from "../server";
import type { SessionSignal } from "../server/session";
import { SESSION_CHANNEL } from "../shared/channel";
import { voice, type VoiceState } from "./controller";
import { bbThreadLink } from "./links";
import { DEBUG_OPEN_WAIT_MS, debugOpen } from "./debug-view";
import { createLocalHostLookup } from "./machine";

export function useVoiceState(): VoiceState {
  return useSyncExternalStore(voice.subscribe, () => voice.snapshot);
}

export function statusText(state: VoiceState): string {
  if (state.phase === "connecting") return "Connecting…";
  if (state.phase === "ending") return "Ending…";
  if (state.phase === "paused") return "Paused";
  if (state.phase === "resuming") return "Coming back…";
  if (state.muted) return "Muted";
  if (state.speaking.voice) return "Speaking";
  if (state.speaking.user) return "Hearing you";
  return "Listening";
}

type ActionKind = "mute" | "unmute" | "talk" | "resume";
type CancelKind = "end" | "close";

/** What the toast says and offers in a state, or null for no toast. */
export interface VoiceToast {
  title: string;
  description: string | undefined;
  action: ActionKind | null;
  cancel: CancelKind | null;
}

export function voiceToast(state: VoiceState): VoiceToast | null {
  if (state.phase === "idle") {
    return state.note === null ? null : { title: "Voice Pilot", description: state.note, action: "talk", cancel: "close" };
  }
  const title = `Voice Pilot · ${statusText(state)}`;
  if (state.phase === "connecting" || state.phase === "resuming") return { title, description: undefined, action: null, cancel: "end" };
  if (state.phase === "paused") return { title, description: state.note ?? PAUSED_NOTE, action: "resume", cancel: "end" };
  if (state.phase === "ending") return { title, description: undefined, action: null, cancel: null };
  return { title, description: openedText(state) ?? (state.muted ? MUTED_NOTE : undefined), action: state.muted ? "unmute" : "mute", cancel: "end" };
}

/** What a muted session's card says, when it has nothing else to say. */
export const MUTED_NOTE = "The voice cannot hear you. Tap Unmute to talk again.";

/** What a paused session's card says. */
export const PAUSED_NOTE = "bb left the screen. It picks up where you left off when you come back.";

/** What the voice last opened, as the session card says it. */
export function openedText(state: VoiceState): string | undefined {
  if (state.opened === null) return undefined;
  return state.opened.ok ? `Opened ${state.opened.label}` : `Could not open ${state.opened.label}`;
}

const ACTION_LABELS: Record<ActionKind, string> = { mute: "Mute", unmute: "Unmute", talk: "Talk", resume: "Resume" };
const CANCEL_LABELS: Record<CancelKind, string> = { end: "End", close: "Close" };

function runAction(kind: ActionKind): void {
  if (kind === "talk") voice.talk();
  else if (kind === "resume") void voice.resume();
  else voice.toggleMute();
}

function runCancel(kind: CancelKind): void {
  if (kind === "end") void voice.end("ended by you");
  else voice.dismiss();
}

/**
 * The toast's id: showing it again with the same id updates it in place. It is this loaded copy's own, since a
 * reload mounts the new copy before the old one unmounts and the old one's clean-up must not dismiss the new
 * one's toast. Each toast that goes (End and Close dismiss theirs at once, as sonner's cancel button does) takes
 * its id with it, and the next one gets a new id, so a toast shown again at once is not merged into the one
 * still fading out.
 */
export const VOICE_TOAST_ID = `voice-pilot-session-${Math.random().toString(36).slice(2, 10)}`;

function useVoiceToast(state: VoiceState): void {
  const shown = voiceToast(state);
  // The buttons read these at click time, so the toast is not shown again for a new function.
  const latest = useRef(shown);
  latest.current = shown;
  const toastRef = useRef({ count: 0, up: false });
  const id = () => `${VOICE_TOAST_ID}-${toastRef.current.count}`;
  /**
   * The card `which` has gone: the next toast gets a new id. Only the current card's going counts, once, so a
   * second press on a card already fading out leaves the card that replaced it tracked.
   */
  const current = (which: string) => which === id() && toastRef.current.up;
  const gone = (which: string) => {
    if (current(which)) toastRef.current = { count: toastRef.current.count + 1, up: false };
  };

  const title = shown?.title ?? null;
  const description = shown?.description;
  const action = shown?.action ?? null;
  const cancel = shown?.cancel ?? null;

  useEffect(() => {
    if (title === null) {
      if (toastRef.current.up) {
        toast.dismiss(id());
        gone(id());
      }
      return;
    }
    const shownId = id();
    toast(title, {
      id: shownId,
      duration: Infinity,
      dismissible: false,
      description,
      // An action that calls preventDefault keeps the toast up; it changes in place as the state does.
      action:
        action === null
          ? undefined
          : {
              label: ACTION_LABELS[action],
              onClick: (event) => {
                event.preventDefault();
                // A press on a card that is no longer the one on screen, or for a state already past, does nothing.
                if (current(shownId) && latest.current?.action === action) runAction(action);
              },
            },
      // A cancel always dismisses its toast; End's ended state and the next Talk come in a new one.
      cancel:
        cancel === null
          ? undefined
          : {
              label: CANCEL_LABELS[cancel],
              onClick: () => {
                const now = current(shownId);
                gone(shownId);
                if (now && latest.current?.cancel === cancel) runCancel(cancel);
              },
            },
    });
    toastRef.current.up = true;
  }, [title, description, action, cancel]);

  // Unmounted (the plugin disabled, removed or reloaded): take the toast with it.
  useEffect(
    () => () => {
      if (!toastRef.current.up) return;
      toast.dismiss(id());
      gone(id());
    },
    [],
  );
}

/** The Voice page's path: the plugin's nav panel, which shows the session and its log. */
export const VOICE_PAGE = "voice";

/** A request to open the debug tab with no thread named goes to the Voice page, which shows the log too. */
function useDebugRouting(): void {
  const navigate = useBbNavigate();
  const wanted = useSyncExternalStore(debugOpen.subscribe, () => debugOpen.wanted);

  useEffect(() => {
    if (wanted === null || wanted.threadId !== null || Date.now() - wanted.at > DEBUG_OPEN_WAIT_MS) return;
    debugOpen.done();
    navigate.toPluginPanel(VOICE_PAGE);
  }, [wanted, navigate]);
}

export function VoicePill() {
  const rpc = useRpc<typeof rpcContract>();
  const sdk = useSdk();
  const navigate = useBbNavigate();
  const { threadId } = useBbContext();
  const state = useVoiceState();
  const machine = useMemo(() => createLocalHostLookup(async () => (await sdk.system.config()).localHelperPorts ?? []), [sdk]);

  useEffect(
    () =>
      voice.attach(
        rpc,
        machine,
        (id) => navigate.toThread(id),
        (url) => {
          // A link to this bb's own thread is shown with bb's navigation; anything else is bb's to open.
          const threadId = bbThreadLink(url, window.location.origin);
          if (threadId === null) return navigate.openUrl(url);
          navigate.toThread(threadId);
          return true;
        },
      ),
    [rpc, machine, navigate],
  );
  useEffect(() => {
    voice.focus(threadId ?? null);
    if (threadId === undefined || threadId === null) return;
    // Its title, for the lock screen and bb shell; a thread that cannot be read is shown without one.
    let gone = false;
    sdk.threads
      .get({ threadId })
      .then((thread) => {
        if (!gone) voice.titled(threadId, thread.title ?? null);
      })
      .catch(() => undefined);
    return () => {
      gone = true;
    };
  }, [threadId, sdk]);
  useRealtime(SESSION_CHANNEL, (payload) => voice.onSignal(payload as SessionSignal));
  useDebugRouting();
  useVoiceToast(state);

  return null;
}
