// The card: what a window shows of its own session, in a title and a row of controls. bb's toast stack shows it
// on every page of the window (`overlay.tsx`), and the Voice page shows the same (`page.tsx`).
//
// What it says comes from two places, and the device's has the last word on anything about the microphone:
// - what this window's device does (`DeviceState`, from its Controller), and why its last session ended;
// - what the server says of the session (`SessionView`), which counts only once the device holds that session.
//
// So the card says Listening only when the device holds the session, the server calls it live, and neither has
// the microphone muted (SE-6). Until then it says Connecting, and there is no Mute before there is a microphone
// that is being heard.
import { Button } from "@/components/ui/button";

import { type EndReason, type SessionView, cardTitle, endingSentence } from "../shared/protocol";
import type { DeviceState } from "./controller";

/** What a window knows of its session. */
export interface VoiceState {
  /** What the window's own device does. */
  device: DeviceState;
  /** Why this window's last session ended; null while it has not, or is not known here. */
  ended: EndReason | null;
  /** The session as the server last described it, whichever window holds it; null when it described none. */
  view: SessionView | null;
}

export type Card =
  /** The window is starting or holding a session: End, and Mute or Unmute once the microphone is being heard. */
  | { kind: "session"; title: string; mute: "Mute" | "Unmute" | null }
  /** The window's session is over, or never began: the title says why, and Talk starts another. */
  | { kind: "over"; title: string };

/** What the card says while the device has no session the server calls live. */
const CONNECTING = cardTitle({ sessionId: "", holderId: "", phase: { kind: "connecting" }, startedAt: 0 });

/**
 * The card of the window that calls itself `holderId`, or null when it has none to show: a window that holds no
 * session and never did shows nothing of another window's.
 */
export function cardOf({ device, ended, view }: VoiceState, holderId: string): Card | null {
  switch (device.kind) {
    case "starting":
      // Whatever the server already says of the session: the device does not hold it yet (SE-6).
      return { kind: "session", title: CONNECTING, mute: null };
    case "holding": {
      // An ending the server tells of is the Controller's to act on, which lets go of the device at once.
      const own = view !== null && view.sessionId === device.sessionId && view.phase.kind !== "ended" ? view : null;
      if (own === null) return { kind: "session", title: CONNECTING, mute: null };
      if (own.phase.kind !== "live") return { kind: "session", title: cardTitle(own), mute: null };
      // The device mutes before the server hears of it, and the voice can ask the device to: either is muted.
      const muted = device.muted || own.phase.muted;
      return { kind: "session", title: cardTitle({ ...own, phase: { ...own.phase, muted } }), mute: device.muted ? "Unmute" : "Mute" };
    }
    case "failed":
      return { kind: "over", title: device.message };
    case "idle": {
      // A Talk that was ended before the device held its session has only the server's word for why.
      const reason = ended ?? (view !== null && view.holderId === holderId && view.phase.kind === "ended" ? view.phase.reason : null);
      return reason === null ? null : { kind: "over", title: endingSentence(reason) };
    }
  }
}

/** What the card's buttons do. Each acts on the device inside the tap. */
export interface CardControls {
  talk(): void;
  end(): void;
  setMuted(muted: boolean): void;
}

/** The card's controls, in a row. */
export function CardRow({ card, controls }: { card: Card; controls: CardControls }) {
  if (card.kind === "over") {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" onClick={() => controls.talk()}>
          Talk
        </Button>
      </div>
    );
  }
  const { mute } = card;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {mute === null ? null : (
        <Button type="button" size="sm" variant="outline" onClick={() => controls.setMuted(mute === "Mute")}>
          {mute}
        </Button>
      )}
      <Button type="button" size="sm" onClick={() => controls.end()}>
        End
      </Button>
    </div>
  );
}
