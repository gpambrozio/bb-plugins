// The words the server and every window share: what a session is, why it ended, what a window is
// told, and what the card says. The app loads this module at run time, so it imports only zod.
import { z } from "zod";

/** The realtime channel the server publishes a session's signals on. */
export const SESSION_CHANNEL = "session";

/** Why a session ended, worded as the product words it (F-1): shown, logged and passed on unchanged. */
export const END_REASONS = [
  "ended by you",
  "ended by voice",
  "quiet for ten minutes",
  "paused for thirty minutes",
  "the app stopped answering",
  "a new session took over",
  "the connection was lost",
  "the plugin stopped",
] as const;
export const EndReasonSchema = z.enum(END_REASONS);
export type EndReason = (typeof END_REASONS)[number];

/** The kind of window that holds a session. */
export const ClientSchema = z.enum(["desktop", "browser", "phone"]);
export type Client = z.infer<typeof ClientSchema>;

/** What a live session is doing. */
export const ActivitySchema = z.enum(["listening", "hearing-you", "speaking"]);
export type Activity = z.infer<typeof ActivitySchema>;

export const PhaseSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("connecting") }),
  z.object({ kind: z.literal("live"), muted: z.boolean(), activity: ActivitySchema }),
  z.object({ kind: z.literal("paused"), why: z.string() }),
  z.object({ kind: z.literal("coming-back") }),
  z.object({ kind: z.literal("ended"), reason: EndReasonSchema }),
]);
export type Phase = z.infer<typeof PhaseSchema>;

/** A session as a window sees it. `holderId` names the window that holds its microphone and sound. */
export const SessionViewSchema = z.object({
  sessionId: z.string(),
  holderId: z.string(),
  phase: PhaseSchema,
  startedAt: z.number(),
});
export type SessionView = z.infer<typeof SessionViewSchema>;

/** What the server tells the windows: the session as it now is, or that its holder must mute or unmute. */
export const SignalSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("view"), view: SessionViewSchema }),
  z.object({ kind: z.literal("mute"), sessionId: z.string(), muted: z.boolean() }),
  /** The holding window shows this thread (T-5). */
  z.object({ kind: z.literal("show"), sessionId: z.string(), threadId: z.string() }),
]);
export type Signal = z.infer<typeof SignalSchema>;

/** The kinds of entry in a session's log. */
export const LOG_KINDS = ["heard", "ignored", "said", "lookup", "session", "error"] as const;
export type LogKind = (typeof LOG_KINDS)[number];
export const LogKindSchema = z.enum(LOG_KINDS);

const ACTIVITY_WORDS: Record<Activity, string> = {
  listening: "Listening",
  "hearing-you": "Hearing you",
  speaking: "Speaking",
};

/**
 * How an ending is worded wherever it is shown: "Voice ended: a new session took over." (SE-4, F-1). An ending
 * nothing has given a reason for yet is "Voice ended.": it is said as an ending all the same, never as a session.
 */
export function endingSentence(reason: EndReason | null): string {
  return reason === null ? "Voice ended." : `Voice ended: ${reason}.`;
}

/** The card's title: "Voice Pilot · state" while there is a session, and why it ended afterwards. */
export function cardTitle(view: SessionView): string {
  const { phase } = view;
  switch (phase.kind) {
    case "connecting":
      return "Voice Pilot · Connecting";
    case "live":
      // Muted wins: the card never says Listening while the microphone is not being heard (SE-6).
      return `Voice Pilot · ${phase.muted ? "Muted" : ACTIVITY_WORDS[phase.activity]}`;
    case "paused":
      return "Voice Pilot · Paused";
    case "coming-back":
      return "Voice Pilot · Coming back";
    case "ended":
      return endingSentence(phase.reason);
  }
}
