// The plugin's RPCs: everything a window may ask of the server. The server registers this value (server.ts);
// the app imports only its type, because this module imports the SDK's root, which the app's bundle does not
// have at run time.
//
// No input takes a path, a file name or a command, and none ever may: bb names its command line a client like
// its app, so whatever a window can ask, anything that can run `bb` can ask too.
import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

import { ClientSchema, EndReasonSchema, LogKindSchema, SessionViewSchema } from "./protocol";

/** A bb id, or the name a window gave itself. */
const Id = z.string().min(1).max(200);

export const StartInputSchema = z.object({
  /** The window that will hold the session's microphone and sound. */
  holderId: Id,
  /**
   * The number of this Talk among the window's controls, which it numbers upward from 1 (P-9). Until the Talk is
   * answered the window has no session id, and this number is how it names the Talk (`session.cancel`).
   */
  intent: z.number().int().min(1),
  client: ClientSchema,
  /** The thread the window shows when Talk is pressed: where "the selected thread" starts from, until the window's screen reports say more. */
  threadOnScreen: Id.nullable(),
  /** The machine a desktop window runs on. Kept for later: nothing reads it yet. */
  hostId: Id.nullable(),
});
export type StartInput = z.infer<typeof StartInputSchema>;

export const CancelInputSchema = z.object({
  /** The window that tapped Talk, and the number it gave that Talk: both as `session.start` took them. */
  holderId: Id,
  intent: z.number().int().min(1),
  /**
   * "failed" for a start the user did not end: the window could not open its sound connection. A session the
   * Talk already became then ends as "the connection was lost"; without it, as "ended by you".
   */
  reason: z.literal("failed").optional(),
});
export type CancelInput = z.infer<typeof CancelInputSchema>;

export const IntentInputSchema = z.object({
  sessionId: Id,
  /** The control's number in its window. The server applies only the newest (P-9). */
  seq: z.number().int().min(1),
  /**
   * The user's End, Mute or Unmute, or what happened to the window. "lost": its sound connection failed and it
   * let the session go, which ends as "the connection was lost". "away": a phone's page left the screen, where
   * its microphone and sound stop, and the session ends as "the app stopped answering" (until pausing is built).
   * Those two are no controls, so their numbers decide nothing.
   */
  action: z.enum(["end", "mute", "unmute", "lost", "away"]),
});
export type IntentInput = z.infer<typeof IntentInputSchema>;

export const rpcContract = defineRpcContract({
  /**
   * Talk. Answered once the voice service has taken the session: with its id and the ticket the window opens
   * the sound connection with (shared/sound.ts), which is good once. A start that fails is refused with a sentence to show.
   */
  "session.start": { input: StartInputSchema, output: z.object({ sessionId: z.string(), ticket: z.string() }) },
  /**
   * End for a Talk that has not been answered yet, or whose answer the window no longer waits for: the Talk is
   * given up, its `session.start` is refused, and a session it already became is ended: as "ended by you", or
   * with the reason "failed" as "the connection was lost". One that names no Talk does nothing, and is answered
   * the same.
   */
  "session.cancel": { input: CancelInputSchema, output: z.object({ ok: z.literal(true) }) },
  /** End, Mute or Unmute, or the word that the window lost its sound connection or left the screen. The window has already acted on its own microphone and sound. */
  "session.intent": { input: IntentInputSchema, output: z.object({ ok: z.literal(true) }) },
  /**
   * The holding window shows it is still there; `live` is false once the session is not. `muted` is the
   * microphone as the server has it: a window that is told muted mutes its own, and nothing unmutes from it.
   */
  "session.alive": {
    input: z.object({ sessionId: Id }),
    /** `reason` is why that session ended, when it is one of the kept sessions and has ended; null otherwise. */
    output: z.object({ live: z.boolean(), muted: z.boolean(), reason: EndReasonSchema.nullable() }),
  },
  /**
   * The thread the holding window shows, or null for none, each time it changes: numbered by the window, and
   * only the newest counts (P-9). It only ever proposes a target (T-4).
   */
  "session.screen": { input: z.object({ sessionId: Id, seq: z.number().int().min(1), threadId: Id.nullable() }), output: z.object({ ok: z.literal(true) }) },
  /** The session as it now is, for a window that just loaded; null when there is none. */
  "session.view": { input: z.object({}), output: SessionViewSchema.nullable() },
  /** The sessions whose logs are kept, newest first (D-2). */
  "log.sessions": {
    input: z.object({}),
    output: z.array(z.object({ id: z.string(), startedAt: z.number(), endedAt: z.number().nullable(), reason: EndReasonSchema.nullable() })),
  },
  /** One kept session's log, oldest entry first (D-1). */
  "log.entries": {
    input: z.object({ sessionId: Id }),
    output: z.array(z.object({ seq: z.number(), at: z.number(), kind: LogKindSchema, title: z.string(), text: z.string().nullable() })),
  },
});
