/**
 * The vocabulary the board, the server and the first mate's charter share: the metadata a crewmate
 * thread is created with, the words it ends a turn with, and the shapes of the board's data.
 *
 * The plugin never dispatches a crewmate itself. The first mate does, with `bb firstmate-crew crew spawn`; the plugin
 * sets up its home, starts it, carries the captain's words to it, and draws what it and its crew are doing.
 */
import { z } from "zod";

/**
 * The keys a crewmate thread is created with, inside the plugin's own metadata namespace.
 * `bb firstmate-crew crew spawn` sets them and the board reads them, so both use this one object rather than
 * spelling the keys twice.
 */
export const CREW_METADATA = {
  role: "role",
  crewRole: "crew",
  mateRole: "first-mate",
  task: "task",
  kind: "kind",
  project: "project",
} as const;

/** The words a crewmate ends every turn with: `<state>: <one short line>`. */
export const CrewStateSchema = z.enum([
  "working",
  "needs-decision",
  "blocked",
  "paused",
  "done",
  "failed",
  "resolved",
]);
export type CrewState = z.infer<typeof CrewStateSchema>;

/** What came of asking for a catch-up: sent, or not, because one already waits or is being answered. */
export const CatchupOutcomeSchema = z.enum(["asked", "already"]);
export type CatchupOutcome = z.infer<typeof CatchupOutcomeSchema>;

/** What the captain reads for each: the app's toast and the command's one line, which a notification shows. */
export const CATCHUP_WORDS: Record<CatchupOutcome, string> = {
  asked: "Asked the first mate for a catch-up.",
  already: "A catch-up is already under way: the first mate is on it, or has a question for you.",
};

/** The command's line when the catch-up's questions open by themselves (`catchup --ask`). */
export const CATCHUP_ASK_WORDS: Record<CatchupOutcome, string> = {
  asked: "Asked the first mate for a catch-up. Any questions follow the summary.",
  already: "A catch-up is already under way. Any questions follow its summary.",
};

/** The first mate's offer to ask the captain its questions, as the banner above its composer shows it. */
export const ShownOfferSchema = z.object({ id: z.number(), count: z.number().int().positive() });
export type ShownOffer = z.infer<typeof ShownOfferSchema>;

export const COLUMN_IDS = ["queued", "working", "blocked", "parked", "done", "failed", "idle"] as const;
export const ColumnIdSchema = z.enum(COLUMN_IDS);
export type ColumnId = z.infer<typeof ColumnIdSchema>;

export const ThreadStatusSchema = z.enum(["pending", "idle", "starting", "active", "stopping", "error"]);
export type ThreadStatus = z.infer<typeof ThreadStatusSchema>;

/**
 * A child thread's Notify parent setting, as bb names it: `auto` tells the parent of every finished,
 * failed or interrupted turn and every blocker; `stuck` leaves out finished turns; `off` tells it nothing.
 * The plugin spawns crew with `auto`, and the captain can change it from any thread menu (bb 0.48.1).
 */
export const ParentNotificationsSchema = z.enum(["auto", "stuck", "off"]);
export type ParentNotifications = z.infer<typeof ParentNotificationsSchema>;

export const CrewReportSchema = z.object({
  state: CrewStateSchema,
  text: z.string(),
});
export type CrewReport = z.infer<typeof CrewReportSchema>;

export const BacklogSectionSchema = z.enum(["in-flight", "queued", "done"]);
export type BacklogSection = z.infer<typeof BacklogSectionSchema>;

/**
 * A button on a backlog item's card, from its `(actions: Label => prompt | …)` field: usually the
 * captain's likely answers to a hold. Pressing it sends the prompt to the first mate, as a suggestion does.
 */
export const BacklogActionSchema = z.object({
  label: z.string(),
  prompt: z.string(),
});
export type BacklogAction = z.infer<typeof BacklogActionSchema>;

export const BacklogItemSchema = z.object({
  section: BacklogSectionSchema,
  id: z.string(),
  title: z.string(),
  project: z.string().nullable(),
  kind: z.string().nullable(),
  mode: z.string().nullable(),
  threadId: z.string().nullable(),
  hold: z.string().nullable(),
  /** Every `(note: …)` on the line, in the order written: the first mate appends them, so the newest is last. */
  notes: z.array(z.string()),
  actions: z.array(BacklogActionSchema),
  blockedBy: z.string().nullable(),
  since: z.string().nullable(),
  url: z.string().nullable(),
  reportPath: z.string().nullable(),
  outcome: z.string().nullable(),
  /** The item as the first mate wrote it, after its checkbox: where the board looks for file paths. */
  line: z.string(),
});
export type BacklogItem = z.infer<typeof BacklogItemSchema>;

/** What the board needs of one bb thread — a crewmate. */
export const CrewSummarySchema = z.object({
  threadId: z.string(),
  title: z.string().nullable(),
  status: ThreadStatusSchema,
  pendingInteractions: z.number().int(),
  /** Anything but `auto` means bb will not tell the first mate when this crewmate finishes a turn. */
  parentNotifications: ParentNotificationsSchema,
  projectId: z.string(),
  environmentId: z.string().nullable(),
  updatedAt: z.number(),
  task: z.string().nullable(),
  kind: z.string().nullable(),
  project: z.string().nullable(),
});
export type CrewSummary = z.infer<typeof CrewSummarySchema>;

/**
 * Where a card's files are, as the board carries them: enough for its Files button and for the popover to
 * ask for the list (`card.files`), which it reads again each time it opens. See `server/card-files.ts`.
 */
export const CardFilesSchema = z.object({
  /** The task whose `data/<task>/` folder is listed, or null. */
  taskId: z.string().nullable(),
  /** Files named in the card's words (its backlog line, its status line), relative to the home. */
  paths: z.array(z.string()),
  /** How many files the card had when the board was read; 0 draws no button. */
  count: z.number().int(),
  /** The listing stopped at a cap, so there are more than `count`. */
  more: z.boolean(),
});
export type CardFiles = z.infer<typeof CardFilesSchema>;

/** A card with no files: no button. */
export const NO_FILES: CardFiles = { taskId: null, paths: [], count: 0, more: false };

/** One file in a card's Files popover. */
export const CardFileSchema = z.object({
  /** Relative to the home, the first mate's workspace, which is where bb opens it. */
  path: z.string(),
  name: z.string(),
  /** Its folder, relative to the home. */
  folder: z.string(),
  size: z.number(),
  modifiedMs: z.number(),
  /** What the work produced, or the first mate's words to the crewmate (a brief, a relaunch, a steer). */
  kind: z.enum(["work", "instruction"]),
});
export type CardFile = z.infer<typeof CardFileSchema>;

/**
 * One card on the board: a backlog item, a crewmate, or — the usual case once work is under way — both,
 * joined by task id.
 */
export const FleetCardSchema = z.object({
  key: z.string(),
  column: ColumnIdSchema,
  taskId: z.string().nullable(),
  title: z.string(),
  /** Its project's name, for reading. */
  project: z.string().nullable(),
  /** bb's id for that project, which the board groups by; null when bb has no project of that name. */
  projectId: z.string().nullable(),
  kind: z.string().nullable(),
  backlog: BacklogItemSchema.nullable(),
  crew: CrewSummarySchema.nullable(),
  /** The status line the crewmate ended its last turn with. */
  report: CrewReportSchema.nullable(),
  /** A pull request, from the report or the backlog line. */
  url: z.string().nullable(),
  files: CardFilesSchema,
});
export type FleetCard = z.infer<typeof FleetCardSchema>;

/** One thread that worked on a task, as an opened landed card lists it (`task.threads`). */
export const TaskThreadSchema = z.object({
  threadId: z.string(),
  title: z.string().nullable(),
  archived: z.boolean(),
  /** When it was archived, or last moved for a live one; epoch milliseconds. */
  at: z.number(),
});
export type TaskThread = z.infer<typeof TaskThreadSchema>;

/** The threads bb still has for a task, newest first, and whether the one its backlog line names is gone. */
export const TaskThreadsSchema = z.object({ threads: z.array(TaskThreadSchema), gone: z.boolean() });
export type TaskThreads = z.infer<typeof TaskThreadsSchema>;

/**
 * What the row under a crewmate's thread header shows (`crew.header`): its card's task, title, column and
 * last status line, and the first mate whose board it is on. Null for any thread that is not crew.
 */
export const CrewHeaderSchema = z.object({
  mateThreadId: z.string(),
  taskId: z.string().nullable(),
  title: z.string(),
  column: ColumnIdSchema,
  report: CrewReportSchema.nullable(),
});
export type CrewHeader = z.infer<typeof CrewHeaderSchema>;

export const ProjectSchema = z.object({
  name: z.string(),
  mode: z.string().nullable(),
  yolo: z.boolean(),
  location: z.string().nullable(),
  description: z.string().nullable(),
});
export type Project = z.infer<typeof ProjectSchema>;

/**
 * A next step the first mate suggests, from `data/suggestions.md`: a button's label and what pressing it
 * puts in the composer.
 */
export const SuggestionSchema = z.object({
  label: z.string(),
  prompt: z.string(),
});
export type Suggestion = z.infer<typeof SuggestionSchema>;

/** A suggestion as the board draws it: with the files its words name, if any. */
export const SuggestionCardSchema = SuggestionSchema.extend({ files: CardFilesSchema });
export type SuggestionCard = z.infer<typeof SuggestionCardSchema>;

/** The home's folder of watch scripts, relative to the home. */
export const WATCHES_DIR = "watches";

/** The plugin's own folder in the home, for what the plugin keeps there rather than the first mate. */
export const STATE_DIR = ".firstmate";

/** Where the whole watch messages are kept, relative to the home: the first mate's workspace. */
export const WATCH_NOTES_FOLDER = `${STATE_DIR}/watch-notes`;

/**
 * What a watch's last run came to: `silent` printed nothing; `queued` printed something that waits for
 * the first mate to be idle; `delivered` printed something the first mate has been sent; `dropped`
 * printed something a full queue pushed out before it could be sent; `failed` exited non-zero or ran out
 * of time; `invalid` cannot run at all; `never` has not run since it appeared.
 */
export const WatchResultSchema = z.enum(["never", "silent", "queued", "delivered", "dropped", "failed", "invalid"]);
export type WatchResult = z.infer<typeof WatchResultSchema>;

/**
 * One script in the home's `watches/` folder, as the board's Watches card shows it. The runner runs it on
 * its schedule and sends the first mate whatever it prints.
 */
export const WatchSummarySchema = z.object({
  /** Its file name in `watches/`. */
  name: z.string(),
  /** The schedule as its header writes it, or null when it has none. */
  schedule: z.string().nullable(),
  /** False once the captain has switched it off on the card. */
  enabled: z.boolean(),
  /** Why it cannot run — no schedule, a bad one, not executable — or null when it can. */
  invalid: z.string().nullable(),
  running: z.boolean(),
  lastRunAt: z.string().nullable(),
  lastResult: WatchResultSchema,
  /** What it last printed, clipped, and when; kept while later runs are silent. */
  lastOutput: z.string().nullable(),
  lastOutputAt: z.string().nullable(),
  /** Why its last run failed, with the end of what it wrote to stderr. */
  lastError: z.string().nullable(),
  /** One of the plugin's own watches. */
  builtIn: z.boolean(),
  /** A built-in the captain has edited, whose plugin version has changed since. */
  outdated: z.boolean(),
});
export type WatchSummary = z.infer<typeof WatchSummarySchema>;

/** A watch message as the chat's expanded note shows it: each run's own words, without the plugin's tags. */
export const WatchNoteSchema = z.object({
  /** How many older runs were dropped before this message went. */
  dropped: z.number(),
  runs: z.array(
    z.object({
      name: z.string(),
      /** When it ran, as an ISO time in UTC. */
      ran: z.string(),
      /** What went wrong, for a failed run; null when it printed normally. */
      failed: z.string().nullable(),
      /** What it printed, or for a failure the end of its stderr. */
      text: z.string(),
    }),
  ),
});
export type WatchNote = z.infer<typeof WatchNoteSchema>;

/** A saved watch note's file name in `.firstmate/watch-notes/`: its time in UTC, a counter when two land in one second. */
export const WATCH_NOTE_FILE = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z(?:-\d+)?\.md$/;

/**
 * The state of the captain's copy of the charter, `data/charter.md`, against the plugin's own: only what
 * the board acts on, never the charter's text.
 */
export const CharterStateSchema = z.object({
  /** The captain has edited their copy. */
  edited: z.boolean(),
  /** The captain has edited their copy, and the plugin's charter has changed since it started from it. */
  outdated: z.boolean(),
});
export type CharterState = z.infer<typeof CharterStateSchema>;

export const FleetSchema = z.object({
  home: z.string(),
  /** False until the first launch has written the charter and records. */
  homeReady: z.boolean(),
  mate: z
    .object({
      threadId: z.string(),
      status: ThreadStatusSchema,
      title: z.string().nullable(),
    })
    .nullable(),
  /** A first mate is recorded but bb no longer has its thread (archived, deleted). */
  mateMissing: z.boolean(),
  cards: z.array(FleetCardSchema),
  /** What the captain might do next, most likely first; empty hides the card and the tab. */
  suggestions: z.array(SuggestionCardSchema),
  charter: CharterStateSchema,
  /** The home's watch scripts, by name; empty hides the card. */
  watches: z.array(WatchSummarySchema),
  /** What a held card's mark is called, from the settings (`holdLabelText`). */
  holdLabel: z.string(),
});
export type Fleet = z.infer<typeof FleetSchema>;

/** What a held card calls its hold when the setting is left empty. */
export const DEFAULT_HOLD_LABEL = "Captain's call";

/** The hold label setting as the card shows it: trimmed, and the default when that leaves nothing. */
export function holdLabelText(setting: string | null | undefined): string {
  const label = setting?.trim() ?? "";
  return label === "" ? DEFAULT_HOLD_LABEL : label;
}