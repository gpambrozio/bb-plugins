/**
 * Tools an agent must see without searching. Antigravity keeps only part of a long tool list, so bb 0.52
 * lists the tools marked `experimental_alwaysListed` there, while they fit its budget, and serves the rest
 * through a search tool. The budget is one for every plugin's marked tools: keep these schemas small
 * (`listed-tools.test.ts` holds the sizes).
 */
import type { BbPluginApi } from "@get-bb/plugin-sdk";

type RegisterTool = BbPluginApi["agents"]["registerTool"];

/** `bb.agents.registerTool` with the mark, or without it on a bb before 0.52, which refuses the field. */
export function listedToolRegistrar(bb: BbPluginApi): RegisterTool {
  const register = (tool: object) => bb.agents.registerTool(tool as Parameters<RegisterTool>[0]);
  return ((tool: object) => {
    try {
      register({ ...tool, experimental_alwaysListed: true });
    } catch (error) {
      if (!(error instanceof Error && error.message.includes("unknown field: experimental_alwaysListed"))) throw error;
      register(tool);
    }
  }) as RegisterTool;
}
