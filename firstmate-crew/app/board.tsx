/**
 * The crew board, shown on the first mate's thread: a notice when the plugin's charter has moved on, the
 * Bearings and Catchup buttons beside the first mate's own controls (Restart, with Compact in its menu, and settings), the first
 * mate's suggestions, the seven columns in the captain's order — each a collapsible section with its
 * count and arrows that move it past its shown neighbour, empty ones left out — and the home's watches.
 * Each fleet it shows drops the unsent words of cards that have left it (`./drafts`).
 */
import { useRpc } from "@get-bb/plugin-sdk/app";
import { useEffect, useState } from "react";
import { toast } from "sonner";

import { Button } from "../components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../components/ui/collapsible";
import { Icon } from "../components/ui/icon";
import type { rpcContract } from "../server";
import type { ColumnId, Fleet } from "../shared/types";
import { Card } from "./card";
import { moveColumn, readColumnOrder } from "./column-order";
import { browserStorage, pruneDrafts } from "./drafts";
import { COLUMN_TITLES, cardSubject } from "./format";
import { readFolds, toggleFold } from "./folds";
import { MateActions } from "./mate-actions";
import { reportError } from "./notify";
import { Suggestions } from "./suggestions";
import { useMateSender } from "./use-mate-sender";
import { useOpenHomeFile } from "./use-open-home-file";
import { Watches } from "./watches";

export function Board({ fleet, mateThreadId, onChanged }: { fleet: Fleet; mateThreadId: string; onChanged: () => void }) {
  const rpc = useRpc<typeof rpcContract>();
  const mate = useMateSender();
  const openHomeFile = useOpenHomeFile(mateThreadId);
  const [folds, setFolds] = useState<Set<ColumnId>>(() => readFolds(window.localStorage));
  const [order, setOrder] = useState<ColumnId[]>(() => readColumnOrder(window.localStorage));
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    pruneDrafts(browserStorage(), new Set(fleet.cards.map((card) => cardSubject(card).id)));
  }, [fleet.cards]);

  function run(action: () => Promise<unknown>, success?: string): void {
    setBusy(true);
    action()
      .then(() => {
        if (success !== undefined) toast.success(success);
        onChanged();
      })
      .catch(reportError)
      .finally(() => setBusy(false));
  }

  function compare(): void {
    setBusy(true);
    rpc
      .call("charter.compare", {})
      .then(({ path }) => openHomeFile(path))
      .catch(reportError)
      .finally(() => setBusy(false));
  }

  const shownColumns = order.filter((id) => fleet.cards.some((card) => card.column === id));

  function move(column: ColumnId, direction: "up" | "down"): void {
    setOrder(moveColumn(window.localStorage, column, direction, new Set(shownColumns)));
  }

  return (
    <div className="flex flex-col gap-4">
      {fleet.charter.outdated ? (
        <div className="flex flex-col gap-2 rounded-lg border border-border bg-muted p-3 text-sm">
          <div>
            FirstMate's own charter has changed since you edited yours in data/charter.md. Compare them, bring over what
            you want, then press Done.
          </div>
          <div className="flex gap-2">
            <Button size="sm" variant="outline" disabled={busy} onClick={compare}>
              Compare
            </Button>
            <Button
              size="sm"
              disabled={busy}
              onClick={() => run(() => rpc.call("charter.acknowledge", {}), "Your charter is now taken as up to date.")}
            >
              Done
            </Button>
          </div>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-1.5">
        <Button size="sm" variant="outline" disabled={mate.sending} onClick={() => mate.command("bearings")}>
          Bearings
        </Button>
        <Button size="sm" variant="outline" disabled={mate.sending} onClick={() => mate.catchup()}>
          Catchup
        </Button>
        {fleet.mate !== null ? <MateActions mateId={fleet.mate.threadId} status={fleet.mate.status} sending={mate.sending} onChanged={onChanged} /> : null}
      </div>

      <Suggestions suggestions={fleet.suggestions} mateThreadId={mateThreadId} onChanged={onChanged} />

      {shownColumns.map((id, index) => {
        const cards = fleet.cards.filter((card) => card.column === id);
        const open = !folds.has(id);
        const title = COLUMN_TITLES[id];
        return (
          <Collapsible key={id} open={open} onOpenChange={() => setFolds(toggleFold(window.localStorage, id))} className="flex flex-col gap-2">
            <div className="flex items-center gap-1">
              <CollapsibleTrigger className="flex flex-1 cursor-pointer items-center gap-1 text-left text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                <Icon name={open ? "ChevronDown" : "ChevronRight"} className="size-4" />
                {title} ({cards.length})
              </CollapsibleTrigger>
              <Button
                size="sm"
                variant="ghost"
                className="h-6 px-1 text-muted-foreground"
                aria-label={`Move ${title} up`}
                disabled={index === 0}
                onClick={() => move(id, "up")}
              >
                <Icon name="ArrowUp" fallback="ChevronUp" />
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="h-6 px-1 text-muted-foreground"
                aria-label={`Move ${title} down`}
                disabled={index === shownColumns.length - 1}
                onClick={() => move(id, "down")}
              >
                <Icon name="ArrowDown" fallback="ChevronDown" />
              </Button>
            </div>
            <CollapsibleContent className="flex flex-col gap-2">
              {cards.map((card) => (
                <Card key={card.key} card={card} onChanged={onChanged} mateThreadId={mateThreadId} holdLabel={fleet.holdLabel} />
              ))}
            </CollapsibleContent>
          </Collapsible>
        );
      })}

      <Watches watches={fleet.watches} onChanged={onChanged} onOpenFile={openHomeFile} />
    </div>
  );
}
