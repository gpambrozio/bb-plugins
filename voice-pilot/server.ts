// voice-pilot — the server entry.
//
// Wiring only: the settings, the session log's database, the one live session with what it reaches outside
// through (the voice service, bb as it is read, the actions port), the RPCs, the sound socket and the script of the
// window's sound processors, and the session's end when bb unloads the plugin. What each piece does is in the
// folder it comes from, where it is tested without bb.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";

import type { ActionsPort } from "./server/actions/port";
import { carryOut } from "./server/actions/run";
import { sdkActions } from "./server/actions/sdk-port";
import type { ActionOutcome, Proposal } from "./server/catalog/types";
import { MIGRATIONS, logStore } from "./server/log/store";
import { type BbReads, sdkReads } from "./server/reading/bb-reads";
import { rpcHandlers } from "./server/rpc";
import { callBearer } from "./server/service/credentials";
import { type Clock, type RealtimePort, systemClock } from "./server/service/ports";
import { type WireDeps, realtimePort } from "./server/service/wire";
import { Sessions } from "./server/session/sessions";
import { SETTINGS, sessionConfig } from "./server/settings";
import { rpcContract } from "./shared/contract";
import { SESSION_CHANNEL } from "./shared/protocol";
import { SOUND_ROUTE, WORKLETS_ROUTE } from "./shared/sound";
import { WORKLETS } from "./shared/worklets";

/**
 * `carryOut` with the fourth argument it is given here, for as long as its own type lacks it: when it has it,
 * this no longer compiles, and the cast in `act` below goes.
 */
type CarryOutWhileWanted = (...given: [...Parameters<typeof carryOut>, wanted: () => boolean]) => ReturnType<typeof carryOut>;

export interface PluginOptions {
  /** The voice service. Tests hand in a fake; bb gets the real one. */
  realtime?: RealtimePort;
  clock?: Clock;
}

export function createPlugin(options: PluginOptions = {}) {
  return async function plugin(bb: BbPluginApi): Promise<void> {
    const settings = bb.settings.define(SETTINGS);

    const db = bb.storage.database();
    bb.storage.migrate(db, MIGRATIONS);
    const log = logStore(db, (message) => bb.log.warn(message));

    const reads = sdkReads(bb);
    const sessions = new Sessions({
      // The voice service over this process's own WebSocket. Node's takes request headers in an init object where a
      // browser's takes protocols, which is how the DOM types this name. wire.ts sends the bearer that way.
      realtime: options.realtime ?? realtimePort({ WebSocket: WebSocket as unknown as WireDeps["WebSocket"] }),
      clock: options.clock ?? systemClock,
      reads,
      config: async () => sessionConfig(await settings.get()),
      // The ChatGPT sign-in is codex-realtime's to hand over. It is asked for when a Talk is taken, never while
      // the plugin loads: bb refuses a plugin's call from its factory.
      bearer: (config) =>
        callBearer({
          connection: config.connection,
          apiKey: config.apiKey,
          subscription: () => bb.sdk.plugins.callRpc({ pluginId: "codex-realtime", method: "realtimeConnection", input: {}, outputSchema: z.unknown() }),
        }),
      // The one place a change to bb starts from, and only for what the session's core asks for after a plain yes
      // (CF-8). The port is made when an action is carried out, never while the plugin loads. `wanted` is the
      // session's word on whether the action may still begin: not after its time is up, not after the session's end.
      act: (proposal, wanted) => (carryOut as CarryOutWhileWanted)(sdkActions(bb), proposal, reads, wanted),
      publish: (signal) => bb.realtime.publish(SESSION_CHANNEL, signal),
      warn: (message) => bb.log.warn(message),
      log,
      newId: () => `vp_${crypto.randomUUID()}`,
      newTicket: () => crypto.randomUUID(),
    });
    bb.onDispose(() => sessions.dispose());

    bb.rpc.register(rpcContract, rpcHandlers(sessions, log));
    // Both routes are behind bb's own sign-in ("local", the default); the socket also wants its session's ticket.
    bb.http.experimental_websocket(SOUND_ROUTE, (context) => sessions.sound(context.url.searchParams));
    const script = { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store" };
    bb.http.route("GET", WORKLETS_ROUTE, () => new Response(WORKLETS, { headers: script }));
  };
}

export default createPlugin();
