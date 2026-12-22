/**
 * Herald's server: thread events become "needs you" entries, each with one
 * plain sentence, and the app speaks it.
 *
 * Every decision lives in `server/`; this file only wires it to bb. The ports
 * over `bb.sdk` are built on first use, from a handler — never in the factory
 * body. Herald starts no threads of its own. See AGENTS.md.
 */
import { randomUUID } from "node:crypto";

import type { BbPluginApi, ExperimentalPluginRpcHandlerContext, PluginThreadEventPayloads } from "@get-bb/plugin-sdk";

import { rpcContract } from "./shared/contract";
import { hostContract, hostSignals } from "./shared/host-contract";
import {
  DEFAULT_STORED_CONFIG,
  ENTRIES_CHANNEL,
  RecentHistoryLimitSchema,
  SENTENCES_CHANNEL,
  SentenceToolSchema,
  StoredConfigSchema,
  VoicesConfigSchema,
  type HistoryItem,
  type StoredConfig,
} from "./shared/herald";
import { customCommandSeed, sentenceSettingsOf, SETTINGS } from "./shared/settings";
import { MUTE_CHANNEL } from "./shared/mute";
import { CHOICES_CHANNEL, effectiveChoice, type ChoiceOption } from "./shared/thread-choice";
import { ClosedThreadError, heraldCli, UnknownThreadError, type ThreadChoiceReport } from "./server/cli";
import { bbEvents, bbLiveness, bbNames, bbPhoneAlerts, bbPush, bbThreadChoices, bbTimeline } from "./server/bb-ports";
import { SentenceHistory } from "./server/history";
import { createHooks, type HeraldConfig } from "./server/hooks";
import { kvBackend } from "./server/kv-backend";
import { Liveness } from "./server/liveness";
import { GlobalMute } from "./server/mute";
import { BackgroundPlacement, placementRunOf, withMessageSeqs } from "./server/open-at";
import { placeSentences } from "./server/placement";
import type { EventsPort, LivenessPort, NamesPort, PushPort, TimelinePort } from "./server/ports";
import { PhoneAlerts } from "./server/phone-alerts";
import { PushTakeover } from "./server/push";
import { withNames } from "./server/recent";
import { announceDrained, onOtherDrained } from "./server/reload-signal";
import { listSayVoices, renderWithSay, sayAvailable } from "./server/say";
import { BEGIN_TIMEOUT_MS, END_TIMEOUT_MS, SpeechHooksStore } from "./server/speech-hooks";
import { AttentionStore } from "./server/store";
import { ThreadChoices } from "./server/thread-choices";
import { SentenceWriter } from "./server/writer";

export { rpcContract } from "./shared/contract";
export type { RpcContract } from "./shared/contract";

const CONFIG_KEY = "config";

/**
 * How long after a load a pending entry left by an earlier instance is kept
 * before it is dropped, when no reload drain says that instance is gone. A
 * drain takes seconds; a cold start never sends one.
 */
export const ABANDONED_AFTER_MS = 60_000;

/**
 * The RPC caller's signal. Typed as always there, but bb before 0.48.1 passes
 * a context without it.
 */
function callerSignal(ctx: ExperimentalPluginRpcHandlerContext | undefined): AbortSignal | undefined {
  return ctx?.experimental_signal;
}

function reasonText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

type SettledEvent = PluginThreadEventPayloads["experimental_thread.settled"];

/** What Herald does for each way a thread's work ends. */
export type SettledHandlers = {
  [Outcome in SettledEvent["outcome"]]: (event: Extract<SettledEvent, { outcome: Outcome }>) => void | Promise<void>;
};

/**
 * Listens for every way a thread's work ends. bb 0.51 announces each as one
 * `experimental_thread.settled` outcome, which adds `cancelled` (a queued
 * message removed before it ran); it also fires the separate events, so only
 * one of the two is listened to, or each end would land twice. The event is
 * experimental, and a bb before 0.51 refuses it as unknown: there the four
 * thread events stand in, and `cancelled` is never heard.
 */
export function listenForSettled(bb: Pick<BbPluginApi, "events" | "log">, handlers: SettledHandlers): void {
  try {
    bb.events.on("experimental_thread.settled", (event) => {
      switch (event.outcome) {
        case "completed":
          return handlers.completed(event);
        case "failed":
          return handlers.failed(event);
        case "cancelled":
          return handlers.cancelled(event);
        case "archived":
          return handlers.archived(event);
        case "deleted":
          return handlers.deleted(event);
      }
    });
  } catch (error) {
    bb.log.info(`This bb has no experimental_thread.settled (bb 0.51); listening for a thread's idle, failure, archive and deletion separately: ${reasonText(error)}`);
    bb.events.on("thread.idle", ({ thread, lastAssistantText }) => handlers.completed({ outcome: "completed", thread, lastAssistantText }));
    bb.events.on("thread.failed", ({ thread, error: failure }) => handlers.failed({ outcome: "failed", thread, error: failure }));
    bb.events.on("thread.archived", ({ thread }) => handlers.archived({ outcome: "archived", thread }));
    bb.events.on("thread.deleted", ({ thread }) => handlers.deleted({ outcome: "deleted", thread }));
  }
}

export default async function plugin(bb: BbPluginApi) {
  const settings = bb.settings.define(SETTINGS);
  const store = new AttentionStore(kvBackend(bb.storage.kv), bb.log);
  // Read before any handler is registered. The store merges anyway, so an
  // event that ever arrived mid-read would not be lost under an older entry.
  await store.load().catch((error: unknown) => {
    bb.log.error(`Could not load saved entries: ${error instanceof Error ? error.message : String(error)}`);
  });
  // A sentence an earlier instance was still writing is not coming: its tool
  // died with it. Such an entry is dropped, never promoted — but only once
  // that instance has had its last word. On a reload that is its drain signal
  // (bb loads this instance before disposing the old one, which may still
  // withdraw or land the entry meanwhile); on a cold start no signal ever
  // comes, so a timer stands in for it. This instance's own runs are left alone.
  const instance = randomUUID();
  const dropAbandoned = () => {
    if (store.dropPending(hooks.inFlightEventIds())) publish();
  };
  // Levels too wait for the earlier instance: it gives every thread's bb
  // notification level back as it unloads, and a mute set meanwhile would be
  // undone under this one. A cold start waits the same minute.
  const settledFromBefore = () => {
    dropAbandoned();
    void push.setReady();
    void settings
      .get()
      .then((values) => (values.pushSentences ? undefined : push.giveBackAll()))
      .catch((error: unknown) => bb.log.error(`Could not check Herald's push notifications at load: ${reasonText(error)}`));
  };
  const abandonedTimer = setTimeout(settledFromBefore, ABANDONED_AFTER_MS);
  const stopListening = onOtherDrained(bb.pluginId, instance, () => {
    store
      .reconcile()
      .then(() => {
        // Only a read that succeeded stands in for the timer; a failed one
        // leaves it to drop what the old instance left, a minute on.
        clearTimeout(abandonedTimer);
        settledFromBefore();
        publish();
      })
      .catch((error: unknown) => {
        bb.log.error(`Could not re-read saved entries after a reload: ${error instanceof Error ? error.message : String(error)}`);
      });
  });

  const writer = new SentenceWriter(bb.log);
  // The speech hooks run on the machine whose desktop app speaks, through the
  // host entry there; see AGENTS.md, "Speech hooks".
  const hostClient = bb.hosts.experimental_client({ contract: hostContract, experimental_signals: hostSignals });
  const speechHooks = new SpeechHooksStore({
    kv: bb.storage.kv,
    host: {
      begin: (hostId, input, signal) => hostClient.call("begin", input, { hostId, timeoutMs: BEGIN_TIMEOUT_MS, signal }),
      renew: (hostId, input) => hostClient.call("renew", input, { hostId }),
      // No caller signal: an end must reach the machine even when the window that sent it is gone.
      end: (hostId, input) => hostClient.call("end", input, { hostId, timeoutMs: END_TIMEOUT_MS }),
    },
    log: bb.log,
  });
  const stopHearingExpiries = hostClient.experimental_onSignal("afterWithoutWindow", ({ hostId, payload }) =>
    speechHooks.endedByMachine(hostId, payload.reason, payload.after),
  );
  const history = new SentenceHistory(bb.storage.kv, bb.log);

  let events: EventsPort | null = null;
  let liveness: Liveness | null = null;
  let names: NamesPort | null = null;
  let choices: ThreadChoices | null = null;
  let facts: LivenessPort | null = null;
  let pushPort: PushPort | null = null;
  let timeline: TimelinePort | null = null;
  const eventsPort = () => (events ??= bbEvents(bb.sdk, bb.log));
  const factsPort = () => (facts ??= bbLiveness(bb.sdk));
  const pushPortOf = () => (pushPort ??= bbPush(bb.sdk, bb.log));
  /** Saves are chained: two partial writes at once must both land. */
  let configWrites: Promise<unknown> = Promise.resolve();
  const livenessOf = () => (liveness ??= new Liveness(factsPort(), bb.log));
  const namesPort = () => (names ??= bbNames(bb.sdk));
  const choicesOf = () => (choices ??= new ThreadChoices(bbThreadChoices(bb.sdk)));
  const timelinePort = () => (timeline ??= bbTimeline(bb.sdk));

  function publishOn(channel: string, what: string): void {
    try {
      bb.realtime.publish(channel, { at: Date.now() });
    } catch (error) {
      // After an unload the handle is stale; the clients re-read on reconnect anyway.
      bb.log.warn(`Could not tell the app ${what} changed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  function publish(): void {
    publishOn(ENTRIES_CHANNEL, "the entries");
  }

  /**
   * Tells a thread's timeline, if it is on screen, to place its sentences
   * again. The nudge names the thread, so only that thread reads.
   */
  function nudgeTimeline(threadId: string): void {
    try {
      bb.realtime.publish(SENTENCES_CHANNEL, { threadId });
    } catch (error) {
      bb.log.warn(`Could not tell the app ${threadId}'s timeline changed: ${reasonText(error)}`);
    }
  }

  /**
   * Places a thread's sentences in its timeline from the server, keeping each
   * settled place's link sequence, so the Herald page opens the thread at the
   * message (`server/open-at.ts`). A new sequence kept nudges the page.
   */
  const placement = new BackgroundPlacement(
    async (threadId, signal) => {
      await history.flush();
      const { settled, messageSeqs } = await placeSentences(threadId, await history.list(threadId), timelinePort(), bb.log, signal);
      history.place(threadId, settled, messageSeqs);
      await history.flush();
      return placementRunOf(settled, messageSeqs);
    },
    publish,
    bb.log,
  );

  /** A sentence joins the thread's history, and once it is saved the thread's timeline places it. */
  function remember(threadId: string, item: HistoryItem): void {
    history.append(threadId, item);
    void history.flush().then(() => {
      nudgeTimeline(threadId);
      placement.request(threadId);
    });
  }

  /**
   * A turn that ends folds its work, and with it any message a sentence was
   * drawn above for now; so its sentences are placed again, whether or not
   * the end itself brings a sentence (a quiet one does not).
   */
  function turnEnded(threadId: string): void {
    nudgeTimeline(threadId);
    placement.request(threadId);
  }

  /** The stored configuration, each part falling back to its default when unreadable. */
  async function storedConfig(): Promise<StoredConfig> {
    const raw = await bb.storage.kv.get<Partial<StoredConfig>>(CONFIG_KEY);
    const voices = VoicesConfigSchema.safeParse(raw?.voices);
    const tool = SentenceToolSchema.safeParse(raw?.sentenceTool);
    const limit = RecentHistoryLimitSchema.safeParse(raw?.recentHistoryLimit);
    const text = (value: unknown, fallback: string) => (typeof value === "string" ? value : fallback);
    return {
      voices: voices.success ? voices.data : { ...DEFAULT_STORED_CONFIG.voices },
      sentenceTool: tool.success ? tool.data : DEFAULT_STORED_CONFIG.sentenceTool,
      sentenceCommand: text(raw?.sentenceCommand, DEFAULT_STORED_CONFIG.sentenceCommand),
      sentencePrompt: text(raw?.sentencePrompt, DEFAULT_STORED_CONFIG.sentencePrompt),
      recentHistoryLimit: limit.success ? limit.data : DEFAULT_STORED_CONFIG.recentHistoryLimit,
    };
  }

  async function readConfig(): Promise<HeraldConfig> {
    const [values, stored] = await Promise.all([settings.get(), storedConfig()]);
    return {
      announce: {
        question: values.announceQuestions,
        plan: values.announcePlans,
        permission: values.announcePermissions,
        finished: values.announceFinished,
        error: values.announceErrors,
      },
      announceSubagents: values.announceSubagents,
      sentence: sentenceSettingsOf(values.writeWithModel, stored),
      push: values.pushSentences,
    };
  }

  // Every port is reached on first use, from a handler: bb.sdk is not for the factory body.
  const push = new PushTakeover({
    port: {
      unavailable: () => pushPortOf().unavailable(),
      ancestors: (threadId) => pushPortOf().ancestors(threadId),
      descendants: (threadId) => pushPortOf().descendants(threadId),
      ownLevels: (threadIds) => pushPortOf().ownLevels(threadIds),
      setOwnLevel: (threadId, level) => pushPortOf().setOwnLevel(threadId, level),
      defaults: () => pushPortOf().defaults(),
      send: (notification) => pushPortOf().send(notification),
    },
    kv: bb.storage.kv,
    enabled: async () => (await settings.get()).pushSentences,
    facts: (threadId) => factsPort().facts(threadId),
    interactionPending: (threadId, interactionId) => eventsPort().interactionPending(threadId, interactionId),
    log: bb.log,
  });
  // The global mute is the master switch read the other way round; see `shared/mute.ts`.
  const mute = new GlobalMute({
    get: async () => (await settings.get()).speak,
    set: async (on) => {
      await settings.experimental_set({ speak: on });
    },
  });
  settings.onChange((next, prev) => {
    // Whoever flipped the master switch — the CLI, the page or the form —
    // every window hears it now and stops or starts speaking.
    if (next.speak !== prev.speak) {
      try {
        bb.realtime.publish(MUTE_CHANNEL, { muted: !next.speak });
      } catch (error) {
        bb.log.warn(`Could not tell the app Herald's mute changed: ${reasonText(error)}`);
      }
    }
    if (next.pushSentences === prev.pushSentences) return;
    // On, nothing is swept: each thread is taken over as Herald next handles it.
    if (next.pushSentences) push.switchedOn();
    else void push.switchedOff();
  });

  /**
   * A thread's choice changed from its menu: its bb level follows now rather
   * than at its next event. One thread at a time, and only with the switch on
   * — a selection can name 200. Threads that inherit the choice follow at
   * their next event.
   */
  function syncPushOf(threadIds: readonly string[]): void {
    void (async () => {
      if (!(await settings.get()).pushSentences) return;
      for (const threadId of threadIds) {
        await push.decide(
          threadId,
          async () => {
            const [config, inputs, ancestors] = await Promise.all([
              readConfig(),
              choicesOf().inputsOf(threadId),
              pushPortOf().ancestors(threadId),
            ]);
            return effectiveChoice(inputs, (ancestors ?? []).length > 0, config.announceSubagents).choice;
          },
          null,
        );
      }
    })().catch((error: unknown) => bb.log.error(`Could not bring bb's notification levels in line with a new choice: ${reasonText(error)}`));
  }

  /**
   * A thread's own choice set or cleared, the way bb's thread menu does it:
   * every open menu re-reads (a thread's choice is also its descendants'),
   * and the thread's bb level follows. Open menus hear of it as soon as it is
   * saved, before any read-back, which may fail on its own.
   */
  async function setChoice(threadId: string, choice: ChoiceOption): Promise<void> {
    await choicesOf().set(threadId, choice);
    publishOn(CHOICES_CHANNEL, "a thread's choice");
    syncPushOf([threadId]);
  }

  /** A thread's choice and the one that applies, for `bb herald thread`. */
  async function choiceReport(threadId: string): Promise<ThreadChoiceReport> {
    const [found, values] = await Promise.all([choicesOf().lookup(threadId), settings.get()]);
    if (found === null) throw new UnknownThreadError(threadId);
    const { choice, source } = effectiveChoice(found.inputs, found.isChild, values.announceSubagents);
    return {
      threadId,
      own: found.inputs.own ?? "default",
      effective: choice,
      source,
      fromThreadId: source === "parent" || source === "ancestor" ? (found.inputs.inherited?.threadId ?? null) : null,
    };
  }

  bb.cli.register(
    heraldCli({
      mute,
      threads: {
        show: choiceReport,
        set: async (threadId, choice) => {
          // Checked first, so an unknown thread is refused rather than written to,
          // and an archived one too: bb's thread menu offers no choice there.
          await choiceReport(threadId);
          if ((await factsPort().facts(threadId)).kind === "gone") throw new ClosedThreadError(threadId);
          await setChoice(threadId, choice);
          return choiceReport(threadId);
        },
      },
    }),
  );

  const phoneAlerts = new PhoneAlerts(
    {
      registered: async () => bbPhoneAlerts(bb.sdk, bb.pluginId).registered(),
      text: (text, signal) => bbPhoneAlerts(bb.sdk, bb.pluginId).text(text, signal),
      skip: (threadId, signal) => bbPhoneAlerts(bb.sdk, bb.pluginId).skip(threadId, signal),
    },
    bb.log,
  );
  const hooks = createHooks({
    store,
    readConfig,
    // A getter, so bb.sdk is reached when an event needs it, not here.
    events: {
      context: (thread, options) => eventsPort().context(thread, options),
      interruptedRecently: (threadId, withinMs) => eventsPort().interruptedRecently(threadId, withinMs),
      interactionPending: (threadId, interactionId) => eventsPort().interactionPending(threadId, interactionId),
    },
    // Read per event, so a choice made in the thread menu applies to the next one.
    choiceOf: (thread) => choicesOf().inputsOf(thread.id),
    publish,
    // The tool runs here, on the bb server's machine; see AGENTS.md.
    writeSentence: (command, prompt, reply, signal) => writer.write(command, prompt, reply, signal),
    remember,
    push,
    phoneAlerts,
    log: bb.log,
  });

  const ended: SettledHandlers = {
    completed: ({ thread, lastAssistantText }) => {
      turnEnded(thread.id);
      return hooks.idle(thread, lastAssistantText);
    },
    failed: ({ thread, error }) => {
      turnEnded(thread.id);
      return hooks.failed(thread, error);
    },
    archived: ({ thread }) => {
      hooks.gone(thread);
      // Given back, so an unarchived thread notifies as it did before Herald.
      void push.forget(thread.id, true);
    },
    deleted: ({ thread }) => {
      hooks.gone(thread);
      void push.forget(thread.id, false);
      // Archived threads keep their history; a deleted one is gone for good.
      // An archived thread has no entry left for `gone` to publish about, so
      // the Herald page hears of its sentences going from here.
      void history.remove(thread.id).then(publish);
    },
    // A queued message the user removed before it ran: no turn ran and
    // nothing waits on them, so there is nothing to say or to place.
    cancelled: () => {},
  };
  listenForSettled(bb, ended);

  bb.events.on("thread.active", ({ thread }) => hooks.active(thread));
  bb.events.on("interaction.pending", ({ thread, interaction }) => hooks.interactionPending(thread, interaction));
  // Archiving gave its level back and kept Herald off it; unarchived, it may be taken over again.
  bb.events.on("thread.unarchived", ({ thread }) => push.unarchived(thread.id));

  bb.rpc.register(rpcContract, {
    list: async () => ({ entries: await withMessageSeqs(await livenessOf().visible(store), (threadId) => history.list(threadId), bb.log) }),
    "history.list": ({ threadId }) => history.list(threadId).then((items) => ({ items })),
    // Each place found for good is kept, so a thread's timeline is read only
    // back to the sentences still to place — most often just the newest.
    "history.placed": async ({ threadId }, ctx) => {
      await history.flush();
      const items = await history.list(threadId);
      const { settled, messageSeqs, ...placed } = await placeSentences(threadId, items, timelinePort(), bb.log, callerSignal(ctx));
      history.place(threadId, settled, messageSeqs);
      // The Herald page can open these at their message now.
      if (messageSeqs.size > 0) void history.flush().then(publish);
      return placed;
    },
    "history.recent": async () => {
      const { recentHistoryLimit } = await storedConfig();
      return { items: await withNames(await history.recent(recentHistoryLimit), namesPort(), bb.log) };
    },
    "choices.list": async ({ threadIds }) => ({ threads: Object.fromEntries(await choicesOf().inputs(threadIds)) }),
    // A thread's choice also decides its descendants', so every open menu
    // re-reads every row it shows rather than this one alone.
    // They hear of it as soon as it is saved, before the read-back, which
    // may fail on its own.
    "choices.set": async ({ threadId, choice }) => {
      await setChoice(threadId, choice);
      return choicesOf().inputsOf(threadId);
    },
    // Told once for the whole selection, and also when only some were saved.
    "choices.setMany": async ({ threadIds, choice }) => {
      try {
        await choicesOf().setMany(threadIds, choice);
      } finally {
        publishOn(CHOICES_CHANNEL, "several threads' choice");
        syncPushOf(threadIds);
      }
      return null;
    },
    "push.status": () => push.status(),
    "mute.get": async () => ({ muted: await mute.muted() }),
    "mute.set": ({ muted }) => mute.set(muted),
    "config.get": () => storedConfig(),
    // Any part of the stored configuration; the rest is kept. When the tool
    // becomes "custom" with nothing written yet, the command of the tool
    // selected before is filled in, so the user edits a working line.
    "config.set": (next) => {
      const write = configWrites.then(async () => {
        const current = await storedConfig();
        const merged = StoredConfigSchema.parse({ ...current, ...next });
        const seed = customCommandSeed(current, merged);
        const saved = seed === null ? merged : { ...merged, sentenceCommand: seed };
        await bb.storage.kv.set(CONFIG_KEY, saved);
        // An open Herald page re-reads its history at the new length.
        if (saved.recentHistoryLimit !== current.recentHistoryLimit) publish();
        return saved;
      });
      // A failed save must not wedge the ones after it.
      configWrites = write.catch(() => {});
      return write;
    },
    "hooks.list": async () => ({ hooks: await speechHooks.all() }),
    "hooks.set": async ({ hostId, before, after }) => ({ hooks: await speechHooks.set(hostId, { before, after }) }),
    "hooks.begin": ({ hostId, runId }, ctx) => speechHooks.begin(hostId, runId, callerSignal(ctx)),
    "hooks.renew": async ({ hostId, runId }) => ({ open: await speechHooks.renew(hostId, runId) }),
    "hooks.end": ({ hostId, runId }) => speechHooks.end(hostId, runId),
    registered: () => null,
    log: ({ level, message }) => {
      bb.log[level](`app: ${message}`);
      return null;
    },
    // The server's Mac renders speech with `say`; the app plays the bytes. Not
    // a Mac, or no `say`: the app hears that and uses the browser's voice.
    "speech.voices": async () => {
      const available = await sayAvailable();
      return { available, voices: available ? await listSayVoices() : [] };
    },
    "speech.render": async ({ text, voice, rate }) => {
      if (!(await sayAvailable())) throw new Error("bb does not run on a Mac here, so `say` is not available.");
      return renderWithSay(text, { voice, rate });
    },
  });

  bb.onDispose(async () => {
    stopListening();
    stopHearingExpiries();
    clearTimeout(abandonedTimer);
    // Hooks first, so a tool killed next cannot land a sentence; the store
    // then freezes with the entry still pending, for the next load to settle.
    const owedPushes = hooks.dispose();
    await writer.dispose();
    // A sentence that will not come goes out as the plain one; then every
    // level Herald muted is given back — bb has no separate hook for a
    // disable or a removal, and a reload takes them over again lazily.
    await owedPushes;
    phoneAlerts.close();
    await push.close();
    await store.shutdown();
    await placement.dispose();
    await history.flush();
    announceDrained(bb.pluginId, instance);
  });
}
