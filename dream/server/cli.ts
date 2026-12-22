/**
 * `bb dream`: the dream schedule's state per project, and the by-hand actions — run one dream,
 * look at a dry run, change its files, apply or discard it, restore a backup, stop the running dream. A
 * project is named by its bb name or id. Built with `defineCli`, so parsing, `--help` and the `--json` error envelope are
 * the SDK's.
 */
import { isAbsolute, resolve } from "node:path";

import { PluginCliError, cliCommand, defineCli, type PluginCliRegistration } from "@get-bb/plugin-sdk";

import type { Overview, RunRecord } from "../shared/contract-types";
import { lineDiff } from "../shared/line-diff";
import { MAX_EDIT_TEXT, type Changes, type FileEdit, type ProjectStatus, type ProposalDiff, type ProposalFile } from "../shared/types";
import { stampTime } from "../host/snapshot";
import { appliedText, changeText, linksText, printable, printableText, sinceText, totalChanges, when } from "../shared/format";
import { proposalWarnings, warningText } from "../shared/warnings";
import { DreamError, type DreamService } from "./service";

function reason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function guarded<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof PluginCliError) throw error;
    throw new PluginCliError(printable(reason(error)), { code: error instanceof DreamError ? "refused" : "failed" });
  }
}

function output(json: boolean, data: unknown, text: string) {
  return { exitCode: 0, stdout: `${json ? JSON.stringify(data, null, 2) : text}\n` };
}

function stampText(stamp: string): string {
  const ms = stampTime(stamp);
  return ms === null ? stamp : `${stamp} (${when(ms)})`;
}

function sizeText(bytes: number | null): string {
  if (bytes === null) return "";
  return bytes < 1024 ? `${bytes} B` : `${Math.round(bytes / 1024)} KB`;
}

const SOURCE_TEXT: Record<ProjectStatus["memory"]["source"], string> = {
  env: "CLAUDE_COWORK_MEMORY_PATH_OVERRIDE",
  policySettings: "managed settings",
  localSettings: ".claude/settings.local.json",
  projectSettings: ".claude/settings.json",
  userSettings: "~/.claude/settings.json",
  default: "default",
};

export function projectText(status: ProjectStatus, alwaysDryRun = false): string {
  const { memory, gate } = status;
  const index = memory.indexLines === null ? "no MEMORY.md" : `MEMORY.md ${memory.indexLines} lines, ${sizeText(memory.indexBytes)}`;
  const lines = [
    `${status.name} (${status.projectId}) — ${gate.due ? "due" : "not due"}: ${gate.reason}`,
    `  memory      ${memory.dir} (${SOURCE_TEXT[memory.source]}) · ${memory.files} files · ${index}`,
    `  last dream  ${when(gate.lastDreamAt)} · ${gate.sessionsSince} sessions on ${gate.daysSince} days, ${sinceText(gate.lastDreamAt)}`,
    `  sessions    ${status.sessions} in ${status.folders} transcript folders · switch ${status.enabled ? "on" : "off"} · ${status.inPlace && !alwaysDryRun ? "edits in place" : "next dream is a dry run"}`,
  ];
  if (status.pendingProposal) {
    const edits = status.pendingProposal.edits ?? 0;
    const edited = edits > 0 ? ` (${edits} ${edits === 1 ? "file was" : "files were"} edited or removed since; apply writes the proposal with that)` : "";
    lines.push(`  proposal    ${stampText(status.pendingProposal.stamp)} waits${edited}: bb dream apply ${status.name}, or bb dream discard ${status.name}`);
  }
  if (status.lastBackup) lines.push(`  backup      ${stampText(status.lastBackup)}`);
  for (const warning of memory.warnings) lines.push(`  ! ${warning}`);
  return lines.join("\n");
}

export function overviewText(overview: Overview): string {
  const { schedule } = overview;
  const head = [
    `Dream machine: ${overview.host?.name ?? "unknown"}${overview.host && !overview.host.connected ? " (offline)" : ""}`,
    `Schedule: ${schedule.enabled ? "on" : "off"}, ${schedule.windowStart}–${schedule.windowEnd}${schedule.enabled && schedule.inWindow ? " (window open)" : ""}`,
    `Always dry run: ${overview.alwaysDryRun ? "on, every dream is a dry run you apply or discard" : "off, only a project's first dream is a dry run"}`,
  ];
  if (overview.active) head.push(`Running: ${overview.active.projectName} (${overview.active.mode}), since ${when(overview.active.startedAt)}, thread ${overview.active.threadId ?? "starting"}`);
  if (overview.error) head.push(`! ${overview.error}`);
  const projects = overview.projects.length > 0 ? overview.projects.map((status) => projectText(status, overview.alwaysDryRun)) : ["No project has a checkout on the dream machine."];
  return `${head.join("\n")}\n\n${projects.join("\n\n")}`;
}

function changesText(changes: Changes | null): string {
  return changes === null ? "" : changeText(changes);
}

export function runText(run: RunRecord): string {
  const head = `${when(run.startedAt)}  ${run.projectName}  ${run.mode}  ${run.outcome}${run.changes ? ` — ${changesText(run.changes)}` : ""}`;
  const lines = [head];
  if (run.error) lines.push(`  ${run.error}`);
  // Once applied, the links the memory was left with, which the owner's edits may have fixed or broken.
  const checked = run.applied?.danglingLinks ?? run.danglingLinks;
  const links = linksText(checked);
  if (run.applied) lines.push(`  ${appliedText(run.applied)}`);
  if (links) lines.push(`  ! ${links}${run.applied?.danglingLinks ? " after applying" : ""}: ${(checked ?? []).map((entry) => printable(`${entry.file} → ${entry.link}`)).join(", ")}`);
  if (run.backup) lines.push(`  backup ${run.backup}`);
  if (run.proposal) lines.push(`  proposal ${run.proposal}`);
  if (run.threadId) lines.push(`  thread ${run.threadId}`);
  if (run.summary) lines.push(...run.summary.trim().split("\n").map((line) => `  │ ${line}`));
  return lines.join("\n");
}

/** What the dream did to a file and what was done to it since, with the version a change to it must name. */
function fileState(file: ProposalFile): string {
  const edit = file.edit === "edited" ? ", edited since" : file.edit === "deleted" ? ", deleted since" : "";
  const conflict = file.baseChanged ? ", but it changed in the memory since the dry run, so apply is refused" : "";
  return `${file.kind} by the dream${edit}${conflict}; version ${file.version ?? "unknown"}`;
}

function wouldText(changes: Changes): string {
  const text = changeText(changes, true);
  return totalChanges(changes) === 0 ? "Would change nothing" : `Would ${text.toLowerCase()}`;
}

/** What the proposal warns about now, one warning a line, as the Dream page shows it; says so when there is nothing. */
function warningLines(proposal: ProposalDiff): string[] {
  const warnings = proposalWarnings(proposal);
  return warnings.length > 0 ? warnings.map((warning) => `! ${warningText(warning)}`) : ["No warnings."];
}

export function proposalText(project: string, proposal: ProposalDiff): string {
  return printableText([
    `Dry run ${stampText(proposal.stamp)} of ${printable(project)} waits. ${wouldText(proposal.changes)}${proposal.target ? ` in ${printable(proposal.target)}` : ""}.`,
    ...proposal.files.map((file) => `  ${printable(file.path)} — ${fileState(file)}`),
    ...warningLines(proposal),
    ...(proposal.summary ? ["The dream's summary:", ...proposal.summary.trim().split("\n").map((line) => `  │ ${line}`)] : []),
  ].join("\n"));
}

export function proposalFileText(file: ProposalFile): string {
  const result = file.result === undefined ? file.proposed : file.result;
  const rows = lineDiff(file.current, result).map((row) =>
    row.kind === "skip" ? `  … ${row.count} unchanged ${row.count === 1 ? "line" : "lines"}` : `${row.kind === "add" ? "+" : row.kind === "del" ? "-" : " "} ${row.text}`,
  );
  return printableText([
    `${printable(file.path)} — ${fileState(file)}`,
    ...(file.untouched ? ["Apply leaves it as it is in the memory now."] : []),
    ...(file.truncated ? ["It is too long to show in full: what follows is its beginning."] : []),
    "",
    "--- The memory now → after apply",
    ...(rows.length > 0 ? rows : ["(no line changes)"]),
    "",
    ...(result === null ? ["--- After apply the file does not exist."] : ["--- Its text after apply", result.replace(/\n$/, "")]),
  ].join("\n"));
}

function fileOf(proposal: ProposalDiff, path: string): ProposalFile {
  const file = proposal.files.find((candidate) => candidate.path === path);
  if (file === undefined) throw new DreamError(`${path} is not one of the files the dry run from ${proposal.stamp} changes: ${proposal.files.map((candidate) => candidate.path).join(", ")}.`);
  return file;
}

const JSON_OPTION = { json: { type: "boolean", description: "Print the result as JSON" } } as const;
const PROJECT = { name: "project", description: "The project's bb name or id", required: true } as const;
const TIME = { name: "time", description: "Which one, by its time stamp (as `bb dream backups` lists them); the newest when left out" } as const;

const DRY_RUN = { name: "time", description: "The dry run's time stamp, as `bb dream proposal` prints it", required: true } as const;
const FILE = { name: "file", description: "The memory file, as `bb dream proposal` lists it", required: true } as const;
const FILE_VERSION = {
  "file-version": { type: "string", required: true, description: "The version `bb dream proposal --file` showed; refused when the file was changed since" },
} as const;

export interface DreamCliDeps {
  /** The dry run the thread was opened to tweak, to which it is held; null for any other thread. */
  tweakOf(threadId: string): Promise<{ projectId: string; stamp: string } | null>;
  /** A text file on the named machine, or else the calling thread's. */
  readText(path: string, threadId: string | undefined, machine: string | undefined): Promise<string>;
}

export function dreamCli(service: DreamService, deps: DreamCliDeps): PluginCliRegistration {
  /**
   * Keeps everything but the tweaking with the owner: the agent they opened to tweak a dry run may not
   * finish it, nor touch another. The caller's thread is what its environment says, so this stops a
   * mistake, not someone set on it; the thread's permission prompts are for that.
   */
  async function refuseTweakThread(threadId: string | undefined, doing: string): Promise<void> {
    if (threadId !== undefined && (await deps.tweakOf(threadId)) !== null) {
      throw new DreamError(`A thread opened to tweak a dry run does not ${doing}: that is for the owner to do.`);
    }
  }

  /**
   * The project and dry run a command is about, and whether it is the calling thread's own. A tweak thread
   * is held to the one it was opened for: a thread brought back later must not reach the dry run after it.
   */
  async function dryRunOf(input: { project: string; time?: string }, threadId: string | undefined) {
    const own = threadId === undefined ? null : await deps.tweakOf(threadId);
    const project = await service.findProject(input.project);
    if (own === null) return { project, stamp: input.time, own: false };
    if (project.projectId !== own.projectId || (input.time !== undefined && input.time !== own.stamp)) {
      throw new DreamError(`This thread was opened for the dry run ${own.stamp} of its own project, and reads and changes no other.`);
    }
    const waiting = await service.waiting();
    if (waiting.reachable && !waiting.proposals.some((entry) => entry.projectId === own.projectId && entry.stamp === own.stamp)) {
      throw new DreamError(`The dry run ${own.stamp} this thread was opened for was already applied or discarded, so there is nothing left to tweak here.`);
    }
    return { project, stamp: own.stamp, own: true };
  }

  async function change(
    input: { project: string; time: string; file: string; version: string; json: boolean },
    threadId: string | undefined,
    edit: FileEdit | null | ((from: { projectId: string; stamp: string; own: boolean }) => Promise<FileEdit>),
    done: string,
  ) {
    const { project, own } = await dryRunOf(input, threadId);
    const next = typeof edit === "function" ? await edit({ projectId: project.projectId, stamp: input.time, own }) : edit;
    const proposal = await service.editProposal(project.projectId, input.time, input.file, next, input.version);
    const file = fileOf(proposal, input.file);
    const text = [`${done} ${printable(file.path)} in the dry run ${proposal.stamp} of ${project.name}; the memory changes only when the owner applies it.`, `Now ${fileState(file)}.`, `${wouldText(proposal.changes)}.`, ...warningLines(proposal)];
    return output(input.json, { stamp: proposal.stamp, changes: proposal.changes, danglingLinks: proposal.danglingLinks, warnings: proposalWarnings(proposal), file }, text.join("\n"));
  }

  return defineCli({
    name: "dream",
    summary: "Consolidate Claude Code projects' memory on a schedule, as Claude Code's auto-dream does",
    description:
      "Each dream is a hidden bb thread limited to reading and to writing the project's memory folder. A project's first dream is a dry run whose proposal you apply or discard (every dream, with the Always dry run setting). The schedule is off until you turn it on in the plugin's settings.",
    commands: {
      status: cliCommand({
        summary: "Show each project's memory folder, last dream, sessions since and whether it is due",
        options: JSON_OPTION,
        run: (input, ctx) =>
          guarded(async () => {
            await refuseTweakThread(ctx.threadId, "list the projects");
            const overview = await service.overview();
            return output(input.options.json, overview, overviewText(overview));
          }),
      }),
      run: cliCommand({
        summary: "Dream one project now, whether or not it is due",
        description:
          "Skips the time, session and busy checks, not the lock. A project whose proposal was never applied gets a dry run; --dry-run always makes one. Answers once the dream thread has started; the dream runs on, and `bb dream status` and the Dream page show it.",
        options: { ...JSON_OPTION, "dry-run": { type: "boolean", description: "Propose the changes in a copy instead of editing the memory" } },
        positionals: [PROJECT],
        run: (input, ctx) =>
          guarded(async () => {
            await refuseTweakThread(ctx.threadId, "start a dream");
            const project = await service.findProject(input.positionals.project);
            const { record } = await service.begin(project.projectId, { mode: input.options["dry-run"] ? "dry-run" : null, manual: true, trigger: "manual" });
            const text = `Started a ${record.mode === "dry-run" ? "dry run" : "dream"} of ${record.projectName} in hidden thread ${record.threadId}.${
              record.mode === "dry-run" ? " Its proposal waits for `bb dream apply` when it ends." : ""
            }`;
            return output(input.options.json, record, text);
          }),
      }),
      stop: cliCommand({
        summary: "Stop the running dream; its memory lock is rolled back",
        options: JSON_OPTION,
        run: (input, ctx) =>
          guarded(async () => {
            await refuseTweakThread(ctx.threadId, "stop a dream");
            const stopped = await service.stopActive();
            return output(input.options.json, { stopped }, stopped ? "Stopping the running dream." : "No dream is running.");
          }),
      }),
      apply: cliCommand({
        summary: "Apply a dry run's proposal to the project's memory, after a backup",
        description:
          "Applies the proposal as reviewed: files edited on the Dream page or with `bb dream edit-file` are written as edited, and files deleted there are not written. Refused when a file it would change has changed in the memory since. Afterwards the project's dreams edit in place.",
        options: JSON_OPTION,
        positionals: [PROJECT, TIME],
        run: (input, ctx) =>
          guarded(async () => {
            await refuseTweakThread(ctx.threadId, "apply it");
            const project = await service.findProject(input.positionals.project);
            const result = await service.apply(project.projectId, input.positionals.time);
            const edits = [...(result.edited ?? []).map((file) => `edited ${file}`), ...(result.removed ?? []).map((file) => `removed ${file}`)];
            const reviewed = edits.length > 0 ? ` With the edits: ${edits.join(", ")}.` : "";
            return output(input.options.json, result, `Applied the dry run from ${stampText(result.stamp)} to ${project.name}: ${changeText(result.changes)}.${reviewed} Backup ${result.backup}.`);
          }),
      }),
      discard: cliCommand({
        summary: "Discard a dry run's proposal; it never counts as a dream, so the next one covers the same sessions",
        options: JSON_OPTION,
        positionals: [PROJECT, TIME],
        run: (input, ctx) =>
          guarded(async () => {
            await refuseTweakThread(ctx.threadId, "discard it");
            const project = await service.findProject(input.positionals.project);
            const result = await service.discard(project.projectId, input.positionals.time);
            return output(input.options.json, result, `Discarded the dry run from ${stampText(result.stamp)} for ${project.name}.`);
          }),
      }),
      proposal: cliCommand({
        summary: "Show a waiting dry run: its files, warnings and summary, or one file's changes and text",
        description: "Only reads. With --file, prints what applying does to that file, the text it leaves, and the version edit-file, delete-file and revert-file ask for.",
        options: { ...JSON_OPTION, file: { type: "string", description: "Only this memory file, with its changes and text" } },
        positionals: [PROJECT, { ...TIME, description: "Which dry run, by its time stamp; the waiting one when left out" }],
        run: (input, ctx) =>
          guarded(async () => {
            const { project, stamp } = await dryRunOf(input.positionals, ctx.threadId);
            const proposal = await service.proposal(project.projectId, stamp);
            if (input.options.file === undefined) return output(input.options.json, { ...proposal, warnings: proposalWarnings(proposal) }, proposalText(project.name, proposal));
            const file = fileOf(proposal, input.options.file);
            return output(input.options.json, { stamp: proposal.stamp, file }, proposalFileText(file));
          }),
      }),
      "edit-file": cliCommand({
        summary: "Set the text a waiting dry run's file will have once applied",
        description: "Changes the proposal, not the memory. Only a file the dream changed can be edited. The Dream page shows the edit, and can undo it.",
        options: { ...JSON_OPTION, ...FILE_VERSION, from: { type: "string", required: true, description: "A UTF-8 file with the whole new text, on the calling thread's machine" }, machine: { type: "string", description: "The machine --from is on, by name or id; needed outside a thread" } },
        positionals: [PROJECT, DRY_RUN, FILE],
        run: ({ positionals, options }, ctx) =>
          guarded(async () => {
            if (!isAbsolute(options.from) && !ctx.cwd) throw new DreamError("--from needs an absolute path when bb gives no working directory.");
            const path = resolve(ctx.cwd ?? "/", options.from);
            const read = async ({ projectId, stamp, own }: { projectId: string; stamp: string; own: boolean }): Promise<FileEdit> => {
              const text = own ? await service.readDraft(projectId, stamp, path) : await deps.readText(path, ctx.threadId, options.machine);
              if (text.length > MAX_EDIT_TEXT) throw new DreamError(`An edited memory file may hold at most ${MAX_EDIT_TEXT} characters.`);
              return { kind: "edited", text };
            };
            return change({ ...positionals, version: options["file-version"], json: options.json }, ctx.threadId, read, "Edited");
          }),
      }),
      "delete-file": cliCommand({
        summary: "Make a waiting dry run's file not exist once applied",
        description: "Changes the proposal, not the memory. The Dream page shows the deletion, and can undo it.",
        options: { ...JSON_OPTION, ...FILE_VERSION },
        positionals: [PROJECT, DRY_RUN, FILE],
        run: ({ positionals, options }, ctx) => guarded(() => change({ ...positionals, version: options["file-version"], json: options.json }, ctx.threadId, { kind: "deleted" }, "Deleted")),
      }),
      "revert-file": cliCommand({
        summary: "Go back to the dream's version of a waiting dry run's file",
        description: "Forgets the edit or deletion made to the file since the dream, on the Dream page or here.",
        options: { ...JSON_OPTION, ...FILE_VERSION },
        positionals: [PROJECT, DRY_RUN, FILE],
        run: ({ positionals, options }, ctx) => guarded(() => change({ ...positionals, version: options["file-version"], json: options.json }, ctx.threadId, null, "Went back to the dream's version of")),
      }),
      restore: cliCommand({
        summary: "Put a backup's memory files back, after backing up the current ones",
        description: "Only .md files change. Restoring the newest backup right after a restore undoes it.",
        options: JSON_OPTION,
        positionals: [PROJECT, TIME],
        run: (input, ctx) =>
          guarded(async () => {
            await refuseTweakThread(ctx.threadId, "restore a backup");
            const project = await service.findProject(input.positionals.project);
            const result = await service.restore(project.projectId, input.positionals.time);
            return output(input.options.json, result, `Restored ${project.name}'s memory from ${stampText(result.stamp)}: ${changeText(result.changes)}. The memory as it was is backup ${result.backup}.`);
          }),
      }),
      backups: cliCommand({
        summary: "List a project's backups and dry runs",
        options: JSON_OPTION,
        positionals: [PROJECT],
        run: (input, ctx) =>
          guarded(async () => {
            await refuseTweakThread(ctx.threadId, "list the backups");
            const project = await service.findProject(input.positionals.project);
            const result = await service.backups(project.projectId);
            const lines = [
              `Backups of ${project.name}, newest first:`,
              ...(result.backups.length > 0 ? result.backups.map((entry) => `  ${stampText(entry.stamp)}  ${sizeText(entry.size)}`) : ["  none"]),
              "Dry runs:",
              ...(result.proposals.length > 0
                ? result.proposals.map((proposal) => (proposal ? `  ${stampText(proposal.stamp)}  ${proposal.status}${proposal.changes ? ` — ${changeText(proposal.changes)}` : ""}  ${proposal.dir}` : ""))
                : ["  none"]),
            ];
            return output(input.options.json, result, lines.join("\n"));
          }),
      }),
      history: cliCommand({
        summary: "Show past dreams with their summaries, newest first",
        options: { ...JSON_OPTION, limit: { type: "integer", description: "How many (default 10)", min: 1, max: 300 } },
        positionals: [{ name: "project", description: "Only this project's dreams" }],
        run: (input, ctx) =>
          guarded(async () => {
            await refuseTweakThread(ctx.threadId, "read the history");
            const projectId = input.positionals.project === undefined ? undefined : (await service.findProject(input.positionals.project)).projectId;
            const runs = await service.history.list(input.options.limit ?? 10, projectId);
            return output(input.options.json, runs, runs.length > 0 ? runs.map(runText).join("\n\n") : "No dreams yet.");
          }),
      }),
    },
  });
}
