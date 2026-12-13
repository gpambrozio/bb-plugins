/**
 * What the app and the server exchange, as zod shapes with no SDK import (the app uses them at run
 * time), and the realtime channel the server announces changes on.
 */
import { z } from "zod";

import { ChangesSchema, DanglingLinkSchema, ModeSchema, ProjectStatusSchema } from "./types";

export const DREAM_CHANGED = "dream-changed";

/** A dry run waiting to be applied or discarded: what the sidebar badge counts. */
export const WaitingProposalSchema = z.object({ projectId: z.string(), projectName: z.string(), stamp: z.string(), createdAt: z.number() });
export type WaitingProposal = z.infer<typeof WaitingProposalSchema>;
/**
 * The dry runs waiting on the dream machine `hostId` (null when there is none to ask), or
 * `reachable: false` when it could not be asked: that is not a count of none, so the badge keeps the
 * count it has for that same machine until it answers again.
 */
export const WaitingSchema = z.object({ hostId: z.string().nullable(), reachable: z.boolean(), proposals: z.array(WaitingProposalSchema) });
export type Waiting = z.infer<typeof WaitingSchema>;

export const DEFAULT_PROVIDER = "claude-code";
/**
 * Opus 5.5 at high reasoning: on a real project's memory it checked more against the code, condensed
 * rather than deleted, and left no dangling links, where Fable 5.2 (bb 0.49's "toughest challenges"
 * pick) deleted more and left some. A setting: users change it in the plugin's settings section.
 */
export const DEFAULT_MODEL = "claude-opus-5-5";
export const DEFAULT_REASONING = "high";

/** Choices the host-rendered form cannot offer: the machine and the model, set from the plugin's settings section. */
export const ChoicesSchema = z.object({
  /** Null means the machine running the bb server. */
  hostId: z.string().nullable(),
  model: z.string().min(1),
  reasoningLevel: z.string().min(1),
});
export type Choices = z.infer<typeof ChoicesSchema>;

export const DEFAULT_CHOICES: Choices = { hostId: null, model: DEFAULT_MODEL, reasoningLevel: DEFAULT_REASONING };

export const OutcomeSchema = z.enum(["running", "changed", "unchanged", "proposed", "failed"]);
export type Outcome = z.infer<typeof OutcomeSchema>;

export const AppliedSchema = z.object({
  at: z.number(),
  changes: ChangesSchema,
  edited: z.array(z.string()),
  removed: z.array(z.string()),
  /** Links the applied memory was left with pointing at nothing; missing when the host did not say. */
  danglingLinks: z.array(DanglingLinkSchema).optional(),
});
export type Applied = z.infer<typeof AppliedSchema>;

export const RunRecordSchema = z.object({
  runId: z.string(),
  projectId: z.string(),
  projectName: z.string(),
  hostId: z.string(),
  mode: ModeSchema,
  /** `unknown` for a dry run applied after the log dropped its entry. */
  trigger: z.enum(["schedule", "manual", "unknown"]),
  startedAt: z.number(),
  endedAt: z.number().nullable(),
  outcome: OutcomeSchema,
  threadId: z.string().nullable(),
  changes: ChangesSchema.nullable(),
  summary: z.string().nullable(),
  backup: z.string().nullable(),
  proposal: z.string().nullable(),
  error: z.string().nullable(),
  /** Links the dream left pointing at memory files that are gone; missing in runs logged before the check. */
  danglingLinks: z.array(DanglingLinkSchema).optional(),
  /** A dry run's proposal once applied: when, what it changed, and the files the owner edited or removed first. */
  applied: AppliedSchema.optional(),
});
export type RunRecord = z.infer<typeof RunRecordSchema>;

export const ScheduleSchema = z.object({
  enabled: z.boolean(),
  windowStart: z.string(),
  windowEnd: z.string(),
  inWindow: z.boolean(),
  /** When the window next opens, or closes while it is open; null for an empty window. */
  nextChange: z.number().nullable(),
  lastSweepAt: z.number().nullable(),
});

export const OverviewSchema = z.object({
  host: z.object({ id: z.string(), name: z.string(), connected: z.boolean() }).nullable(),
  hosts: z.array(z.object({ id: z.string(), name: z.string(), connected: z.boolean() })),
  choices: ChoicesSchema,
  schedule: ScheduleSchema,
  /** The "Always dry run" setting: every dream is a dry run that waits for review. */
  alwaysDryRun: z.boolean(),
  projects: z.array(ProjectStatusSchema),
  active: RunRecordSchema.nullable(),
  /** Why the projects could not be read, such as the dream machine being offline. */
  error: z.string().nullable(),
});
export type Overview = z.infer<typeof OverviewSchema>;
