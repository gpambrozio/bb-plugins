// voice-pilot — the server entry.
//
// Wiring only. So far it registers one read, `session.view`, which answers that no voice session
// is live; the session itself arrives with the next build slices (see AGENTS.md).
import { defineRpcContract, type BbPluginApi, type ExperimentalPluginRpcCaller } from "@get-bb/plugin-sdk";
import { z } from "zod";

export const rpcContract = defineRpcContract({
  "session.view": { input: z.object({}), output: z.null() },
});

/**
 * Only bb's own app and command line may ask. bb names every caller that is not another plugin
 * "client", so this refuses a plugin calling through `bb.sdk.plugins.callRpc`.
 */
function requireClient(caller: ExperimentalPluginRpcCaller | undefined): void {
  if (caller?.kind !== "client") throw new Error("Voice Pilot answers only bb's own app and command line.");
}

export default async function plugin(bb: BbPluginApi): Promise<void> {
  bb.rpc.register(rpcContract, {
    "session.view": (_input, context) => {
      requireClient(context?.experimental_caller);
      return null;
    },
  });
}
