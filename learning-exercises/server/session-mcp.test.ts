/**
 * The session tools over MCP for a Codex fork: who gets the server, what the secret admits, and that a
 * question asked there answers at once and delivers its answer as a message. The plugin runs whole, over
 * the SDK's fake host; a second plugin over the same store stands for a reload.
 */
import { createFakePluginHost, makePluginAgentConfigurationContext } from "@get-bb/plugin-sdk/testing";
import Database from "better-sqlite3";
import { beforeEach, describe, expect, it } from "vitest";

import { learningPlugin } from "../server";
import { MCP_ROUTE, REFUSAL, SECRET_HEADER } from "./session-mcp";
import { FakePorts, thread } from "./testing/fake-ports";
import { TOOL_NAMES } from "./tools";

const WORK = "thr_work";

let ports: FakePorts;
let db: Database.Database;

beforeEach(() => {
  ports = new FakePorts();
  ports.threads.set(WORK, thread({ id: WORK, providerId: "codex" }));
  db = new Database(":memory:");
  db.pragma("foreign_keys = ON");
});

/** Loads the plugin over the test's store and bb; called again, it is the copy a reload starts. */
async function load(options: { olderBb?: boolean } = {}) {
  const { bb, harness } = createFakePluginHost({ pluginId: "learning-exercises" });
  const agents = options.olderBb === true ? Object.assign(Object.create(bb.agents) as typeof bb.agents, { experimental_contributeMcpServers: undefined }) : bb.agents;
  const storage = Object.assign(Object.create(bb.storage) as typeof bb.storage, { database: () => db });
  await learningPlugin({ ports: () => ports })(Object.assign(Object.create(bb) as typeof bb, { agents, storage }));
  await new Promise((resolve) => setImmediate(resolve));

  const servers = (threadId: string, session: string, provider = "codex", sourceThreadId = WORK) => {
    const context = makePluginAgentConfigurationContext({ thread: { id: threadId, sourceThreadId }, pluginMetadata: { session } });
    return harness.experimental_resolveMcpServers({ ...context, provider: { ...context.provider, id: provider } });
  };
  /** One JSON-RPC request to the route, with this secret in the header (none when null). */
  const post = (secret: string | null, body: object) =>
    harness.fetchHttp("POST", MCP_ROUTE, {
      headers: { "content-type": "application/json", ...(secret === null ? {} : { [SECRET_HEADER]: secret }) },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, ...body }),
    });
  const call = async (secret: string, name: string, args: object) => {
    const response = await post(secret, { method: "tools/call", params: { name, arguments: args } });
    expect(response.status).toBe(200);
    const { result } = (await response.json()) as { result: { content: { text: string }[]; isError?: boolean } };
    return { text: result.content[0]!.text, isError: result.isError ?? false };
  };
  return { harness, servers, post, call };
}
type Loaded = Awaited<ReturnType<typeof load>>;

/** Starts a session from the work thread and reads the secret its fork is given. */
async function startSession(plugin: Loaded) {
  await plugin.harness.callRpc("startSession", { threadId: WORK, topic: "Add median", trigger: "manual", refs: {} });
  const { sessionId } = ports.forks.at(-1)!;
  const { id: fork } = [...ports.threads.values()].at(-1)!;
  return { sessionId, fork, secret: await secretOf(plugin, fork, sessionId) };
}

async function secretOf(plugin: Loaded, threadId: string, sessionId: string): Promise<string> {
  const [server] = await plugin.servers(threadId, sessionId);
  return server!.headers[SECRET_HEADER]!;
}

const QUESTION = { type: "prediction", question: "What does `median([])` do?" };
const settle = () => new Promise((resolve) => setImmediate(resolve));

describe("who gets the server", () => {
  it("only the Codex fork that is the open session, with the same header each time", async () => {
    const plugin = await load();
    const { sessionId, fork, secret } = await startSession(plugin);
    expect(await plugin.servers(fork, sessionId)).toEqual([
      { name: "learning", url: { serverPath: `/api/v1/plugins/learning-exercises/http${MCP_ROUTE}` }, headers: { [SECRET_HEADER]: secret } },
    ]);
    expect(await plugin.servers(fork, sessionId, "claude-code")).toEqual([]);
    expect(await plugin.servers(WORK, "ses_made_up")).toEqual([]);
    // An orientation session's spawned thread has the plugin tools already.
    db.prepare("UPDATE sessions SET mode = 'spawn' WHERE id = ?").run(sessionId);
    expect(await plugin.servers(fork, sessionId)).toEqual([]);
    db.prepare("UPDATE sessions SET mode = 'fork' WHERE id = ?").run(sessionId);
    // Another thread that writes the session's id into its own metadata.
    expect(await plugin.servers("thr_other", sessionId)).toEqual([]);
    await plugin.harness.callRpc("finishSession", { sessionId });
    expect(await plugin.servers(fork, sessionId)).toEqual([]);
  });

  it("on a bb without contributed servers the plugin loads and registers no route", async () => {
    const { harness } = await load({ olderBb: true });
    expect(harness.registrations.httpRoutes).toEqual([]);
  });
});

describe("the secret", () => {
  it("is needed for every method, and is not in the store", async () => {
    const plugin = await load();
    const { sessionId, fork, secret } = await startSession(plugin);
    for (const wrong of [null, "", "x", fork, sessionId, `${secret.slice(0, -1)}_`]) {
      for (const method of ["initialize", "tools/list", "tools/call"]) {
        const response = await plugin.post(wrong, { method, params: { name: "learning_ask", arguments: QUESTION } });
        expect(response.status).toBe(403);
        // The agent reads this: without the commands named, it took the session for over and gave up.
        expect(await response.json()).toEqual({ error: REFUSAL });
      }
    }
    expect(REFUSAL).toContain("`bb learning` commands");
    expect(ports.cards).toHaveLength(0);
    expect(JSON.stringify(db.prepare("SELECT * FROM session_secrets").all())).not.toContain(secret);
    expect(JSON.stringify(plugin.harness.logEntries)).not.toContain(secret);
  });

  it("opens only its own session", async () => {
    const plugin = await load();
    const first = await startSession(plugin);
    ports.threads.set("thr_work_2", thread({ id: "thr_work_2", providerId: "codex" }));
    await plugin.harness.callRpc("startSession", { threadId: "thr_work_2", topic: "Parse", trigger: "manual", refs: {} });
    await plugin.call(first.secret, "learning_ask", QUESTION);
    expect(ports.cards.map(({ request }) => request.threadId)).toEqual([first.fork]);
  });

  it("still works after a reload, beside the new copy's own", async () => {
    const { sessionId, fork, secret } = await startSession(await load());
    const reloaded = await load();
    const next = await secretOf(reloaded, fork, sessionId);
    expect(next).not.toBe(secret);
    expect((await reloaded.call(secret, "learning_ask", QUESTION)).isError).toBe(false);
    expect((await reloaded.call(next, "learning_ask", QUESTION)).text).toContain("already waiting");
  });

  it("ends with the session, finished or deleted", async () => {
    const plugin = await load();
    const { sessionId, secret } = await startSession(plugin);
    expect((await plugin.call(secret, "learning_finish", { summary: "Covered medians." })).text).toContain("finished");
    expect((await plugin.post(secret, { method: "tools/list" })).status).toBe(403);
    await plugin.harness.callRpc("deleteSession", { sessionId });
    expect(db.prepare("SELECT COUNT(*) AS n FROM session_secrets").get()).toEqual({ n: 0 });
  });
});

describe("the tools", () => {
  it("are the plugin tools, declared as adding to bb's own record only", async () => {
    const plugin = await load();
    const { secret } = await startSession(plugin);
    const opened = (await (await plugin.post(secret, { method: "initialize", params: { protocolVersion: "2025-06-18" } })).json()) as { result: object };
    expect(opened.result).toMatchObject({ protocolVersion: "2025-06-18", capabilities: { tools: {} } });
    expect((await plugin.post(secret, { id: undefined, method: "notifications/initialized" })).status).toBe(202);
    const { result } = (await (await plugin.post(secret, { method: "tools/list" })).json()) as { result: { tools: { name: string; description: string; inputSchema: object; annotations: object }[] } };
    expect(result.tools.map((tool) => tool.name)).toEqual([...TOOL_NAMES]);
    for (const tool of result.tools) {
      expect(tool.annotations).toEqual({ readOnlyHint: false, destructiveHint: false, openWorldHint: false });
      const registered = plugin.harness.registrations.agentTools.find(({ name }) => name === tool.name)!;
      expect(tool.inputSchema).toMatchObject({ properties: (registered.inputSchema as { properties: object }).properties });
    }
    expect(result.tools[0]!.description).toContain("arrives as your next message");
  });

  it("asks and returns at once; the answer arrives as a message, and the verdict is recorded", async () => {
    const plugin = await load();
    const { fork, secret } = await startSession(plugin);
    expect((await plugin.call(secret, "learning_ask", QUESTION)).text).toContain("End your turn now");
    expect(ports.sends).toEqual([]);
    ports.cards[0]!.resolve({ outcome: "submitted", value: { action: "answer", answer: "It raises", confidence: 4 } });
    await settle();
    expect(ports.sends).toEqual([{ threadId: fork, visible: "Answered question 1.", agentOnly: expect.stringContaining('"It raises"') }]);
    expect((await plugin.call(secret, "learning_feedback", { verdict: "correct", feedback: "Yes." })).text).toContain("Recorded your verdict on question 1");
  });

  it("refuses bad arguments and a bad form with the reasons, and an unknown tool or method", async () => {
    const plugin = await load();
    const { secret } = await startSession(plugin);
    expect(await plugin.call(secret, "learning_ask", { type: "prediction" })).toMatchObject({ isError: true, text: expect.stringContaining("question") });
    const form = { items: [{ kind: "scale", id: "s", label: "S", max: 40 }] };
    expect(await plugin.call(secret, "learning_ask", { ...QUESTION, form })).toMatchObject({ isError: true, text: expect.stringContaining("answer form was refused") });
    expect(ports.cards).toHaveLength(0);
    for (const body of [{ method: "tools/call", params: { name: "orient_finish" } }, { method: "resources/list" }]) {
      expect(await (await plugin.post(secret, body)).json()).toMatchObject({ error: { code: -32601 } });
    }
    expect((await plugin.harness.fetchHttp("GET", MCP_ROUTE)).status).toBe(405);
  });
});
