/**
 * The session tools over MCP, for a Codex fork. bb gives a Codex fork the plugin tools its source thread
 * started with and none of its own, but it does get an MCP server a plugin contributes
 * (`bb.agents.experimental_contributeMcpServers`, bb 0.52). The server is one route of this plugin over
 * the same `sessionTools` as everywhere else; bb makes it reachable from the machine the fork runs on.
 *
 * Which session is calling is decided by a secret in a header, never by a thread id. It is made for one
 * session thread, 256 random bits, and lives only in memory here and in what bb hands that thread's agent:
 * the store keeps its SHA-256. A Codex process keeps the secret it started with, so the hash still admits
 * it after a plugin reload, and a process started later gets a new one beside it. A session that ends takes
 * its secrets with it, the hashes and the ones in memory (`LearningStore.forgetSecrets`).
 */
import { createHash, randomBytes } from "node:crypto";

import type { BbPluginApi, PluginAgentConfigurationContext } from "@get-bb/plugin-sdk";
import { z } from "zod";

import { forkGetsMcp, MCP_FORK_PROVIDER } from "./bb-ports";
import { MCP_SERVER_NAME } from "./content";
import type { LearningStore, SessionRow } from "./store";
import { guarded, type SessionTool } from "./tools";

export const MCP_ROUTE = "/session-mcp";
export const SECRET_HEADER = "x-learning-session-secret";

/**
 * What a call without a good secret is told. Codex shows it to its agent, so it names the way back: when it
 * said only that no session was open, an agent whose secret had stopped working believed it and gave up.
 */
export const REFUSAL =
  "This call's secret opens no learning session. If you are running one, go on with the `bb learning` commands from the shell (`ask`, `feedback`, `finish`): they say whether it is still open.";

/** What the tools do: they add to this session's record and show its card, delete nothing, and reach nothing outside bb. */
const ANNOTATIONS = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };

const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"];

const RequestSchema = z.object({
  id: z.union([z.string(), z.number()]).optional(),
  method: z.string(),
  params: z.object({ protocolVersion: z.string().optional(), name: z.string().optional(), arguments: z.unknown() }).partial().optional(),
});
type McpRequest = z.output<typeof RequestSchema>;

class UnknownCall extends Error {}

/** Answers one JSON-RPC request's `result`, for the thread its secret was made for. */
async function answer(tools: readonly SessionTool[], threadId: string, { method, params }: McpRequest): Promise<object> {
  switch (method) {
    case "initialize": {
      const asked = params?.protocolVersion;
      return {
        protocolVersion: asked !== undefined && PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
        capabilities: { tools: {} },
        serverInfo: { name: "learning-exercises", version: "1" },
      };
    }
    case "ping":
      return {};
    case "tools/list":
      return {
        tools: tools.map((tool) => ({
          name: tool.name,
          description: tool.description("message"),
          inputSchema: z.toJSONSchema(tool.parameters, { io: "input" }),
          annotations: ANNOTATIONS,
        })),
      };
    case "tools/call": {
      const tool = tools.find(({ name }) => name === params?.name);
      if (tool === undefined) throw new UnknownCall("Unknown tool");
      const input = tool.parameters.safeParse(params?.arguments ?? {});
      if (!input.success) return { content: [{ type: "text", text: `Invalid arguments:\n${z.prettifyError(input.error)}` }], isError: true };
      const result = await guarded(() => tool.run(threadId, input.data, "message"));
      return typeof result === "string" ? { content: [{ type: "text", text: result }] } : result;
    }
    default:
      throw new UnknownCall("Method not found");
  }
}

/**
 * Registers the route and contributes the server to every Codex fork that is an open session
 * (`sessionOf`, the check `configure` makes). On a bb before 0.52 it does nothing.
 */
export function registerSessionMcp(
  bb: BbPluginApi,
  deps: { store: LearningStore; tools: readonly SessionTool[]; sessionOf(context: PluginAgentConfigurationContext): SessionRow | null },
): void {
  if (!forkGetsMcp(bb, MCP_FORK_PROVIDER)) return;
  const hash = (secret: string) => createHash("sha256").update(secret).digest("hex");
  /** This load's secret per session and thread: bb asks on every turn and must get the same answer. */
  const secrets = new Map<string, Map<string, string>>();
  deps.store.onSecretsForgotten = (sessionId) => void secrets.delete(sessionId);

  bb.http.route("POST", MCP_ROUTE, async (c) => {
    // Looked up by its hash, so how long the lookup takes says nothing about a secret.
    const threadId = deps.store.threadOfSecret(hash(c.req.header(SECRET_HEADER) ?? ""));
    if (threadId === null) return c.json({ error: REFUSAL }, 403);
    const request = RequestSchema.safeParse(await c.req.json().catch(() => null));
    if (!request.success) return c.json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid request" } }, 400);
    const { id } = request.data;
    if (id === undefined) return c.body(null, 202);
    try {
      return c.json({ jsonrpc: "2.0", id, result: await answer(deps.tools, threadId, request.data) });
    } catch (error) {
      if (error instanceof UnknownCall) return c.json({ jsonrpc: "2.0", id, error: { code: -32601, message: error.message } });
      bb.log.warn(`A learning session's MCP call failed: ${error instanceof Error ? error.message : String(error)}`);
      return c.json({ jsonrpc: "2.0", id, error: { code: -32603, message: "Learning Exercises could not do that. Try again." } });
    }
  });
  // No event stream: every answer is the response to its POST.
  bb.http.route("GET", MCP_ROUTE, (c) => c.body(null, 405));

  bb.agents.experimental_contributeMcpServers((context) => {
    const session = context.provider.id === MCP_FORK_PROVIDER ? deps.sessionOf(context) : null;
    if (session === null || session.mode !== "fork") return null;
    const ofSession = secrets.get(session.id) ?? new Map<string, string>();
    let secret = ofSession.get(context.thread.id);
    if (secret === undefined) {
      secret = randomBytes(32).toString("base64url");
      deps.store.addSecret(hash(secret), session.id, context.thread.id);
      secrets.set(session.id, ofSession.set(context.thread.id, secret));
    }
    return [{ name: MCP_SERVER_NAME, route: MCP_ROUTE, headers: { [SECRET_HEADER]: secret } }];
  });
}
