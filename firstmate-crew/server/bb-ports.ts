/**
 * The ports (`ports.ts`) over `bb.sdk`. Kept thin on purpose: every decision lives in the modules that
 * use the ports, which are tested against the fakes; this file only translates shapes.
 *
 * Call it from handlers and services, not the plugin factory body — `bb.sdk` is for use once loaded.
 */
import type { PluginBbSdk } from "@get-bb/plugin-sdk";

import { canonicalPath } from "./files";
import { CompactFirstRefused, type PanelTab, type TurnInitiator, type ProjectsPort, type SendMode, type SpawnEnvironment, type ThreadInfo, type ThreadsPort, type Words } from "./ports";

type SpawnRequest = Parameters<PluginBbSdk["threads"]["spawn"]>[0];
type ReasoningLevel = NonNullable<SpawnRequest["reasoningLevel"]>;
type EventType = NonNullable<Parameters<PluginBbSdk["threads"]["events"]["list"]>[0]["types"]>[number];
type SdkPanelTabs = Parameters<PluginBbSdk["threads"]["tabs"]["update"]>[0]["tabs"];

/** The fields of a bb thread row the plugin reads; `threads.get` and `threads.list` rows both have them. */
interface ThreadRow extends ThreadInfo {
  /** What bb's sidebar calls a thread without a title: the start of its first message. */
  titleFallback?: string | null;
  deletedAt: number | null;
}

function toInfo(row: ThreadRow): ThreadInfo {
  return {
    id: row.id,
    title: row.title ?? row.titleFallback ?? null,
    status: row.status,
    parentThreadId: row.parentThreadId,
    parentNotifications: row.parentNotifications,
    projectId: row.projectId,
    environmentId: row.environmentId,
    updatedAt: row.updatedAt,
    archivedAt: row.archivedAt,
  };
}

function isLive(row: ThreadRow): boolean {
  return row.archivedAt === null && row.deletedAt === null;
}

/**
 * The SDK rejects a failed request with its internal `BbHttpError`, which carries the HTTP `status`
 * (and a `code`). The class is not part of the public SDK, so it is recognised by shape.
 */
function isNotFound(error: unknown): boolean {
  return error instanceof Error && "status" in error && error.status === 404;
}

/** The request's answer, or null when bb answers 404. */
async function nullIfNotFound<T>(request: Promise<T>): Promise<T | null> {
  try {
    return await request;
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
}

/**
 * The host id of the bb server's own machine, where the home lives. `system.config()` reports it as
 * `primaryHostId` — the host whose id bb keeps in its data directory.
 */
async function serverHostId(sdk: PluginBbSdk): Promise<string | null> {
  return (await sdk.system.config()).primaryHostId;
}

function requireHost(hostId: string | null | undefined, what: string): string {
  if (hostId === null || hostId === undefined) throw new Error(`bb reports no machine for ${what}, so the thread cannot be started.`);
  return hostId;
}

/**
 * The machine a new worktree of the project goes on: the project's checkout on the bb server's machine
 * when it has one (as `bb thread spawn` does from the server's shell), else its default checkout's.
 */
async function worktreeHostId(sdk: PluginBbSdk, projectId: string): Promise<string> {
  const [serverHost, project] = await Promise.all([serverHostId(sdk), sdk.projects.get({ projectId })]);
  const onServer = project.sources.find((source) => source.hostId === serverHost);
  const chosen = onServer ?? project.sources.find((source) => source.isDefault) ?? project.sources[0];
  return requireHost(chosen?.hostId, `project ${projectId}'s checkout`);
}

/**
 * bb requires a host environment to name its machine (`hostId`) even though the type marks it
 * optional: without one, the spawn fails with "hostId is required unless workspace.type is personal".
 */
async function environmentOf(sdk: PluginBbSdk, projectId: string, environment: SpawnEnvironment): Promise<SpawnRequest["environment"]> {
  switch (environment.kind) {
    case "worktree":
      return {
        type: "host",
        hostId: await worktreeHostId(sdk, projectId),
        workspace: { type: "managed-worktree", baseBranch: { kind: "default" } },
      };
    case "reuse":
      return { type: "reuse", environmentId: environment.environmentId };
    case "path":
      return {
        type: "host",
        hostId: requireHost(await serverHostId(sdk), "the bb server"),
        workspace: { type: "unmanaged", path: environment.path },
      };
  }
}

/**
 * Any level the chosen model lists; bb checks it against the model and its refusal reaches the caller.
 * bb 0.46.1 takes any non-empty string, but the pinned SDK still types the field as its own eight
 * levels, hence the cast.
 */
function reasoningOf(level: string | undefined): ReasoningLevel | undefined {
  return optional(level) as ReasoningLevel | undefined;
}

/** The most threads bb answers for in one `experimental_listPluginMetadata` request. */
const METADATA_BATCH = 200;
/** A page of `threads.list`, which requires a `limit` from SDK 0.6.216 (bb 0.51); bb's own default is 200. */
const THREAD_PAGE = 200;
/** bb refuses a thread event page of more than 100 rows (`THREAD_EVENT_LIST_PAGE_SIZE`). */
const EVENT_PAGE = 100;
/** How far back `lastAgentMessage` looks: completed items, a page at a time, newest first. */
const AGENT_MESSAGE_PAGES = 5;

/** A completed item's text when it is a message of the thread's own, not a subagent's. */
function ownAgentMessage(data: unknown): string | null {
  const item = (data as { item?: { type?: unknown; text?: unknown; parentToolCallId?: unknown } } | null)?.item;
  if (item?.type !== "agentMessage" || typeof item.text !== "string" || typeof item.parentToolCallId === "string") return null;
  return item.text.trim() === "" ? null : item.text;
}

/** Empty strings mean "bb's default", which the SDK expresses by leaving the field out. */
function optional(value: string | undefined): string | undefined {
  return value === undefined || value === "" ? undefined : value;
}

/**
 * The HTTP statuses bb refuses a `compactFirst` send with before it queues the message: 400 for a request
 * that cannot compact first (`throwInvalidCompactFirst`), 409 for a provider without manual compaction or
 * a thread that is not idle or errored (`compactThreadContext`). Read from bb 0.47.1's server.
 */
const COMPACT_FIRST_REFUSALS = new Set([400, 409]);

/**
 * Runs one send. A `compact-first` send that bb refused outright becomes `CompactFirstRefused`; every other
 * failure, a lost connection or a timeout included, is passed on as it is, since bb may have accepted it.
 */
async function sending<T>(mode: SendMode, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    const status = typeof error === "object" && error !== null && "status" in error ? error.status : undefined;
    if (mode === "compact-first" && typeof status === "number" && COMPACT_FIRST_REFUSALS.has(status)) {
      throw new CompactFirstRefused(error instanceof Error ? error.message : String(error), { cause: error });
    }
    throw error;
  }
}

/** bb's send fields for a mode: `compact-first` is bb's `compactFirst`, which queues as `queue-if-active`. */
function sendModeOf(mode: SendMode): { mode: "auto" | "steer" | "queue-if-active"; compactFirst?: true } {
  return mode === "compact-first" ? { mode: "queue-if-active", compactFirst: true } : { mode };
}

/**
 * Who asked for a turn, from a `client/turn/requested` event's data; `unknown` when it does not say. A retry
 * of a failed turn carries `initiator: "system"`, as bb's notices do, and its retry marker
 * (`retryOfRequestId`, with `retryAttempt`), which tells it apart.
 */
function initiatorOf(data: unknown): TurnInitiator {
  const fields = data as { initiator?: unknown; retryOfRequestId?: unknown } | null;
  if (typeof fields?.retryOfRequestId === "string") return "retry";
  const initiator = fields?.initiator;
  return initiator === "user" || initiator === "agent" || initiator === "system" ? initiator : "unknown";
}

/** A message's words: the text of its parts, one after another. */
function textOf(input: unknown): string {
  if (!Array.isArray(input)) return "";
  return input.flatMap((part: { type?: unknown; text?: unknown }) => (part.type === "text" && typeof part.text === "string" ? [part.text] : [])).join("\n");
}

/** One run of a thread: the messages it answers, and the time it spans (epoch milliseconds, open at either end). */
interface Run {
  texts: string[];
  after: number;
  until: number;
}

/** An event of a thread's log, as far as this file reads it. */
interface LogRow {
  type: string;
  seq: number;
  createdAt: number;
  data?: unknown;
}

/** The thread's events of these types, newest first, read a page at a time as far as the caller goes. */
async function* logBackwards(sdk: PluginBbSdk, threadId: string, types: readonly [EventType, ...EventType[]]): AsyncGenerator<LogRow> {
  let beforeSeq: string | undefined;
  for (;;) {
    const rows: LogRow[] = await sdk.threads.events.list({
      threadId,
      types,
      order: "desc",
      limit: String(EVENT_PAGE),
      ...(beforeSeq === undefined ? {} : { beforeSeq }),
    });
    yield* rows;
    const last = rows.at(-1);
    if (last === undefined || rows.length < EVENT_PAGE) return;
    beforeSeq = String(last.seq);
  }
}

/** Whether bb will send a queued message by itself when its turn comes (bb 0.52's queue states). */
function isWaitingItsTurn(row: { state?: string; waitingOn?: { kind: string } | null; payload?: { kind: string } }): boolean {
  if (row.state === "failed_exhausted" || row.waitingOn?.kind === "superseded") return false;
  return row.waitingOn?.kind !== "time" || row.payload?.kind === "retry";
}

/** What someone said in this event: a message of a person's or a plugin's, or a question answered; null for any other. */
function wordsOf(row: LogRow): Words | null {
  if (row.type === "client/turn/requested") {
    const data = row.data as { initiator?: unknown; source?: unknown; originPluginId?: unknown; input?: unknown } | null | undefined;
    const byPlugin = typeof data?.originPluginId === "string";
    if (data?.initiator !== "user" || (byPlugin && data.source === "spawn")) return null;
    return { at: row.createdAt, kind: "message", text: shownTextOf(data.input), full: textOf(data.input), byPlugin };
  }
  const answer = answerOf((row.data as { interaction?: unknown } | null | undefined)?.interaction);
  return answer === null ? null : { at: row.createdAt, kind: "answer", text: answer, full: answer, byPlugin: false };
}

/**
 * The questions an interaction's event says were answered, or null: Claude Code's own question, or one of
 * bb's ask-user-question plugin. An approval, a dismissed question and a form sent in empty are no answer.
 */
function answerOf(value: unknown): string | null {
  const interaction = value as {
    status?: unknown;
    origin?: { pluginId?: unknown };
    payload?: { kind?: unknown; questions?: { id: string; prompt: string }[] };
    resolution?: { answers?: Record<string, unknown>; description?: { payload?: { answers?: Record<string, unknown> } } } | null;
  } | null | undefined;
  if (interaction?.status !== "resolved") return null;
  if (interaction.payload?.kind === "user_question") {
    const answers = interaction.resolution?.answers ?? {};
    const answered = (interaction.payload.questions ?? []).filter((question) => question.id in answers).map((question) => question.prompt);
    return answered.length === 0 ? null : answered.join(" / ");
  }
  if (interaction.origin?.pluginId !== "ask-user-question") return null;
  const answers = Object.entries(interaction.resolution?.description?.payload?.answers ?? {});
  return answers.length === 0 ? null : answers.map(([question, answer]) => `${question} ${String(answer)}`).join(" / ");
}

/** The events that can end a run (`endsRun`). */
const RUN_ENDS = ["turn/completed", "turn/mainRun/updated"] as const;

/** Whether an event ends a run: its turn's end, or the thread's own part ending while a background task keeps the turn open. */
function endsRun(row: { type: string; data?: unknown }): boolean {
  if (row.type === "turn/completed") return true;
  return row.type === "turn/mainRun/updated" && (row.data as { state?: unknown } | null | undefined)?.state === "idle";
}

/**
 * A thread's runs, newest first, from its requests and the events that end a run, newest first. The first is
 * the one under way, or empty when the thread is at rest.
 */
function runsOf(rows: readonly { type: string; createdAt: number; data?: unknown }[]): Run[] {
  const runs: Run[] = [{ texts: [], after: -Infinity, until: Infinity }];
  for (const row of rows) {
    const run = runs.at(-1)!;
    if (row.type === "client/turn/requested") {
      run.texts.push(textOf((row.data as { input?: unknown } | null | undefined)?.input));
    } else if (endsRun(row)) {
      run.after = row.createdAt;
      runs.push({ texts: [], after: -Infinity, until: row.createdAt });
    }
  }
  return runs;
}

/** A message's words as the chat shows them, without what only the agent reads; one with no words but a file or image says so. */
function shownTextOf(input: unknown): string {
  if (!Array.isArray(input)) return "";
  const shown = input.filter((part: { visibility?: unknown }) => part.visibility !== "agent-only");
  const text = textOf(shown);
  return text.trim() === "" && shown.some((part: { type?: unknown }) => part.type !== "text") ? "(an attachment)" : text;
}

/** The fields of a thread row that link it to the threads bb's archive would take it with. */
interface LinkedRow extends ThreadRow {
  lifecycleOwnerThreadId: string | null;
  sourceThreadId: string | null;
  visibility: string;
}

/**
 * The threads whose archive takes this one along in bb 0.52 (`thread-archive.ts`): its parent, its lifecycle
 * owner, and, for a hidden thread, the thread it was forked from.
 */
function archiveLinks(row: LinkedRow): string[] {
  const links = [row.parentThreadId, row.lifecycleOwnerThreadId, row.visibility === "hidden" ? row.sourceThreadId : null];
  return links.filter((link): link is string => link !== null && link !== row.id);
}

/** The threads some known thread links to whose own links are not known yet, other than `root`. */
function unresolvedLinks(links: ReadonlyMap<string, readonly string[]>, root: string): string[] {
  const unknown = new Set<string>();
  for (const targets of links.values()) for (const target of targets) if (target !== root && !links.has(target)) unknown.add(target);
  return [...unknown];
}

/** Every thread under `root` by the links, at any depth, each once, a link that loops back included. */
function descendantsOf(root: string, links: ReadonlyMap<string, readonly string[]>): string[] {
  const under = new Map<string, string[]>();
  for (const [threadId, targets] of links) {
    for (const target of targets) {
      const list = under.get(target) ?? [];
      list.push(threadId);
      under.set(target, list);
    }
  }
  const seen = new Set([root]);
  const found: string[] = [];
  for (let index = -1; index < found.length; index += 1) {
    const from = index < 0 ? root : found[index]!;
    for (const next of under.get(from) ?? []) {
      if (seen.has(next)) continue;
      seen.add(next);
      found.push(next);
    }
  }
  return found;
}

/** `pluginId` is this plugin's own, which bb stamps on every thread the plugin starts. */
export function bbThreads(sdk: PluginBbSdk, pluginId = "firstmate-crew"): ThreadsPort {
  return {
    async get(id, signal) {
      try {
        const row = await sdk.threads.get({ threadId: id, signal });
        return isLive(row) ? toInfo(row) : null;
      } catch (error) {
        if (isNotFound(error)) return null;
        throw error;
      }
    },
    async children(parentId, signal) {
      // Page by page until one comes back short, so a crew past a page is never cut off.
      const rows: Awaited<ReturnType<PluginBbSdk["threads"]["list"]>> = [];
      for (let offset = 0; ; offset += THREAD_PAGE) {
        const page = await sdk.threads.list({ parentThreadId: parentId, archived: false, limit: THREAD_PAGE, offset, signal });
        rows.push(...page);
        if (page.length < THREAD_PAGE) break;
      }
      return rows.filter(isLive).map(toInfo);
    },
    async ownThreads() {
      // No `archived`, so bb lists live and archived threads alike.
      const rows: ThreadRow[] = [];
      for (let offset = 0; ; offset += THREAD_PAGE) {
        const page = await sdk.threads.list({ originPluginId: pluginId, limit: THREAD_PAGE, offset });
        rows.push(...page);
        if (page.length < THREAD_PAGE) break;
      }
      return rows.filter((row) => row.deletedAt === null).map(toInfo);
    },
    async find(id) {
      const row = await nullIfNotFound(sdk.threads.get({ threadId: id }));
      return row === null || row.deletedAt !== null ? null : toInfo(row);
    },
    async childIds(parentId) {
      const ids: string[] = [];
      for (let offset = 0; ; offset += THREAD_PAGE) {
        const page = await sdk.threads.list({ parentThreadId: parentId, archived: false, includeHidden: true, limit: THREAD_PAGE, offset });
        ids.push(...page.filter(isLive).map((row) => row.id));
        if (page.length < THREAD_PAGE) break;
      }
      return ids;
    },
    async setParent(id, parentId) {
      await sdk.threads.update({ threadId: id, parentThreadId: parentId });
    },
    async dependents(id) {
      // No list filter names a lifecycle owner, so every live thread is read, hidden ones included.
      const live = new Map<string, LinkedRow>();
      for (let offset = 0; ; offset += THREAD_PAGE) {
        const page = await sdk.threads.list({ archived: false, includeHidden: true, limit: THREAD_PAGE, offset });
        for (const row of page) if (isLive(row)) live.set(row.id, row);
        if (page.length < THREAD_PAGE) break;
      }
      // bb's archive follows the links through archived threads too (`listNonDeletedChildThreads`), so a thread
      // a live one links to that is not live is read for its own links, until every chain ends.
      const links = new Map<string, string[]>([...live].map(([threadId, row]) => [threadId, archiveLinks(row)]));
      let unknown = unresolvedLinks(links, id);
      while (unknown.length > 0) {
        const rows = await Promise.all(unknown.map((threadId) => nullIfNotFound(sdk.threads.get({ threadId }))));
        unknown.forEach((threadId, index) => {
          const row = rows[index];
          links.set(threadId, row === null || row === undefined || row.deletedAt !== null ? [] : archiveLinks(row));
          // Live after all: the pages shifted under the scan (a thread archived on an earlier page moves the
          // rest up), and it is as much a thread the archive would take as any listed one.
          if (row !== null && row !== undefined && isLive(row)) live.set(threadId, row);
        });
        unknown = unresolvedLinks(links, id);
      }
      return descendantsOf(id, links).flatMap((threadId) => {
        const row = live.get(threadId);
        return row === undefined ? [] : [{ id: row.id, status: row.status, parentThreadId: row.parentThreadId, hidden: row.visibility === "hidden" }];
      });
    },
    async turnRequestsSinceLastTurn(id) {
      const [end] = await sdk.threads.events.list({ threadId: id, types: ["turn/completed"], order: "desc", limit: "1" });
      const rows = await sdk.threads.events.list({
        threadId: id,
        types: ["client/turn/requested"],
        order: "asc",
        limit: String(EVENT_PAGE),
        ...(end === undefined ? {} : { afterSeq: String(end.seq) }),
      });
      return rows.map((row) => initiatorOf(row.data));
    },
    async queuedSubmissions(id) {
      const rows = await sdk.threads.queuedMessages.list({ threadId: id });
      // A scheduled retry is `system` too; its payload says it re-submits a failed turn.
      return rows.filter((row) => row.initiator !== "system" || row.payload?.kind === "retry").length;
    },
    async queuedTexts(id) {
      const rows = await sdk.threads.queuedMessages.list({ threadId: id });
      return rows.filter(isWaitingItsTurn).map((row) => textOf(row.content));
    },
    async textsBeingAnswered(id) {
      const thread = await nullIfNotFound(sdk.threads.get({ threadId: id }));
      if (thread === null) return [];
      const interactions = await sdk.threads.interactions.list({ threadId: id });
      const asked = interactions.filter((interaction) => interaction.status === "pending").map((interaction) => interaction.createdAt);
      const working = thread.status !== "idle" && thread.status !== "error";
      if (!working && asked.length === 0) return [];
      // Back to the start of the oldest run that counts: the one under way, or the one that asked first.
      const oldest = Math.min(Infinity, ...asked);
      const rows: LogRow[] = [];
      for await (const row of logBackwards(sdk, id, ["client/turn/requested", ...RUN_ENDS])) {
        rows.push(row);
        if (endsRun(row) && row.createdAt < oldest) break;
      }
      return runsOf(rows)
        .filter((run, index) => (index === 0 && working) || asked.some((at) => at > run.after && at <= run.until))
        .flatMap((run) => run.texts);
    },
    async restAfter(id, at) {
      let first: LogRow | null = null;
      for await (const row of logBackwards(sdk, id, RUN_ENDS)) {
        if (row.createdAt < at) break;
        if (endsRun(row)) first = row;
      }
      if (first === null) return null;
      const status = first.type === "turn/completed" ? (first.data as { status?: unknown } | null | undefined)?.status : undefined;
      return { at: first.createdAt, finished: status !== "failed" && status !== "interrupted" };
    },
    async listWords(id, accept, { limit, since = -Infinity, until = Infinity }) {
      const found: Words[] = [];
      try {
        for await (const row of logBackwards(sdk, id, ["client/turn/requested", "system/interaction/lifecycle"])) {
          if (row.createdAt < since) break;
          const words = row.createdAt > until ? null : wordsOf(row);
          if (words !== null && accept(words)) found.push(words);
          if (found.length >= limit) break;
        }
      } catch (error) {
        if (isNotFound(error)) return null;
        throw error;
      }
      return found;
    },
    async sendNow(id, text) {
      let result;
      try {
        result = await sdk.threads.send({ threadId: id, mode: "start", input: [{ type: "text", text, mentions: [] }] });
      } catch (error) {
        const row = await nullIfNotFound(sdk.threads.get({ threadId: id }));
        if (row !== null && row.status !== "idle" && row.status !== "error") return "busy";
        throw error;
      }
      if (result.delivery === "sent") return "sent";
      // Gone already means bb sent it meanwhile.
      const taken = await nullIfNotFound(sdk.threads.queuedMessages.delete({ threadId: id, queuedMessageId: result.queuedMessage.id }));
      return taken === null ? "sent" : "held";
    },
    async presence(id) {
      const row = await nullIfNotFound(sdk.threads.get({ threadId: id }));
      if (row === null || row.deletedAt !== null) return null;
      return { status: row.status, archived: row.archivedAt !== null };
    },
    async archiveTakes(id) {
      const { threads } = await sdk.threads.experimental_listCascade({ threadIds: [id], action: "archive" });
      return threads.find((row) => row.threadId === id)?.cascadeThreadIds ?? [];
    },
    async agent(id) {
      const row = await nullIfNotFound(sdk.threads.get({ threadId: id }));
      if (row === null || !isLive(row)) return null;
      const options = await sdk.threads.defaultExecutionOptions({ threadId: id });
      if (options === null) return null;
      return { providerId: row.providerId, model: options.model, reasoningLevel: options.reasoningLevel };
    },
    async panelTabs(id) {
      const { revision, tabs } = await sdk.threads.tabs.get({ threadId: id });
      return { revision, tabs: tabs as PanelTab[] };
    },
    async setPanelTabs(id, revision, tabs) {
      // bb's own descriptors, read from `tabs.get` and changed only in the thread ids they name.
      await sdk.threads.tabs.update({ threadId: id, expectedRevision: revision, tabs: tabs as unknown as SdkPanelTabs });
    },
    async metadata(id) {
      return sdk.threads.getPluginMetadata({ threadId: id });
    },
    async metadataOf(ids) {
      const batches: string[][] = [];
      for (let start = 0; start < ids.length; start += METADATA_BATCH) batches.push(ids.slice(start, start + METADATA_BATCH));
      const results = await Promise.all(batches.map((threadIds) => sdk.threads.experimental_listPluginMetadata({ threadIds })));
      return new Map(results.flatMap((result) => result.threads.map((row) => [row.threadId, row.metadata] as const)));
    },
    async pendingInteractions(id) {
      const interactions = await sdk.threads.interactions.list({ threadId: id });
      return interactions.filter((interaction) => interaction.status === "pending").length;
    },
    async lastText(id) {
      return (await sdk.threads.output({ threadId: id })).output;
    },
    async lastAgentMessage(id) {
      let beforeSeq: string | undefined;
      for (let page = 0; page < AGENT_MESSAGE_PAGES; page += 1) {
        const rows = await sdk.threads.events.list({
          threadId: id,
          types: ["item/completed"],
          order: "desc",
          limit: String(EVENT_PAGE),
          ...(beforeSeq === undefined ? {} : { beforeSeq }),
        });
        for (const row of rows) {
          const text = ownAgentMessage(row.data);
          if (text !== null) return text;
        }
        const last = rows.at(-1);
        if (rows.length < EVENT_PAGE || last === undefined) return null;
        beforeSeq = String(last.seq);
      }
      return null;
    },
    async workspacePath(environmentId) {
      const [serverHost, environment] = await Promise.all([serverHostId(sdk), sdk.environments.get({ environmentId })]);
      return environment.hostId === serverHost ? environment.path : null;
    },
    async origin(id) {
      const row = await nullIfNotFound(sdk.threads.get({ threadId: id }));
      if (row === null) return null;
      const [project, environment] = await Promise.all([
        nullIfNotFound(sdk.projects.get({ projectId: row.projectId })),
        row.environmentId === null ? null : nullIfNotFound(sdk.environments.get({ environmentId: row.environmentId })),
      ]);
      return { projectName: project?.name ?? null, branchName: environment?.branchName ?? null };
    },
    async spawn(args) {
      const row = await sdk.threads.spawn({
        projectId: args.projectId,
        title: args.title,
        prompt: args.prompt,
        parentThreadId: args.parentThreadId,
        parentNotifications: args.parentNotifications,
        environment: await environmentOf(sdk, args.projectId, args.environment),
        providerId: optional(args.providerId),
        model: optional(args.model),
        reasoningLevel: reasoningOf(args.reasoningLevel),
        sessionOptions: args.sessionOptions,
        pluginMetadata: args.metadata,
        pinned: args.pinned,
      });
      return toInfo(row);
    },
    async send(id, text, mode: SendMode) {
      const result = await sending(mode, () =>
        sdk.threads.send({ threadId: id, ...sendModeOf(mode), input: [{ type: "text", text, mentions: [] }] }),
      );
      return result.delivery;
    },
    async sendShortened(id, message, mode: SendMode) {
      // The chip is a path mention over the path's own text, the way bb's composer writes one.
      const shown = `${message.shown} · ${message.file.path}`;
      const result = await sending(mode, () => sdk.threads.send({
        threadId: id,
        ...sendModeOf(mode),
        input: [
          {
            type: "text",
            text: shown,
            mentions: [
              {
                start: shown.length - message.file.path.length,
                end: shown.length,
                resource: {
                  kind: "path",
                  source: "workspace",
                  entryKind: "file",
                  path: message.file.path,
                  label: message.file.label,
                },
              },
            ],
          },
          { type: "text", text: message.hidden, mentions: [], visibility: "agent-only" },
        ],
      }));
      return result.delivery;
    },
    async stop(id) {
      await sdk.threads.stop({ threadId: id });
    },
    async archive(id) {
      await sdk.threads.archive({ threadId: id });
    },
    async compact(id) {
      await sdk.threads.compact({ threadId: id });
    },
    async markRead(id) {
      await sdk.threads.markRead({ threadId: id });
    },
    async readState(id) {
      const row = await nullIfNotFound(sdk.threads.get({ threadId: id }));
      if (row === null || row.archivedAt !== null || row.deletedAt !== null) return null;
      return { lastReadAt: row.lastReadAt, latestAttentionAt: row.latestAttentionAt };
    },
    async recentTurnEvents(id, limit) {
      const rows = await sdk.threads.events.list({
        threadId: id,
        types: ["turn/started", "turn/completed"],
        order: "desc",
        limit: String(limit),
      });
      return rows.map((row) => ({ type: row.type === "turn/started" ? "started" : "completed", seq: row.seq, at: row.createdAt }));
    },
    async restState(id, signal) {
      const row = await nullIfNotFound(sdk.threads.get({ threadId: id, signal }));
      if (row === null || row.archivedAt !== null || row.deletedAt !== null) return null;
      const interactions = await sdk.threads.interactions.list({ threadId: id, signal });
      return {
        status: row.status,
        parentThreadId: row.parentThreadId,
        runtimeStatus: row.runtime.displayStatus,
        queuedMessages: row.queuedMessageCount,
        pendingInteractions: interactions.filter((interaction) => interaction.status === "pending").length,
        backgroundAgents: row.activeBackgroundAgentCount,
      };
    },
    async lastTurnEnd(id, signal) {
      const [row] = await sdk.threads.events.list({ threadId: id, types: ["turn/completed"], order: "desc", limit: "1", signal });
      return row === undefined ? null : { seq: row.seq, at: row.createdAt };
    },
    async turnsStartedAfter(id, afterSeq, limit, signal) {
      const rows = await sdk.threads.events.list({
        threadId: id,
        types: ["turn/started"],
        afterSeq: String(afterSeq),
        order: "asc",
        limit: String(limit),
        signal,
      });
      return Math.min(rows.length, limit);
    },
    async contextUsage(id, signal) {
      const { usage } = await sdk.threads.context({ threadId: id, signal });
      if (usage === null) return null;
      const expires = usage.compactionOfferAt === undefined ? Number.NaN : Date.parse(usage.compactionOfferAt);
      return { usedTokens: usage.usedTokens, estimated: usage.estimated, cacheExpiresAt: Number.isFinite(expires) ? expires : null };
    },
  };
}

export function bbProjects(sdk: PluginBbSdk): ProjectsPort {
  return {
    async findByPath(path) {
      const [hostId, target, projects] = await Promise.all([serverHostId(sdk), canonicalPath(path), sdk.projects.list()]);
      for (const project of projects) {
        for (const source of project.sources) {
          if (hostId !== null && source.hostId !== hostId) continue;
          if ((await canonicalPath(source.path)) === target) return { id: project.id };
        }
      }
      return null;
    },
    async create(name, path) {
      const hostId = await serverHostId(sdk);
      if (hostId === null) throw new Error("bb reports no host for its own machine, so the home cannot be registered as a project.");
      const project = await sdk.projects.create({ name, source: { type: "local_path", hostId, path } });
      return { id: project.id };
    },
    async list() {
      return (await sdk.projects.list()).map((project) => ({ id: project.id, name: project.name }));
    },
  };
}