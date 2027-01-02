/**
 * The foot of an opened card: its files, and the worker's controls in a "…" menu (Open thread, Steer, Interrupt,
 * Relaunch, End). Steering and interrupting go to the worker directly; relaunching goes through the first mate,
 * because it owns the brief the new worker starts from. Ending archives the thread, which removes its worktree
 * after bb's grace period, so a worker whose task is not Done is only ended after the captain has said so. The
 * line Steer and Relaunch open keeps its unsent words (`./drafts`).
 */
import { useBbNavigate, useRpc } from "@get-bb/plugin-sdk/app";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";

import { Button } from "../components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../components/ui/dropdown-menu";
import { Icon } from "../components/ui/icon";
import { Textarea } from "../components/ui/textarea";
import { cn } from "../lib/utils";
import type { rpcContract } from "../server";
import type { CrewSummary } from "../shared/types";
import { useAutoGrow } from "./auto-grow";
import { ConfirmDialog } from "./confirm-dialog";
import { useCardDraft } from "./drafts";
import { isRunning } from "./format";
import { reportError } from "./notify";
import { BODY, TAP } from "./sizes";

const END_WARNING =
  "This worker's task isn't Done. Archiving removes its worktree after bb's grace period; only committed work can be restored.";

const LINES = {
  steer: { send: "Send", placeholder: "Tell the worker… (the first mate hears about it)" },
  relaunch: { send: "Relaunch", placeholder: "What the new worker should know: progress so far, what to avoid" },
} as const;

export function WorkerControls({
  crew,
  subject,
  showOpen,
  onChanged,
  children,
}: {
  crew: CrewSummary;
  /** The card's id: what its unsent words are kept under, and what its menu is named by. */
  subject: string;
  /** False where the worker's own thread is already in view. */
  showOpen: boolean;
  onChanged: () => void;
  /** What stands at the start of the row: the card's files. */
  children?: ReactNode;
}) {
  const rpc = useRpc<typeof rpcContract>();
  const navigate = useBbNavigate();
  const [stored, setDraft] = useCardDraft(subject, "worker");
  const line = stored?.kind === undefined ? null : { kind: stored.kind, text: stored.text };
  const grow = useAutoGrow(line?.text ?? "");
  const box = useRef<HTMLTextAreaElement | null>(null);
  const lineRef = useCallback(
    (element: HTMLTextAreaElement | null) => {
      box.current = element;
      grow(element);
    },
    [grow],
  );
  const [busy, setBusy] = useState(false);
  const [confirmEnd, setConfirmEnd] = useState(false);

  // A line picked in the menu takes the keyboard, once the menu has let go of it. One that was already open when
  // the card came on screen does not.
  const [picked, setPicked] = useState(0);
  useEffect(() => {
    if (picked === 0) return;
    const timer = setTimeout(() => box.current?.focus(), 0);
    return () => clearTimeout(timer);
  }, [picked]);

  function openLine(kind: "steer" | "relaunch"): void {
    setDraft({ kind, text: line?.text ?? "" });
    setPicked(picked + 1);
  }

  function run(success: string, action: () => Promise<unknown>, after?: () => void): void {
    setBusy(true);
    action()
      .then(() => {
        toast.success(success);
        after?.();
        onChanged();
      })
      .catch(reportError)
      .finally(() => setBusy(false));
  }

  function end(confirmed: boolean): void {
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

  function submit(): void {
    const text = line?.text.trim() ?? "";
    if (line === null || text === "") return;
    const clear = () => setDraft(null);
    if (line.kind === "steer") run("Sent to the worker.", () => rpc.call("crew.steer", { threadId: crew.threadId, text }), clear);
    else run("Asked the first mate to relaunch it.", () => rpc.call("crew.relaunch", { threadId: crew.threadId, note: text }), clear);
  }

  return (
    <>
      <div className="flex items-center gap-2">
        {children}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="sm" variant="ghost" className={cn("ml-auto px-2 text-muted-foreground", TAP)} aria-label={`Worker of ${subject}: more actions`}>
              <Icon name="MoreHorizontal" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-36" mobileTitle={`Worker of ${subject}`}>
            {showOpen ? <DropdownMenuItem onSelect={() => navigate.toThread(crew.threadId)}>Open thread</DropdownMenuItem> : null}
            <DropdownMenuItem disabled={busy} onSelect={() => openLine("steer")}>
              Steer
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={busy || !isRunning(crew.status)}
              onSelect={() => run("Interrupted.", () => rpc.call("crew.interrupt", { threadId: crew.threadId }))}
            >
              Interrupt
            </DropdownMenuItem>
            <DropdownMenuItem disabled={busy} onSelect={() => openLine("relaunch")}>
              Relaunch
            </DropdownMenuItem>
            <DropdownMenuItem disabled={busy} className="text-destructive" onSelect={() => end(false)}>
              End
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {line === null ? null : (
        <div className="flex flex-col gap-2">
          <Textarea
            ref={lineRef}
            value={line.text}
            aria-label={`${line.kind === "steer" ? "Steer" : "Relaunch"} the worker of ${subject}`}
            className={cn(BODY, "max-h-52 resize-none overflow-y-auto bg-background max-md:pointer-coarse:text-base")}
            onChange={(event) => setDraft({ kind: line.kind, text: event.target.value })}
            placeholder={LINES[line.kind].placeholder}
          />
          <div className="flex gap-2">
            <Button size="sm" className={TAP} disabled={busy || line.text.trim() === ""} onClick={submit}>
              {LINES[line.kind].send}
            </Button>
            <Button size="sm" variant="ghost" className={TAP} onClick={() => setDraft(null)}>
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
    </>
  );
}
