/**
 * What has landed: the backlog's Done items, folded away at the foot of the board, newest as the first mate lists
 * them. Pressing one opens its details in the look of an opened card: how it ended, the links in its line, its
 * files, the threads that worked on it (archived ones too) and a box to ask the first mate about it.
 */
import { useBbNavigate, useRpc } from "@get-bb/plugin-sdk/app";
import { useEffect, useId, useState } from "react";

import { Button } from "../components/ui/button";
import { Icon } from "../components/ui/icon";
import { cn } from "../lib/utils";
import type { rpcContract } from "../server";
import type { FleetCard, TaskThreads } from "../shared/types";
import { AnswerBox } from "./answer-box";
import { holdsUnsentWords, UNSENT, UnsentWords } from "./card";
import { CardFilesButton } from "./card-files";
import { CardLinks } from "./card-links";
import { ClampedText } from "./clamped-text";
import { ErrorBoundary } from "./error-boundary";
import { Fold } from "./fold";
import { cardSubject, noteText, relativeTime } from "./format";
import { linksIn } from "./links";
import { errorText } from "./notify";
import { PieceMark } from "./piece-mark";
import { BODY, SMALL, TITLE } from "./sizes";
import { useTellMate } from "./use-tell-mate";

/** What an open landed card is remembered by, apart from a card at work on the same id. */
export const landedKey = (card: FleetCard) => `landed:${cardSubject(card).id}`;

export function Landed({
  cards,
  folded,
  onFold,
  openKey,
  onOpen,
  mateThreadId,
  onChanged,
}: {
  cards: readonly FleetCard[];
  folded: boolean;
  onFold: () => void;
  openKey: string | null;
  onOpen: (key: string | null) => void;
  mateThreadId: string;
  onChanged: () => void;
}) {
  if (cards.length === 0) return null;
  const summary = folded && holdsUnsentWords(cards) ? `${UNSENT} · ${cards.length}` : String(cards.length);
  return (
    <Fold title="Landed" summary={summary} folded={folded} onFold={onFold}>
      <div className="flex flex-col gap-0.5">
        {cards.map((card) => {
          const key = landedKey(card);
          const open = openKey === key;
          return (
            <ErrorBoundary
              key={card.key}
              what={`the landed card ${card.key}`}
              resetKey={card}
              fallback={(error) => (
                <p role="alert" className={cn("text-destructive-text", SMALL)}>
                  {String(card.title ?? card.key)}: this card could not be drawn. {error.message}
                </p>
              )}
            >
              <LandedCard card={card} open={open} onToggle={() => onOpen(open ? null : key)} mateThreadId={mateThreadId} onChanged={onChanged} />
            </ErrorBoundary>
          );
        })}
      </div>
    </Fold>
  );
}

function LandedCard({
  card,
  open,
  onToggle,
  mateThreadId,
  onChanged,
}: {
  card: FleetCard;
  open: boolean;
  onToggle: () => void;
  mateThreadId: string;
  onChanged: () => void;
}) {
  const bodyId = useId();
  const outcome = card.backlog?.outcome ?? null;
  const subject = cardSubject(card);
  return (
    <article aria-label={card.title} className={cn("flex min-w-0 flex-col", open ? "my-1.5 gap-2 rounded-[10px] border border-border px-3 py-2.5" : null)}>
      <h4 className="flex min-w-0">
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={open}
          aria-controls={open ? bodyId : undefined}
          className={cn(
            "flex w-full min-w-0 cursor-pointer items-start gap-2 rounded-md text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring max-md:pointer-coarse:min-h-10",
            open ? null : "px-1 py-1 hover:bg-state-hover",
          )}
        >
          <span className="mt-px">
            <PieceMark state="landed" />
          </span>
          <span className="min-w-0 flex-1">
            <span className={cn("block", open ? cn(TITLE, "[overflow-wrap:anywhere]") : cn(BODY, "truncate font-semibold"))}>{card.title}</span>
            <span className={cn("block truncate font-normal text-subtle-foreground", SMALL)}>{[outcome, card.project].filter(Boolean).join(" · ")}</span>
          </span>
        </button>
      </h4>
      {open ? <LandedDetails id={bodyId} card={card} mateThreadId={mateThreadId} onChanged={onChanged} /> : <UnsentWords id={subject.id} />}
    </article>
  );
}

function LandedDetails({ id, card, mateThreadId, onChanged }: { id: string; card: FleetCard; mateThreadId: string; onChanged: () => void }) {
  const mate = useTellMate(mateThreadId, onChanged);
  const subject = cardSubject(card);
  const newestNote = card.backlog?.notes?.at(-1);
  const note = newestNote === undefined ? null : noteText(newestNote);
  return (
    <div id={id} className="flex min-w-0 flex-col gap-3">
      {note === null ? null : <ClampedText text={note} label="latest note" className={cn("text-muted-foreground", BODY)} />}
      <div className="flex min-w-0 flex-col gap-3 border-t border-border pt-2.5">
        <AnswerBox subject={subject} placeholder="Ask the first mate about this…" sending={mate.sending} onSend={mate.tell} />
        <p className={cn("text-subtle-foreground [overflow-wrap:anywhere]", SMALL)}>{[card.kind, card.taskId].filter(Boolean).join(" · ")}</p>
        <div className="flex min-w-0 flex-col gap-1">
          <CardLinks links={linksIn(card.backlog?.line, card.url)} />
          <TaskThreadList taskId={subject.id} threadId={card.backlog?.threadId ?? null} />
          <CardFilesButton files={card.files} mateThreadId={mateThreadId} subject={subject.id} className="-ml-1.5 self-start" />
        </div>
      </div>
    </div>
  );
}

type Found = { state: "loading" } | { state: "ready"; result: TaskThreads } | { state: "failed"; message: string };

/** The task's threads, asked for when the card is opened: bb lists them by the plugin's task tag, archived or not. */
function TaskThreadList({ taskId, threadId }: { taskId: string; threadId: string | null }) {
  const rpc = useRpc<typeof rpcContract>();
  const navigate = useBbNavigate();
  const [found, setFound] = useState<Found>({ state: "loading" });

  useEffect(() => {
    let live = true;
    setFound({ state: "loading" });
    rpc
      .call("task.threads", { taskId, threadId })
      .then((result) => live && setFound({ state: "ready", result }))
      .catch((caught: unknown) => live && setFound({ state: "failed", message: errorText(caught) }));
    return () => {
      live = false;
    };
  }, [rpc, taskId, threadId]);

  if (found.state === "loading") return <p className={cn("text-subtle-foreground", SMALL)}>Looking for its threads…</p>;
  if (found.state === "failed") {
    return (
      <p role="alert" className={cn("text-destructive-text", SMALL)}>
        Could not look for its threads: {found.message}
      </p>
    );
  }
  const { threads, gone } = found.result;
  return (
    <div className="flex min-w-0 flex-col gap-1">
      {threads.length === 0 ? null : (
        <ul aria-label="Threads" className="-mx-1.5 flex min-w-0 max-w-[calc(100%+0.75rem)] flex-col">
          {threads.map((thread) => (
            <li key={thread.threadId} className="flex min-w-0">
              <Button size="sm" variant="ghost" className={cn("h-7 min-w-0 gap-1.5 px-1.5 font-normal max-md:pointer-coarse:h-10", SMALL)} onClick={() => navigate.toThread(thread.threadId)}>
                <Icon name={thread.archived ? "Archive" : "MessageSquare"} className="text-muted-foreground" />
                <span className="truncate underline decoration-input underline-offset-2">{thread.title ?? "Untitled thread"}</span>
                <span className="shrink-0 text-subtle-foreground">
                  {thread.archived ? "archived " : ""}
                  {relativeTime(new Date(thread.at).toISOString())}
                </span>
              </Button>
            </li>
          ))}
        </ul>
      )}
      {gone ? <p className={cn("text-subtle-foreground", SMALL)}>{threads.length === 0 ? "Its thread is gone: it was deleted in bb." : "Another thread of this task is gone: it was deleted in bb."}</p> : null}
      {!gone && threads.length === 0 ? <p className={cn("text-subtle-foreground", SMALL)}>bb has no thread for this task.</p> : null}
    </div>
  );
}
