/**
 * The app ⇄ server RPC contract. The app imports it as a type only (it pulls in the SDK root,
 * which the app bundle must not load at run time).
 */
import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

import { ChoicesSchema, OverviewSchema, RunRecordSchema, WaitingSchema } from "./contract-types";
import { ApplyResultSchema, BackupListSchema, FileEditSchema, ModeSchema, ProposalDiffSchema, RestoreResultSchema } from "./types";

const ByProject = z.object({ projectId: z.string().min(1) });
const Started = z.object({ runId: z.string(), threadId: z.string(), mode: ModeSchema, projectName: z.string() });

export const rpcContract = defineRpcContract({
  overview: { input: z.object({}), output: OverviewSchema },
  history: { input: z.object({ limit: z.number().int().min(1).max(300).optional(), projectId: z.string().optional() }), output: z.array(RunRecordSchema) },
  setSwitch: { input: ByProject.extend({ enabled: z.boolean() }), output: z.object({}) },
  setChoices: { input: ChoicesSchema.partial(), output: ChoicesSchema },
  run: { input: ByProject.extend({ dryRun: z.boolean() }), output: Started },
  stop: { input: z.object({}), output: z.object({ stopped: z.boolean() }) },
  /** Applies a dry run, the owner's edits included; with `revision` (the proposal view's or the card's), refuses when the edits changed since. */
  apply: { input: ByProject.extend({ stamp: z.string().optional(), revision: z.number().int().optional() }), output: ApplyResultSchema },
  discard: { input: ByProject.extend({ stamp: z.string().optional() }), output: z.object({ stamp: z.string() }) },
  restore: { input: ByProject.extend({ stamp: z.string().optional() }), output: RestoreResultSchema },
  backups: { input: ByProject, output: BackupListSchema },
  /** The dry runs waiting to be applied or discarded, for the sidebar badge. Cheap: no memory is read. */
  waiting: { input: z.object({}), output: WaitingSchema },
  /** A waiting dry run's changes, file by file, against the memory now. Reads only. */
  proposal: { input: ByProject.extend({ stamp: z.string().optional() }), output: ProposalDiffSchema },
  /**
   * Sets, or with `edit` null forgets, the owner's edit to one file of a waiting dry run; answers the
   * proposal as it now stands. With `version` (the file's edit the editor started from), refuses when
   * that edit changed since.
   */
  editProposal: {
    input: ByProject.extend({ stamp: z.string().min(1), path: z.string().min(1), edit: FileEditSchema.nullable(), version: z.string().optional() }),
    output: ProposalDiffSchema,
  },
  /** Opens a thread to tweak a waiting dry run in, or answers the one already open for it. */
  tweak: { input: ByProject.extend({ stamp: z.string().min(1) }), output: z.object({ threadId: z.string() }) },
});

export type RpcContract = typeof rpcContract;
