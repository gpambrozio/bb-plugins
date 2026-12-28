// How the rail and the Buttons editor reach bb's sidebar pages: another plugin's, such as Terminals, or
// bb's own (Skills, Plugins, Automations, …).
//
// `experimental_useSidebarNavigation()` lists the sidebar's pages and opens one, but only inside bb's
// sidebar: outside it, it returns no items and actions that do nothing, and the rail and the editor are
// outside it. So Duo Rail registers a sidebar-footer disclosure (app.tsx), whose component bb draws inside
// the sidebar, and only while the disclosure is open. A request opens the disclosure through its controller;
// the component (sidebar-pages-disclosure.tsx) hands the bridge the sidebar's navigation, the bridge answers
// every waiting request (opens the page, or lists the pages) and the component closes the disclosure.
// When the disclosure closes with an open it had been handed still waiting (its page still loading, and
// the owner closed the item), that open is cancelled, silently: a later opening must not run a navigation
// the owner has left behind.
//
// bb draws the footer with the drawer closed on a phone, with the sidebar collapsed on a wide screen, on
// the settings page, and with the item hidden from the footer (checked live, bb 0.50.1). When no answer
// comes in `BRIDGE_TIMEOUT_MS`, the request fails and the disclosure is closed again, so a footer bb draws
// later does not open it for a request that has given up.
//
// The sidebar fills its list in steps: bb's own pages come first, and each plugin's page (from bb 0.52,
// Skills too: a bundled plugin's) joins it when that plugin's app has loaded (bb 0.51, a page loaded cold: Terminals came about 80 ms after bb's own). A page
// bb remembers from an earlier visit is listed at once, loading, but on a first visit there is nothing to
// remember. So the bridge treats the list as complete only once it has held still for `SETTLE_MS`: a list
// waits for that, and so does saying a page is missing. Opening a page that is there needs no wait.
import type {
  ExperimentalSidebarFooterDisclosureController,
  ExperimentalSidebarNavigationItem,
  ExperimentalSidebarNavigationState,
} from "@get-bb/plugin-sdk/app";

export const BRIDGE_TIMEOUT_MS = 2000;
/** How long the sidebar's pages must hold still before the bridge takes the list as complete. */
export const SETTLE_MS = 400;

/** A page as the editor offers it and the rail names it. */
export interface SidebarPage {
  id: string;
  label: string;
  pluginId: string | null;
}

export type OpenOutcome =
  | { outcome: "opened"; page: SidebarPage }
  /** The sidebar answered, but has no page with that id: its plugin was removed or turned off. */
  | { outcome: "missing"; pages: readonly SidebarPage[] }
  /** The sidebar lists the page as disabled. */
  | { outcome: "unavailable"; page: SidebarPage }
  /** The page's plugin had not finished loading when the request gave up. */
  | { outcome: "loading"; page: SidebarPage }
  /** The sidebar did not answer: bb did not draw the disclosure in time. */
  | { outcome: "unreachable" }
  /** A later request to open a page came before this one was answered. */
  | { outcome: "superseded" }
  /** The disclosure closed before the page could open, or Duo Rail unloaded. Nothing to report. */
  | { outcome: "cancelled" };

export type ListOutcome = { outcome: "listed"; pages: readonly SidebarPage[] } | { outcome: "unreachable" } | { outcome: "cancelled" };

type Controller = Pick<ExperimentalSidebarFooterDisclosureController, "open" | "close">;
export type SidebarNavigation = Pick<ExperimentalSidebarNavigationState, "items" | "actions">;

interface Request {
  /** Opening a page (a later one replaces it) or listing them. */
  kind: "open" | "list";
  /**
   * Answers from the sidebar's navigation; false to keep waiting. `settled`: the pages have held still for
   * `SETTLE_MS`, so one that is not listed is not coming.
   */
  answer(navigation: SidebarNavigation, settled: boolean): boolean;
  supersede(): void;
  cancel(): void;
  /** A drawn disclosure has been handed this request. */
  seen: boolean;
}

export interface SidebarBridge {
  /** The footer disclosure's controller, from `app.experimental_sidebarFooter.register`. */
  attach(controller: Controller): void;
  /** Opens the sidebar page with this id. */
  open(pageId: string): Promise<OpenOutcome>;
  /** The sidebar's pages, in the sidebar's order. */
  list(): Promise<ListOutcome>;
  /**
   * Called by the disclosure's component, inside the sidebar, whenever its navigation state or the waiting
   * requests change. Answers what it can; closes the disclosure when nothing is left waiting. Returns
   * whether a request was waiting (the component then draws nothing).
   */
  serve(navigation: SidebarNavigation, dismiss: () => void): boolean;
  /**
   * Called by the disclosure's component when bb stops drawing it (closed by the owner, or by itself).
   * Cancels the opens it was handed and could not answer, so a later opening does not run them; requests
   * that came after it last served stay, and their own opening of the disclosure answers them.
   */
  closed(): void;
  /** Cancels every waiting request, as when Duo Rail unloads. */
  cancelAll(): void;
  /** For `useSyncExternalStore`: changes whenever a request starts. */
  subscribe(listener: () => void): () => void;
  version(): number;
  isWaiting(): boolean;
  /** The pages the sidebar listed the last time it answered; empty before that. */
  pages(): readonly SidebarPage[];
}

export const toSidebarPage = (item: ExperimentalSidebarNavigationItem): SidebarPage => ({ id: item.id, label: item.label, pluginId: item.pluginId });

/** What a change to the sidebar's pages changes: a badge or the active page does not. */
const pagesKey = (items: readonly ExperimentalSidebarNavigationItem[]) =>
  JSON.stringify(items.map((item) => [item.id, item.label, item.pluginId, item.isLoading, item.isDisabled]));

export function createSidebarBridge({
  timeoutMs = BRIDGE_TIMEOUT_MS,
  setTimer = (fn: () => void, ms: number): unknown => setTimeout(fn, ms),
  clearTimer = (timer: unknown) => clearTimeout(timer as ReturnType<typeof setTimeout>),
}: {
  timeoutMs?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (timer: unknown) => void;
} = {}): SidebarBridge {
  let controller: Controller | null = null;
  const pending = new Set<Request>();
  const listeners = new Set<() => void>();
  let changes = 0;
  let lastPages: readonly SidebarPage[] = [];
  /** A close waiting a tick to cancel what the disclosure was handed; a serve in between calls it off. */
  let closing: unknown = null;
  /** The pages as the drawn disclosure last saw them, whether they have held still since, and its hand. */
  let lastKey: string | null = null;
  let settled = false;
  let settling: unknown = null;
  let drawn: { navigation: SidebarNavigation; dismiss: () => void } | null = null;

  /** Answers what the waiting requests can take from the navigation the disclosure was last drawn with. */
  function answerWaiting() {
    if (drawn === null || pending.size === 0 || drawn.navigation.items.length === 0) return;
    for (const request of [...pending]) request.answer(drawn.navigation, settled);
    if (pending.size === 0) drawn.dismiss();
  }

  function stopSettling() {
    if (settling === null) return;
    clearTimer(settling);
    settling = null;
  }

  /** Notes the pages the disclosure is drawn with; a change starts the wait for them to hold still again. */
  function watch(navigation: SidebarNavigation) {
    const key = pagesKey(navigation.items);
    if (key !== lastKey) {
      lastKey = key;
      settled = false;
      stopSettling();
    }
    if (settled || settling !== null || navigation.items.length === 0) return;
    settling = setTimer(() => {
      settling = null;
      settled = true;
      answerWaiting();
    }, SETTLE_MS);
  }

  function ask<T>(
    kind: Request["kind"],
    answer: (navigation: SidebarNavigation, settled: boolean) => T | undefined,
    { onTimeout, superseded, cancelled }: { onTimeout: () => T; superseded: T; cancelled: T },
  ): Promise<T> {
    if (kind === "open") for (const request of [...pending]) if (request.kind === "open") request.supersede();
    const target = controller;
    if (target === null) return Promise.resolve(onTimeout());
    return new Promise<T>((resolve) => {
      const finish = (value: T) => {
        if (!pending.delete(request)) return;
        clearTimer(timer);
        resolve(value);
      };
      const request: Request = {
        kind,
        answer(navigation, isSettled) {
          const value = answer(navigation, isSettled);
          if (value === undefined) return false;
          finish(value);
          return true;
        },
        supersede: () => finish(superseded),
        cancel: () => finish(cancelled),
        seen: false,
      };
      const timer = setTimer(() => {
        finish(onTimeout());
        // A footer bb draws later must not open the disclosure for requests that have all given up.
        if (pending.size === 0) target.close();
      }, timeoutMs);
      pending.add(request);
      changes += 1;
      for (const listener of listeners) listener();
      target.open();
    });
  }

  return {
    attach(next) {
      controller = next;
    },
    open(pageId) {
      let seen: SidebarPage | null = null;
      let listed: readonly SidebarPage[] | null = null;
      return ask<OpenOutcome>(
        "open",
        (navigation, isSettled) => {
          const item = navigation.items.find((candidate) => candidate.id === pageId);
          if (item === undefined) {
            seen = null;
            listed = navigation.items.map(toSidebarPage);
            // Its plugin's app may not have loaded yet: missing only once the pages have held still.
            return isSettled ? { outcome: "missing", pages: listed } : undefined;
          }
          seen = toSidebarPage(item);
          // A page bb remembers whose plugin has not loaded yet: activating it would do nothing, so wait.
          if (item.isLoading) return undefined;
          if (item.isDisabled) return { outcome: "unavailable", page: seen };
          navigation.actions.activate(item.id, { target: "current" });
          return { outcome: "opened", page: seen };
        },
        {
          onTimeout: () =>
            seen !== null ? { outcome: "loading", page: seen } : listed !== null ? { outcome: "missing", pages: listed } : { outcome: "unreachable" },
          superseded: { outcome: "superseded" },
          cancelled: { outcome: "cancelled" },
        },
      );
    },
    list() {
      let listed: readonly SidebarPage[] | null = null;
      return ask<ListOutcome>(
        "list",
        (navigation, isSettled) => {
          listed = navigation.items.map(toSidebarPage);
          // Not before the pages have held still: plugins' pages join the list as their apps load.
          return isSettled ? { outcome: "listed", pages: listed } : undefined;
        },
        {
          // Still changing at the timeout: the pages seen last are better than none.
          onTimeout: () => (listed === null ? { outcome: "unreachable" } : { outcome: "listed", pages: listed }),
          superseded: { outcome: "unreachable" },
          cancelled: { outcome: "cancelled" },
        },
      );
    },
    serve(navigation, dismiss) {
      if (navigation.items.length > 0) lastPages = navigation.items.map(toSidebarPage);
      // Drawn again before a close took effect (React's StrictMode unmounts and remounts once): carry on.
      if (closing !== null) {
        clearTimer(closing);
        closing = null;
      }
      if (pending.size === 0) return false;
      for (const request of pending) request.seen = true;
      drawn = { navigation, dismiss };
      // No items yet (the sidebar's model is still loading): wait for its next state or the timeout.
      watch(navigation);
      answerWaiting();
      return true;
    },
    closed() {
      // Its navigation's actions do nothing once it is gone; a remount draws it again with fresh ones.
      drawn = null;
      stopSettling();
      if (closing !== null) clearTimer(closing);
      closing = setTimer(() => {
        closing = null;
        // A list is only a read: answering it at a later opening does no harm, so it waits for that or its timeout.
        for (const request of [...pending]) if (request.kind === "open" && request.seen) request.cancel();
      }, 0);
    },
    cancelAll() {
      for (const request of [...pending]) request.cancel();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    version: () => changes,
    isWaiting: () => pending.size > 0,
    pages: () => lastPages,
  };
}

type Notify = { error(title: string, options?: { description?: string }): unknown };

/** Says why a button's sidebar page did not open, in bb's toast stack. An opened page needs no notice. */
export function reportSidebarOpen(notify: Notify, name: string, result: OpenOutcome): void {
  switch (result.outcome) {
    case "opened":
    case "superseded":
    case "cancelled":
      return;
    case "missing":
      notify.error(`${name}: that page is no longer in bb's sidebar`, {
        description: "Its plugin may have been removed or turned off. Pick another page for this button in Duo Rail's settings.",
      });
      return;
    case "unavailable":
      notify.error(`${name}: bb's sidebar shows that page as unavailable`, { description: result.page.label });
      return;
    case "loading":
      notify.error(`${name}: that page is still loading`, { description: `${result.page.label} has not finished loading. Try again in a moment.` });
      return;
    case "unreachable":
      notify.error(`Could not open ${name}`, { description: "bb's sidebar did not answer, so Duo Rail could not reach its pages." });
  }
}

/** The one bridge of this copy of Duo Rail: the rail and the editor ask it, the footer disclosure answers. */
export const sidebarBridge = createSidebarBridge();
