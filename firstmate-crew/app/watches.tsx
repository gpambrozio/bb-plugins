/**
 * The home's watch scripts, folded to one line that says how many are on or failing. Opened: one row each with its
 * schedule, how its last run went, what it last printed and a switch that turns it off or on. The scripts are
 * edited as files; a watch's name opens its script.
 */
import { useRpc } from "@get-bb/plugin-sdk/app";
import { useEffect, useState } from "react";

import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../components/ui/collapsible";
import { Switch } from "../components/ui/switch";
import { cn } from "../lib/utils";
import type { rpcContract } from "../server";
import { WATCHES_DIR, type WatchSummary } from "../shared/types";
import { Fold } from "./fold";
import { watchStatusText } from "./format";
import { reportError } from "./notify";
import { SMALL } from "./sizes";

export function Watches({
  watches,
  folded,
  onFold,
  onChanged,
  onOpenFile,
}: {
  watches: readonly WatchSummary[];
  folded: boolean;
  onFold: () => void;
  /** A watch was switched; the board should load again. */
  onChanged: () => void;
  /** Opens a file of the home, by path relative to it. */
  onOpenFile: (path: string) => void;
}) {
  const rpc = useRpc<typeof rpcContract>();
  /** Switched here and not yet reloaded, so the switch moves at once. */
  const [switched, setSwitched] = useState<Record<string, boolean>>({});

  // A switch the board has caught up with is the board's again, so a change made elsewhere shows.
  useEffect(() => {
    setSwitched((current) => {
      const left = Object.entries(current).filter(([name, enabled]) =>
        watches.some((watch) => watch.name === name && watch.enabled !== enabled),
      );
      return left.length === Object.keys(current).length ? current : Object.fromEntries(left);
    });
  }, [watches]);

  if (watches.length === 0) return null;

  function setEnabled(watch: WatchSummary, enabled: boolean): void {
    setSwitched((current) => ({ ...current, [watch.name]: enabled }));
    rpc
      .call("watch.toggle", { name: watch.name, enabled })
      .then(onChanged)
      .catch((caught: unknown) => {
        reportError(caught);
        setSwitched(({ [watch.name]: _dropped, ...rest }) => rest);
      });
  }

  const shown = watches.map((served) => ({ ...served, enabled: switched[served.name] ?? served.enabled }));
  const on = shown.filter((watch) => watch.enabled);
  const failing = on.filter((watch) => problemOf(watch) !== null).length;
  const summary = failing === 0 ? `${on.length} on` : `${failing} ${failing === 1 ? "watch" : "watches"} failing`;

  return (
    <Fold title="Watches" summary={summary} alarming={failing > 0} folded={folded} onFold={onFold}>
      <ul>
        {shown.map((watch) => (
          <li key={watch.name} className={cn("flex min-w-0 items-center gap-3 border-t border-border-seam py-2", SMALL)}>
            <div className="flex min-w-0 flex-1 flex-col items-start gap-0.5 text-subtle-foreground">
              <button
                type="button"
                className="max-w-full cursor-pointer truncate text-left font-semibold text-foreground underline decoration-input underline-offset-2 hover:decoration-current"
                onClick={() => onOpenFile(`${WATCHES_DIR}/${watch.name}`)}
              >
                {watch.name}
              </button>
              <span>
                {watch.schedule === null ? null : (
                  <>
                    <span className="font-mono">{watch.schedule}</span> ·{" "}
                  </>
                )}
                {watchStatusText(watch)}
              </span>
              {problemOf(watch) === null ? null : <span className="text-warning-text [overflow-wrap:anywhere]">{problemOf(watch)}</span>}
              {watch.outdated ? (
                <span>
                  <span className="rounded border border-border px-1">outdated</span> Edited here; FirstMate's own version has changed since. Delete the
                  file to take the new one.
                </span>
              ) : null}
              {watch.lastOutput === null ? null : (
                <Collapsible className="w-full min-w-0">
                  <CollapsibleTrigger aria-label={`Last output of ${watch.name}`} className="cursor-pointer font-medium underline decoration-input underline-offset-2 hover:text-foreground">
                    Last output
                  </CollapsibleTrigger>
                  <CollapsibleContent>
                    <pre className="mt-1 max-h-44 overflow-auto whitespace-pre-wrap rounded-md bg-muted p-2 font-mono text-xs text-foreground [overflow-wrap:anywhere]">
                      {watch.lastOutput}
                    </pre>
                  </CollapsibleContent>
                </Collapsible>
              )}
            </div>
            <Switch checked={watch.enabled} aria-label={watch.name} onCheckedChange={(enabled) => setEnabled(watch, enabled)} />
          </li>
        ))}
      </ul>
    </Fold>
  );
}

/** Why a watch is failing, or null when it is not. */
function problemOf(watch: WatchSummary): string | null {
  return watch.invalid ?? (watch.lastResult === "failed" ? (watch.lastError ?? "Its last run failed.") : null);
}
