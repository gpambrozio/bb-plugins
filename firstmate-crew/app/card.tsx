/**
 * One card: a worker, a backlog item, or both. Closed, it is a name, one line on where it stands and, when it
 * waits on the captain, what it asks with the answers as buttons. Opened, it adds the newest note, the Answer
 * box, its facts, links and files, and its worker's controls (`./worker-controls`).
 *
 * A backlog item's `(actions: …)` are buttons that send their prompt to the first mate, as a suggestion does;
 * the Answer box's words go to the first mate under the card's id and title (`cardSubject`). Both share the one
 * send in flight (`./send-gate`). Unsent words outlive the card's unmount (`./drafts`), and a closed card that
 * has some says so.
 */
import { useBbNavigate } from "@get-bb/plugin-sdk/app";
import { useId } from "react";

import { Button } from "../components/ui/button";
import { cn } from "../lib/utils";
import { DEFAULT_HOLD_LABEL, type BacklogAction, type FleetCard } from "../shared/types";
import { isAsking } from "../shared/waiting";
import { AnswerBox } from "./answer-box";
import { CardFilesButton } from "./card-files";
import { CardLinks } from "./card-links";
import { ClampedText } from "./clamped-text";
import { browserStorage, unsentWords } from "./drafts";
import { ErrorBoundary } from "./error-boundary";
import { COLUMN_TITLES, STATUS_WORDS, askText, askingText, cardSubject, noteText, nowText, parentNotificationsWarning, relativeTime } from "./format";
import { linkOf } from "./links";
import { PieceMark } from "./piece-mark";
import { pieceState } from "./pieces";
import { BODY, SMALL, TAP, TITLE } from "./sizes";
import { useTellMate } from "./use-tell-mate";
import { WorkerControls } from "./worker-controls";

type CardProps = {
  card: FleetCard;
  /** Opened: everything about the task. */
  open?: boolean;
  /** Pressing the card's name; absent on the worker's own tab, where the card is always open. */
  onToggle?: () => void;
  /** Names the card's project above its title, where the shelf does not. */
  showProject?: boolean;
  /** The card this one waits for, when it is on the board, and how to go to it. */
  blocker?: { title: string; onShow: () => void } | null;
  /** Called after an action lands, so the board refreshes without waiting for its poll. */
  onChanged: () => void;
  /** The first mate's thread, brought into view once an action or answer has reached it. */
  mateThreadId?: string | null;
  /** False where the worker's own thread is already in view. */
  showOpen?: boolean;
  /** What a hold is called, from the settings (`Fleet.holdLabel`): the name of the mark on a held card. */
  holdLabel?: string;
};

/** A card that cannot be drawn says so in its place; the rest of the board stays. */
export function Card(props: CardProps) {
  return (
    <ErrorBoundary
      what={`the card ${props.card.key}`}
      resetKey={props.card}
      fallback={(error) => <CardFailed card={props.card} error={error} />}
    >
      <CardBody {...props} />
    </ErrorBoundary>
  );
}

function CardFailed({ card, error }: { card: FleetCard; error: Error }) {
  return (
    <div role="alert" className={cn("flex flex-col gap-0.5 rounded-[10px] border border-destructive/40 bg-surface-destructive px-3 py-2.5", BODY)}>
      <p>
        <span className="font-semibold">{String(card.title ?? card.key)}</span>: this card could not be drawn.
      </p>
      <p className={cn("text-muted-foreground [overflow-wrap:anywhere]", SMALL)}>{error.message}</p>
    </div>
  );
}

function CardBody({
  card,
  open = false,
  onToggle,
  showProject = false,
  blocker = null,
  onChanged,
  mateThreadId = null,
  showOpen = true,
  holdLabel = DEFAULT_HOLD_LABEL,
}: CardProps) {
  const navigate = useBbNavigate();
  const mate = useTellMate(mateThreadId, onChanged);
  const bodyId = useId();
  const subject = cardSubject(card);
  const state = pieceState(card);
  const { crew, backlog } = card;

  const question = askText(card);
  const asking = crew !== null && isAsking(crew);
  const muted = crew === null ? null : parentNotificationsWarning(crew.parentNotifications);
  // `notes` is read as possibly missing: an app updated with the board open can be handed the previous version's fleet.
  const newestNote = backlog?.notes?.at(-1);
  const note = newestNote === undefined ? null : noteText(newestNote);
  const moved = crew === null ? null : relativeTime(new Date(crew.updatedAt).toISOString());
  const actions = backlog === null ? [] : backlog.actions;
  // A closed card that waits on the captain keeps its files in reach, for reading up before answering.
  const filesInRow = !open && state === "you" && (card.files?.count ?? 0) > 0;
  const openThread = asking && showOpen;
  const now = nowText(card, open ? null : (blocker?.title ?? backlog?.blockedBy));

  const files = (compact: boolean) => <CardFilesButton files={card.files} mateThreadId={mateThreadId} subject={subject.id} compact={compact} className={compact ? "ml-auto" : "-ml-1.5"} />;
  const heading = (
    <>
      <PieceMark state={state} label={question === null ? (asking ? "Waits on you" : COLUMN_TITLES[card.column]) : holdLabel} />
      <span className="min-w-0 flex-1">
        {showProject && card.project ? <span className={cn("block truncate font-normal text-subtle-foreground", SMALL)}>{card.project}</span> : null}
        <span className={cn("block text-foreground", TITLE, open ? "[overflow-wrap:anywhere]" : "truncate")}>{card.title}</span>
      </span>
    </>
  );
  const headingRow = "flex w-full min-w-0 items-center gap-2.5 text-left";

  return (
    <article
      aria-label={card.title}
      className={cn(
        "flex min-w-0 flex-col gap-2 rounded-[10px] border bg-background px-3 py-2.5 text-foreground",
        state === "you" ? "border-attention/55 bg-surface-attention" : state === "stuck" ? "border-destructive/40" : "border-border",
      )}
    >
      <h4 className="flex min-w-0">
        {onToggle === undefined ? (
          <span className={headingRow}>{heading}</span>
        ) : (
          <button
            type="button"
            onClick={onToggle}
            aria-expanded={open}
            aria-controls={open ? bodyId : undefined}
            title={open ? undefined : card.title}
            className={cn(headingRow, "cursor-pointer rounded-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring max-md:pointer-coarse:-my-1 max-md:pointer-coarse:min-h-9")}
          >
            {heading}
          </button>
        )}
      </h4>

      {question === null ? null : <ClampedText text={question} label="question" className={cn("font-medium", BODY)} />}
      {asking ? <p className={cn("font-medium", BODY)}>{askingText(crew)}</p> : null}
      {state === "you" ? null : (
        <ClampedText text={now} label="last words" className={cn("text-muted-foreground", BODY)}>
          {now}
          {moved === null || card.column === "working" ? null : <span className={cn("whitespace-nowrap text-subtle-foreground", SMALL)}> {moved}</span>}
        </ClampedText>
      )}
      {open && note !== null ? <ClampedText text={note} label="latest note" className={cn("text-muted-foreground", BODY)} /> : null}

      {actions.length === 0 && !openThread && !filesInRow ? null : (
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          {openThread ? (
            <Button size="sm" className={TAP} onClick={() => navigate.toThread(crew.threadId)}>
              Open its thread
            </Button>
          ) : null}
          <BacklogActions actions={actions} held={state === "you"} sending={mate.sending} onPick={(action) => mate.tell(action.prompt)} />
          {filesInRow ? files(true) : null}
        </div>
      )}
      {muted === null ? null : <p className={cn("text-warning-text", SMALL)}>{muted}</p>}
      {open ? null : <UnsentWords id={subject.id} worker={crew !== null} />}

      {open ? (
        <div id={bodyId} className="flex min-w-0 flex-col gap-3 border-t border-border pt-2.5">
          <AnswerBox
            subject={subject}
            placeholder={question !== null || actions.length > 0 ? "Or answer in your own words…" : "Tell the first mate about this…"}
            sending={mate.sending}
            onSend={mate.tell}
          />
          {state === "you" && crew !== null ? <ClampedText text={now} label="last words" className={cn("text-muted-foreground", BODY)} /> : null}
          <p className={cn("text-subtle-foreground [overflow-wrap:anywhere]", SMALL)}>
            {[card.kind, card.taskId, crew === null ? null : `${STATUS_WORDS[crew.status]}, ${moved}`, crew === null && backlog?.since ? `since ${backlog.since}` : null]
              .filter((fact): fact is string => fact !== null && fact !== "")
              .join(" · ")}
          </p>
          {backlog?.blockedBy ? (
            <p className={BODY}>
              <span className="text-subtle-foreground">Comes after </span>
              {blocker === null ? (
                backlog.blockedBy
              ) : (
                <button
                  type="button"
                  onClick={blocker.onShow}
                  className="cursor-pointer text-left font-semibold underline decoration-input underline-offset-2 hover:decoration-current"
                >
                  {blocker.title}
                </button>
              )}
            </p>
          ) : null}
          <CardLinks links={card.url === null ? [] : [linkOf(card.url)]} />
          {crew === null ? (
            files(false)
          ) : (
            <WorkerControls crew={crew} subject={subject.id} showOpen={showOpen} onChanged={onChanged}>
              {files(false)}
            </WorkerControls>
          )}
        </div>
      ) : null}
    </article>
  );
}

function BacklogActions({
  actions,
  held,
  sending,
  onPick,
}: {
  actions: readonly BacklogAction[];
  /** The card waits on the captain, so its likeliest answer, the first, stands out. */
  held: boolean;
  sending: boolean;
  onPick: (action: BacklogAction) => void;
}) {
  return actions.map((action, index) => (
    <Button
      key={`${index}:${action.label}`}
      size="sm"
      variant={held && index === 0 ? "default" : "outline"}
      className={cn("max-w-full", TAP)}
      disabled={sending}
      aria-label={`${action.label}: send "${action.prompt}" to the first mate`}
      onClick={() => onPick(action)}
    >
      <span className="truncate">{action.label}</span>
    </Button>
  ));
}

/** A closed card still says that words typed on it were never sent: its Answer box's, or its worker's line while it has one. */
export function UnsentWords({ id, worker = false }: { id: string; worker?: boolean }) {
  const text = unsentWords(browserStorage(), id, worker);
  if (text === null) return null;
  return <p className={cn("truncate text-subtle-foreground", SMALL)}>Not sent: {text}</p>;
}

/** What a folded heading says when `holdsUnsentWords`. */
export const UNSENT = "unsent words";

/** Whether one of these cards has words typed on it that were never sent, for the heading they are folded under. */
export function holdsUnsentWords(cards: readonly FleetCard[]): boolean {
  const storage = browserStorage();
  return cards.some((card) => unsentWords(storage, cardSubject(card).id, Boolean(card.crew)) !== null);
}
