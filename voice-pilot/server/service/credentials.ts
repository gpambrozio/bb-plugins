// Where a session's bearer comes from, by the Connection setting:
//
// - "api-key": the OpenAI API key setting, a bb secret (a 0600 file on the server, never sent to the app).
// - "chatgpt": the ChatGPT subscription, from this repository's codex-realtime plugin (its
//   `realtimeConnection` call), which must list voice-pilot among the plugins that may use the sign-in.
//   bb's build refuses a server import from outside the plugin folder, so the credential comes over RPC.
// - "auto": the API key when one is set, else the ChatGPT subscription.
//
// The bearer is held in server memory for one session's life at most. It goes into the header of the session's
// one connection to the voice service (wire.ts) and nowhere else: it is never logged or sent to the app.
import { z } from "zod";

export const CONNECTIONS = ["auto", "api-key", "chatgpt"] as const;
export type Connection = (typeof CONNECTIONS)[number];

/**
 * The voice service cannot be reached this way. The message is safe to show and to speak: it says what to
 * do and never holds a credential. A `cause`, when there is one, is for the log only.
 */
export class ConnectionError extends Error {
  override name = "ConnectionError";
}

const NO_KEY = "Voice Pilot's connection is set to the OpenAI API key, and no key is set. Add one in Voice Pilot's settings.";
const NOT_HANDED_OVER = "The codex-realtime plugin did not hand over the ChatGPT sign-in. Try again, and reload codex-realtime if it keeps failing.";

/**
 * Why the subscription cannot be used, told from what the call to codex-realtime threw: bb's own answer for
 * a plugin that is not there or not running (bb 0.52), else codex-realtime's sentence (its server.ts and
 * server/codex-login.ts). Those sentences name a file on the server's machine, so each gets one of ours.
 */
const UNUSABLE: Array<[answered: RegExp, sentence: string]> = [
  [/unknown plugin "codex-realtime"/u, "The ChatGPT subscription is reached through the codex-realtime plugin, and it is not installed. Install codex-realtime in bb."],
  [
    /plugin "codex-realtime" is not running/u,
    "The ChatGPT subscription is reached through the codex-realtime plugin, and it is installed but not running. Turn codex-realtime on in bb's plugin settings.",
  ],
  [
    /is not allowed to use the ChatGPT sign-in/u,
    `The codex-realtime plugin does not let Voice Pilot use the ChatGPT sign-in. Add voice-pilot to "Plugins that may use the sign-in" in codex-realtime's settings.`,
  ],
  [/ expired on /u, `The ChatGPT sign-in on the machine that runs bb has expired. Run "codex" there once to refresh it, or "codex login" to sign in again.`],
  [
    /No Codex login found|has no ChatGPT sign-in/u,
    `There is no ChatGPT sign-in on the machine that runs bb. Run "codex login" there and choose Sign in with ChatGPT.`,
  ],
  [
    /Codex login at |ChatGPT token in /u,
    `The ChatGPT sign-in on the machine that runs bb cannot be read. Run "codex login" there and choose Sign in with ChatGPT.`,
  ],
];

/** What codex-realtime answers; only the bearer in its headers is used. */
const SignIn = z.object({ headers: z.record(z.string(), z.string()) });

/** The ChatGPT subscription's bearer, through codex-realtime. */
async function subscriptionBearer(subscription: () => Promise<unknown>): Promise<string> {
  let answer: unknown;
  try {
    answer = await subscription();
  } catch (error) {
    const answered = error instanceof Error ? error.message : String(error);
    const sentence = UNUSABLE.find(([pattern]) => pattern.test(answered))?.[1] ?? NOT_HANDED_OVER;
    throw new ConnectionError(sentence, { cause: error });
  }
  const signIn = SignIn.safeParse(answer);
  const header = signIn.success ? (signIn.data.headers.authorization ?? signIn.data.headers.Authorization ?? "") : "";
  const bearer = header.replace(/^Bearer\s+/u, "").trim();
  if (bearer === "") throw new ConnectionError(NOT_HANDED_OVER);
  return bearer;
}

/** The bearer for the next session. `subscription` asks codex-realtime; it is called only when the subscription is the connection. */
export async function callBearer(a: { connection: Connection; apiKey: string | undefined; subscription(): Promise<unknown> }): Promise<string> {
  const key = (a.apiKey ?? "").trim();
  if (a.connection === "api-key") {
    if (key === "") throw new ConnectionError(NO_KEY);
    return key;
  }
  if (a.connection === "auto" && key !== "") return key;
  try {
    return await subscriptionBearer(() => a.subscription());
  } catch (error) {
    if (a.connection !== "auto" || !(error instanceof ConnectionError)) throw error;
    throw new ConnectionError(
      `No OpenAI API key is set, so Voice Pilot tried the ChatGPT subscription. ${error.message} Or add an OpenAI API key in Voice Pilot's settings.`,
      { cause: error.cause },
    );
  }
}
