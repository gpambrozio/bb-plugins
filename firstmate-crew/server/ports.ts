/**
 * The narrow slices of bb the server needs, so the first mate's lifecycle, the fleet and the crew
 * actions can be tested against plain in-memory fakes (`testing/fakes.ts`). `bb-ports.ts` implements
 * them over `bb.sdk`; nothing else in `server/` touches the SDK's thread or project areas.
 */
import type { ParentNotifications, ThreadStatus } from "../shared/types";

/** What the plugin reads of one bb thread. Times are epoch milliseconds. */
export interface ThreadInfo {
  id: string;
  title: string | null;
  status: ThreadStatus;
  parentThreadId: string | null;
  /** Which of its outcomes bb tells its parent about (the thread menu's Notify parent). */
  parentNotifications: ParentNotifications;
  projectId: string;
  environmentId: string | null;
  updatedAt: number;
  archivedAt: number | null;
}

/** What says whether a thread is truly at rest, beyond its status: everything that would wake it. */
export interface RestState {
  status: ThreadStatus;
  /** Whose child it is now, so a caller can check it still belongs where it was found. */
  parentThreadId: string | null;
  /**
   * `status` refined by bb with the machine's state: "waiting-for-host" or "provisioning" while the
   * thread's machine is not ready. Anything but "idle" is not at rest.
   */
  runtimeStatus: string;
  /** Messages queued for the thread, waiting to be sent. */
  queuedMessages: number;
  /** Permissions, questions and plans waiting on someone. */
  pendingInteractions: number;
  /** Background agents the thread started that are still running, though its turn has ended. */
  backgroundAgents: number;
}

/**
 * A thread bb 0.52's archive would take along with another (`thread-archive.ts`, `listArchiveCandidates`):
 * a child, a thread whose lifecycle the other owns (`lifecycleOwnerThreadId`, which no update can change),
 * or a hidden fork of it (`sourceThreadId`) — and, the same way, any thread under one of those, at any depth.
 */
export interface Dependent {
  id: string;
  status: ThreadStatus;
  /** Its parent, which is the other thread only for a direct child. */
  parentThreadId: string | null;
  hidden: boolean;
}

/**
 * Who asked bb for a turn: a person, an agent, bb itself (its notices), bb re-submitting a failed turn
 * (`retry`: bb records a retry as `system` too, and only its retry marker tells it from a notice), or an
 * event that does not say.
 */
export type TurnInitiator = "user" | "agent" | "system" | "retry" | "unknown";

/** Whether bb still has a thread, archived ones included: its status and whether it is archived. */
export interface Presence {
  status: ThreadStatus;
  archived: boolean;
}

/** How far the captain has read a thread, in epoch milliseconds: bb's read watermark and its latest call for attention. */
export interface ReadState {
  lastReadAt: number | null;
  latestAttentionAt: number;
}

/** One `turn/started` or `turn/completed` event in a thread's log. `at` is epoch milliseconds. */
export interface TurnEvent {
  type: "started" | "completed";
  seq: number;
  at: number;
}

/** What someone said to a thread, and when (epoch milliseconds). */
export interface Words {
  at: number;
  kind: "message" | "answer";
  /** What shows in the chat. */
  text: string;
  /** With what only the agent reads: a mention's resolved text, a watch's full note. */
  full: string;
  /** Sent through a plugin rather than typed in the chat. */
  byPlugin: boolean;
}

/** How a run of a thread ended: when (epoch milliseconds), and whether it finished rather than failed or was stopped. */
export interface Rest {
  at: number;
  finished: boolean;
}

/** Where a thread's event log stands at the end of a turn. `at` is epoch milliseconds. */
export interface TurnEnd {
  seq: number;
  at: number;
}

/** How much of its context window a thread's conversation fills, as bb last measured it. */
export interface ContextUsage {
  usedTokens: number;
  /** bb marks the figure as an estimate rather than the provider's own count. */
  estimated: boolean;
  /**
   * When the provider's prompt cache for the conversation expires, in epoch milliseconds, as bb works it
   * out (bb 0.47's `compactionOfferAt`). Null when bb does not say: a provider that reports no cache
   * lifetime, a context under bb's own 100,000-token floor, or bb's `compactExpiredCache` experiment off.
   */
  cacheExpiresAt: number | null;
}

/** Where a thread's work is, for telling the first mate which thread a request comes from. */
export interface ThreadOrigin {
  /** Null when bb no longer has the project. */
  projectName: string | null;
  /** Null when the thread has no environment, or its environment no branch. */
  branchName: string | null;
}

/**
 * How a send meets a running turn. `auto` for the captain's words (joins the turn if the provider
 * can steer, queues otherwise), `steer` for the captain's note to a crewmate, `queue-if-active` for
 * watch output. None of them interrupts.
 */
/**
 * How a message joins the thread's work. `compact-first` is bb 0.47's `compactFirst`: bb compacts the
 * idle thread and then delivers the message, queued as `queue-if-active` (`server/compact-first.ts`).
 */
export type SendMode = "auto" | "steer" | "queue-if-active" | "compact-first";

/**
 * bb answered a `compact-first` send with a refusal, before it queued anything: nothing was compacted for
 * it and nothing was delivered. Any other failure of such a send leaves both unknown.
 */
export class CompactFirstRefused extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "CompactFirstRefused";
  }
}

/** Where a spawned thread works: a new worktree of its project, another thread's environment, or a plain directory. */
export type SpawnEnvironment = { kind: "worktree" } | { kind: "reuse"; environmentId: string } | { kind: "path"; path: string };

/**
 * A message the captain sees as one line, `shown`, ending in a chip that opens `file` — a path inside the
 * thread's workspace — while the agent reads `hidden` as well.
 */
export interface ShortenedMessage {
  shown: string;
  file: { path: string; label: string };
  hidden: string;
}

/** The agent a thread runs: its provider, model and reasoning level (empty or absent: the model's default). */
export interface AgentPick {
  providerId: string;
  model: string;
  reasoningLevel?: string;
}

/**
 * One tab of a thread's side panel as bb keeps it (`threads.tabs`): bb's own descriptor, passed through
 * as it is. `kind` says what it shows (a file, a plugin's tab, a terminal, …).
 */
export type PanelTab = { id: string; kind: string } & Record<string, unknown>;

/** A thread's side-panel tabs, with the revision a write must name so it cannot overwrite a newer list. */
export interface PanelTabs {
  revision: number;
  tabs: PanelTab[];
}

export interface SpawnArgs {
  projectId: string;
  title: string;
  prompt: string;
  parentThreadId?: string;
  /** Which of the child's outcomes bb tells the parent about; absent leaves bb's default. */
  parentNotifications?: ParentNotifications;
  environment: SpawnEnvironment;
  /** Empty or absent leaves bb's default. */
  providerId?: string;
  model?: string;
  reasoningLevel?: string;
  /** The provider's own agent options for the model, by option id (bb 0.46.1); absent sends none. */
  sessionOptions?: Record<string, string | boolean>;
  /** Seeded into the plugin's own metadata namespace on the thread. */
  metadata: Record<string, string>;
  /** Created already pinned in the sidebar, in the same request (bb 0.45+). */
  pinned?: boolean;
}

export interface ThreadsPort {
  /** Null when the thread is missing, deleted or archived. */
  get(id: string, signal?: AbortSignal): Promise<ThreadInfo | null>;
  /** The thread's non-archived children. */
  children(parentId: string, signal?: AbortSignal): Promise<ThreadInfo[]>;
  /** Every visible thread this plugin started and bb still has, archived ones included. */
  ownThreads(): Promise<ThreadInfo[]>;
  /** The thread, archived or not; null when bb has no such thread or it is deleted. */
  find(id: string): Promise<ThreadInfo | null>;
  /** The ids of every child of the thread that is not archived, hidden ones included. */
  childIds(parentId: string): Promise<string[]>;
  /** Makes the thread a child of another; bb tells both parents (bb 0.52, "ownership change"). */
  setParent(id: string, parentId: string): Promise<void>;
  /**
   * The visible threads that archiving this one would also archive: its children and the threads whose
   * lifecycle it owns, as bb's own archive cascades to them.
   */
  archiveTakes(id: string): Promise<string[]>;
  /**
   * Every live thread bb 0.52's archive of this one would take, hidden ones included, which `archiveTakes`
   * leaves out: its children, the threads whose lifecycle it owns and its hidden forks, then the same links
   * from each of those, at any depth and through archived threads, as bb's archive follows them.
   */
  dependents(id: string): Promise<Dependent[]>;
  /**
   * How many messages wait in the thread's queue that are not bb's own notices (a child finished, a crewmate
   * moved): a person's, an agent's or a plugin's, and a scheduled retry of a failed turn (which bb marks
   * `system` like its notices).
   */
  queuedSubmissions(id: string): Promise<number>;
  /**
   * Who asked for each turn requested since the thread's last turn ended (its `client/turn/requested`
   * events), oldest first: what a turn under way now was started by. An edited message's re-send can start a
   * turn with no such event.
   */
  turnRequestsSinceLastTurn(id: string): Promise<TurnInitiator[]>;
  /**
   * The text of each message waiting its turn in the thread's queue. Rows bb will not send by itself are left
   * out: given up on, replaced by a newer message, or scheduled for later (a failed turn's retry counts).
   */
  queuedTexts(id: string): Promise<string[]>;
  /**
   * The text of each message the thread has not finished answering: those of the run under way, and those of
   * a run that ended with a question still open. bb's ask-user-question plugin lets the turn end while its card
   * waits, and hands over the answer later; Claude Code's own question holds the turn.
   */
  textsBeingAnswered(id: string): Promise<string[]>;
  /**
   * The first end of a run at or after `at` (epoch milliseconds): a turn's, or that of the thread's own part of
   * a turn a background task keeps open. Null when none has ended since.
   */
  restAfter(id: string, at: number): Promise<Rest | null>;
  /**
   * What a person or a plugin said to the thread, messages and answers to its questions, newest first: those
   * `accept` takes, at most `limit`, from `since` to `until` (epoch milliseconds). A plugin's message that started
   * the thread is left out. Null when bb no longer has the thread.
   */
  listWords(id: string, accept: (words: Words) => boolean, range: { limit: number; since?: number; until?: number }): Promise<Words[] | null>;
  /**
   * Sends only if the thread can start a turn on it at once. `busy`: a turn was under way. `held`: bb would have
   * queued it, for a limit on running threads say, and it was taken back. Nothing is left waiting either way.
   */
  sendNow(id: string, text: string): Promise<"sent" | "busy" | "held">;
  /**
   * The thread's status and whether it is archived; null when bb has no such thread or it is deleted. Unlike
   * `get`, an archived thread is reported: bb lets an archived thread's turn run on for its undo window.
   */
  presence(id: string): Promise<Presence | null>;
  /** The agent the thread runs now; null when the thread is missing, deleted or archived. */
  agent(id: string): Promise<AgentPick | null>;
  /** The thread's side-panel tabs as bb keeps them for it. */
  panelTabs(id: string): Promise<PanelTabs>;
  /** Replaces the thread's side-panel tabs; bb refuses it when `revision` is no longer the current one. */
  setPanelTabs(id: string, revision: number, tabs: PanelTab[]): Promise<void>;
  /** The thread's metadata in this plugin's namespace. */
  metadata(id: string): Promise<Record<string, unknown>>;
  /**
   * The metadata of many threads in this plugin's namespace, read in as few requests as bb allows. A
   * thread with none is left out of the map.
   */
  metadataOf(ids: readonly string[]): Promise<Map<string, Record<string, unknown>>>;
  /** How many interactions (questions, permissions, plans) wait on the thread. */
  pendingInteractions(id: string): Promise<number>;
  /**
   * What the thread said at the end of its latest turn, or null when that turn said nothing. Since bb
   * 0.49 this is the latest turn's reply only: a turn that wrote nothing — a compaction, a turn stopped
   * before its reply — has none, and an earlier turn's reply is not offered in its place.
   */
  lastText(id: string): Promise<string | null>;
  /**
   * The text of the thread's last message of its own (not a subagent's), from its event log, whichever
   * turn wrote it; null when the pages read hold none.
   */
  lastAgentMessage(id: string): Promise<string | null>;
  /** The directory the environment works in, when it is on the bb server's machine; null otherwise. */
  workspacePath(environmentId: string): Promise<string | null>;
  /** The thread's project and branch, archived or not; null when bb has no such thread. */
  origin(id: string): Promise<ThreadOrigin | null>;
  spawn(args: SpawnArgs): Promise<ThreadInfo>;
  send(id: string, text: string, mode: SendMode): Promise<"sent" | "queued">;
  sendShortened(id: string, message: ShortenedMessage, mode: SendMode): Promise<"sent" | "queued">;
  stop(id: string): Promise<void>;
  archive(id: string): Promise<void>;
  /** Asks bb for the same structured `/compact` turn its composer sends. */
  compact(id: string): Promise<void>;
  /** Marks the whole thread read up to now, as opening it in bb does. */
  markRead(id: string): Promise<void>;
  /** Null when the thread is missing, deleted or archived. */
  readState(id: string): Promise<ReadState | null>;
  /** The thread's latest `turn/started` and `turn/completed` events, newest first, at most `limit`. */
  recentTurnEvents(id: string, limit: number): Promise<TurnEvent[]>;
  /** Null when the thread is missing, deleted or archived. */
  restState(id: string, signal?: AbortSignal): Promise<RestState | null>;
  /** The thread's latest `turn/completed` event, or null when no turn has ended yet. */
  lastTurnEnd(id: string, signal?: AbortSignal): Promise<TurnEnd | null>;
  /** How many turns have started since the event `afterSeq`, counting no further than `limit`. */
  turnsStartedAfter(id: string, afterSeq: number, limit: number, signal?: AbortSignal): Promise<number>;
  /** The thread's context usage, or null when bb has no figure for it. */
  contextUsage(id: string, signal?: AbortSignal): Promise<ContextUsage | null>;
}

export interface ProjectsPort {
  /** The project with a source at this directory on the bb server's machine, compared by real path. */
  findByPath(path: string): Promise<{ id: string } | null>;
  /** Registers the directory as a new project on the bb server's machine. */
  create(name: string, path: string): Promise<{ id: string }>;
  /** Every project's id and name, for resolving what the captain or the first mate typed. */
  list(): Promise<{ id: string; name: string }[]>;
}