import { describe, expect, it } from "vitest";

import { callBearer, ConnectionError, type Connection } from "./credentials";

/** What codex-realtime's `realtimeConnection` answers (codex-realtime/server/connection.ts). */
const SIGN_IN = {
  protocol: "openai-realtime",
  url: "wss://api.openai.com/v1/realtime?model=gpt-realtime-2.1",
  headers: { authorization: "Bearer chatgpt-token" },
  model: "gpt-realtime-2.1",
};

function ask(connection: Connection, apiKey: string | undefined, subscription: () => Promise<unknown> = async () => SIGN_IN) {
  const asked: string[] = [];
  const bearer = callBearer({
    connection,
    apiKey,
    subscription: async () => {
      asked.push("codex-realtime");
      return subscription();
    },
  });
  return { bearer, asked };
}

describe("the connection", () => {
  it("auto uses the key when one is set, else the subscription", async () => {
    const withKey = ask("auto", "  sk-test-key  ");
    await expect(withKey.bearer).resolves.toBe("sk-test-key");
    expect(withKey.asked).toEqual([]);

    for (const none of [undefined, "", "   "]) {
      const without = ask("auto", none);
      await expect(without.bearer).resolves.toBe("chatgpt-token");
      expect(without.asked).toEqual(["codex-realtime"]);
    }
  });

  it("the subscription, when chosen, is used even with a key set", async () => {
    const chosen = ask("chatgpt", "sk-unused");
    await expect(chosen.bearer).resolves.toBe("chatgpt-token");
    expect(chosen.asked).toEqual(["codex-realtime"]);
  });

  it("the key, when chosen, never asks for the subscription", async () => {
    const chosen = ask("api-key", "sk-test-key");
    await expect(chosen.bearer).resolves.toBe("sk-test-key");
    const missing = ask("api-key", undefined);
    await expect(missing.bearer).rejects.toThrow(/no key is set/u);
    expect([...chosen.asked, ...missing.asked]).toEqual([]);
  });

  it("takes the bearer from the header however it is spelled", async () => {
    await expect(ask("chatgpt", undefined, async () => ({ ...SIGN_IN, headers: { Authorization: "Bearer other-token" } })).bearer).resolves.toBe("other-token");
  });

  it("with the key chosen and none set, says so and where to add one", async () => {
    for (const none of [undefined, "", "  "]) {
      const failed = await failure(ask("api-key", none).bearer);
      expect(failed).toBeInstanceOf(ConnectionError);
      expect(failed.message).toBe("Voice Pilot's connection is set to the OpenAI API key, and no key is set. Add one in Voice Pilot's settings.");
    }
  });
});

async function failure(bearer: Promise<string>): Promise<Error> {
  return bearer.then(
    (value) => {
      throw new Error(`expected a failure, got a bearer of ${value.length} characters`);
    },
    (error: unknown) => error as Error,
  );
}

function throwing(message: string): () => Promise<unknown> {
  return async () => {
    throw new Error(message);
  };
}

/**
 * What reaches Voice Pilot when the subscription cannot be used. bb answers for a plugin that is not there
 * (bb 0.52: `unknown plugin "<id>"`, `plugin "<id>" is not running (status: …)`) and passes a handler's own
 * sentence on, each behind "HTTP <status>: "; the other sentences are codex-realtime's, copied from its
 * server.ts and server/codex-login.ts.
 */
const LOGIN = "/srv/bb/.codex/auth.json";
const SIGN_IN_HINT = "Run `codex login` and choose Sign in with ChatGPT";
const UNUSABLE: Array<[name: string, answered: string, sentence: RegExp]> = [
  ["codex-realtime is not installed", 'HTTP 404: unknown plugin "codex-realtime"', /codex-realtime plugin, and it is not installed\. Install codex-realtime in bb\.$/u],
  [
    "codex-realtime is installed but not running",
    'HTTP 503: plugin "codex-realtime" is not running (status: disabled)',
    /installed but not running\. Turn codex-realtime on in bb's plugin settings\.$/u,
  ],
  [
    "voice-pilot is not on its list",
    "HTTP 500: Plugin voice-pilot is not allowed to use the ChatGPT sign-in. Add it to codex-realtime's allowed plugins setting.",
    /does not let Voice Pilot use the ChatGPT sign-in\. Add voice-pilot to "Plugins that may use the sign-in" in codex-realtime's settings\.$/u,
  ],
  [
    "there is no sign-in",
    `HTTP 500: No Codex login found at ${LOGIN}. ${SIGN_IN_HINT} on the machine running the bb server.`,
    /^There is no ChatGPT sign-in on the machine that runs bb\. Run "codex login" there and choose Sign in with ChatGPT\.$/u,
  ],
  [
    "the sign-in expired",
    `HTTP 500: The ChatGPT sign-in in ${LOGIN} expired on 2026-12-01T00:00:00.000Z. Run \`codex\` once to refresh it, or \`codex login\` to sign in again.`,
    /^The ChatGPT sign-in on the machine that runs bb has expired\. Run "codex" there once to refresh it, or "codex login" to sign in again\.$/u,
  ],
  [
    "the sign-in cannot be read",
    `HTTP 500: The Codex login at ${LOGIN} is not valid JSON. ${SIGN_IN_HINT}.`,
    /^The ChatGPT sign-in on the machine that runs bb cannot be read\. Run "codex login" there and choose Sign in with ChatGPT\.$/u,
  ],
  ["anything else", "HTTP 500: fetch failed", /^The codex-realtime plugin did not hand over the ChatGPT sign-in\. Try again/u],
];

describe("Review Focus 2: a subscription that cannot be used", () => {
  it("each way the subscription can be unusable has its own sentence and no token", async () => {
    await expect(
      callBearer({
        connection: "chatgpt",
        apiKey: undefined,
        subscription: async () => {
          throw new Error("Plugin voice-pilot is not allowed to use the ChatGPT sign-in. …");
        },
      }),
    ).rejects.toThrow(/codex-realtime/u);

    const sentences = new Set<string>();
    for (const [, answered] of UNUSABLE) sentences.add((await failure(ask("chatgpt", "sk-unused", throwing(answered)).bearer)).message);
    expect(sentences.size).toBe(UNUSABLE.length);
  });

  it.each(UNUSABLE)("%s: says which and what to do, in its own words", async (_name, answered, sentence) => {
    const failed = await failure(ask("chatgpt", undefined, throwing(answered)).bearer);
    expect(failed).toBeInstanceOf(ConnectionError);
    expect(failed.message).toMatch(sentence);
    // Nothing of what was answered is passed on: it names a file on the server's machine.
    expect(failed.message).not.toContain(LOGIN);
    expect(failed.message).not.toContain("HTTP");
    expect(failed.message).not.toContain("`");
  });

  it.each([
    `The Codex login at ${LOGIN} has no ChatGPT sign-in. ${SIGN_IN_HINT}.`,
    `Could not read the Codex login at ${LOGIN} (EACCES). ${SIGN_IN_HINT}.`,
    `The ChatGPT token in ${LOGIN} is not a well-formed token. ${SIGN_IN_HINT}.`,
    `The ChatGPT token in ${LOGIN} has no readable expiry. ${SIGN_IN_HINT}.`,
  ])("codex-realtime's other sentences are told apart too: %s", async (answered) => {
    const failed = await failure(ask("chatgpt", undefined, throwing(answered)).bearer);
    expect(failed.message).toMatch(answered.includes("has no ChatGPT sign-in") ? /^There is no ChatGPT sign-in/u : /cannot be read/u);
    expect(failed.message).not.toContain(LOGIN);
  });

  it("never holds a token, whatever was answered", async () => {
    const leaky = throwing("refused Bearer chatgpt-token for eyJhbGciOiJSUzI1NiJ9.eyJleHAiOjF9.c2ln");
    const failed = await failure(ask("chatgpt", undefined, leaky).bearer);
    expect(failed).toBeInstanceOf(ConnectionError);
    expect(failed.message).not.toMatch(/chatgpt-token|eyJ/u);
  });

  it("keeps what was answered as the cause, for the log", async () => {
    const failed = await failure(ask("chatgpt", undefined, throwing("HTTP 500: fetch failed")).bearer);
    expect((failed.cause as Error).message).toBe("HTTP 500: fetch failed");
  });

  it.each([null, "wss://api.openai.com", {}, { headers: {} }, { headers: { authorization: "Bearer   " } }, { headers: { authorization: 7 } }])(
    "an answer with no bearer in it is no sign-in: %j",
    async (answer) => {
      const failed = await failure(ask("chatgpt", undefined, async () => answer).bearer);
      expect(failed).toBeInstanceOf(ConnectionError);
      expect(failed.message).toMatch(/^The codex-realtime plugin did not hand over the ChatGPT sign-in\. Try again/u);
    },
  );

  it("on auto with no key, says that neither is there, why the subscription is not, and both ways out", async () => {
    const failed = await failure(ask("auto", undefined, throwing('HTTP 404: unknown plugin "codex-realtime"')).bearer);
    expect(failed).toBeInstanceOf(ConnectionError);
    expect(failed.message).toBe(
      "No OpenAI API key is set, so Voice Pilot tried the ChatGPT subscription. " +
        "The ChatGPT subscription is reached through the codex-realtime plugin, and it is not installed. Install codex-realtime in bb. " +
        "Or add an OpenAI API key in Voice Pilot's settings.",
    );
    expect((failed.cause as Error).message).toBe('HTTP 404: unknown plugin "codex-realtime"');

    const unknown = await failure(ask("auto", " ", throwing("HTTP 500: fetch failed")).bearer);
    expect(unknown.message).toBe(
      "No OpenAI API key is set, so Voice Pilot tried the ChatGPT subscription. " +
        "The codex-realtime plugin did not hand over the ChatGPT sign-in. Try again, and reload codex-realtime if it keeps failing. " +
        "Or add an OpenAI API key in Voice Pilot's settings.",
    );
  });
});
