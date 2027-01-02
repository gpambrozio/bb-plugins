/**
 * The crew board, shown on the first mate's thread: a notice when the plugin's charter has moved on, Bearings and
 * Catchup with the first mate's own controls in a menu beside them, the first mate's suggestions, counts that
 * filter, and the work itself on one shelf per project (`./pieces`), in two columns where there is room. What has
 * landed and the home's watches are folded away at the foot.
 *
 * A folded shelf still shows what waits on the captain and what is in trouble. One card is open at a time; which
 * one, and the folds, are this browser's (`./board-view`). Each fleet it shows drops the unsent words of cards
 * that have left it (`./drafts`).
 */
import { useRpc } from "@get-bb/plugin-sdk/app";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";

import { Button } from "../components/ui/button";
import { Icon } from "../components/ui/icon";
import { cn } from "../lib/utils";
import type { rpcContract } from "../server";
import type { Fleet, FleetCard } from "../shared/types";
import { useBoardView } from "./board-view";
import { Card } from "./card";
import { browserStorage, pruneDrafts } from "./drafts";
import { cardSubject } from "./format";
import { Landed } from "./landed";
import { MateActions } from "./mate-actions";
import { reportError } from "./notify";
import { PieceBars } from "./piece-mark";
import { blockerOf, inTwoColumns, pieceState, shelvesOf, staysInFold, tally, type Filter, type Shelf } from "./pieces";
import { scrollTo } from "./scroll-to";
import { ATTENTION_TEXT, BODY, SMALL, TAP } from "./sizes";
import { Suggestions } from "./suggestions";
import { useMateSender } from "./use-mate-sender";
import { useOpenHomeFile } from "./use-open-home-file";
import { useWide } from "./use-wide";
import { Watches } from "./watches";

/** From this many tasks on, every shelf starts folded: what waits on the captain and what is in trouble still shows. */
const MANY_TASKS = 16;
/** The board's own width from which its shelves stand in two columns. */
const TWO_COLUMNS = 720;

const LANDED = "section:landed";
const WATCHES = "section:watches";

export function Board({ fleet, mateThreadId, onChanged }: { fleet: Fleet; mateThreadId: string; onChanged: () => void }) {
  const mate = useMateSender();
  const openHomeFile = useOpenHomeFile(mateThreadId);
  const [view, setView] = useBoardView();
  const [filter, setFilter] = useState<Filter>("all");
  const [root, wide] = useWide<HTMLDivElement>(TWO_COLUMNS);
  /** Cards that could not be drawn, so that no fold hides the note in their place. */
  const [failed, setFailed] = useState<ReadonlySet<string>>(new Set());
  /** The card to bring into view once it is drawn, after a press on its name elsewhere. */
  const goTo = useRef<string | null>(null);

  useEffect(() => {
    pruneDrafts(browserStorage(), new Set(fleet.cards.map((card) => cardSubject(card).id)));
  }, [fleet.cards]);

  useEffect(() => {
    if (goTo.current === null) return;
    const card = root.current?.querySelector<HTMLElement>(`[data-card="${CSS.escape(goTo.current)}"]`);
    goTo.current = null;
    if (!card) return;
    scrollTo(card);
    card.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
  });

  const work = fleet.cards.filter((card) => card.column !== "done");
  const landed = fleet.cards.filter((card) => card.column === "done");
  const counts = tally(work);
  const shelves = shelvesOf(work, filter);
  const isFolded = (key: string, nameKey = key) => view.folded[key] ?? view.folded[nameKey] ?? (key === LANDED || key === WATCHES || work.length >= MANY_TASKS);
  const fold = (key: string, nameKey = key) => setView({ folded: { ...view.folded, [key]: !isFolded(key, nameKey) } });

  function show(card: FleetCard): void {
    const id = cardSubject(card).id;
    const shelf = shelvesOf(work, "all").find(({ cards }) => cards.includes(card));
    goTo.current = id;
    setFilter("all");
    setView({ open: id, folded: shelf === undefined ? view.folded : { ...view.folded, [shelf.key]: false } });
  }

  const drawn = (part: readonly Shelf[]) =>
    part.map((shelf) => (
      <ShelfView
        key={shelf.key}
        shelf={shelf}
        folded={isFolded(shelf.key, shelf.nameKey)}
        onFold={() => fold(shelf.key, shelf.nameKey)}
        stays={(card) => staysInFold(card) || failed.has(card.key) || view.open === cardSubject(card).id}
        draw={(card) => {
          const id = cardSubject(card).id;
          const blocker = blockerOf(card, work);
          return (
            <div key={card.key} data-card={id}>
              <Card
                card={card}
                open={view.open === id}
                onToggle={() => setView({ open: view.open === id ? null : id })}
                showProject={shelf.mixed}
                blocker={blocker === null ? null : { title: blocker.title, onShow: () => show(blocker) }}
                onChanged={onChanged}
                mateThreadId={mateThreadId}
                holdLabel={fleet.holdLabel}
                onFailed={() => setFailed((current) => (current.has(card.key) ? current : new Set(current).add(card.key)))}
              />
            </div>
          );
        }}
      />
    ));

  return (
    <div ref={root} className="flex min-w-0 flex-col gap-3.5">
      {fleet.charter.outdated ? <CharterNotice onCompare={openHomeFile} onChanged={onChanged} /> : null}

      <div className="flex items-center gap-1.5">
        <Button size="sm" variant="outline" className={TAP} disabled={mate.sending} onClick={() => mate.command("bearings")}>
          Bearings
        </Button>
        <Button size="sm" variant="outline" className={TAP} disabled={mate.sending} onClick={() => mate.catchup()}>
          Catchup
        </Button>
        {fleet.mate !== null ? <MateActions mateId={fleet.mate.threadId} status={fleet.mate.status} sending={mate.sending} onChanged={onChanged} /> : null}
      </div>

      <Suggestions suggestions={fleet.suggestions} mateThreadId={mateThreadId} onChanged={onChanged} />

      <div role="group" aria-label="Show" className={cn("grid grid-cols-4 gap-1.5", wide && "max-w-[520px]")}>
        <Count label="All" count={work.length} on={filter === "all"} onPress={() => setFilter("all")} />
        <Count label="For you" count={counts.you} tone={ATTENTION_TEXT} on={filter === "you"} onPress={() => setFilter("you")} />
        <Count label="Running" count={counts.run} on={filter === "run"} onPress={() => setFilter("run")} />
        <Count label="Trouble" count={counts.bad} tone="text-warning-text" on={filter === "bad"} onPress={() => setFilter("bad")} />
      </div>

      {shelves.length === 0 ? <p className={cn("text-subtle-foreground", BODY)}>Nothing here now.</p> : null}
      {wide && shelves.length > 1 ? (
        <div className="grid grid-cols-2 items-start gap-5">
          {inTwoColumns(shelves).map((part, index) => (
            <div key={index} className="flex min-w-0 flex-col gap-4">
              {drawn(part)}
            </div>
          ))}
        </div>
      ) : (
        <div className="flex min-w-0 flex-col gap-4">{drawn(shelves)}</div>
      )}

      <div className="flex flex-col">
        <Landed
          cards={landed}
          folded={isFolded(LANDED)}
          onFold={() => fold(LANDED)}
          openKey={view.open}
          onOpen={(open) => setView({ open })}
          mateThreadId={mateThreadId}
          onChanged={onChanged}
        />
        <Watches watches={fleet.watches} folded={isFolded(WATCHES)} onFold={() => fold(WATCHES)} onChanged={onChanged} onOpenFile={openHomeFile} />
      </div>
    </div>
  );
}

function CharterNotice({ onCompare, onChanged }: { onCompare: (path: string) => void; onChanged: () => void }) {
  const rpc = useRpc<typeof rpcContract>();
  const [busy, setBusy] = useState(false);

  function run(action: Promise<void>): void {
    setBusy(true);
    action.catch(reportError).finally(() => setBusy(false));
  }

  return (
    <div className={cn("flex flex-col gap-2 rounded-lg bg-secondary px-3 py-2.5", BODY)}>
      <p>FirstMate's own charter has changed since you edited yours. Compare them, bring over what you want, then press Done.</p>
      <div className="flex gap-1.5">
        <Button size="sm" variant="outline" className={TAP} disabled={busy} onClick={() => run(rpc.call("charter.compare", {}).then(({ path }) => onCompare(path)))}>
          Compare
        </Button>
        <Button
          size="sm"
          variant="outline"
          className={TAP}
          disabled={busy}
          onClick={() =>
            run(
              rpc.call("charter.acknowledge", {}).then(() => {
                toast.success("Your charter is now taken as up to date.");
                onChanged();
              }),
            )
          }
        >
          Done
        </Button>
      </div>
    </div>
  );
}

/** One of the counts at the top. Pressing it leaves only those cards on the shelves. */
function Count({ label, count, tone, on, onPress }: { label: string; count: number; tone?: string; on: boolean; onPress: () => void }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      aria-label={`${label}: ${count}`}
      onClick={onPress}
      className={cn(
        "flex min-w-0 cursor-pointer flex-col items-start rounded-lg border px-2.5 py-1.5 text-left hover:bg-state-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
        on ? "border-foreground text-foreground shadow-[inset_0_0_0_1px_var(--foreground)]" : "border-border text-subtle-foreground",
      )}
    >
      <span className={cn("text-lg font-semibold leading-tight tabular-nums", tone ?? "text-foreground")}>{count}</span>
      <span className={cn("max-w-full truncate", SMALL)}>{label}</span>
    </button>
  );
}

function ShelfView({
  shelf,
  folded,
  onFold,
  stays,
  draw,
}: {
  shelf: Shelf;
  folded: boolean;
  onFold: () => void;
  /** Whether a card shows while its shelf is folded. */
  stays: (card: FleetCard) => boolean;
  draw: (card: FleetCard) => ReactNode;
}) {
  const counts = tally(shelf.cards);
  const shown = folded ? shelf.cards.filter(stays) : shelf.cards;
  const away = folded ? shelf.cards.filter((card) => !stays(card)) : [];
  return (
    <section aria-label={shelf.name} className="flex min-w-0 flex-col">
      <h3>
        <button
          type="button"
          onClick={onFold}
          aria-expanded={!folded}
          className="flex w-full cursor-pointer flex-wrap items-center gap-x-2 gap-y-1 rounded-sm py-1.5 text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring max-md:pointer-coarse:min-h-11"
        >
          <Icon name={folded ? "ChevronRight" : "ChevronDown"} className="-mr-0.5 size-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0 truncate text-sm font-semibold max-md:pointer-coarse:text-base">{shelf.name}</span>
          <PieceBars states={shelf.cards.map(pieceState)} />
          <span className={cn("ml-auto flex gap-2 text-subtle-foreground", SMALL)}>
            {counts.you === 0 ? null : <span className={cn("font-semibold", ATTENTION_TEXT)}>{counts.you} for you</span>}
            {counts.bad === 0 ? null : <span className="font-semibold text-warning-text">{counts.bad} in trouble</span>}
            <span>{counts.run} running</span>
          </span>
        </button>
      </h3>
      <div className="flex min-w-0 flex-col gap-[7px]">
        {shown.map(draw)}
        {away.length === 0 ? null : (
          <button
            type="button"
            onClick={onFold}
            className={cn(
              "w-full cursor-pointer truncate rounded-lg border border-dashed border-border px-3 py-1.5 text-left text-subtle-foreground hover:bg-state-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring max-md:pointer-coarse:min-h-10",
              SMALL,
            )}
          >
            {away.length} {shown.length === 0 ? "" : away.length === 1 ? "other " : "others "}folded away: {away.map((card) => card.title).join(", ")}
          </button>
        )}
      </div>
    </section>
  );
}
