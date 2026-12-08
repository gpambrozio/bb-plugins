/**
 * Which bb client the page runs in, the way Herald tells them apart: the desktop shell exposes
 * `window.bbDesktop`, the mobile shell a `window.bb.native` bridge, and a browser tab neither. These are bb
 * internals, not SDK: if they change, everything reads as "browser", which only keeps the screen awake
 * where it need not.
 */
export type VoicePlatform = "desktop" | "mobile" | "browser";

export function voicePlatform(): VoicePlatform {
  if (typeof window === "undefined") return "browser";
  if ("bbDesktop" in window) return "desktop";
  const bridge = (window as unknown as { bb?: { native?: unknown } }).bb;
  if (bridge?.native !== undefined) return "mobile";
  return "browser";
}

/**
 * bb shell (the owner's iOS app around bb's page) can keep audio going while it is in the background or the phone
 * is locked. Its contract is generic, for any plugin, and every part is feature-detected: bb's own iOS app is a
 * WKWebView too, so only the shell's own handler counts, and without the shell everything behaves as before.
 * - `window.bbShell.backgroundAudio.available === true`: hidden no longer means the microphone and audio stop.
 * - `window.webkit.messageHandlers.bbShellBackgroundAudio.postMessage(...)`: the session's state, for the shell.
 * - a `bbshell:audio-interruption` event on `window`, `detail: { ended }`: a call or another app's audio began or
 *   ended.
 */
export const SHELL_INTERRUPTION_EVENT = "bbshell:audio-interruption";

/** What voice pilot tells the shell: `id` names the plugin, `title` what the lock screen can show. */
export interface ShellAudioState {
  id: "voice-pilot";
  state: "live" | "paused" | "ended";
  muted: boolean;
  title: string;
}

type ShellGlobals = {
  bbShell?: { backgroundAudio?: { available?: unknown } };
  webkit?: { messageHandlers?: { bbShellBackgroundAudio?: { postMessage?: unknown } } };
};

function shellGlobals(): ShellGlobals {
  return (typeof window === "undefined" ? globalThis : window) as unknown as ShellGlobals;
}

/** Whether the shell keeps the microphone and audio going while bb is off the screen. */
export function shellKeepsAudio(): boolean {
  try {
    return shellGlobals().bbShell?.backgroundAudio?.available === true;
  } catch {
    return false;
  }
}

/** Tells the shell the session's state; nothing happens, and nothing throws, where there is no shell. */
export function tellShell(message: ShellAudioState): void {
  try {
    const handler = shellGlobals().webkit?.messageHandlers?.bbShellBackgroundAudio;
    if (typeof handler?.postMessage === "function") (handler.postMessage as (value: unknown) => void).call(handler, message);
  } catch {
    // The shell went away or refused it; the session goes on.
  }
}
