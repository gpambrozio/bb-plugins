/**
 * Plain in-memory stand-ins for the ports (`../ports.ts`) and the store, for tests. They record every
 * call so a test can assert what reached bb, and in what order.
 */
import { resolve } from "node:path";

import type { PluginKvStorage } from "@get-bb/plugin-sdk";

import type { Log } from "../log";
import type {
  AgentPick,
  ContextUsage,
  Dependent,
  PanelTab,
  PanelTabs,
  Presence,
  ProjectsPort,
  ReadState,
  Rest,
  RestState,
  SendMode,
  ShortenedMessage,
  SpawnArgs,
  ThreadInfo,
  ThreadOrigin,
  ThreadsPort,
  TurnEnd,
  TurnEvent,
  TurnInitiator,
  Words,
} from "../ports";
import { createStore, type Store } from "../store";

type ThreadMethod = keyof ThreadsPort;

/** Resolves on a later turn of the event loop, so fake calls interleave the way real ones would. */
function tick(): Promise<void> {
  return new Promise((done) => setTimeout(done, 0));
}

export class FakeThreads implements ThreadsPort {
  readonly threads = new Map<string, ThreadInfo>();
  /** Every port call, in order. */
  readonly calls: { method: ThreadMethod; args: unknown[] }[] = [];
  readonly spawned: SpawnArgs[] = [];
  readonly sent: { id: string; text: string; mode: SendMode | "now" }[] = [];
  /** bb would queue every send, as under a limit on running threads. */
  holdsSends = false;
  private readonly metadataById = new Map<string, Record<string, unknown>>();
  private readonly texts = new Map<string, string>();
  /** Each thread's last message of its own in its event log, which `lastText` may no longer return. */
  private readonly agentMessages = new Map<string, string>();
  private readonly pending = new Map<string, number>();
  private readonly workspaces = new Map<string, string>();
  private readonly origins = new Map<string, ThreadOrigin>();
  private readonly failures = new Map<ThreadMethod, Error>();
  /** Calls held open until a test releases them, by method. */
  private readonly holds = new Map<ThreadMethod, Promise<void>>();
  /** Each thread's turn events, in the order bb would number them. */
  private readonly turnEvents = new Map<string, { type: "started" | "completed"; seq: number; at: number }[]>();
  private readonly usages = new Map<string, ContextUsage>();
  private readonly reads = new Map<string, ReadState>();
  /** What `restState` adds to a thread's status; absent fields are at rest. */
  private readonly rest = new Map<string, Partial<Omit<RestState, "status" | "parentThreadId">>>();
  private readonly agents = new Map<string, AgentPick>();
  /** Threads bb hides from its lists unless asked: still children, still archived with their parent. */
  private readonly hidden = new Set<string>();
  /** The thread whose lifecycle owns each thread (bb's `lifecycleOwnerThreadId`), which no update changes. */
  private readonly owners = new Map<string, string>();
  /** The thread each fork was made from (bb's `sourceThreadId`). */
  private readonly sources = new Map<string, string>();
  private readonly tabs = new Map<string, PanelTabs>();
  /** Each thread's `client/turn/requested` events, numbered with the turn events. */
  private readonly requests = new Map<string, { seq: number; initiator: TurnInitiator }[]>();
  /** How many messages that are not bb's own notices wait in each thread's queue. */
  private readonly submissions = new Map<string, number>();
  private readonly retries = new Map<string, number>();
  /** The turn ends, by event, of turns that failed or were stopped. */
  private readonly cutShort = new Set<number>();
  private readonly words = new Map<string, Words[]>();
  private readonly waitingTexts = new Map<string, string[]>();
  private readonly answering = new Map<string, string[]>();
  private nextSeq = 1;
  private nextId = 1;
  private clock = 1_000;

  /** Adds a thread; everything not given gets a plain default. */
  add(fields: Partial<ThreadInfo> = {}): ThreadInfo {
    const thread: ThreadInfo = {
      id: fields.id ?? this.newId(),
      title: null,
      status: "idle",
      parentThreadId: null,
      parentNotifications: "auto",
      projectId: "prj_default",
      environmentId: null,
      updatedAt: this.clock++,
      archivedAt: null,
      ...fields,
    };
    this.threads.set(thread.id, thread);
    return { ...thread };
  }

  setMetadata(id: string, metadata: Record<string, unknown>): void {
    this.metadataById.set(id, { ...metadata });
  }

  setText(id: string, text: string | null): void {
    if (text === null) this.texts.delete(id);
    else this.texts.set(id, text);
  }

  setAgentMessage(id: string, text: string | null): void {
    if (text === null) this.agentMessages.delete(id);
    else this.agentMessages.set(id, text);
  }

  /** Where an environment works; one never set answers null, as one on another machine does. */
  setWorkspace(environmentId: string, path: string): void {
    this.workspaces.set(environmentId, path);
  }

  /** A thread's project and branch. A thread never given one answers null, as a thread bb does not have would. */
  setOrigin(id: string, origin: ThreadOrigin): void {
    this.origins.set(id, { ...origin });
  }

  setPendingInteractions(id: string, count: number): void {
    this.pending.set(id, count);
  }

  setStatus(id: string, status: ThreadInfo["status"]): void {
    this.update(id, { status });
  }

  /** Changes a thread's fields as bb would after some event, without a port call. */
  set(id: string, fields: Partial<ThreadInfo>): void {
    this.update(id, fields);
  }

  /** Appends a whole turn to the thread's event log: it started and ended at `endedAt`. */
  runTurn(id: string, endedAt: number): TurnEnd {
    const events = this.turnEvents.get(id) ?? [];
    events.push({ type: "started", seq: this.nextSeq++, at: endedAt });
    const end = { type: "completed" as const, seq: this.nextSeq++, at: endedAt };
    events.push(end);
    this.turnEvents.set(id, events);
    return { seq: end.seq, at: end.at };
  }

  /** Appends what was said to the thread, oldest first. */
  say(id: string, ...words: Words[]): void {
    this.words.set(id, [...(this.words.get(id) ?? []), ...words]);
  }

  /** `runTurn`, for a turn that failed or was stopped. */
  cutTurnShort(id: string, endedAt: number): void {
    this.cutShort.add(this.runTurn(id, endedAt).seq);
  }

  /** Starts a turn in the thread's event log, without ending it. */
  startTurn(id: string, at: number): void {
    const events = this.turnEvents.get(id) ?? [];
    events.push({ type: "started", seq: this.nextSeq++, at });
    this.turnEvents.set(id, events);
  }

  /** How far the captain has read the thread; never set, it is unread with no attention. */
  setReadState(id: string, state: ReadState): void {
    this.reads.set(id, { ...state });
  }

  /** Sets what keeps a thread awake beyond its status: a queue, an interaction, background agents, its machine. */
  setRest(id: string, fields: Partial<Omit<RestState, "status" | "parentThreadId">>): void {
    this.rest.set(id, { ...this.rest.get(id), ...fields });
  }

  setUsage(id: string, usage: ContextUsage | null): void {
    if (usage === null) this.usages.delete(id);
    else this.usages.set(id, { ...usage });
  }

  /** The agent a thread runs, as `agent` reports it; a thread never given one answers null. */
  setAgent(id: string, agent: AgentPick): void {
    this.agents.set(id, { ...agent });
  }

  /** Marks a thread hidden, as a helper a plugin spawned with `visibility: "hidden"` is. */
  setHidden(id: string): void {
    this.hidden.add(id);
  }

  /** Makes `ownerId` own the thread's lifecycle, as bb's helpers (side chats, workflows) are spawned. */
  setLifecycleOwner(id: string, ownerId: string): void {
    this.owners.set(id, ownerId);
  }

  /** Marks the thread a fork of `sourceId`. */
  setSource(id: string, sourceId: string): void {
    this.sources.set(id, sourceId);
  }

  /** Records that `initiator` asked bb for a turn in the thread, as bb's `client/turn/requested` does. */
  requestTurn(id: string, initiator: TurnInitiator): void {
    const requests = this.requests.get(id) ?? [];
    requests.push({ seq: this.nextSeq++, initiator });
    this.requests.set(id, requests);
  }

  /** Puts `count` messages a person, an agent or a plugin sent into the thread's queue. */
  setQueuedSubmissions(id: string, count: number): void {
    this.submissions.set(id, count);
  }

  /** The messages waiting in the thread's queue, and those the turn under way is answering. */
  setTexts(id: string, texts: { queued?: string[]; answering?: string[] }): void {
    this.waitingTexts.set(id, texts.queued ?? []);
    this.answering.set(id, texts.answering ?? []);
  }

  /** Puts a scheduled retry of the thread's failed turn into its queue, which bb marks `system`. */
  queueRetry(id: string): void {
    this.retries.set(id, (this.retries.get(id) ?? 0) + 1);
  }

  /** A thread's side-panel tabs, as the captain left them open; never set, it has none at revision 0. */
  setTabs(id: string, tabs: PanelTab[], revision = 1): void {
    this.tabs.set(id, { revision, tabs: structuredClone(tabs) });
  }

  /** The thread's side-panel tabs now. */
  tabsOf(id: string): PanelTabs {
    return structuredClone(this.tabs.get(id) ?? { revision: 0, tabs: [] });
  }

  /** Archives without recording a call, as the captain archiving it in bb would. */
  archiveNow(id: string): void {
    this.update(id, { archivedAt: this.clock++ });
  }

  /**
   * Holds the next call to `method` open until the returned function is called, so a test can act while
   * it is in flight.
   */
  hold(method: ThreadMethod): () => void {
    let release!: () => void;
    this.holds.set(method, new Promise<void>((resolve) => (release = resolve)));
    return () => release();
  }

  /** The next call to `method` rejects with this error; the one after works again. */
  failNext(method: ThreadMethod, error: Error): void {
    this.failures.set(method, error);
  }

  /** The next spawn rejects with this error. */
  failSpawn(error: Error): void {
    this.failNext("spawn", error);
  }

  /** The arguments of every call to one method, in order. */
  callsTo(method: ThreadMethod): unknown[][] {
    return this.calls.filter((call) => call.method === method).map((call) => call.args);
  }

  async get(id: string, signal?: AbortSignal): Promise<ThreadInfo | null> {
    this.record("get", id);
    await this.settle("get", signal);
    this.throwIfFailing("get");
    const thread = this.threads.get(id);
    return thread === undefined || thread.archivedAt !== null ? null : { ...thread };
  }

  async children(parentId: string, signal?: AbortSignal): Promise<ThreadInfo[]> {
    this.record("children", parentId);
    await this.settle("children", signal);
    this.throwIfFailing("children");
    return [...this.threads.values()]
      .filter((thread) => thread.parentThreadId === parentId && thread.archivedAt === null)
      .map((thread) => ({ ...thread }));
  }

  async ownThreads(): Promise<ThreadInfo[]> {
    this.record("ownThreads");
    await this.settle("ownThreads", undefined);
    this.throwIfFailing("ownThreads");
    // A thread with metadata is one the plugin started.
    return [...this.threads.values()].filter((thread) => this.metadataById.has(thread.id)).map((thread) => ({ ...thread }));
  }

  async find(id: string): Promise<ThreadInfo | null> {
    this.record("find", id);
    await this.settle("find", undefined);
    this.throwIfFailing("find");
    const thread = this.threads.get(id);
    return thread === undefined ? null : { ...thread };
  }

  async childIds(parentId: string): Promise<string[]> {
    this.record("childIds", parentId);
    await this.settle("childIds", undefined);
    this.throwIfFailing("childIds");
    return [...this.threads.values()].filter((thread) => thread.parentThreadId === parentId && thread.archivedAt === null).map((thread) => thread.id);
  }

  async setParent(id: string, parentId: string): Promise<void> {
    this.record("setParent", id, parentId);
    await this.settle("setParent", undefined);
    this.throwIfFailing("setParent");
    this.require(id);
    this.update(id, { parentThreadId: parentId });
  }

  async archiveTakes(id: string): Promise<string[]> {
    this.record("archiveTakes", id);
    await this.settle("archiveTakes", undefined);
    this.throwIfFailing("archiveTakes");
    // bb leaves hidden threads out of this list, though its archive takes them too.
    return this.liveChildren(id)
      .filter((child) => !this.hidden.has(child))
      .flatMap((child) => [child, ...this.liveChildren(child)]);
  }

  async dependents(id: string): Promise<Dependent[]> {
    this.record("dependents", id);
    await this.settle("dependents", undefined);
    this.throwIfFailing("dependents");
    return this.underArchive(id).map((child) => {
      const thread = this.threads.get(child)!;
      return { id: child, status: thread.status, parentThreadId: thread.parentThreadId, hidden: this.hidden.has(child) };
    });
  }

  async queuedSubmissions(id: string): Promise<number> {
    this.record("queuedSubmissions", id);
    await this.settle("queuedSubmissions", undefined);
    this.throwIfFailing("queuedSubmissions");
    this.require(id);
    return (this.submissions.get(id) ?? 0) + (this.retries.get(id) ?? 0);
  }

  async turnRequestsSinceLastTurn(id: string): Promise<TurnInitiator[]> {
    this.record("turnRequestsSinceLastTurn", id);
    await this.settle("turnRequestsSinceLastTurn", undefined);
    this.throwIfFailing("turnRequestsSinceLastTurn");
    const lastEnd = (this.turnEvents.get(id) ?? []).filter((event) => event.type === "completed").at(-1)?.seq ?? 0;
    return (this.requests.get(id) ?? []).filter((request) => request.seq > lastEnd).map((request) => request.initiator);
  }

  async queuedTexts(id: string): Promise<string[]> {
    this.record("queuedTexts", id);
    await this.settle("queuedTexts", undefined);
    this.throwIfFailing("queuedTexts");
    return [...(this.waitingTexts.get(id) ?? [])];
  }

  async textsBeingAnswered(id: string): Promise<string[]> {
    this.record("textsBeingAnswered", id);
    await this.settle("textsBeingAnswered", undefined);
    this.throwIfFailing("textsBeingAnswered");
    return [...(this.answering.get(id) ?? [])];
  }

  async restAfter(id: string, at: number): Promise<Rest | null> {
    this.record("restAfter", id, at);
    await this.settle("restAfter", undefined);
    this.throwIfFailing("restAfter");
    const end = (this.turnEvents.get(id) ?? []).find((event) => event.type === "completed" && event.at >= at);
    return end === undefined ? null : { at: end.at, finished: !this.cutShort.has(end.seq) };
  }

  async listWords(id: string, accept: (words: Words) => boolean, { limit, since = -Infinity, until = Infinity }: { limit: number; since?: number; until?: number }): Promise<Words[] | null> {
    this.record("listWords", id);
    await this.settle("listWords", undefined);
    this.throwIfFailing("listWords");
    if (!this.threads.has(id)) return null;
    return [...(this.words.get(id) ?? [])].reverse().filter((words) => words.at >= since && words.at <= until && accept(words)).slice(0, limit);
  }

  async sendNow(id: string, text: string): Promise<"sent" | "busy" | "held"> {
    this.record("sendNow", id, text);
    await this.settle("sendNow", undefined);
    this.throwIfFailing("sendNow");
    if (this.require(id).status !== "idle") return "busy";
    if (this.holdsSends) return "held";
    this.sent.push({ id, text, mode: "now" });
    return "sent";
  }

  async presence(id: string): Promise<Presence | null> {
    this.record("presence", id);
    await this.settle("presence", undefined);
    this.throwIfFailing("presence");
    const thread = this.threads.get(id);
    return thread === undefined ? null : { status: thread.status, archived: thread.archivedAt !== null };
  }

  async agent(id: string): Promise<AgentPick | null> {
    this.record("agent", id);
    await this.settle("agent", undefined);
    this.throwIfFailing("agent");
    const thread = this.threads.get(id);
    const agent = this.agents.get(id);
    return thread === undefined || thread.archivedAt !== null || agent === undefined ? null : { ...agent };
  }

  async panelTabs(id: string): Promise<PanelTabs> {
    this.record("panelTabs", id);
    await this.settle("panelTabs", undefined);
    this.throwIfFailing("panelTabs");
    return this.tabsOf(id);
  }

  async setPanelTabs(id: string, revision: number, tabs: PanelTab[]): Promise<void> {
    this.record("setPanelTabs", id, revision, tabs);
    await this.settle("setPanelTabs", undefined);
    this.throwIfFailing("setPanelTabs");
    const current = this.tabsOf(id);
    if (current.revision !== revision) throw new Error(`HTTP 409: tab revision ${revision} is stale (now ${current.revision})`);
    this.tabs.set(id, { revision: revision + 1, tabs: structuredClone(tabs) });
  }

  async metadata(id: string): Promise<Record<string, unknown>> {
    this.record("metadata", id);
    await tick();
    this.throwIfFailing("metadata");
    return { ...(this.metadataById.get(id) ?? {}) };
  }

  async metadataOf(ids: readonly string[]): Promise<Map<string, Record<string, unknown>>> {
    this.record("metadataOf", [...ids]);
    await tick();
    this.throwIfFailing("metadataOf");
    const found = new Map<string, Record<string, unknown>>();
    for (const id of ids) {
      const metadata = this.metadataById.get(id);
      if (metadata !== undefined) found.set(id, { ...metadata });
    }
    return found;
  }

  async pendingInteractions(id: string): Promise<number> {
    this.record("pendingInteractions", id);
    await tick();
    this.throwIfFailing("pendingInteractions");
    return this.pending.get(id) ?? 0;
  }

  async lastText(id: string): Promise<string | null> {
    this.record("lastText", id);
    await tick();
    this.throwIfFailing("lastText");
    return this.texts.get(id) ?? null;
  }

  async lastAgentMessage(id: string): Promise<string | null> {
    this.record("lastAgentMessage", id);
    await tick();
    this.throwIfFailing("lastAgentMessage");
    return this.agentMessages.get(id) ?? null;
  }

  async workspacePath(environmentId: string): Promise<string | null> {
    this.record("workspacePath", environmentId);
    await tick();
    this.throwIfFailing("workspacePath");
    return this.workspaces.get(environmentId) ?? null;
  }

  async origin(id: string): Promise<ThreadOrigin | null> {
    this.record("origin", id);
    await tick();
    this.throwIfFailing("origin");
    const origin = this.origins.get(id);
    return origin === undefined ? null : { ...origin };
  }

  async spawn(args: SpawnArgs): Promise<ThreadInfo> {
    this.record("spawn", args);
    await tick();
    this.throwIfFailing("spawn");
    this.spawned.push(args);
    const thread = this.add({
      title: args.title,
      status: "starting",
      parentThreadId: args.parentThreadId ?? null,
      // bb's own default when a spawn names none.
      parentNotifications: args.parentNotifications ?? "auto",
      projectId: args.projectId,
      environmentId: args.environment.kind === "reuse" ? args.environment.environmentId : `env_${this.nextId}`,
    });
    this.metadataById.set(thread.id, { ...args.metadata });
    return thread;
  }

  async send(id: string, text: string, mode: SendMode): Promise<"sent" | "queued"> {
    this.record("send", id, text, mode);
    await tick();
    this.throwIfFailing("send");
    const thread = this.require(id);
    this.sent.push({ id, text, mode });
    return mode === "queue-if-active" && thread.status !== "idle" ? "queued" : "sent";
  }

  async sendShortened(id: string, message: ShortenedMessage, mode: SendMode): Promise<"sent" | "queued"> {
    this.record("sendShortened", id, message, mode);
    await tick();
    this.throwIfFailing("sendShortened");
    const thread = this.require(id);
    this.sent.push({ id, text: message.hidden, mode });
    return mode === "queue-if-active" && thread.status !== "idle" ? "queued" : "sent";
  }

  async stop(id: string): Promise<void> {
    this.record("stop", id);
    await this.settle("stop", undefined);
    this.throwIfFailing("stop");
    this.require(id);
    this.update(id, { status: "idle" });
  }

  async archive(id: string): Promise<void> {
    this.record("archive", id);
    await this.settle("archive", undefined);
    this.throwIfFailing("archive");
    this.require(id);
    // As bb 0.52 does: archiving a thread archives every live thread under it by any link its archive
    // follows (children, lifecycle, hidden forks), at any depth, hidden ones included.
    for (const thread of [id, ...this.underArchive(id)]) this.update(thread, { archivedAt: this.clock++ });
  }

  async compact(id: string): Promise<void> {
    this.record("compact", id);
    await tick();
    this.throwIfFailing("compact");
    this.require(id);
  }

  async markRead(id: string): Promise<void> {
    this.record("markRead", id);
    await this.settle("markRead", undefined);
    this.throwIfFailing("markRead");
  }

  async readState(id: string): Promise<ReadState | null> {
    this.record("readState", id);
    await this.settle("readState", undefined);
    this.throwIfFailing("readState");
    const thread = this.threads.get(id);
    if (thread === undefined || thread.archivedAt !== null) return null;
    return { ...(this.reads.get(id) ?? { lastReadAt: null, latestAttentionAt: 0 }) };
  }

  async recentTurnEvents(id: string, limit: number): Promise<TurnEvent[]> {
    this.record("recentTurnEvents", id, limit);
    await this.settle("recentTurnEvents", undefined);
    this.throwIfFailing("recentTurnEvents");
    return [...(this.turnEvents.get(id) ?? [])]
      .reverse()
      .slice(0, limit)
      .map((event) => ({ ...event }));
  }

  async restState(id: string, signal?: AbortSignal): Promise<RestState | null> {
    this.record("restState", id);
    await this.settle("restState", signal);
    this.throwIfFailing("restState");
    const thread = this.threads.get(id);
    if (thread === undefined || thread.archivedAt !== null) return null;
    const rest = this.rest.get(id) ?? {};
    return {
      status: thread.status,
      parentThreadId: thread.parentThreadId,
      runtimeStatus: rest.runtimeStatus ?? thread.status,
      // bb's count covers the whole queue, the submissions `setQueuedSubmissions` puts there included.
      queuedMessages: rest.queuedMessages ?? (this.submissions.get(id) ?? 0) + (this.retries.get(id) ?? 0),
      pendingInteractions: rest.pendingInteractions ?? this.pending.get(id) ?? 0,
      backgroundAgents: rest.backgroundAgents ?? 0,
    };
  }

  async lastTurnEnd(id: string, signal?: AbortSignal): Promise<TurnEnd | null> {
    this.record("lastTurnEnd", id);
    await this.settle("lastTurnEnd", signal);
    this.throwIfFailing("lastTurnEnd");
    const ends = (this.turnEvents.get(id) ?? []).filter((event) => event.type === "completed");
    const last = ends.at(-1);
    return last === undefined ? null : { seq: last.seq, at: last.at };
  }

  async turnsStartedAfter(id: string, afterSeq: number, limit: number, signal?: AbortSignal): Promise<number> {
    this.record("turnsStartedAfter", id, afterSeq, limit);
    await this.settle("turnsStartedAfter", signal);
    this.throwIfFailing("turnsStartedAfter");
    const started = (this.turnEvents.get(id) ?? []).filter((event) => event.type === "started" && event.seq > afterSeq);
    return Math.min(started.length, limit);
  }

  async contextUsage(id: string, signal?: AbortSignal): Promise<ContextUsage | null> {
    this.record("contextUsage", id);
    await this.settle("contextUsage", signal);
    this.throwIfFailing("contextUsage");
    const usage = this.usages.get(id);
    return usage === undefined ? null : { ...usage };
  }

  private record(method: ThreadMethod, ...args: unknown[]): void {
    this.calls.push({ method, args });
  }

  /** A later turn of the event loop, after any hold on the method; rejects as bb's client does once aborted. */
  private async settle(method: ThreadMethod, signal: AbortSignal | undefined): Promise<void> {
    await tick();
    const held = this.holds.get(method);
    if (held !== undefined) {
      this.holds.delete(method);
      await held;
    }
    signal?.throwIfAborted();
  }

  private throwIfFailing(method: ThreadMethod): void {
    const error = this.failures.get(method);
    if (error === undefined) return;
    this.failures.delete(method);
    throw error;
  }

  private require(id: string): ThreadInfo {
    const thread = this.threads.get(id);
    if (thread === undefined) throw new Error(`HTTP 404: thread ${id} not found`);
    return thread;
  }

  private update(id: string, fields: Partial<ThreadInfo>): void {
    const thread = this.require(id);
    this.threads.set(id, { ...thread, ...fields, updatedAt: this.clock++ });
  }

  private liveChildren(parentId: string): string[] {
    return [...this.threads.values()].filter((thread) => thread.parentThreadId === parentId && thread.archivedAt === null).map((thread) => thread.id);
  }

  /** Threads directly under the thread by any link bb's archive follows, archived ones included. */
  private linkedUnder(id: string): string[] {
    return [...this.threads.values()]
      .filter((thread) => thread.id !== id)
      .filter(
        (thread) =>
          thread.parentThreadId === id || this.owners.get(thread.id) === id || (this.hidden.has(thread.id) && this.sources.get(thread.id) === id),
      )
      .map((thread) => thread.id);
  }

  /**
   * The live threads bb 0.52's archive of the thread takes: the links at any depth, followed through
   * archived threads as bb follows them (`listNonDeletedChildThreads`).
   */
  private underArchive(id: string): string[] {
    const seen = [id];
    for (let index = 0; index < seen.length; index += 1) {
      for (const next of this.linkedUnder(seen[index]!)) if (!seen.includes(next)) seen.push(next);
    }
    return seen.slice(1).filter((thread) => this.threads.get(thread)!.archivedAt === null);
  }

  private newId(): string {
    return `thr_${this.nextId++}`;
  }
}

export function fakeThreads(): FakeThreads {
  return new FakeThreads();
}

export class FakeProjects implements ProjectsPort {
  readonly projects: { id: string; name: string; path: string }[];
  /** The projects `create` registered, in order. */
  readonly created: { id: string; name: string; path: string }[] = [];
  /** The error the next `create` throws, once. */
  private createFailure: Error | null = null;
  /** How many times the list was read. */
  lists = 0;
  /** While set, `list` throws it. */
  listFailure: Error | null = null;
  private nextId = 1;

  constructor(existing: { id: string; path: string; name?: string }[] = []) {
    this.projects = existing.map((project) => ({ name: project.name ?? project.id, ...project }));
  }

  async findByPath(path: string): Promise<{ id: string } | null> {
    await tick();
    const project = this.projects.find((candidate) => resolve(candidate.path) === resolve(path));
    return project === undefined ? null : { id: project.id };
  }

  /** The next `create` throws this, as bb refusing a project would. */
  failNextCreate(error: Error): void {
    this.createFailure = error;
  }

  async create(name: string, path: string): Promise<{ id: string }> {
    await tick();
    const failure = this.createFailure;
    this.createFailure = null;
    if (failure !== null) throw failure;
    const project = { id: `prj_${this.nextId++}`, name, path };
    this.projects.push(project);
    this.created.push(project);
    return { id: project.id };
  }

  async list(): Promise<{ id: string; name: string }[]> {
    this.lists++;
    await tick();
    if (this.listFailure !== null) throw this.listFailure;
    return this.projects.map(({ id, name }) => ({ id, name }));
  }
}

export function fakeProjects(existing: { id: string; path: string; name?: string }[] = []): FakeProjects {
  return new FakeProjects(existing);
}

/** `PluginKvStorage` over a Map, with values copied through JSON as bb's would be. */
export function memoryKv(): PluginKvStorage & { entries: Map<string, string> } {
  const entries = new Map<string, string>();
  return {
    entries,
    async get<T>(key: string): Promise<T | undefined> {
      const value = entries.get(key);
      return value === undefined ? undefined : (JSON.parse(value) as T);
    },
    async set(key, value) {
      entries.set(key, JSON.stringify(value));
    },
    async delete(key) {
      entries.delete(key);
    },
    async list(prefix = "") {
      return [...entries.keys()].filter((key) => key.startsWith(prefix)).sort();
    },
  };
}

/** The real store over an in-memory kv. */
export function memoryStore(): Store {
  return createStore(memoryKv());
}

/** A `Log` that keeps every message, so a test can assert what was logged and with what context. */
export interface FakeLog extends Log {
  readonly infos: string[];
  readonly warnings: string[];
  readonly errors: string[];
}

export function fakeLog(): FakeLog {
  const infos: string[] = [];
  const warnings: string[] = [];
  const errors: string[] = [];
  return {
    infos,
    warnings,
    errors,
    info(message) {
      infos.push(message);
    },
    warn(message) {
      warnings.push(message);
    },
    error(message) {
      errors.push(message);
    },
  };
}