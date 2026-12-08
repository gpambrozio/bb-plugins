/**
 * The app-facing RPC handlers. A session spends the owner's OpenAI key or ChatGPT plan and acts in bb for
 * them, so another plugin is refused before anything runs, the credential lookup and the takeover of a live
 * session included; so are the debug log and the voice hooks' status and editor. The editor loads and saves a
 * machine's hook file by its name, never a path; bb's own `bb file write --host` reaches the same file.
 *
 * This is not an app-only gate. bb names both its app and its command line (`bb plugin rpc call`) a
 * `client`, with nothing else to tell them apart, so anything that can run `bb` on the owner's bb (an agent
 * in a thread included) passes it, as it could reach bb's own thread APIs. See AGENTS.md.
 */
import { experimental_PluginRpcRefusal as PluginRpcRefusal, type ExperimentalPluginRpcHandlersWithContext } from "@get-bb/plugin-sdk";

import type { rpcContract } from "../server";
import type { HookFileRead, HookWrite, HookWriteResult } from "../shared/hooks";
import { hookTarget, type HookTarget, type MachineHookStatus } from "./hooks";
import type { PromptEdits } from "./prompt-edits";
import type { VoiceSessions } from "./session";

type Caller = { kind: string } | undefined;

/** Throws unless bb names the caller as a client (its app, or its command line); plugins and an unknown caller are refused. */
export function requireApp(caller: Caller): void {
  if (caller?.kind !== "client") {
    throw new PluginRpcRefusal({ code: "forbidden", message: "Voice Pilot sessions are opened from bb's app only, never by another plugin." });
  }
}

/** Where a session was started, for the debug view's list: the desktop app's machine, else the kind of client. */
export function sessionPlace(client: "desktop" | "mobile" | "browser" | undefined, target: HookTarget): string | null {
  if (target.hostId !== null) return target.name;
  if (client === "mobile") return "bb's phone app";
  if (client === "browser") return "a browser";
  return null;
}

/** The voice hooks as the RPCs need them: bb's active machines, and whether each has a hook file. */
export interface HooksRpcPort {
  hosts(): Promise<Array<{ id: string; name: string }>>;
  statuses(hosts: Array<{ id: string; name: string }>): Promise<MachineHookStatus[]>;
  /** The settings' hook editor (`readMachineHook`, `writeMachineHook`). */
  read(hostId: string): Promise<HookFileRead>;
  write(hostId: string, input: HookWrite): Promise<HookWriteResult>;
}

type PromptMethods = "prompt.staged" | "prompt.apply" | "prompt.reject";

/**
 * The staged edit of the voice's instructions. Only bb's app (or its command line, which bb cannot tell apart)
 * reads, applies or rejects it; the voice only stages one, through its tool. See AGENTS.md.
 */
export function promptHandlers(prompts: Pick<PromptEdits, "read" | "apply" | "reject">): Pick<ExperimentalPluginRpcHandlersWithContext<typeof rpcContract>, PromptMethods> {
  return {
    "prompt.staged": async (_input, ctx) => {
      requireApp(ctx?.experimental_caller);
      return prompts.read();
    },
    "prompt.apply": async ({ id, reviewed, text }, ctx) => {
      requireApp(ctx?.experimental_caller);
      await prompts.apply(id, reviewed, text);
      return { applied: true as const };
    },
    "prompt.reject": async ({ id }, ctx) => {
      requireApp(ctx?.experimental_caller);
      await prompts.reject(id);
      return null;
    },
  };
}

/** The debug log's title for each thing the window reports. */
const REPORT_TITLES = {
  "pause-cue": "The window's \"Pausing\": how it went",
  "call-audio": "The window's audio, a few seconds into a call",
} as const;

export function sessionHandlers(
  sessions: Pick<VoiceSessions, "start" | "renew" | "renewed" | "end" | "pause" | "resume" | "report" | "alive" | "paused" | "pausedFor" | "muted" | "opened" | "focus" | "current" | "debugPage" | "debugSessions">,
  hooks: HooksRpcPort,
): Omit<ExperimentalPluginRpcHandlersWithContext<typeof rpcContract>, PromptMethods> {
  return {
    "session.start": async ({ sdp, hostId, client, threadId }, ctx) => {
      requireApp(ctx?.experimental_caller);
      // A machine list that cannot be read runs no hooks; the call goes on.
      const hosts = await hooks.hosts().catch(() => []);
      // Only bb's mobile app is suspended when it leaves the screen: its sessions pause there instead of ending.
      const target = hookTarget(client, hostId, hosts);
      return sessions.start(sdp, target, threadId ?? null, client === "mobile", sessionPlace(client, target));
    },
    "session.renew": async ({ sessionId, sdp }, ctx) => {
      requireApp(ctx?.experimental_caller);
      return sessions.renew(sessionId, sdp);
    },
    "session.renewed": async ({ sessionId }, ctx) => {
      requireApp(ctx?.experimental_caller);
      await sessions.renewed(sessionId);
      return null;
    },
    "session.end": async ({ sessionId, reason }, ctx) => {
      requireApp(ctx?.experimental_caller);
      await sessions.end(sessionId, reason);
      return null;
    },
    "session.pause": async ({ sessionId, reason, pauseId, kind, interruption, cue, intent }, ctx) => {
      requireApp(ctx?.experimental_caller);
      // `interruption` is the app's older word for an interruption's pause, from before `kind`.
      return { paused: await sessions.pause(sessionId, reason, pauseId, kind ?? (interruption === true ? "interruption" : "away"), cue === true, intent) };
    },
    "session.report": async ({ sessionId, what, facts }, ctx) => {
      requireApp(ctx?.experimental_caller);
      sessions.report(sessionId, REPORT_TITLES[what], facts);
      return null;
    },
    "session.resume": async ({ sessionId, sdp, threadId, intent, focusSeq }, ctx) => {
      requireApp(ctx?.experimental_caller);
      return sessions.resume(sessionId, sdp, threadId, intent, focusSeq);
    },
    "session.alive": async ({ sessionId, threadId, muted, focusSeq }, ctx) => {
      requireApp(ctx?.experimental_caller);
      const live = sessions.alive(sessionId, threadId, muted, focusSeq);
      if (!live) return { live };
      const pausedFor = sessions.pausedFor(sessionId);
      return { live, paused: sessions.paused(sessionId), ...(pausedFor === null ? {} : { pausedFor }) };
    },
    "session.muted": async ({ sessionId, muted }, ctx) => {
      requireApp(ctx?.experimental_caller);
      sessions.muted(sessionId, muted);
      return null;
    },
    "session.opened": async ({ sessionId, openId, ok }, ctx) => {
      requireApp(ctx?.experimental_caller);
      sessions.opened(sessionId, openId, ok);
      return null;
    },
    "session.focus": async ({ sessionId, threadId, focusSeq }, ctx) => {
      requireApp(ctx?.experimental_caller);
      sessions.focus(sessionId, threadId, focusSeq);
      return null;
    },
    "session.current": async (_input, ctx) => {
      requireApp(ctx?.experimental_caller);
      return { sessionId: sessions.current()?.id ?? null };
    },
    "debug.log": async ({ afterSeq, sessionId }, ctx) => {
      requireApp(ctx?.experimental_caller);
      return sessions.debugPage(afterSeq, sessionId);
    },
    "debug.sessions": async (_input, ctx) => {
      requireApp(ctx?.experimental_caller);
      return { sessions: sessions.debugSessions() };
    },
    "hooks.status": async (_input, ctx) => {
      requireApp(ctx?.experimental_caller);
      return { machines: await hooks.statuses(await hooks.hosts()) };
    },
    "hooks.read": async ({ hostId }, ctx) => {
      requireApp(ctx?.experimental_caller);
      return hooks.read(hostId);
    },
    "hooks.write": async ({ hostId, ...input }, ctx) => {
      requireApp(ctx?.experimental_caller);
      return hooks.write(hostId, input);
    },
  };
}
