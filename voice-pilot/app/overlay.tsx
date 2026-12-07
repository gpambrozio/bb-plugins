/**
 * The toast: a bb toast, in bb's own toast stack, while a session is connecting or live, with what is happening
 * (connecting, listening, hearing you, speaking, muted, paused), Mute or Unmute, Pause and End (Resume and End while paused). When a session ends or Talk
 * fails it says why, with Talk again and Close. Otherwise there is no toast. It is an app overlay, mounted once
 * per window and drawing nothing itself, so it also hands the controller its RPC client, the server's session
 * signals, a way to show a thread in this window and the thread on its screen, and sends a debug-tab request
 * with no thread named to the Voice page. Adapted from firstmate-voice's pill.
 */
import { useEffect, useMemo, useRef, useSyncExternalStore, type ReactNode } from "react";
import { toast } from "sonner";
import { useBbContext, useBbNavigate, useRealtime, useRpc, useSdk, useSettings } from "@get-bb/plugin-sdk/app";

import type { rpcContract } from "../server";
import type { SessionSignal } from "../server/session";
import { HEADPHONE_MUTE_PAUSES, SESSION_CHANNEL } from "../shared/channel";
import { Button } from "@/components/ui/button";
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
/** A button of the live card's own row. */
export type RowKind = "mute" | "unmute" | "pause" | "end";

/**
 * What the toast says and offers in a state, or null for no toast. bb's card draws two buttons at most (the action
 * and the cancel), so the live card, which has three, draws them itself as a row under its words (`row`), with
 * neither of the two.
 */
export interface VoiceToast {
  title: string;
  description: string | undefined;
  action: ActionKind | null;
  cancel: CancelKind | null;
  row: RowKind[] | null;
}

export function voiceToast(state: VoiceState): VoiceToast | null {
  if (state.phase === "idle") {
    return state.note === null ? null : { title: "Voice Pilot", description: state.note, action: "talk", cancel: "close", row: null };
  }
  const title = `Voice Pilot · ${statusText(state)}`;
  if (state.phase === "connecting" || state.phase === "resuming") return { title, description: undefined, action: null, cancel: "end", row: null };
  if (state.phase === "paused") return { title, description: pausedNote(state), action: "resume", cancel: "end", row: null };
  if (state.phase === "ending") return { title, description: undefined, action: null, cancel: null, row: null };
  return { title, description: openedText(state) ?? (state.muted ? MUTED_NOTE : undefined), action: null, cancel: null, row: [state.muted ? "unmute" : "mute", "pause", "end"] };
}

/** What a muted session's card says, when it has nothing else to say. */
export const MUTED_NOTE = "The voice cannot hear you. Tap Unmute to talk again.";

/** What a paused session's card says. */
export const PAUSED_NOTE = "bb left the screen. It picks up where you left off when you come back.";
/** What a session paused by its Pause button says: only Resume picks it up. */
export const USER_PAUSED_NOTE = "Paused. It still follows your threads; tap Resume to pick up where you left off.";
/** What a session paused by a call or another app's audio says. */
export const INTERRUPTED_NOTE = "A call or another app took the microphone. Come back to bb or tap Resume to pick up where you left off.";

/** Why a paused session waits, as its card and the Voice page say it. */
export function pausedNote(state: VoiceState): string {
  if (state.note !== null) return state.note;
  if (state.pausedBy === "user") return USER_PAUSED_NOTE;
  if (state.pausedBy === "interruption") return INTERRUPTED_NOTE;
  return PAUSED_NOTE;
}

/** What the voice last opened, as the session card says it. */
export function openedText(state: VoiceState): string | undefined {
  if (state.opened === null) return undefined;
  return state.opened.ok ? `Opened ${state.opened.label}` : `Could not open ${state.opened.label}`;
}

const ACTION_LABELS: Record<ActionKind, string> = { mute: "Mute", unmute: "Unmute", talk: "Talk", resume: "Resume" };
const CANCEL_LABELS: Record<CancelKind, string> = { end: "End", close: "Close" };
const ROW_LABELS: Record<RowKind, string> = { mute: "Mute", unmute: "Unmute", pause: "Pause", end: "End" };

/** bb's own toast buttons: link-styled, small and muted (its card's action and cancel, bb 0.50.1). */
const ROW_BUTTON = "h-auto shrink-0 px-0 py-0 text-xs text-muted-foreground underline underline-offset-4";

/** The live card's words and its own row of buttons, drawn as the card's description. */
function CardRow({ text, row, press }: { text: string | undefined; row: readonly RowKind[]; press(kind: RowKind): void }): ReactNode {
  return (
    <div className="flex min-w-0 flex-col items-start gap-2">
      {text === undefined ? null : <span>{text}</span>}
      <div className="flex flex-wrap gap-2">
        {row.map((kind) => (
          <Button key={kind} type="button" variant="link" size="sm" className={ROW_BUTTON} onClick={() => press(kind)}>
            {ROW_LABELS[kind]}
          </Button>
        ))}
      </div>
    </div>
  );
}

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
  // A key, so the effect runs again only when the row changes, not for a new array.
  const row = shown?.row?.join(" ") ?? null;

  useEffect(() => {
    if (title === null) {
      if (toastRef.current.up) {
        toast.dismiss(id());
        gone(id());
      }
      return;
    }
    const shownId = id();
    const kinds = row === null ? null : (row.split(" ") as RowKind[]);
    /** A press on the live card's row: End goes as a cancel does, taking its card; the others keep it up. */
    const press = (kind: RowKind) => {
      const now = current(shownId);
      if (kind === "end") {
        toast.dismiss(shownId);
        gone(shownId);
      }
      // A press on a card that is no longer the one on screen, or for a state already past, does nothing.
      if (!now || latest.current?.row?.includes(kind) !== true) return;
      if (kind === "end") runCancel("end");
      else if (kind === "pause") voice.pauseByUser();
      else voice.toggleMute();
    };
    toast(title, {
      id: shownId,
      duration: Infinity,
      dismissible: false,
      description: kinds === null ? description : <CardRow text={description} row={kinds} press={press} />,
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
  }, [title, description, action, cancel, row]);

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
  const pressPauses = useSettings().values?.[HEADPHONE_MUTE_PAUSES] === true;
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
  // Removed for good, the controller lets its call and microphone go (`VoiceController.mounted`).
  useEffect(() => voice.mounted(), []);
  useEffect(() => voice.setPressPauses(pressPauses), [pressPauses]);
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
