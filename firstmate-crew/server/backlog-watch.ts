/**
 * Tells of every write to a home's `data/backlog.md`, for the count on the FirstMate tab: the first mate may
 * add or take off a hold long before its turn ends, and bb has no event for a file. The folder is watched,
 * not the file, because an editor may replace the file. Costs nothing until something is written.
 */
import { watch, type FSWatcher } from "node:fs";
import { basename, dirname, join } from "node:path";

import { errorText, type Log } from "./log";
import { TEMPLATES } from "./templates";

/** One save can be several writes; they are told of once, this long after the first. */
const SETTLE_MS = 200;

export function createBacklogWatch(onChange: () => void, log: Log) {
  let home: string | null = null;
  /** Runs under way: one may start before the last one has seen its signal. */
  let runs = 0;
  let watcher: FSWatcher | null = null;
  let settling: NodeJS.Timeout | null = null;

  function close(): void {
    watcher?.close();
    watcher = null;
    if (settling !== null) clearTimeout(settling);
    settling = null;
  }

  function changed(): void {
    settling ??= setTimeout(() => {
      settling = null;
      onChange();
    }, SETTLE_MS);
  }

  function open(): void {
    if (runs === 0 || home === null || watcher !== null) return;
    const path = join(home, TEMPLATES.backlog);
    try {
      const opened = watch(dirname(path), { persistent: false }, (_event, name) => {
        if (name === null || name === basename(path)) changed();
      });
      opened.on("error", (error) => {
        log.warn(`Stopped watching ${path}: ${errorText(error)}`);
        if (watcher === opened) close();
      });
      watcher = opened;
    } catch (error) {
      // A home no launch has prepared has no such folder yet; the read after the launch tries again.
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") log.warn(`Could not watch ${path}: ${errorText(error)}`);
    }
  }

  return {
    /** The home the count is being read from: the one to watch from now on. */
    follow(next: string): void {
      if (next !== home) close();
      home = next;
      open();
    },
    /** Watches until `signal` aborts. */
    async run(signal: AbortSignal): Promise<void> {
      runs += 1;
      open();
      if (!signal.aborted) await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
      runs -= 1;
      if (runs === 0) close();
    },
  };
}
