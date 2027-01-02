/**
 * The RPCs between the app and the server. The server registers handlers for it (`server.ts`); the app
 * calls through `useRpc<typeof rpcContract>()` and reads the fleet with `experimental_useRpcQuery`, which
 * takes the contract as a value. So this module must not import the SDK at run time: bb provides the SDK
 * root to the server bundle only, and a git install builds the app without it. `defineRpcContract` only
 * returns its argument; `satisfies` gives the same checks.
 *
 * Methods that take nothing take `{}`; methods that answer nothing answer `null`. A refusal is the
 * handler's own sentence, which the panel shows as-is.
 */
import type { PluginRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

import { CardFileSchema, CatchupOutcomeSchema, CrewHeaderSchema, FleetSchema, ShownOfferSchema, SuggestionSchema, TaskThreadsSchema, WatchNoteSchema, WatchSummarySchema } from "./types";

const Empty = z.object({});
const Done = z.null();
const ThreadRef = z.object({ threadId: z.string().min(1) });

/** The tag `fleet.load` reads carry; invalidating it makes every open board read the fleet again. */
export const FLEET_TAG = "fleet";
/**
 * The tag `fleet.waiting` reads carry. Invalidated with `fleet` for every change the server hears of, but not
 * by the open boards' timer: bb keeps this read alive with the board closed, so it must not become a poll.
 */
export const WAITING_TAG = "waiting";
/** The tag `intro.status` reads carry; invalidated whenever the first-run guide's state may have changed. */
export const INTRO_TAG = "intro";
/** The tag `questions.offer` reads carry; invalidated when the first mate's offer may have come or gone. */
export const OFFER_TAG = "offer";
/** The tag `mate.succession` reads carry; invalidated when a restart hands the first mate's place to a new thread. */
export const SUCCESSION_TAG = "succession";

/** An agent to start a first mate on: provider, model, and a reasoning level the model lists. */
const AgentPickSchema = z.object({ providerId: z.string().min(1), model: z.string().min(1), reasoningLevel: z.string().optional() });

/** What a restart did: the new first mate's thread, the previous one's, the crew moved, and what went wrong. */
export const RestartOutcomeSchema = z.object({
  threadId: z.string(),
  previousThreadId: z.string(),
  moved: z.number().int().nonnegative(),
  warnings: z.array(z.string()),
});

/** The last restart's hand-over: the first mate moved from thread `from` to thread `to` at `at` (epoch ms). */
export const SuccessionSchema = z.object({ from: z.string(), to: z.string(), at: z.number() });

/**
 * The last hand-over, with the last few (`recent`, oldest first, the last one included), so a window that
 * missed one between two reads can still trace the first mate. `recent` may be missing in data an older
 * server sent.
 */
export const SuccessionReadSchema = SuccessionSchema.extend({ recent: z.array(SuccessionSchema).optional() });

export const rpcContract = {
  "fleet.load": { input: Empty, output: FleetSchema, tags: () => [FLEET_TAG] },
  /** One crewmate's card, for the row under its thread's header; null for any other thread. */
  "crew.header": { input: ThreadRef, output: CrewHeaderSchema.nullable(), tags: () => [FLEET_TAG] },
  /** How many cards on this thread's board wait on the captain, for its FirstMate tab; 0 on any thread but the first mate's. */
  "fleet.waiting": { input: ThreadRef, output: z.number().int().nonnegative(), tags: () => [WAITING_TAG] },
  "intro.status": {
    input: Empty,
    output: z.object({ offer: z.boolean(), homeDirectory: z.string() }),
    tags: () => [INTRO_TAG],
  },
  "intro.dismiss": { input: Empty, output: Done },
  "intro.start": {
    input: z.object({
      homeDirectory: z.string().min(1),
      providerId: z.string().min(1),
      model: z.string().min(1),
      reasoningLevel: z.string().optional(),
    }),
    output: ThreadRef,
  },
  "mate.launch": {
    input: z.object({ providerId: z.string(), model: z.string(), reasoningLevel: z.string().optional() }),
    output: ThreadRef,
  },
  "mate.adopt": { input: ThreadRef, output: Done },
/** `threadId`: the first mate the captain confirmed for; refused when another one is aboard by then. */
  "mate.release": { input: z.object({ threadId: z.string().optional() }), output: Done },
  /**
   * A new first mate in a new thread, on `agent` or else the previous first mate's own, with the crew moved to it.
   * `threadId`: the first mate the captain confirmed for; refused when another one is aboard by then.
   */
  "mate.restart": { input: z.object({ agent: AgentPickSchema.optional(), threadId: z.string().optional() }), output: RestartOutcomeSchema },
  "mate.agent": { input: Empty, output: AgentPickSchema.nullable() },
  "mate.succession": { input: Empty, output: SuccessionReadSchema.nullable(), tags: () => [SUCCESSION_TAG] },
  "mate.compact": { input: Empty, output: Done },
  "mate.command": { input: z.object({ command: z.enum(["bearings"]), args: z.string() }), output: Done },
  /** The board's Catchup, the palette's and `bb firstmate-crew catchup` (`server/catchup.ts`). */
  "mate.catchup": { input: Empty, output: z.object({ outcome: CatchupOutcomeSchema }) },
  /** What the banner above the thread's composer offers: null on every thread but the first mate's. */
  "questions.offer": { input: ThreadRef, output: ShownOfferSchema.nullable(), tags: () => [OFFER_TAG] },
  "questions.answer": { input: z.object({ id: z.number(), yes: z.boolean() }), output: Done },
  "mate.ask": { input: z.object({ text: z.string().min(1) }), output: Done },
  "crew.steer": { input: ThreadRef.extend({ text: z.string().min(1) }), output: Done },
  "crew.interrupt": { input: ThreadRef, output: Done },
  "crew.end": {
    input: ThreadRef.extend({ confirmed: z.boolean() }),
    output: z.object({ ended: z.boolean(), needsConfirmation: z.boolean() }),
  },
  "crew.relaunch": { input: ThreadRef.extend({ note: z.string() }), output: Done },
  "crew.note": { input: ThreadRef.extend({ note: z.string() }), output: Done },
  "suggestion.remove": { input: SuggestionSchema, output: z.array(SuggestionSchema) },
  "suggestion.dismiss": { input: SuggestionSchema, output: z.array(SuggestionSchema) },
  /** Undoes a dismissal: the suggestion goes back in front of `before`, or at the end when that is null or gone. */
  "suggestion.restore": { input: SuggestionSchema.extend({ before: SuggestionSchema.nullable() }), output: z.array(SuggestionSchema) },
  "charter.compare": { input: Empty, output: z.object({ path: z.string() }) },
  "charter.acknowledge": { input: Empty, output: Done },
  "card.files": {
    input: z.object({ taskId: z.string().nullable(), paths: z.array(z.string()).max(50) }),
    output: z.object({ files: z.array(CardFileSchema), more: z.boolean() }),
  },
  /** The threads that worked on a task, archived ones included. Asked when a landed card is opened, never on a refresh. */
  "task.threads": { input: z.object({ taskId: z.string().min(1), threadId: z.string().nullable() }), output: TaskThreadsSchema },
  "watch.note": { input: z.object({ file: z.string().min(1) }), output: WatchNoteSchema },
  "watch.toggle": { input: z.object({ name: z.string().min(1), enabled: z.boolean() }), output: z.array(WatchSummarySchema) },
} satisfies PluginRpcContract;
