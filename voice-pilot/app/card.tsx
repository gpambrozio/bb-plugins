// The card: what a window shows of its own session, in a title and a row of controls, in bb's toast stack
// (`overlay.tsx`) and on the Voice page (`page.tsx`). What it says comes from what this window's device does
// (`DeviceState`) and from what the server says of the session (`SessionView`), which counts only once the device
// holds that session. The device has the last word on the microphone: Listening needs the device holding, the
// server calling the session live, and a microphone that is not muted (SE-6). A session the device let go of is
// over: the card never says what it was doing last (SE-6, P-7). AGENTS.md's Orientation table says the rest.
import { Button } from "@/components/ui/button";

import { type EndReason, type SessionView, cardTitle, endingSentence } from "../shared/protocol";
import type { DeviceState } from "./controller";

/** What a window knows of its session. */
export interface VoiceState {
  /** What the window's own device does. */
  device: DeviceState;
  /** Why this window's last session ended; null while it has not, or is not known here. */
  ended: EndReason | null;
  /** This window's own session as the server last described it; null when it described none. */
  view: SessionView | null;
  /** A session this window held that the server no longer has, while nothing says why it ended. Null otherwise. */
  gone: { sessionId: string } | null;
}

export type Card =
  /** The window is starting or holding a session: End, and Mute or Unmute once the microphone is being heard. */
  | { kind: "session"; title: string; mute: "Mute" | "Unmute" | null }
  /** The window's session is over, or never began: the title says why, and Talk starts another. */
  | { kind: "over"; title: string };

/** What the card says while the device has no session the server calls live. */
export const CONNECTING = cardTitle({ sessionId: "", holderId: "", phase: { kind: "connecting" }, startedAt: 0 });

/** The window's card, or null when it has none to show: a window that holds no session and never did. */
export function cardOf({ device, ended, view, gone }: VoiceState): Card | null {
  switch (device.kind) {
    case "starting":
      // Whatever the server already says of the session: the device does not hold it yet (SE-6).
      return { kind: "session", title: CONNECTING, mute: null };
    case "holding": {
      // An ending the server tells of is the Controller's to act on, which lets go of the device at once.
      const own = view !== null && view.sessionId === device.sessionId && view.phase.kind !== "ended" ? view : null;
      if (own === null) return { kind: "session", title: CONNECTING, mute: null };
      if (own.phase.kind !== "live") return { kind: "session", title: cardTitle(own), mute: null };
      // The device is the truth for this window's microphone, whatever the server's view says of it meanwhile.
      const { muted } = device;
      return { kind: "session", title: cardTitle({ ...own, phase: { ...own.phase, muted } }), mute: muted ? "Unmute" : "Mute" };
    }
    case "failed":
      return { kind: "over", title: device.message };
    case "idle":
      if (ended !== null) return { kind: "over", title: endingSentence(ended) };
      // The session is gone and nothing says why yet: the card stays, with Talk, and says no more than that it
      // ended. What it said last ("Listening", say) would claim a session nobody holds (SE-6, P-7).
      return gone === null ? null : { kind: "over", title: endingSentence(null) };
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
