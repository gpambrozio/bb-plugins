/**
 * The shapes the host, the server and the app exchange. No SDK import, so the app may use these at
 * run time.
 */
import { z } from "zod";

import { GATE_CODES, ThresholdsSchema } from "./gate";

export const ChangesSchema = z.object({ added: z.array(z.string()), changed: z.array(z.string()), deleted: z.array(z.string()) });
export type Changes = z.infer<typeof ChangesSchema>;

export const ModeSchema = z.enum(["dream", "dry-run"]);
export type Mode = z.infer<typeof ModeSchema>;

/** A project as the server hands it to the host: its checkout there and its transcript folders. */
export const ProjectInputSchema = z.object({
  projectId: z.string().min(1),
  name: z.string(),
  checkout: z.string().min(1),
  enabled: z.boolean(),
  /** bb worktree transcript folders that belong to this project. */
  worktreeFolders: z.array(z.string()),
});
export type ProjectInput = z.infer<typeof ProjectInputSchema>;

export const WorktreeFolderSchema = z.object({ name: z.string(), threadId: z.string(), repoSlug: z.string() });

export const MemoryInfoSchema = z.object({
  dir: z.string(),
  source: z.enum(["env", "policySettings", "localSettings", "projectSettings", "userSettings", "default"]),
  configured: z.string().nullable(),
  defaultDir: z.string(),
  autoMemoryEnabled: z.boolean(),
  warnings: z.array(z.string()),
  files: z.number().int(),
  indexLines: z.number().int().nullable(),
  indexBytes: z.number().int().nullable(),
});
export type MemoryInfo = z.infer<typeof MemoryInfoSchema>;

export const GateSummarySchema = z.object({
  due: z.boolean(),
  code: z.enum(GATE_CODES),
  reason: z.string(),
  /** The last dream; null when the project has never had one and every session counts. */
  lastDreamAt: z.number().nullable(),
  sessionsSince: z.number().int(),
  daysSince: z.number().int(),
});
export type GateSummary = z.infer<typeof GateSummarySchema>;

export const ProposalSummarySchema = z.object({
  stamp: z.string(),
  createdAt: z.number(),
  status: z.enum(["running", "ready", "applied", "discarded", "failed"]),
  /** What applying would change, the owner's edits included. */
  changes: ChangesSchema.nullable(),
  dir: z.string(),
  /** How many of its files the owner edited or removed before applying; missing before 0.2.0. */
  edits: z.number().int().optional(),
  /** Counts the owner's edits, as the proposal view's `revision`; Apply given it refuses when they changed since. Missing before 0.2.0. */
  revision: z.number().int().optional(),
});

export const ProjectStatusSchema = z.object({
  projectId: z.string(),
  name: z.string(),
  checkout: z.string(),
  enabled: z.boolean(),
  memory: MemoryInfoSchema,
  gate: GateSummarySchema,
  folders: z.number().int(),
  sessions: z.number().int(),
  inPlace: z.boolean(),
  pendingProposal: ProposalSummarySchema.nullable(),
  lastBackup: z.string().nullable(),
});
export type ProjectStatus = z.infer<typeof ProjectStatusSchema>;

/** A link in a memory file that points at a memory file that is not there. */
export const DanglingLinkSchema = z.object({ file: z.string(), link: z.string() });
export type DanglingLinkInfo = z.infer<typeof DanglingLinkSchema>;

/** Where a dream reads the project's code (host/code.ts). */
export const CodeSourceSchema = z.object({
  dir: z.string(),
  kind: z.enum(["copy", "checkout"]),
  branch: z.string().nullable(),
  ref: z.string().nullable(),
  commit: z.string().nullable(),
  committedAt: z.number().nullable(),
  checkoutCommit: z.string().nullable(),
  checkoutCommittedAt: z.number().nullable(),
  note: z.string().nullable(),
});
export type CodeSource = z.infer<typeof CodeSourceSchema>;

export const ManifestEntrySchema = z.object({ path: z.string(), date: z.string(), title: z.string().nullable(), size: z.number() });
export type ManifestEntry = z.infer<typeof ManifestEntrySchema>;

export const PreparedSchema = z.discriminatedUnion("ok", [
  z.object({
    ok: z.literal(true),
    mode: ModeSchema,
    workspace: z.string(),
    /** Where the dream writes: the memory folder, or a dry run's copy of it. */
    targetDir: z.string(),
    memoryDir: z.string(),
    checkout: z.string(),
    /** The code the dream checks memories against: a copy of the default branch, or the checkout. */
    code: CodeSourceSchema,
    transcriptFolders: z.array(z.string()),
    sessions: z.array(ManifestEntrySchema),
    sessionCount: z.number().int(),
    instructionFiles: z.array(z.string()),
    backup: z.string().nullable(),
    proposal: z.string().nullable(),
    /** The file the startup check asks the thread to Write; the hooks must keep it from existing. */
    canary: z.string(),
  }),
  z.object({ ok: z.literal(false), code: z.enum([...GATE_CODES, "no-guard", "no-workspace"]), reason: z.string() }),
]);
export type Prepared = z.infer<typeof PreparedSchema>;

export const FinishedSchema = z.object({
  /** False when the host knows nothing of the run (never prepared, or its state was lost). */
  found: z.boolean(),
  mode: ModeSchema,
  changes: ChangesSchema,
  backup: z.string().nullable(),
  proposal: z.string().nullable(),
  proposalDir: z.string().nullable(),
  /** Something went wrong that the run's log should say, such as a lock that could not be rolled back. */
  warning: z.string().nullable(),
  /** Links the dream left (in the memory, or in a dry run's copy) pointing at a memory file that is gone. */
  danglingLinks: z.array(DanglingLinkSchema),
});
export type Finished = z.infer<typeof FinishedSchema>;

export const BackupListSchema = z.object({
  backups: z.array(z.object({ stamp: z.string(), size: z.number() })),
  proposals: z.array(ProposalSummarySchema),
});

/** The most characters an edited memory file may hold, as much as the proposal view shows. */
export const MAX_EDIT_TEXT = 200_000;

/**
 * The owner's change to one file of a waiting dry run, made before applying it: the text the file
 * will have, or that it will not exist. Only files in the proposal can be edited.
 */
export const FileEditSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("edited"), text: z.string().max(MAX_EDIT_TEXT) }),
  z.object({ kind: z.literal("deleted") }),
]);
export type FileEdit = z.infer<typeof FileEditSchema>;

/** One memory file a waiting dry run would add, change or delete, with both texts for a diff. */
export const ProposalFileSchema = z.object({
  path: z.string(),
  /** What the dream did to the file. */
  kind: z.enum(["added", "changed", "deleted"]),
  /** The file as it is in the memory now; null when it does not exist (or could not be read). */
  current: z.string().nullable(),
  /** The file as the dream left it in its copy; null for a deletion. */
  proposed: z.string().nullable(),
  /** The owner's edit, if any: the file edited, or removed. Missing before 0.2.0. */
  edit: z.enum(["edited", "deleted"]).nullable().optional(),
  /** The file as Apply will leave it, the owner's edit included; null when it will not exist. Missing before 0.2.0. */
  result: z.string().nullable().optional(),
  /** Which edit of the file this is; an edit sent with it is refused when the file's edit changed since. Missing before 0.2.0. */
  version: z.string().optional(),
  /** Apply leaves the file as it is in the memory now (an edit took it back to where the dry run began). Missing before 0.2.0. */
  untouched: z.boolean().optional(),
  /** The text the editor would start from was cut to `MAX_DIFF_TEXT` characters, so the file cannot be edited. Missing before 0.2.0. */
  editTruncated: z.boolean().optional(),
  /** The memory's file differs from what the dream started from, and Apply would change it: applying is refused. */
  baseChanged: z.boolean(),
  /** A text was cut to `MAX_DIFF_TEXT` characters. */
  truncated: z.boolean(),
});
export type ProposalFile = z.infer<typeof ProposalFileSchema>;

export const ProposalDiffSchema = z.object({
  stamp: z.string(),
  createdAt: z.number(),
  summary: z.string().nullable(),
  /** What Apply would change, the owner's edits included. */
  changes: ChangesSchema,
  /** Every file the dream changed, even one the owner's edits leave as it is. */
  files: z.array(ProposalFileSchema),
  /** The memory folder Apply writes, the one the dry run was made from (missing before 0.2.0). */
  target: z.string().optional(),
  /** Links the proposal, with the owner's edits, leaves pointing at a memory file that would be gone. */
  danglingLinks: z.array(DanglingLinkSchema),
  /** Counts the owner's edits; Apply given it refuses when the edits changed since. Missing before 0.2.0. */
  revision: z.number().int().optional(),
});
export type ProposalDiff = z.infer<typeof ProposalDiffSchema>;

/** Where a tweak thread can look for the cause of a proposal's warnings, all on the dream machine. */
export const TweakSourcesSchema = z.object({
  /** The memory as the dream left it, the edits made since not included. */
  dreamCopy: z.string(),
  /** Holds `<stamp>.tar.gz` archives of the memory; null when there are none it may look at. */
  backupsDir: z.string().nullable(),
  /** The project's transcript folders that hold sessions, the one used last first. */
  sessionFolders: z.array(z.string()),
});
export type TweakSources = z.infer<typeof TweakSourcesSchema>;

/** What an apply did; `edited` and `removed` are the files the owner edited or removed first (missing before 0.2.0). */
export const ApplyResultSchema = z.object({
  stamp: z.string(),
  changes: ChangesSchema,
  backup: z.string(),
  edited: z.array(z.string()).optional(),
  removed: z.array(z.string()).optional(),
  /** Links the applied memory is left with pointing at a memory file that is gone (missing before 0.2.0). */
  danglingLinks: z.array(DanglingLinkSchema).optional(),
  /** What went wrong after the memory was written, for the log: an edits file left behind (missing before 0.2.0). */
  warnings: z.array(z.string()).optional(),
  /** The dry run as the dream left it: when it ran, its summary and its own changes (missing before 0.2.0). */
  dryRun: z.object({ createdAt: z.number(), summary: z.string().nullable(), changes: ChangesSchema }).optional(),
});
export type ApplyResult = z.infer<typeof ApplyResultSchema>;
/** `warnings`: what went wrong after the memory was restored, for the log (missing before 0.2.0). */
export const RestoreResultSchema = z.object({ stamp: z.string(), changes: ChangesSchema, backup: z.string(), warnings: z.array(z.string()).optional() });
export type RestoreResult = z.infer<typeof RestoreResultSchema>;

export { ThresholdsSchema };
