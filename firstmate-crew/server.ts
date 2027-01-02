/**
 * FirstMate's server: the RPCs the panels call, `bb firstmate-crew`, the watch runner, and the thread
 * events that keep the board live.
 *
 * Every decision lives in `server/`; this file only wires it to bb. The ports over `bb.sdk` are built
 * on first use, from a handler, a service or a listener — never in the factory body.
 */
import { join } from "node:path";

import type { BbPluginApi } from "@get-bb/plugin-sdk";

import { FLEET_TAG, INTRO_TAG, OFFER_TAG, rpcContract, SUCCESSION_TAG, WAITING_TAG } from "./shared/contract";
import { STATE_DIR } from "./shared/types";
import { AUTOCOMPACT_INTERVAL_MS, checkAutoCompact, FailureLog } from "./server/autocompact";
import { bbProjects, bbThreads } from "./server/bb-ports";
import { createBacklogWatch } from "./server/backlog-watch";
import { listCardFiles } from "./server/card-files";
import { answerOffer, askIfDue, captainWrote, requestCatchup, shownOffer } from "./server/catchup";
import { acknowledgeCharter, NEW_CHARTER_FILE, writeNewCharter } from "./server/charter-file";
import { firstmateCli } from "./server/cli";
import { endCrew, interruptCrew, noteCrew, relaunchCrew, steerCrew } from "./server/crew";
import { loadCrewHeader, loadFleet, loadWaiting, ReportCache } from "./server/fleet";
import { dismissSuggestion, isHomeReady, prepareHome, removeSuggestion, restoreSuggestion } from "./server/home";
import { considerIntro, dismissIntro, finishIntro, introStatus, startIntro, type IntroDeps } from "./server/intro";
import {
  activeHome,
  adoptMate,
  askMate,
  commandText,
  compactMate,
  launchMate,
  releaseMate,
  resolveMate,
  withMateLock,
  type MateDeps,
} from "./server/mate";
import type { ProjectsPort, ThreadsPort } from "./server/ports";
import { ProjectList } from "./server/project-names";
import { createHandover } from "./server/handover";
import { mateAgent, restartMate } from "./server/restart";
import { quietShipshape } from "./server/quiet-shipshape";
import { serialized } from "./server/serialize";
import { sharedLoop } from "./server/shared-loop";
import { autoCompactRules, DEFAULT_REFRESH_SECONDS, homeConfig, homePath, refreshMs, SETTINGS } from "./server/settings";
import { createStore } from "./server/store";
import { taskThreads } from "./server/task-threads";
import { createDeliver } from "./server/watch-delivery";
import { readWatchNote } from "./server/watch-notes";
import { WatchRunner } from "./server/watches";

export { rpcContract } from "./shared/contract";

function reason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Resolves once the signal aborts, at once if it already has. */
function untilAborted(signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
}

/** Resolves after `ms`, or as soon as the signal aborts. */
function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
    if (signal.aborted) done();
  });
}

export default async function plugin(bb: BbPluginApi) {
  const settings = bb.settings.define(SETTINGS);
  const store = createStore(bb.storage.kv);

  let threads: ThreadsPort | null = null;
  let projects: ProjectsPort | null = null;
  /** One set of dependencies for the RPCs, the CLI and the watches. The ports are made on first read. */
  const deps: MateDeps = {
    get threads() {
      return (threads ??= bbThreads(bb.sdk, bb.pluginId));
    },
    get projects() {
      return (projects ??= bbProjects(bb.sdk));
    },
    store,
    settings: () => settings.get(),
    log: bb.log,
  };

  /** Crewmates' status lines, kept for the plugin's lifetime so the board's polls stay cheap. */
  let reports: ReportCache | null = null;
  const reportCache = () => (reports ??= new ReportCache(deps.threads));

  /** bb's projects, kept for the plugin's lifetime: the board names its projects from them. */
  const projectList = new ProjectList(() => deps.projects, bb.log);

  /** The first mate's own home while one is aboard, else the setting's (`activeHome`). */
  const currentHome = () => activeHome(deps);

  /** Every open board and every FirstMate tab's count read again (bb's live reads, tags `fleet` and `waiting`). */
  function publishFleet(): void {
    bb.rpc.experimental_invalidate([FLEET_TAG, WAITING_TAG]);
  }

  /** Tells of a hold put on or taken off in the backlog, while a FirstMate tab is open (`holdWaiting`). */
  const backlogWatch = createBacklogWatch(publishFleet, bb.log);

  /** Every banner above a composer reads the first mate's offer of questions again. */
  function publishOffer(): void {
    bb.rpc.experimental_invalidate([OFFER_TAG]);
  }

  /** The captain wrote to the first mate: an offer of questions still on screen goes, and none opens by itself. */
  async function onCaptainWrote(): Promise<void> {
    await captainWrote(deps);
    publishOffer();
  }

  /** The first mate has come to rest: the questions of a `catchup --ask` open now, or its offer shows. */
  async function onMateRest(): Promise<void> {
    try {
      await askIfDue(deps);
    } finally {
      publishOffer();
    }
  }

  // --- The first-run guide --------------------------------------------------------------------------

  /** `deps` plus the one settings write the guide makes. Getters, as in `deps`: bb.sdk is reached on first use. */
  const introDeps: IntroDeps = {
    get threads() {
      return deps.threads;
    },
    get projects() {
      return deps.projects;
    },
    store,
    settings: deps.settings,
    log: bb.log,
    async setHomeDirectory(value) {
      await settings.experimental_set({ homeDirectory: value });
    },
    async installedVersions() {
      return (await bb.sdk.plugins.getSource({ pluginId: bb.pluginId })).history.map((entry) => entry.version);
    },
  };

  /**
   * A first mate came aboard: the guide is done, and every window's offer goes. The launch or adoption has
   * already happened, so a failure here is logged rather than reported as the launch's.
   */
  async function mateAboard(): Promise<void> {
    try {
      await finishIntro(deps);
    } catch (error) {
      bb.log.error(`The first-run guide could not be marked done: ${reason(error)}`);
    }
    bb.rpc.experimental_invalidate([INTRO_TAG]);
  }

  // Decided at load, before the captain can change anything, so an install that is set up never sees it.
  void considerIntro(introDeps).catch((error: unknown) => bb.log.error(`The first-run guide could not be considered: ${reason(error)}`));

  // --- Watches -------------------------------------------------------------------------------------

  let runner: WatchRunner | null = null;
  /** The home `runner` works in, so a sync that finds the same home leaves it running. */
  let runnerHome: string | null = null;
  /** True while the watch service runs, so a change of home rebuilds the runner only then. */
  let watching = false;
  /** Runner changes, one at a time: a new runner starts only once the one before it has stopped. */
  let runnerChange: Promise<void> = Promise.resolve();

  /**
   * A runner for the home: the first mate's own, or the setting's with none aboard (`activeHome`). It
   * runs nothing until a launch has prepared that home (`isHomeReady`). An unusable setting gives no runner.
   */
  function buildRunner(homeDirectory: string): WatchRunner | null {
    let home: string;
    try {
      home = homePath(homeDirectory);
    } catch (error) {
      bb.log.warn(`Watches are off: ${reason(error)}`);
      return null;
    }
    return new WatchRunner({
      home: async () => ((await isHomeReady(home)) ? home : null),
      disabled: () => store.disabledWatches(),
      deliver: createDeliver({
        // A getter, as in `deps`: bb.sdk is reached at delivery, never while the runner is built.
        get threads() {
          return deps.threads;
        },
        store,
        home,
        log: bb.log,
        rules: async () => autoCompactRules(await settings.get()),
        withMateLock,
      }),
      root: home,
      stateFile: join(home, STATE_DIR, "watches.json"),
      scriptStateRoot: join(home, STATE_DIR, "watch-state"),
      log: bb.log,
    });
  }

  /**
   * Brings the runner in step with the home — after a launch, adoption or release, a change of the home
   * setting, and when the service starts or stops. The old runner is stopped and drained before a new
   * one reads the state file, so a delivery it had under way cannot overwrite what the new one saves.
   */
  function syncRunner(): Promise<void> {
    const change = runnerChange.then(async () => {
      let home: string | null = null;
      if (watching) {
        try {
          home = await activeHome(deps);
        } catch (error) {
          bb.log.warn(`Watches are off: ${reason(error)}`);
        }
      }
      if (home !== null && home === runnerHome && runner !== null) return;
      const previous = runner;
      runner = null;
      runnerHome = null;
      await previous?.stop();
      if (home === null) return;
      runner = buildRunner(home);
      runnerHome = runner === null ? null : home;
      runner?.start();
    });
    runnerChange = change.catch((error: unknown) => bb.log.error(`The watch runner could not be changed: ${reason(error)}`));
    return runnerChange;
  }

  /**
   * Brings a stored first mate's home up to this version of the plugin — `AGENTS.md` re-rendered, the
   * charter synced, the built-in watches seeded — so an upgrade reaches it without a launch. Only a
   * home a launch has already prepared is touched.
   */
  async function refreshHome(): Promise<void> {
    try {
      if ((await resolveMate(deps)) === null) return;
      const home = await activeHome(deps);
      if (!(await isHomeReady(home))) return;
      await prepareHome(home, homeConfig(await settings.get()));
    } catch (error) {
      bb.log.error(`The home could not be brought up to date on load: ${reason(error)}`);
    }
  }

  bb.background.service("watches", {
    async start(signal) {
      await refreshHome();
      if (signal.aborted) return;
      // A turn may have ended while no copy of the plugin was listening.
      await listen("load", onMateRest);
      if (signal.aborted) return;
      watching = true;
      await syncRunner();
      try {
        await untilAborted(signal);
      } finally {
        watching = false;
        await syncRunner();
      }
    },
  });

  // --- Autocompact --------------------------------------------------------------------------------

  /**
   * Checks once a minute, the first time a minute after loading, so a reload's new instance does not check
   * while the old one is being disposed. Each check reads bb afresh and compacts at most one thread
   * (`server/autocompact.ts`). The service's signal goes into the check, so a check under way when the
   * plugin stops or reloads sends nothing more to bb.
   */
  const autoCompactFailures = new FailureLog(bb.log);
  bb.background.service("autocompact", {
    async start(signal) {
      while (!signal.aborted) {
        await pause(AUTOCOMPACT_INTERVAL_MS, signal);
        if (signal.aborted) return;
        try {
          await checkAutoCompact({
            threads: deps.threads,
            store,
            rules: async () => autoCompactRules(await settings.get()),
            withMateLock,
            now: Date.now,
            log: bb.log,
            failures: autoCompactFailures,
            signal,
          });
        } catch (error) {
          if (!signal.aborted) autoCompactFailures.warn("settings", `Autocompact's check failed: ${reason(error)}`);
        }
      }
    },
  });

  settings.onChange((next, prev) => {
    // The board draws the hold label from the fleet it reads.
    if (next.holdLabel !== prev.holdLabel) publishFleet();
    if (next.homeDirectory === prev.homeDirectory) return;
    // With a first mate aboard the runner stays in its home; with none it follows the setting.
    if (watching) void syncRunner();
    publishFleet();
  });

  // --- Thread events -------------------------------------------------------------------------------

  /** Whether the thread is the stored first mate, one of its children, or neither. */
  async function roleOf(thread: { id: string; parentThreadId: string | null }): Promise<"mate" | "crew" | null> {
    const mateId = await store.mateThreadId();
    if (mateId === null) return null;
    if (thread.id === mateId) return "mate";
    if (thread.parentThreadId === mateId) return "crew";
    return null;
  }

  /** Runs a listener's work; a failure is logged, never left to reject inside the bb server. */
  function listen(event: string, work: () => Promise<void>): Promise<void> {
    return work().catch((error: unknown) => {
      bb.log.error(`Handling ${event} failed: ${reason(error)}`);
    });
  }

  /** The events that change nothing but what the board shows. */
  function publishOnFleetThread(event: string, thread: { id: string; parentThreadId: string | null }): Promise<void> {
    return listen(event, async () => {
      if ((await roleOf(thread)) !== null) publishFleet();
    });
  }

  bb.events.on("thread.created", ({ thread }) => publishOnFleetThread("thread.created", thread));
  bb.events.on("thread.active", ({ thread }) => publishOnFleetThread("thread.active", thread));
  /**
   * A crewmate failed, archived or deleted leaves its column or the board now. bb 0.51 announces each as one
   * `experimental_thread.settled` outcome; `completed` is `thread.idle`'s (below), which has more to do, and
   * `cancelled` (a queued message removed) changes nothing the board shows. The event is experimental: a bb
   * that refuses it gets the three thread events it stands for, so each still publishes once.
   */
  try {
    bb.events.on("experimental_thread.settled", (settled) => {
      if (settled.outcome === "failed" || settled.outcome === "archived" || settled.outcome === "deleted") {
        return publishOnFleetThread(`experimental_thread.settled (${settled.outcome})`, settled.thread);
      }
    });
  } catch (error) {
    bb.log.warn(`bb refused experimental_thread.settled; listening to thread.failed, thread.archived and thread.deleted: ${reason(error)}`);
    bb.events.on("thread.failed", ({ thread }) => publishOnFleetThread("thread.failed", thread));
    bb.events.on("thread.archived", ({ thread }) => publishOnFleetThread("thread.archived", thread));
    bb.events.on("thread.deleted", ({ thread }) => publishOnFleetThread("thread.deleted", thread));
  }
  // A crewmate waiting on a permission or a question moves to Blocked now, not at the next poll.
  bb.events.on("interaction.pending", ({ thread }) => publishOnFleetThread("interaction.pending", thread));
  // A thread moved under the first mate, or off it, joins or leaves the board now (bb 0.46.1).
  bb.events.on("experimental_thread.parentChanged", ({ thread, previousParentThreadId }) =>
    listen("experimental_thread.parentChanged", async () => {
      const mateId = await store.mateThreadId();
      if (mateId === null) return;
      if (thread.parentThreadId === mateId || previousParentThreadId === mateId) publishFleet();
    }),
  );
  bb.events.on("thread.idle", ({ thread, lastAssistantText }) =>
    listen("thread.idle", async () => {
      const role = await roleOf(thread);
      if (role === null) return;
      // The turn's closing text is in hand, so the board's next load needs no fetch for it.
      if (role === "crew") reportCache().remember(thread.id, thread.updatedAt, lastAssistantText);
      publishFleet();
      if (role !== "mate") return;
      // At once, alongside the flush: bb's push sender looks at whether the turn was read two seconds after it ended.
      const quieting = quietShipshape(
        { threads: deps.threads, store, enabled: async () => (await settings.get()).mateQuietShipshape, log: bb.log },
        thread.id,
        lastAssistantText,
      );
      // The first mate's turn has ended: whatever the watches queued meanwhile can go now.
      await Promise.all([quieting, onMateRest().then(() => runner?.flush())]);
    }),
  );

  // While a restart hands over from the previous first mate, what a person or an agent sends to that thread
  // is refused with a message pointing at the new one (`server/handover.ts`). bb runs this for every message
  // in bb and fails closed, so the decision is synchronous and never throws.
  const handover = createHandover(bb.pluginId);
  bb.experimental_hooks.on("message.dispatch", (context) => {
    const decision = handover.decide(context);
    // What the captain types in the first mate's chat. FirstMate's own sends are handled where they are made:
    // a watch's output and a relayed message are not the captain's.
    // One that had to wait comes through again when its turn comes, and was handled when it was written.
    const again = (context.queuedMessages ?? []).length > 0;
    if (!again && decision.action === "proceed" && context.initiator === "user" && context.originPluginId !== bb.pluginId) {
      void listen("message.dispatch", async () => {
        if (context.thread.id === (await store.mateThreadId())) await onCaptainWrote();
      });
    }
    return decision;
  });

  // --- RPCs and the CLI ----------------------------------------------------------------------------

  bb.rpc.register(rpcContract, {
    "fleet.load": () =>
      loadFleet({
        ...deps,
        reports: reportCache(),
        projectList,
        watches: () => (runner === null ? Promise.resolve([]) : runner.summaries()),
        log: bb.log,
      }),
    "crew.header": ({ threadId }) => loadCrewHeader({ ...deps, reports: reportCache(), log: bb.log }, threadId),
    "fleet.waiting": ({ threadId }) => loadWaiting(deps, threadId, backlogWatch.follow),
    "intro.status": () => introStatus(introDeps),
    "intro.dismiss": async () => {
      await dismissIntro(deps);
      bb.rpc.experimental_invalidate([INTRO_TAG]);
      return null;
    },
    "intro.start": async (input) => {
      const mate = await startIntro(introDeps, input);
      bb.rpc.experimental_invalidate([INTRO_TAG]);
      void syncRunner();
      publishFleet();
      return { threadId: mate.id };
    },
    "mate.launch": async (pick) => {
      const mate = await launchMate(deps, pick);
      await mateAboard();
      void syncRunner();
      publishFleet();
      publishOffer();
      return { threadId: mate.id };
    },
    "mate.adopt": async ({ threadId }) => {
      await adoptMate(deps, threadId);
      await mateAboard();
      void syncRunner();
      publishFleet();
      publishOffer();
      return null;
    },
    "mate.release": async ({ threadId }) => {
      await releaseMate(deps, threadId);
      void syncRunner();
      publishFleet();
      publishOffer();
      return null;
    },
    "mate.restart": async ({ agent, threadId }) => {
      const outcome = await restartMate(deps, {
        ...(agent === undefined ? {} : { agent }),
        ...(threadId === undefined ? {} : { shownThreadId: threadId }),
        handover,
        onSuccession: () => bb.rpc.experimental_invalidate([SUCCESSION_TAG]),
      });
      for (const warning of outcome.warnings) bb.log.warn(`Restart: ${warning}`);
      publishFleet();
      publishOffer();
      return outcome;
    },
    "mate.agent": () => mateAgent(deps),
    "mate.succession": async () => {
      const last = await store.succession();
      return last === null ? null : { ...last, recent: await store.recentSuccessions() };
    },
    "mate.compact": async () => {
      await compactMate(deps);
      return null;
    },
    "mate.command": async ({ command, args }) => {
      await askMate(deps, await commandText(command, args));
      await onCaptainWrote();
      return null;
    },
    "mate.catchup": async () => {
      const { outcome } = await requestCatchup(deps);
      publishOffer();
      return { outcome };
    },
    "questions.offer": ({ threadId }) => shownOffer(deps, threadId),
    "questions.answer": async ({ id, yes }) => {
      try {
        await answerOffer(deps, id, yes);
      } finally {
        publishOffer();
      }
      return null;
    },
    "mate.ask": async ({ text }) => {
      await askMate(deps, text);
      await onCaptainWrote();
      return null;
    },
    "crew.steer": async ({ threadId, text }) => {
      await steerCrew(deps, threadId, text);
      return null;
    },
    "crew.interrupt": async ({ threadId }) => {
      await interruptCrew(deps, threadId);
      return null;
    },
    "crew.end": ({ threadId, confirmed }) => endCrew(deps, threadId, confirmed),
    "crew.relaunch": async ({ threadId, note }) => {
      await relaunchCrew(deps, threadId, note);
      await onCaptainWrote();
      return null;
    },
    "crew.note": async ({ threadId, note }) => {
      await noteCrew(deps, threadId, note);
      await onCaptainWrote();
      return null;
    },
    "suggestion.remove": async (suggestion) => removeSuggestion(await currentHome(), suggestion),
    "suggestion.dismiss": async (suggestion) => dismissSuggestion(await currentHome(), suggestion),
    "suggestion.restore": async ({ before, ...suggestion }) => restoreSuggestion(await currentHome(), suggestion, before),
    "task.threads": (query) => taskThreads(deps.threads, query),
    "charter.compare": async () => {
      await writeNewCharter(await currentHome());
      return { path: NEW_CHARTER_FILE };
    },
    "charter.acknowledge": async () => {
      await acknowledgeCharter(await currentHome());
      return null;
    },
    "card.files": async (query) => listCardFiles(await currentHome(), query),
    "watch.note": async ({ file }) => readWatchNote(await currentHome(), file),
    "watch.toggle": async ({ name, enabled }) => {
      // Read and written as one step, so two quick toggles cannot undo each other.
      await serialized("watches-toggle", async () => {
        const off = new Set(await store.disabledWatches());
        if (enabled) off.delete(name);
        else off.add(name);
        await store.setDisabledWatches([...off].sort());
      });
      return runner === null ? [] : runner.summaries();
    },
  });

  /**
   * While any board or crewmate header row is open, every `refreshSeconds` it reads the fleet again, for
   * what no event reports (a backlog edit, a status line, a plugin form answered, a watch's last run). One
   * wait on the server for every window and both reads, run by bb while either is watched: it ends when the
   * last of them closes, or on bb 0.48 is hidden. Both reads carry the fleet tag, so one publish refreshes
   * them all.
   */
  const holdRefresh = sharedLoop(
    async (signal) => {
      while (!signal.aborted) {
        let wait: number;
        try {
          wait = refreshMs(await settings.get());
        } catch (error) {
          bb.log.warn(`The board refresh setting could not be read: ${reason(error)}`);
          wait = DEFAULT_REFRESH_SECONDS * 1000;
        }
        await pause(wait, signal);
        // Not the tabs' counts, which follow the changes themselves (`holdWaiting`).
        if (!signal.aborted) bb.rpc.experimental_invalidate([FLEET_TAG]);
      }
    },
    (error) => bb.log.warn(`The board refresh stopped: ${reason(error)}`),
  );
  bb.rpc.experimental_whileWatched("fleet.load", (_read, signal) => holdRefresh(signal));
  bb.rpc.experimental_whileWatched("crew.header", (_read, signal) => holdRefresh(signal));

  /**
   * While any FirstMate tab is open, its panel closed or not, the two changes to its count that no plugin
   * event reports: a write to the backlog (a hold put on or taken off), and a crewmate's prompt answered,
   * which bb only says on its realtime feed. Both wait to be told; nothing is polled.
   */
  const holdWaiting = sharedLoop(
    async (signal) => {
      const stopListening = bb.sdk.subscribe({
        event: "thread:changed",
        callback: ({ id, changes }) => {
          if (id === undefined || !changes.includes("interactions-changed")) return;
          void listen("interactions-changed", async () => {
            const thread = await deps.threads.get(id);
            if (thread !== null && (await roleOf(thread)) !== null) publishFleet();
          });
        },
      });
      try {
        await backlogWatch.run(signal);
      } finally {
        stopListening();
      }
    },
    (error) => bb.log.warn(`The FirstMate tab's count is no longer followed: ${reason(error)}`),
  );
  bb.rpc.experimental_whileWatched("fleet.waiting", (_read, signal) => holdWaiting(signal));

  bb.cli.register(firstmateCli(deps, publishOffer));

  // Waits for the runner to drain, so a reload's new instance cannot read the state file mid-save.
  bb.onDispose(async () => {
    watching = false;
    await syncRunner();
  });
}