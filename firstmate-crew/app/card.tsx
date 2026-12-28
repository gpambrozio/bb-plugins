/**
 * One card: a crewmate, a backlog item, or both. Steering and interrupting go to the crewmate directly;
 * relaunching goes through the first mate, because it owns the brief the new crewmate starts from.
 * Ending archives the thread, which removes its worktree after bb's grace period — so a worker whose
 * task is not Done is only ended after the captain has said so.
 *
 * A backlog item's `(actions: …)` are buttons that send their prompt to the first mate, as a suggestion
 * does; every card also gets an Answer box, whose words go to the first mate under the card's id and title
 * (`cardSubject`). Both share the one send in flight (`./send-gate`). Unsent words in the Answer box and an
 * open Steer or Relaunch line outlive the card's unmount (`./drafts`).
 */
import { UrlLink, useBbNavigate, useRpc } from "@get-bb/plugin-sdk/app";
import { useState } from "react";
import { toast } from "sonner";

import { Button } from "../components/ui/button";
import { Textarea } from "../components/ui/textarea";
import { cn } from "../lib/utils";
import type { rpcContract } from "../server";
import { DEFAULT_HOLD_LABEL, type BacklogAction, type ColumnId, type FleetCard } from "../shared/types";
import { isAsking } from "../shared/waiting";
import { useAutoGrow } from "./auto-grow";
import { CardFilesButton } from "./card-files";
import { ClampedText } from "./clamped-text";
import { ConfirmDialog } from "./confirm-dialog";
import { ErrorBoundary } from "./error-boundary";
import { useCardDraft } from "./drafts";
import {
  STATE_WORDS,
  STATUS_WORDS,
  answerText,
  cardSubject,
  isRunning,
  noteText,
  parentNotificationsWarning,
  relativeTime,
  shortUrl,
} from "./format";
import { reportError } from "./notify";
import { useMateSender } from "./use-mate-sender";

const TONES: Readonly<Record<ColumnId, string>> = {
  queued: "border-l-muted-foreground",
  working: "border-l-primary",
  blocked: "border-l-destructive",
  parked: "border-l-muted-foreground",
  done: "border-l-foreground",
  failed: "border-l-destructive",
  idle: "border-l-muted-foreground",
};

const END_WARNING =
  "This worker's task isn't Done. Archiving removes its worktree after bb's grace period; only committed work can be restored.";

type WorkerLine = { kind: "steer" | "relaunch"; text: string };

type CardProps = {
  card: FleetCard;
  /** Called after an action lands, so the board refreshes without waiting for its poll. */
  onChanged: () => void;
  /** The first mate's thread, brought into view once an action or answer has reached it. */
  mateThreadId?: string | null;
  /** False where the worker's own thread is already in view. */
  showOpen?: boolean;
  /** The words in front of a hold, from the settings (`Fleet.holdLabel`). */
  holdLabel?: string;
};

/** A card that cannot be drawn says so in its place; the rest of the board stays. */
export function Card(props: CardProps) {
  return (
    <ErrorBoundary what={`the card ${props.card.key}`} resetKey={props.card} fallback={(error) => <CardFailed card={props.card} error={error} />}>
      <CardBody {...props} />
    </ErrorBoundary>
  );
}

function CardFailed({ card, error }: { card: FleetCard; error: Error }) {
  return (
    <div role="alert" className="rounded-lg border border-border border-l-4 border-l-destructive bg-card px-3 py-2 text-xs text-muted-foreground">
      <span className="font-semibold text-foreground">{String(card.title ?? card.key)}</span>: this card could not be drawn ({error.message}).
    </div>
  );
}

function CardBody({ card, onChanged, mateThreadId = null, showOpen = true, holdLabel = DEFAULT_HOLD_LABEL }: CardProps) {
  const rpc = useRpc<typeof rpcContract>();
  const navigate = useBbNavigate();
  const mate = useMateSender();
  const subject = cardSubject(card);
  const [stored, setDraft] = useCardDraft(subject.id, "worker");
  const draft: WorkerLine | null = stored?.kind === undefined ? null : { kind: stored.kind, text: stored.text };
  const growDraft = useAutoGrow(draft?.text ?? "");
  const [busy, setBusy] = useState(false);
  const [confirmEnd, setConfirmEnd] = useState(false);

  const crew = card.crew;
  const backlog = card.backlog;

  function run(success: string, action: () => Promise<unknown>): void {
    setBusy(true);
    action()
      .then(() => {
        toast.success(success);
        setDraft(null);
        onChanged();
      })
      .catch(reportError)
      .finally(() => setBusy(false));
  }

  function end(confirmed: boolean): void {
    if (crew === null) return;
    setBusy(true);
    rpc
      .call("crew.end", { threadId: crew.threadId, confirmed })
      .then((result) => {
        if (result.needsConfirmation) setConfirmEnd(true);
        else if (result.ended) {
          toast.success("The worker was ended.");
          onChanged();
        }
      })
      .catch(reportError)
      .finally(() => setBusy(false));
  }

  /** Sends the captain's words to the first mate; refused while another send is out. */
  function tellMate(text: string, onSent?: () => void): void {
    mate.ask(text, () => {
      toast.success("Sent to the first mate.");
      onSent?.();
      onChanged();
      if (mateThreadId !== null) navigate.toThread(mateThreadId);
    });
  }

  function submitDraft(): void {
    if (crew === null || draft === null) return;
    const text = draft.text.trim();
    if (text === "") return;
    if (draft.kind === "steer") run("Sent to the worker.", () => rpc.call("crew.steer", { threadId: crew.threadId, text }));
    else run("Asked the first mate to relaunch it.", () => rpc.call("crew.relaunch", { threadId: crew.threadId, note: text }));
  }

  const muted = crew === null ? null : parentNotificationsWarning(crew.parentNotifications);
  // Where a Queued or In flight item stands; a Done card says so with its outcome instead. `notes` is read as
  // possibly missing: an app updated with the board open can be handed the previous version's fleet.
  const newestNote = backlog === null || backlog.section === "done" ? undefined : backlog.notes?.at(-1);
  const latestNote = newestNote === undefined ? null : noteText(newestNote);
  const facts = [card.project, card.kind, card.taskId, backlog?.blockedBy ? `after ${backlog.blockedBy}` : null].filter(
    (fact): fact is string => fact !== null && fact !== "",
  );
  const summary = [
    crew === null ? null : STATUS_WORDS[crew.status],
    crew === null ? (backlog?.outcome ?? backlog?.since ?? null) : relativeTime(new Date(crew.updatedAt).toISOString()),
  ].filter((part): part is string => part !== null && part !== "");

  return (
    <div className={cn("flex flex-col gap-2 rounded-lg border border-l-4 border-border bg-card p-3 text-card-foreground", TONES[card.column])}>
      <div className="flex min-w-0 items-start gap-2">
        <div className="min-w-0 flex-1">
          <ClampedText text={card.title} label="title" className="text-sm font-semibold" />
        </div>
        <CardFilesButton files={card.files} mateThreadId={mateThreadId} subject={subject.id} className="-mr-1 -mt-0.5" />
      </div>
      {facts.length === 0 ? null : <div className="text-xs text-muted-foreground">{facts.join(" · ")}</div>}
      {card.report === null ? (
        backlog === null ? null : <div className="text-xs text-muted-foreground">Backlog: {backlog.section}</div>
      ) : (
        <div className="text-xs leading-relaxed">
          <span className="font-semibold">{STATE_WORDS[card.report.state]}: </span>
          {card.report.text}
        </div>
      )}
      {backlog?.hold ? (
        <ClampedText text={backlog.hold} label={holdLabel} className="text-xs">
          <span className="font-semibold">{holdLabel}: </span>
          {backlog.hold}
        </ClampedText>
      ) : null}
      {latestNote === null ? null : (
        <ClampedText text={latestNote} label="latest note" className="text-xs text-muted-foreground">
          <span className="font-semibold">Latest: </span>
          {latestNote}
        </ClampedText>
      )}
      {backlog === null || backlog.actions.length === 0 ? null : (
        <BacklogActions actions={backlog.actions} sending={mate.sending} onPick={(action) => tellMate(action.prompt)} />
      )}
      <AnswerBox subject={subject} held={Boolean(backlog?.hold)} sending={mate.sending} onSend={tellMate} />
      {crew === null && backlog?.section === "in-flight" ? (
        <div className="text-xs text-muted-foreground">No worker is running for this item.</div>
      ) : null}
      {crew !== null && isAsking(crew) ? (
        <div className="text-xs text-destructive">
          Waiting on {crew.pendingInteractions === 1 ? "an answer" : `${crew.pendingInteractions} answers`}
        </div>
      ) : null}
      {muted === null ? null : <div className="text-xs text-warning-text">{muted}</div>}
      {card.url === null ? null : (
        <UrlLink href={card.url} className="truncate text-xs text-primary underline">
          {shortUrl(card.url)}
        </UrlLink>
      )}
      {summary.length === 0 ? null : <div className="text-xs text-muted-foreground">{summary.join(" · ")}</div>}

      {crew === null ? null : (
        <div className="flex flex-wrap gap-2">
          {showOpen ? (
            <Button size="sm" variant="outline" onClick={() => navigate.toThread(crew.threadId)}>
              Open thread
            </Button>
          ) : null}
          <Button size="sm" variant="outline" disabled={busy} onClick={() => setDraft({ kind: "steer", text: "" })}>
            Steer
          </Button>
          <Button size="sm" variant="outline" disabled={busy || !isRunning(crew.status)} onClick={() => run("Interrupted.", () => rpc.call("crew.interrupt", { threadId: crew.threadId }))}>
            Interrupt
          </Button>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => setDraft({ kind: "relaunch", text: "" })}>
            Relaunch
          </Button>
          <Button size="sm" variant="outline" className="text-destructive" disabled={busy} onClick={() => end(false)}>
            End
          </Button>
        </div>
      )}

      {draft === null ? null : (
        <div className="flex flex-col gap-2">
          <Textarea
            ref={growDraft}
            value={draft.text}
            className="max-h-52 resize-none overflow-y-auto"
            onChange={(event) => setDraft({ kind: draft.kind, text: event.target.value })}
            placeholder={
              draft.kind === "steer"
                ? "Tell the worker… (the first mate hears about it)"
                : "What the new worker should know: progress so far, what to avoid"
            }
            autoFocus
          />
          <div className="flex gap-2">
            <Button size="sm" disabled={busy || draft.text.trim() === ""} onClick={submitDraft}>
              {draft.kind === "steer" ? "Send" : "Relaunch"}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setDraft(null)}>
              Cancel
            </Button>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={confirmEnd}
        onOpenChange={setConfirmEnd}
        title="End this worker?"
        description={END_WARNING}
        confirmLabel="End it"
        onConfirm={() => end(true)}
      />
    </div>
  );
}

function BacklogActions({
  actions,
  sending,
  onPick,
}: {
  actions: readonly BacklogAction[];
  sending: boolean;
  onPick: (action: BacklogAction) => void;
}) {
  return (
    <div className="flex flex-wrap gap-2">
      {actions.map((action, index) => (
        <Button
          key={`${index}:${action.label}`}
          size="sm"
          variant="secondary"
          className="max-w-full"
          disabled={sending}
          aria-label={`${action.label}: send "${action.prompt}" to the first mate`}
          onClick={() => onPick(action)}
        >
          <span className="truncate">{action.label}</span>
        </Button>
      ))}
    </div>
  );
}

/**
 * A line for the captain's own words about a card — an answer to its hold, or anything else — sent under the
 * card's id and title. The line is shut while a send is out: a landed send clears it and may bring the first
 * mate's thread into view, which unmounts a worker's panel, so words typed meanwhile would be lost either way.
 * Unsent words are kept under the card's id until they are sent (`./drafts`).
 */
function AnswerBox({
  subject,
  held,
  sending,
  onSend,
}: {
  subject: { id: string; title: string };
  /** A held card asks the captain something, so its line reads as an answer. */
  held: boolean;
  sending: boolean;
  onSend: (text: string, onSent: () => void) => void;
}) {
  const [stored, store] = useCardDraft(subject.id, "answer");
  const text = stored?.text ?? "";
  const setText = (next: string) => store(next === "" ? null : { text: next });
  const answer = text.trim();
  const grow = useAutoGrow(text);

  return (
    <form
      className="flex items-end gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (answer === "" || sending) return;
        onSend(answerText(subject, answer), () => setText(""));
      }}
    >
      <Textarea
        ref={grow}
        rows={1}
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          // Enter sends, as a one-line box did; Shift+Enter starts a new line, and Enter that ends an IME
          // composition only picks the composed word.
          if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing || event.keyCode === 229) return;
          event.preventDefault();
          event.currentTarget.form?.requestSubmit();
        }}
        placeholder={held ? "Answer the first mate…" : "Tell the first mate about this…"}
        aria-label={`Answer for ${subject.id}`}
        disabled={sending}
        className="max-h-40 min-h-8 min-w-0 max-md:pointer-coarse:min-h-10 flex-1 resize-none overflow-y-auto py-1.5 text-xs"
      />
      <Button type="submit" size="sm" className="shrink-0" disabled={sending || answer === ""}>
        Send
      </Button>
    </form>
  );
}
