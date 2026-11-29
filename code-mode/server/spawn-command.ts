// `bb code-mode spawn`: start a Claude Code thread in Code Mode on purpose, from an agent or a script.
//
// The thread is spawned with this plugin as its origin, which the dispatch hook takes as an explicit
// "Code Mode, please" (server/decide.ts), so the record, the machine opt-in, the wrapper check and the
// model guard are the ones every Code Mode thread gets. The command checks what it can before spawning, so
// a thread that could not run in Code Mode is never made: the model, and the machine where it knows
// it (an existing environment, or a new one on a named machine, the calling thread's or the bb
// server's). With the project's default environment the machine is only known once bb places the
// thread: the dispatch hook refuses the first message there, and bb then fails the spawn and keeps no
// thread (bb 0.50.1, checked live).
//
// Adapted from bb-plugin-claude-code-mode's `bb claude-code-mode spawn` (lib/spawn.ts, MIT, © 2026 JonniK,
// https://github.com/jonnik-bb-plugins/bb-plugin-claude-code-mode): its options, and reading
// --prompt-file on the calling thread's machine. Ours adds the machine and wrapper checks, takes any
// machine rather than only the bb server's, and refuses a model id it can't read.
import { isAbsolute, resolve } from "node:path";

import { PluginCliError, cliCommand, defineCli, type BbPluginApi, type PluginCliRegistration } from "@get-bb/plugin-sdk";

import { codeModeSupport, SUPPORTED_MODELS_TEXT } from "../shared/model";

export const CLI_NAME = "code-mode";
export const CLAUDE_CODE = "claude-code";
export const PROMPT_FILE_MAX_BYTES = 256 * 1024;

type SpawnArgs = Parameters<BbPluginApi["sdk"]["threads"]["spawn"]>[0];
type SpawnEnvironment = SpawnArgs["environment"];

export interface SpawnCommandDeps {
  pluginId: string;
  spawn(args: SpawnArgs): Promise<{ id: string }>;
  /** The machine a thread runs on, or null when it has none yet. */
  threadHost(threadId: string): Promise<string | null>;
  environmentHost(environmentId: string): Promise<string | null>;
  /** The bb server's own machine. */
  primaryHostId(): Promise<string | null>;
  hosts(): Promise<readonly { id: string; name: string }[]>;
  readFile(args: { path: string; hostId?: string }): Promise<{ content: string; sizeBytes: number; contentEncoding: string }>;
  /** Why Code Mode can't start a thread on that machine now, or null when it can. */
  machineBlocked(hostId: string, hostName: string | null): Promise<string | null>;
}

function fail(message: string, code = "invalid_input"): never {
  throw new PluginCliError(message, { code });
}

function reason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The model check, before anything is made: a plain Claude model id that runs Code Mode. */
export function modelProblem(model: string): string | null {
  const support = codeModeSupport(model);
  if (support === "supported") return null;
  if (support === "unsupported") return `Code Mode only works with ${SUPPORTED_MODELS_TEXT}, not ${model}.`;
  return `${model} is not a model id Code Mode can check; pass a plain id such as claude-opus-5-5.`;
}

/** The prompt file, read on the calling thread's machine (the bb server's outside a thread). */
async function readPromptFile(deps: SpawnCommandDeps, file: string, ctx: { cwd?: string; threadId?: string }): Promise<string> {
  if (file === "-") fail("--prompt-file - is not supported: a plugin command can't read stdin. Pass a file path.");
  if (!isAbsolute(file) && !ctx.cwd) fail("--prompt-file needs an absolute path when bb gives no working directory.");
  const path = resolve(ctx.cwd ?? "/", file);
  const hostId = ctx.threadId ? await deps.threadHost(ctx.threadId).catch(() => null) : null;
  const result = await deps.readFile({ path, ...(hostId ? { hostId } : {}) }).catch((error: unknown) => fail(`Could not read the prompt file ${path}: ${reason(error)}`));
  if (result.sizeBytes > PROMPT_FILE_MAX_BYTES) fail(`The prompt file ${path} is larger than ${PROMPT_FILE_MAX_BYTES} bytes.`);
  if (result.contentEncoding !== "utf8") fail(`The prompt file ${path} is not UTF-8 text.`);
  if (result.content.trim() === "") fail(`The prompt file ${path} is empty.`);
  return result.content;
}

/** A machine named by id or by its exact name. */
async function machineByIdOrName(deps: SpawnCommandDeps, wanted: string): Promise<{ id: string; name: string }> {
  const hosts = await deps.hosts();
  const byId = hosts.find((host) => host.id === wanted);
  if (byId) return byId;
  const byName = hosts.filter((host) => host.name === wanted);
  if (byName.length === 1) return byName[0]!;
  if (byName.length > 1) fail(`More than one machine is called ${wanted}; pass its id (bb machine list).`);
  return fail(`No machine has the id or name ${wanted} (bb machine list).`);
}

async function nameOf(deps: SpawnCommandDeps, hostId: string): Promise<string | null> {
  const hosts = await deps.hosts().catch(() => []);
  return hosts.find((host) => host.id === hostId)?.name ?? null;
}

export function spawnCli(deps: SpawnCommandDeps): PluginCliRegistration {
  return defineCli({
    name: CLI_NAME,
    summary: "Start Claude Code threads in Code Mode",
    commands: {
      spawn: cliCommand({
        summary: "Spawn a Claude Code thread in Code Mode",
        description:
          "Starts a Claude Code thread whose first message runs in Code Mode, and keeps it there for good. Refused, with the reason, for a model that can't run Code Mode and on a machine where Code Mode is off or its wrapper isn't ready. Prints the new thread's id.",
        options: {
          prompt: { type: "string", description: "The first message (or --prompt-file)" },
          "prompt-file": { type: "string", description: "A file with the first message, on the calling thread's machine: UTF-8, up to 256 KiB, no stdin (-)" },
          model: { type: "string", required: true, description: "A plain model id that runs Code Mode, such as claude-opus-5-5" },
          project: { type: "string", description: "Project id (default: the calling thread's project)" },
          "parent-self": { type: "boolean", description: "Make the new thread a child of the calling thread" },
          "parent-thread": { type: "string", description: "Make the new thread a child of this thread" },
          title: { type: "string", description: "The thread's title" },
          "reasoning-level": { type: "string", description: "A reasoning level the model lists: low, medium, high, xhigh, max" },
          "permission-mode": { type: "enum", values: ["accept-edits", "auto", "full"], description: "Permission mode" },
          environment: { type: "string", description: "An existing environment id" },
          "new-environment": { type: "enum", values: ["personal", "worktree"], description: "Create a fresh environment of this kind" },
          "base-branch": { type: "string", description: "Base branch for --new-environment worktree" },
          machine: {
            type: "string",
            description: "Machine id or name for --new-environment (default: the calling thread's machine, else the bb server's)",
          },
          json: { type: "boolean", description: "Print the created thread as JSON" },
        },
        constraints: [
          { kind: "exactly-one", options: ["prompt", "prompt-file"] },
          { kind: "at-most-one", options: ["parent-self", "parent-thread"] },
          { kind: "at-most-one", options: ["environment", "new-environment"] },
          { kind: "requires", option: "base-branch", needs: ["new-environment"] },
          { kind: "requires", option: "machine", needs: ["new-environment"] },
        ],
        async run({ options }, ctx) {
          const model = options.model.trim();
          const problem = modelProblem(model);
          if (problem) fail(problem, "model_unsupported");
          const projectId = options.project ?? ctx.projectId ?? fail("--project is required outside a bb thread.");
          if (options["parent-self"] && !ctx.threadId) fail("--parent-self needs a calling thread (BB_THREAD_ID).");
          const parentThreadId = options["parent-self"] ? ctx.threadId : options["parent-thread"];
          const kind = options["new-environment"];
          if (options["base-branch"] && kind !== "worktree") fail("--base-branch needs --new-environment worktree.");

          let environment: SpawnEnvironment;
          let hostId: string | null = null;
          if (options.environment) {
            environment = { type: "reuse", environmentId: options.environment };
            hostId = await deps.environmentHost(options.environment).catch((error: unknown) => fail(`Could not read the environment ${options.environment}: ${reason(error)}`));
            if (hostId === null) fail(`The environment ${options.environment} has no machine; it may have been removed.`);
          } else if (kind) {
            if (options.machine) hostId = (await machineByIdOrName(deps, options.machine)).id;
            else hostId = (ctx.threadId ? await deps.threadHost(ctx.threadId).catch(() => null) : null) ?? (await deps.primaryHostId());
            if (!hostId) fail("No machine to start the thread on; pass --machine.");
            const branch = options["base-branch"];
            environment = {
              type: "host",
              hostId,
              workspace:
                kind === "personal"
                  ? { type: "personal" }
                  : { type: "managed-worktree", baseBranch: branch ? { kind: "named", name: branch } : { kind: "default" } },
            };
          } else {
            // The project's default environment: bb picks the machine, and the dispatch hook checks it.
            environment = { type: "project-default" };
          }
          if (hostId) {
            const blocked = await deps.machineBlocked(hostId, await nameOf(deps, hostId));
            if (blocked) fail(`${blocked}. Nothing was started.`, "machine_not_ready");
          }

          const prompt = options["prompt-file"] === undefined ? options.prompt! : await readPromptFile(deps, options["prompt-file"], ctx);
          const thread = await deps
            .spawn({
              origin: "plugin",
              originPluginId: deps.pluginId,
              providerId: CLAUDE_CODE,
              model,
              prompt,
              projectId,
              environment,
              ...(parentThreadId ? { parentThreadId } : {}),
              ...(ctx.threadId ? { senderThreadId: ctx.threadId } : {}),
              ...(options.title ? { title: options.title } : {}),
              ...(options["reasoning-level"] ? { reasoningLevel: options["reasoning-level"] } : {}),
              ...(options["permission-mode"] ? { permissionMode: options["permission-mode"] } : {}),
            })
            .catch((error: unknown) => fail(`Could not start the thread: ${reason(error)}`, "spawn_failed"));
          return { exitCode: 0, stdout: `${options.json ? JSON.stringify(thread) : thread.id}\n` };
        },
      }),
    },
  });
}
