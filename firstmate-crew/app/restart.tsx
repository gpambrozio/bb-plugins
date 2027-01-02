/**
 * Restarting the first mate: what asks, picks the agent and restarts (`useRestartFlow`, which the board's menu
 * uses, `mate-actions.tsx`); the settings section's split Restart button, whose menu holds "Restart with another
 * agent"; and the overlay that takes every window showing the previous first mate to the new one.
 *
 * Restart and "Restart with another agent" both start a new first mate in a new thread, move the crew to it
 * and archive the previous thread (`server/restart.ts`); they differ only in the agent. Either goes
 * only while the first mate is idle or errored, as the server also insists.
 */
import {
  experimental_ProviderModelPicker as ProviderModelPicker,
  experimental_useRpcQuery,
  useBbNavigate,
  useComposers,
  useRpc,
  type BbNavigate,
  type ExperimentalProviderModelPickerValue,
} from "@get-bb/plugin-sdk/app";
import { useEffect, useState } from "react";
import { toast } from "sonner";

import { Button } from "../components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../components/ui/dropdown-menu";
import { Icon } from "../components/ui/icon";
import type { rpcContract as RpcContract } from "../server";
import { rpcContract } from "../shared/contract";
import { ConfirmDialog } from "./confirm-dialog";
import { introStore } from "./intro-store";
import { errorText, reportError } from "./notify";
import { windowFollow } from "./succession";
import { useDefaultPick } from "./use-default-pick";

/** The confirmation a restart asks for. */
export const RESTART_CONFIRMATION = {
  title: "Restart the first mate?",
  description:
    "A new first mate starts from scratch in a new thread, on the same agent. Your crew move over to it and keep working, and the current first mate's thread is archived but stays readable. The records carry over.",
  confirmLabel: "Restart",
} as const;

export const ANOTHER_AGENT = {
  label: "Restart with another agent",
  hint: "Pick the provider, model and reasoning",
  dialogTitle: "Restart with another agent",
  dialogDescription: "The new first mate starts on the agent you pick. Your crew keep the agents they run on.",
} as const;

/** The confirmation for a restart on another agent, naming it. */
export function anotherAgentConfirmation(pick: { providerId: string; model: string }): string {
  return `A new first mate starts from scratch in a new thread, on ${pick.model} (${pick.providerId}). Your crew move over to it and keep working, and the current first mate's thread is archived but stays readable. The records carry over.`;
}

/**
 * Goes to the new first mate's thread, in place of the current view, and opens the FirstMate tab beside it,
 * with the files the restart carried over from the previous thread's side panel (`stored-files.ts`).
 */
function goToMate(navigate: Pick<BbNavigate, "toThread">, threadId: string): void {
  introStore.showBoardFor(threadId, { reopenFiles: true });
  navigate.toThread(threadId);
}

type Agent = { providerId: string; model: string; reasoningLevel?: string | undefined };

/**
 * Runs a restart and reports it: a toast, one warning toast for each thing that did not go to plan.
 * `restart` takes the first mate the captain confirmed for: the server refuses once another one is aboard.
 * `onBusyChange` hears when a restart starts and ends.
 */
function useRestart(onChanged: () => void, onBusyChange?: (busy: boolean) => void) {
  const rpc = useRpc<typeof RpcContract>();
  const navigate = useBbNavigate();
  const [busy, setBusy] = useState(false);
  const report = (value: boolean) => {
    setBusy(value);
    onBusyChange?.(value);
  };

  function restart(mateId: string | undefined, agent?: Agent): void {
    report(true);
    rpc
      .call("mate.restart", { ...(agent === undefined ? {} : { agent }), ...(mateId === undefined ? {} : { threadId: mateId }) })
      .then((outcome) => {
        const crew = outcome.moved === 1 ? "1 crewmate moved over" : `${outcome.moved} crewmates moved over`;
        toast.success("A new first mate is aboard.", { description: outcome.moved === 0 ? undefined : `${crew}.` });
        for (const warning of outcome.warnings) toast.warning(warning, { duration: 15_000 });
        const to = windowFollow.restarted(outcome.previousThreadId, outcome.threadId, Date.now());
        if (to !== null) goToMate(navigate, to);
        onChanged();
      })
      .catch(reportError)
      .finally(() => report(false));
  }

  return { busy, restart };
}

/** The first mate's agent to start the picker from, else bb's default; null while loading. */
function usePickerStart(open: boolean): { pick: ExperimentalProviderModelPickerValue | null; error: string | null } {
  const rpc = useRpc<typeof RpcContract>();
  const fallback = useDefaultPick();
  const [current, setCurrent] = useState<{ agent: Agent | null; error: string | null } | null>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setCurrent(null);
    rpc.call("mate.agent", {}).then(
      (agent) => !cancelled && setCurrent({ agent, error: null }),
      (caught: unknown) => !cancelled && setCurrent({ agent: null, error: errorText(caught) }),
    );
    return () => {
      cancelled = true;
    };
  }, [open, rpc]);

  const agent = current?.agent ?? null;
  if (agent !== null && agent.reasoningLevel !== undefined) {
    return { pick: { providerId: agent.providerId, model: agent.model, reasoningLevel: agent.reasoningLevel }, error: null };
  }
  if (current === null) return { pick: null, error: null };
  return { pick: fallback.pick, error: fallback.error ?? current.error };
}

function AgentDialog({ open, onOpenChange, onPicked }: { open: boolean; onOpenChange: (open: boolean) => void; onPicked: (pick: Agent) => void }) {
  const start = usePickerStart(open);
  const [chosen, setChosen] = useState<ExperimentalProviderModelPickerValue | null>(null);
  useEffect(() => {
    if (!open) setChosen(null);
  }, [open]);
  const pick = chosen ?? start.pick;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{ANOTHER_AGENT.dialogTitle}</DialogTitle>
          <DialogDescription>{ANOTHER_AGENT.dialogDescription}</DialogDescription>
        </DialogHeader>
        <div className="text-sm">
          {pick === null ? (
            <span className="text-muted-foreground">{start.error ?? "Loading models…"}</span>
          ) : (
            <ProviderModelPicker value={pick} onChange={setChosen} />
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            disabled={pick === null}
            onClick={() => {
              if (pick === null) return;
              onPicked({ providerId: pick.providerId, model: pick.model, reasoningLevel: pick.reasoningLevel });
            }}
          >
            Continue
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** What the button is asking, with the first mate shown when the captain started asking. */
type Asking = { kind: "restart"; mateId: string | undefined } | { kind: "pick"; mateId: string | undefined } | { kind: "confirm-agent"; agent: Agent; mateId: string | undefined } | null;

/**
 * Asking for a restart: `askRestart` and `askAgent` open the confirmation and the picker, which `dialogs` draws,
 * and a confirmed one runs. `mateId` is the first mate on screen when the captain starts asking: a confirmation
 * restarts only that one. `onBusyChange` hears when a restart starts and ends.
 */
export function useRestartFlow(mateId: string | undefined, onChanged: () => void, onBusyChange?: (busy: boolean) => void) {
  const { busy, restart } = useRestart(onChanged, onBusyChange);
  const [asking, setAsking] = useState<Asking>(null);
  const close = (open: boolean) => !open && setAsking(null);

  const dialogs = (
    <>
      <ConfirmDialog
        open={asking?.kind === "restart"}
        onOpenChange={close}
        title={RESTART_CONFIRMATION.title}
        description={RESTART_CONFIRMATION.description}
        confirmLabel={RESTART_CONFIRMATION.confirmLabel}
        onConfirm={() => {
          if (asking?.kind === "restart") restart(asking.mateId);
        }}
      />
      <AgentDialog
        open={asking?.kind === "pick"}
        onOpenChange={close}
        onPicked={(agent) => setAsking({ kind: "confirm-agent", agent, mateId: asking?.kind === "pick" ? asking.mateId : mateId })}
      />
      <ConfirmDialog
        open={asking?.kind === "confirm-agent"}
        onOpenChange={close}
        title={RESTART_CONFIRMATION.title}
        description={asking?.kind === "confirm-agent" ? anotherAgentConfirmation(asking.agent) : ""}
        confirmLabel={RESTART_CONFIRMATION.confirmLabel}
        onConfirm={() => {
          if (asking?.kind === "confirm-agent") restart(asking.mateId, asking.agent);
        }}
      />
    </>
  );
  return { busy, askRestart: () => setAsking({ kind: "restart", mateId }), askAgent: () => setAsking({ kind: "pick", mateId }), dialogs };
}

/**
 * Restart with a menu for "Restart with another agent", in the settings: an outline split button, as bb's own
 * Talk button. `disabled` is the caller's gate (the first mate mid-turn, a message on its way); a restart running
 * is this button's own, and `onBusyChange` tells the caller, so it can hold its other actions meanwhile.
 */
export function RestartButton({
  disabled,
  mateId,
  onChanged,
  onBusyChange,
}: {
  disabled: boolean;
  mateId?: string;
  onChanged: () => void;
  onBusyChange?: (busy: boolean) => void;
}) {
  const { busy, askRestart, askAgent, dialogs } = useRestartFlow(mateId, onChanged, onBusyChange);
  const blocked = disabled || busy;

  return (
    <>
      <div className="inline-flex" role="group" aria-label="Restart the first mate">
        <Button variant="outline" className="rounded-r-none" disabled={blocked} onClick={askRestart}>
          <Icon name="RotateCcw" />
          Restart
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" className="rounded-l-none border-l-0 px-1.5" disabled={blocked} aria-label="More ways to restart">
              <Icon name="ChevronDown" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-72">
            <DropdownMenuItem className="items-start gap-2" onSelect={askAgent}>
              <Icon name="Bot" className="mt-0.5 shrink-0 text-muted-foreground" />
              <span className="flex min-w-0 flex-col">
                <span>{ANOTHER_AGENT.label}</span>
                <span className="text-muted-foreground">{ANOTHER_AGENT.hint}</span>
              </span>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {dialogs}
    </>
  );
}

/**
 * An app overlay that draws nothing: it watches which threads this window shows and, when a restart hands
 * the first mate's place on from one of them, goes to the new thread with the FirstMate tab open.
 */
export function MateFollower() {
  const composers = useComposers();
  const navigate = useBbNavigate();
  const handOver = experimental_useRpcQuery({ contract: rpcContract, method: "mate.succession", input: {} });
  const shown = composers.flatMap((composer) => (composer.scope?.kind === "thread" ? [composer.scope.threadId] : []));
  const shownKey = [...new Set(shown)].sort().join(" ");

  useEffect(() => {
    windowFollow.noteShown(shownKey === "" ? [] : shownKey.split(" "), Date.now());
  }, [shownKey]);

  useEffect(() => {
    if (handOver.data === undefined) return;
    const to = windowFollow.observe(handOver.data, Date.now());
    if (to !== null) goToMate(navigate, to);
  }, [handOver.data, navigate]);

  return null;
}
