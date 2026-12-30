import { describe, expect, it } from "vitest";

import { callBearer, type Connection } from "./credentials";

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
    await expect(missing.bearer).rejects.toThrow(/no OpenAI API key is set/u);
    expect([...chosen.asked, ...missing.asked]).toEqual([]);
  });

  it("takes the bearer from the header however it is spelled", async () => {
    await expect(ask("chatgpt", undefined, async () => ({ ...SIGN_IN, headers: { Authorization: "Bearer other-token" } })).bearer).resolves.toBe("other-token");
  });
});
