// SPIKE, not the feature: reach bb's sidebar pages (another plugin's, such as Terminals, or bb's own)
// from the rail, which has no SDK route to them (see AGENTS.md).
//
// `experimental_useSidebarNavigation()` lists the sidebar's pages and opens one, but only inside bb's
// sidebar: outside it, it returns no items and actions that do nothing. So Duo Rail registers a
// sidebar-footer disclosure, whose component bb draws inside the sidebar, and only while it is open.
// To open a page, the rail asks the disclosure's controller to open, the component reads the pages,
// activates the one asked for and closes itself. When no answer comes in `BRIDGE_TIMEOUT_MS` (bb did not
// draw the sidebar's footer), the request fails and the disclosure is closed again.
import type {
  ExperimentalSidebarFooterDisclosureController,
  ExperimentalSidebarNavigationItem,
  ExperimentalSidebarNavigationState,
} from "@get-bb/plugin-sdk/app";

export const BRIDGE_TIMEOUT_MS = 2000;

export interface SidebarPage {
  id: string;
  label: string;
  pluginId: string | null;
}

export type OpenOutcome =
  | { outcome: "opened"; page: SidebarPage }
  /** The sidebar answered, but has no page matching the request. */
  | { outcome: "missing"; pages: readonly SidebarPage[] }
  /** The sidebar did not answer: bb did not draw the disclosure in time. */
  | { outcome: "unreachable" }
  /** Another request came before this one was answered. */
  | { outcome: "superseded" };

type Controller = Pick<ExperimentalSidebarFooterDisclosureController, "open" | "close">;
type Navigation = Pick<ExperimentalSidebarNavigationState, "items" | "actions">;

interface Pending {
  match(item: ExperimentalSidebarNavigationItem): boolean;
  settle(outcome: OpenOutcome): void;
}

export interface SidebarBridge {
  /** The footer disclosure's controller, from `app.experimental_sidebarFooter.register`. */
  attach(controller: Controller): void;
  /** Opens the first sidebar page `match` accepts, through the footer disclosure. */
  open(match: (item: ExperimentalSidebarNavigationItem) => boolean): Promise<OpenOutcome>;
  /**
   * Called by the disclosure's component, inside the sidebar, whenever its navigation state changes.
   * Answers a waiting request; returns whether one was waiting (the component then draws nothing).
   */
  serve(navigation: Navigation, dismiss: () => void): boolean;
  /** Whether a request is waiting for the sidebar. */
  isWaiting(): boolean;
  /** The pages the sidebar listed the last time the disclosure was drawn. */
  pages(): readonly SidebarPage[];
}

const summarize = (item: ExperimentalSidebarNavigationItem): SidebarPage => ({ id: item.id, label: item.label, pluginId: item.pluginId });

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
  let pending: Pending | null = null;
  let lastPages: readonly SidebarPage[] = [];

  return {
    attach(next) {
      controller = next;
    },
    open(match) {
      pending?.settle({ outcome: "superseded" });
      const target = controller;
      if (target === null) return Promise.resolve({ outcome: "unreachable" });
      return new Promise<OpenOutcome>((resolve) => {
        const request: Pending = {
          match,
          settle(outcome) {
            if (pending !== request) return;
            pending = null;
            clearTimer(timer);
            resolve(outcome);
          },
        };
        const timer = setTimer(() => {
          if (pending !== request) return;
          request.settle({ outcome: "unreachable" });
          // A footer bb draws later must not open the disclosure for a request that has given up.
          target.close();
        }, timeoutMs);
        pending = request;
        target.open();
      });
    },
    serve(navigation, dismiss) {
      if (navigation.items.length > 0) lastPages = navigation.items.map(summarize);
      const request = pending;
      if (request === null) return false;
      // No items yet: the sidebar's model is still loading. Wait for the next state or the timeout.
      if (navigation.items.length === 0) return true;
      const item = navigation.items.find((candidate) => request.match(candidate));
      if (item === undefined) {
        request.settle({ outcome: "missing", pages: lastPages });
        dismiss();
        return true;
      }
      // A plugin page bb remembers but has not loaded yet: activating it would do nothing.
      if (item.isLoading) return true;
      navigation.actions.activate(item.id, { target: "current" });
      request.settle({ outcome: "opened", page: summarize(item) });
      dismiss();
      return true;
    },
    isWaiting: () => pending !== null,
    pages: () => lastPages,
  };
}

type Notify = { error(title: string, options?: { description?: string }): unknown };

/** Says why a sidebar page did not open, in bb's toast stack. An opened page needs no notice. */
export function reportSidebarOpen(notify: Notify, pageName: string, result: OpenOutcome): void {
  switch (result.outcome) {
    case "opened":
    case "superseded":
      return;
    case "missing":
      notify.error(`${pageName} is not in bb's sidebar`, {
        description: result.pages.length === 0 ? "bb's sidebar listed no pages." : `It lists: ${result.pages.map((page) => page.label).join(", ")}.`,
      });
      return;
    case "unreachable":
      notify.error(`Could not open ${pageName}`, { description: "bb's sidebar did not answer, so Duo Rail cannot reach its pages from here." });
  }
}

/** The one bridge of this copy of Duo Rail: the rail asks it, the footer disclosure answers. */
export const sidebarBridge = createSidebarBridge();
