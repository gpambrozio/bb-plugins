// The handlers of the plugin's RPCs, and the gate in front of every one of them.
//
// PS-3: only bb's own app and command line start a session or read its log. A session spends the user's key or
// their subscription and reads their threads aloud, and the log holds what was said, so another plugin is
// refused before anything runs. This is not an app-only gate: bb names its command line a client like its app,
// so anything that can run `bb` on this bb passes it, as it could reach bb's own thread commands.
import { experimental_PluginRpcRefusal as Refusal, type ExperimentalPluginRpcCaller, type ExperimentalPluginRpcHandlersWithContext } from "@get-bb/plugin-sdk";

import type { rpcContract } from "../shared/contract";
import type { LogStore } from "./log/store";
import { ConnectionError } from "./service/credentials";
import { type Sessions, StartEnded } from "./session/sessions";

type Handlers = ExperimentalPluginRpcHandlersWithContext<typeof rpcContract>;

/** Throws unless bb names the caller a client. Another plugin is refused, and so is a caller bb did not name. */
export function requireClient(caller: ExperimentalPluginRpcCaller | undefined): void {
  if (caller?.kind !== "client") throw new Refusal({ code: "forbidden", message: "Forbidden: Voice Pilot answers only bb's own app and command line." });
}

/** `handlers` with the gate in front of each, so that none can be reached around it. */
function gated(handlers: Handlers): Handlers {
  type Handler = (input: never, context: never) => unknown;
  const behind: Record<string, Handler> = {};
  for (const [method, handler] of Object.entries(handlers as Record<string, Handler>)) {
    behind[method] = (input: never, context: never) => {
      requireClient((context as { experimental_caller?: ExperimentalPluginRpcCaller } | undefined)?.experimental_caller);
      return handler(input, context);
    };
  }
  return behind as Handlers;
}

export function rpcHandlers(sessions: Pick<Sessions, "start" | "cancel" | "intent" | "alive" | "screen" | "view">, log: Pick<LogStore, "sessions" | "entries">): Handlers {
  return gated({
    "session.start": async (input) => {
      try {
        return await sessions.start(input);
      } catch (error) {
        // A Talk that could not start, or was ended first, is the caller's to show and not a crash of the
        // plugin. Only its sentence goes back: what lay behind a ConnectionError stays in bb's log of the plugin.
        if (error instanceof ConnectionError || error instanceof StartEnded) throw new Refusal({ code: "conflict", message: error.message });
        throw error;
      }
    },
    "session.cancel": (input) => {
      sessions.cancel(input);
      return { ok: true as const };
    },
    "session.intent": (input) => {
      sessions.intent(input);
      return { ok: true as const };
    },
    "session.alive": ({ sessionId }) => sessions.alive(sessionId),
    "session.screen": (input) => {
      sessions.screen(input);
      return { ok: true as const };
    },
    "session.view": () => sessions.view(),
    "log.sessions": () => log.sessions(),
    "log.entries": ({ sessionId }) => log.entries(sessionId),
  });
}
