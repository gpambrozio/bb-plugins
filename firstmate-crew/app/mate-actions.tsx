/**
 * The first mate's own controls at the top of the board: Compact, Restart (`restart.tsx`) and a
 * gear that opens FirstMate's settings page. Compact and Restart go only while the first mate is idle or
 * errored — the server refuses mid-turn too — and not while a message to it is on its way.
 */
import { useRpc } from "@get-bb/plugin-sdk/app";
import { useState } from "react";
import { toast } from "sonner";

import { Button } from "../components/ui/button";
import { Icon } from "../components/ui/icon";
import type { rpcContract } from "../server";
import type { ThreadStatus } from "../shared/types";
import { reportError } from "./notify";
import { openPluginSettings } from "./open-plugin-settings";
import { RestartButton } from "./restart";

export function isBetweenTurns(status: ThreadStatus): boolean {
  return status === "idle" || status === "error";
}

export function MateActions({ status, sending, onChanged }: { status: ThreadStatus; sending: boolean; onChanged: () => void }) {
  const rpc = useRpc<typeof rpcContract>();
  const [busy, setBusy] = useState(false);
  const blocked = busy || sending || !isBetweenTurns(status);

  function run(action: () => Promise<unknown>, success: string): void {
    setBusy(true);
    action()
      .then(() => {
        toast.success(success);
        onChanged();
      })
      .catch(reportError)
      .finally(() => setBusy(false));
  }

  function openPreferences(): void {
    if (!openPluginSettings(window)) toast.info("FirstMate's settings are in Settings → Plugins → FirstMate.");
  }

  return (
    <>
      <Button
        size="sm"
        variant="outline"
        disabled={blocked}
        onClick={() => run(() => rpc.call("mate.compact", {}), "The first mate is compacting its conversation.")}
      >
        Compact
      </Button>
      <RestartButton size="sm" disabled={blocked} onChanged={onChanged} />
      <Button size="sm" variant="ghost" className="ml-auto" aria-label="FirstMate settings" onClick={openPreferences}>
        <Icon name="Settings" className="size-4" />
      </Button>
    </>
  );
}
