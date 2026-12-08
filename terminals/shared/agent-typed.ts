/**
 * What the server tells the page when a tab's agent typed a command into it.
 * Apart from shared/agent.ts because it needs zod: the settings section that
 * loads with every window imports shared/agent.ts, and zod belongs only in the
 * page's own chunk (app.tsx). No SDK import, so the app may use it.
 */
import { z } from "zod";

/** Published when the agent typed a command into a tab, so every window showing it can say so. */
export const AGENT_TYPED = "agent-typed";

export const AgentTypedSchema = z.object({ terminalId: z.string().min(1), command: z.string() });

export type AgentTyped = z.infer<typeof AgentTypedSchema>;
