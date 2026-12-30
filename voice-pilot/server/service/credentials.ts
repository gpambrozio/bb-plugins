// Where a call's bearer comes from, by the Connection setting:
//
// - "api-key": the OpenAI API key setting, a bb secret (a 0600 file on the server, never sent to the app).
// - "chatgpt": the ChatGPT subscription, from this repository's codex-realtime plugin (its
//   `realtimeConnection` call), which must list voice-pilot among the plugins that may use the sign-in.
//   bb's build refuses a server import from outside the plugin folder, so the credential comes over RPC.
// - "auto": the API key when one is set, else the ChatGPT subscription.
//
// The bearer is held in server memory for one call's life (the offer, the control connection, the
// hang-up) and is never logged or sent to the app.
import { z } from "zod";

export const CONNECTIONS = ["auto", "api-key", "chatgpt"] as const;
export type Connection = (typeof CONNECTIONS)[number];

/** The voice service cannot be reached this way. The message is safe to show and to speak: it never holds a credential. */
export class ConnectionError extends Error {
  override name = "ConnectionError";
}

/** What codex-realtime answers; only the bearer in its headers is used. */
const SignIn = z.object({ headers: z.record(z.string(), z.string()) });

/** The ChatGPT subscription's bearer, through codex-realtime. */
async function subscriptionBearer(subscription: () => Promise<unknown>): Promise<string> {
  let answer: unknown;
  try {
    answer = await subscription();
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new ConnectionError(
      `Voice Pilot needs the ChatGPT sign-in from the codex-realtime plugin, with voice-pilot on its "Plugins that may use the sign-in" list, or an OpenAI API key in Voice Pilot's settings. codex-realtime answered: ${reason}`,
    );
  }
  const signIn = SignIn.safeParse(answer);
  const header = signIn.success ? (signIn.data.headers.authorization ?? signIn.data.headers.Authorization ?? "") : "";
  const bearer = header.replace(/^Bearer\s+/u, "").trim();
  if (bearer === "") throw new ConnectionError("codex-realtime answered without a bearer header.");
  return bearer;
}

/** The bearer for the next call. `subscription` asks codex-realtime; it is called only when the subscription is the connection. */
export async function callBearer(a: { connection: Connection; apiKey: string | undefined; subscription(): Promise<unknown> }): Promise<string> {
  const key = (a.apiKey ?? "").trim();
  if (a.connection === "api-key" || (a.connection === "auto" && key !== "")) {
    if (key === "") throw new ConnectionError("Voice Pilot's Connection is set to the API key, but no OpenAI API key is set. Add one in Voice Pilot's settings.");
    return key;
  }
  return subscriptionBearer(() => a.subscription());
}
