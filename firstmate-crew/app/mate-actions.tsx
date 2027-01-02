/**
 * The first mate's own controls on the board, in the "…" menu at the top: Restart, Restart with another agent,
 * Compact, and FirstMate's settings page. All but the settings go only while the first mate is idle or errored
 * (the server refuses mid-turn too) and not while a message to it is on its way; the menu says so when they wait.
 */
import { useRpc } from "@get-bb/plugin-sdk/app";
import { useState } from "react";
import { toast } from "sonner";

import { Button } from "../components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "../components/ui/dropdown-menu";
import { Icon } from "../components/ui/icon";
import { cn } from "../lib/utils";
import type { rpcContract } from "../server";
import type { ThreadStatus } from "../shared/types";
import { reportError } from "./notify";
import { openPluginSettings } from "./open-plugin-settings";
import { ANOTHER_AGENT, useRestartFlow } from "./restart";
import { TAP } from "./sizes";

export const BLOCKED_HINT = "Restart and Compact wait until the first mate is idle.";

export function isBetweenTurns(status: ThreadStatus): boolean {
  return status === "idle" || status === "error";
}

export function MateActions({
  mateId,
  status,
  sending,
  onChanged,
}: {
  /** The first mate on the board: a confirmed restart goes for that one only. */
  mateId?: string;
  status: ThreadStatus;
  sending: boolean;
  onChanged: () => void;
}) {
  const rpc = useRpc<typeof rpcContract>();
  const restart = useRestartFlow(mateId, onChanged);
  const [compacting, setCompacting] = useState(false);
  const blocked = compacting || restart.busy || sending || !isBetweenTurns(status);

  function compact(): void {
    setCompacting(true);
    rpc
      .call("mate.compact", {})
      .then(() => {
        toast.success("The first mate is compacting its conversation.");
        onChanged();
      })
      .catch(reportError)
      .finally(() => setCompacting(false));
  }

  function openPreferences(): void {
    if (!openPluginSettings(window)) toast.info("FirstMate's settings are in Settings → Plugins → FirstMate.");
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button size="sm" variant="outline" className={cn("ml-auto px-2.5", TAP)} aria-label="More first mate actions">
            <Icon name="MoreHorizontal" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-44" mobileTitle="First mate">
          <DropdownMenuItem disabled={blocked} onSelect={restart.askRestart}>
            Restart
          </DropdownMenuItem>
          <DropdownMenuItem disabled={blocked} onSelect={restart.askAgent}>
            {ANOTHER_AGENT.label}
          </DropdownMenuItem>
          <DropdownMenuItem disabled={blocked} onSelect={compact}>
            Compact
          </DropdownMenuItem>
          {blocked ? <p className="max-w-52 px-2 py-1 text-xs text-muted-foreground">{BLOCKED_HINT}</p> : null}
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={openPreferences}>Settings</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {restart.dialogs}
    </>
  );
}
