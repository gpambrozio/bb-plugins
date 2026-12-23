/**
 * The command palette's FirstMate commands. bb 0.51 hands each `run` what it needs: the SDK client to call
 * this plugin's RPCs, navigation, and the side panel of the surface it was run from.
 */
import type { PluginCommandContext } from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import type { z } from "zod";

import type { rpcContract as RpcContract } from "../server";
import { rpcContract } from "../shared/contract";
import { openIntro } from "./intro-store";
import { reportError } from "./notify";
import { deliverCatchup, deliverToMate } from "./use-mate-sender";

export const PANEL_ACTION_ID = "firstmate";

/** The plugin's id, which a command needs to call its own RPCs through the SDK: `bb.pluginId` on the server. */
export const PLUGIN_ID = "firstmate-crew";

type Contract = typeof RpcContract;
type Method = Extract<keyof Contract, string>;

/**
 * One of this plugin's RPCs, from a command: `useRpc` needs a component, and a command's `run` is none. The
 * answer is checked against the contract's output, as `useRpc` does.
 */
export function callRpc<M extends Method>(
  context: Pick<PluginCommandContext, "sdk">,
  method: M,
  input: z.input<Contract[M]["input"]>,
): Promise<z.output<Contract[M]["output"]>> {
  return context.sdk.plugins.callRpc({
    pluginId: PLUGIN_ID,
    method,
    input: input as never,
    outputSchema: rpcContract[method].output as never,
  });
}

/** Selects the FirstMate tab in the surface the command was run from; false when bb declined. */
export function openTab(context: Pick<PluginCommandContext, "panel">): boolean {
  return context.panel.openTab({ tab: { id: PANEL_ACTION_ID, context: { kind: "thread" }, availability: "action" } });
}

/** Goes to the first mate's thread, with the FirstMate tab open when this thread already is it. */
export function openFirstMate(context: PluginCommandContext): void {
  (async () => {
    const { mate } = await callRpc(context, "fleet.load", {});
    if (mate === null) {
      // Nowhere to go: the tab on this thread offers to adopt it, and settings can launch one.
      if (context.threadId === null || !openTab(context)) {
        toast.error("No first mate aboard. Run “FirstMate: get started”, or launch one from FirstMate's settings.");
      }
      return;
    }
    if (context.threadId === mate.threadId) openTab(context);
    else context.navigate.toThread(mate.threadId);
  })().catch(reportError);
}

/** Asks the first mate for its bearings, as the board's button does. */
export function askFirstMate(context: PluginCommandContext, command: "bearings"): void {
  // One message at a time with the board's buttons, so a double press sends it once.
  deliverToMate(
    () => callRpc(context, "mate.command", { command, args: "" }),
    () => toast.success("Sent to the first mate."),
  );
}

/** Asks the first mate what is new, as the board's Catchup button does. */
export function askCatchup(context: PluginCommandContext): void {
  deliverCatchup(() => callRpc(context, "mate.catchup", {}));
}

/** Opens the first-run guide, or goes to the first mate when one is already aboard. */
export function getStarted(context: PluginCommandContext): void {
  (async () => {
    const { mate } = await callRpc(context, "fleet.load", {});
    if (mate === null) {
      openIntro();
      return;
    }
    toast.info("Your first mate is already aboard.");
    context.navigate.toThread(mate.threadId);
  })().catch(reportError);
}
