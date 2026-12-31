// voice-pilot — the server entry.
//
// Wiring only: the settings, the session log's database, the one live session with what it reaches outside
// through, the RPCs, the sound socket and the script of the window's sound processors, and the session's end
// when bb unloads the plugin. What each piece does is in the folder it comes from, where it is tested without bb.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";

import { MIGRATIONS, logStore } from "./server/log/store";
import { sdkReads } from "./server/reading/bb-reads";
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

export interface PluginOptions {
  /** The voice service. Tests hand in a fake; bb gets the real one. */
  realtime?: RealtimePort;
  clock?: Clock;
}

/** The voice service over this process's own `WebSocket`. */
function voiceService(): RealtimePort {
  // Node's WebSocket takes request headers in an init object where a browser's takes protocols, which is how
  // the DOM types this name. wire.ts sends the bearer that way, never in the address.
  return realtimePort({ WebSocket: WebSocket as unknown as WireDeps["WebSocket"] });
}

export function createPlugin(options: PluginOptions = {}) {
  return async function plugin(bb: BbPluginApi): Promise<void> {
    const settings = bb.settings.define(SETTINGS);

    const db = bb.storage.database();
    bb.storage.migrate(db, MIGRATIONS);
    const log = logStore(db, (message) => bb.log.warn(message));

    const sessions = new Sessions({
      realtime: options.realtime ?? voiceService(),
      clock: options.clock ?? systemClock,
      reads: sdkReads(bb),
      config: async () => sessionConfig(await settings.get()),
      // The ChatGPT sign-in is codex-realtime's to hand over. It is asked for when a Talk is taken, never while
      // the plugin loads: bb refuses a plugin's call from its factory.
      bearer: (config) =>
        callBearer({
          connection: config.connection,
          apiKey: config.apiKey,
          subscription: () => bb.sdk.plugins.callRpc({ pluginId: "codex-realtime", method: "realtimeConnection", input: {}, outputSchema: z.unknown() }),
        }),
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
