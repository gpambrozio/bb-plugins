/**
 * FirstMate's section in the plugin's settings page, under the host-rendered settings form: where the
 * first mate stands, and launching, restarting or releasing it.
 *
 * Restart starts a new first mate in a new thread and moves the crew to it (`restart.tsx`); release lets go of
 * the thread without touching it, and the crew keeps running.
 */
import { experimental_ProviderModelPicker as ProviderModelPicker, useBbNavigate, useRpc } from "@get-bb/plugin-sdk/app";
import type { ExperimentalProviderModelPickerValue } from "@get-bb/plugin-sdk/app";
import { useState } from "react";
import { toast } from "sonner";

import { Button } from "../components/ui/button";
import type { rpcContract } from "../server";
import { ConfirmDialog } from "./confirm-dialog";
import { STATUS_WORDS } from "./format";
import { openIntro } from "./intro-store";
import { isBetweenTurns } from "./mate-actions";
import { reportError } from "./notify";
import { RestartButton } from "./restart";
import { useDefaultPick } from "./use-default-pick";
import { useFleet } from "./use-fleet";

/** The release being confirmed, for the first mate shown when it was asked. */
type Asking = { kind: "release"; threadId: string } | null;

export function SettingsSection() {
  const rpc = useRpc<typeof rpcContract>();
  const navigate = useBbNavigate();
  // Not a tab: it is read whenever the settings page shows it.
  const { fleet, error, reload } = useFleet(true);
  const initial = useDefaultPick();
  const [chosen, setChosen] = useState<ExperimentalProviderModelPickerValue | null>(null);
  const [busy, setBusy] = useState(false);
  // A restart is the Restart button's own; Release waits for it, as the restart waits for a release.
  const [restarting, setRestarting] = useState(false);
  const [asking, setAsking] = useState<Asking>(null);

  const pick = chosen ?? initial.pick;
  const mate = fleet?.mate ?? null;

  function run(action: () => Promise<unknown>, success: string): void {
    setBusy(true);
    action()
      .then(() => {
        toast.success(success);
        reload();
      })
      .catch(reportError)
      .finally(() => setBusy(false));
  }

  if (fleet === null) {
    return <p className="text-sm text-muted-foreground">{error ?? "Loading…"}</p>;
  }

  return (
    <div className="flex flex-col gap-4">
      {mate === null ? (
        <p className="text-sm">
          {fleet.mateMissing
            ? "The first mate's thread is gone (archived or deleted). Launch a new one."
            : "No first mate aboard."}
        </p>
      ) : (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span>
            Aboard: <span className="font-semibold">{mate.title ?? mate.threadId}</span> · {STATUS_WORDS[mate.status]}
          </span>
          <Button size="sm" variant="outline" onClick={() => navigate.toThread(mate.threadId)}>
            Open thread
          </Button>
        </div>
      )}

      {mate === null ? (
        <div className="flex flex-wrap items-center gap-2">
          {pick === null ? (
            <span className="text-sm text-muted-foreground">{initial.error ?? "Loading models…"}</span>
          ) : (
            <ProviderModelPicker value={pick} onChange={setChosen} />
          )}
          <Button
            disabled={busy || pick === null}
            onClick={() => {
              if (pick === null) return;
              run(
                () => rpc.call("mate.launch", { providerId: pick.providerId, model: pick.model, reasoningLevel: pick.reasoningLevel }),
                "The first mate is aboard.",
              );
            }}
          >
            Launch
          </Button>
          <Button variant="outline" disabled={busy} onClick={openIntro}>
            Guided setup…
          </Button>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          <RestartButton
            disabled={busy || !isBetweenTurns(mate.status)}
            mateId={mate.threadId}
            onChanged={reload}
            onBusyChange={setRestarting}
          />
          <Button variant="outline" disabled={busy || restarting} onClick={() => setAsking({ kind: "release", threadId: mate.threadId })}>
            Release
          </Button>
        </div>
      )}

      <ConfirmDialog
        open={asking?.kind === "release"}
        onOpenChange={(open) => !open && setAsking(null)}
        title="Release the first mate?"
        description="FirstMate lets go of this thread. The thread and its crew are left as they are; you can launch or adopt a first mate again afterwards."
        confirmLabel="Release"
        onConfirm={() => {
          if (asking?.kind !== "release") return;
          const { threadId } = asking;
          run(() => rpc.call("mate.release", { threadId }), "The first mate was released.");
        }}
      />
    </div>
  );
}
