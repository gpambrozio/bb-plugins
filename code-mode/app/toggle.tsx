// The New thread toolbar's </> toggle. Filled when the next thread the owner starts from the app in the
// selected project runs in Code Mode. That is their own sticky choice for the project, which starts
// from the project's default (shared/choices.ts); a click flips and remembers it, on the server, where
// the dispatch hook reads it on a plain Enter send (which carries no plugin data). It never changes the
// project's default switch, so threads agents and plugins start keep following it.
//
// It is always shown, on a compact layout too, and replaces the Send-menu rows of 0.1.0. Where it can't
// apply to this thread (another agent, a model without Code Mode, a machine where Code Mode is off or its
// wrapper isn't ready) it shows off, faded and disabled, and its tooltip says why (app/toggle-view.ts):
// the thread starts without Code Mode whatever the choice says, so it must not look, or be turned, on.
//
// The tooltip is bb's own (components/ui/tooltip.tsx, vendored from bb's @bb registry), shown on hover
// and on keyboard focus in every state. A native `title` did not show in the owner's bb app (#138), and
// the button is aria-disabled rather than disabled, so a blocked one still gets hover and focus.
//
// Adapted from bb-plugin-claude-code-mode's toolbar button (app.tsx, MIT, © 2026 JonniK,
// https://github.com/jonnik-bb-plugins/bb-plugin-claude-code-mode): the Code icon, filled when on, and a
// tooltip with the reason.
import { experimental_Icon as Icon, experimental_useRpcQuery, useComposer, useRpc, useSdk } from "@get-bb/plugin-sdk/app";
import { useEffect, useState } from "react";

import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";

import { rpcContract, type RpcContract } from "../shared/contract";
import { CODE_MODE_ICON, TOGGLE_NAME, toggleView, type ToggleFacts } from "./toggle-view";

/** Everything the toggle reads: the switches, the owner's choices, the machines' wrapper statuses, and names. */
export function useToggleFacts(): ToggleFacts & { refetchChoices(): Promise<unknown> } {
  const sdk = useSdk();
  const config = experimental_useRpcQuery({ contract: rpcContract, method: "config.get", input: {} });
  const statuses = experimental_useRpcQuery({ contract: rpcContract, method: "hosts.status", input: {} });
  const choices = experimental_useRpcQuery({ contract: rpcContract, method: "toggle.get", input: {} });
  const [names, setNames] = useState<{ hostNames: Record<string, string>; projectNames: Record<string, string> }>({ hostNames: {}, projectNames: {} });
  useEffect(() => {
    let live = true;
    void Promise.all([sdk.hosts.list(), sdk.projects.list({ includePersonal: true })])
      .then(([hosts, projects]) => {
        if (!live) return;
        setNames({
          hostNames: Object.fromEntries(hosts.map((host) => [host.id, host.name])),
          projectNames: Object.fromEntries(projects.map((project) => [project.id, project.name])),
        });
      })
      // Without names the toggle can't tell the project; the dispatch hook still decides.
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [sdk]);
  return {
    config: config.data ?? null,
    choices: choices.data ?? null,
    statuses: statuses.data ?? {},
    ...names,
    refetchChoices: () => choices.refetch(),
  };
}

export function CodeModeToggle() {
  return <ToggleButton facts={useToggleFacts()} />;
}

/** The button itself, for what the facts say. */
export function ToggleButton({ facts }: { facts: ToggleFacts & { refetchChoices(): Promise<unknown> } }) {
  const composer = useComposer();
  const rpc = useRpc<RpcContract>();
  const [saving, setSaving] = useState(false);
  const view = toggleView(facts, composer.selection, composer.scope);

  const flip = async () => {
    if (!view.applies || view.projectName === null || saving) return;
    setSaving(true);
    try {
      await rpc.call("toggle.set", { projectName: view.projectName, on: !view.pressed });
      await facts.refetchChoices();
    } catch {
      // It stays as it was; the toggle shows the stored choice.
    } finally {
      setSaving(false);
    }
  };

  return (
    <TooltipProvider delayDuration={300}>
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            aria-label={TOGGLE_NAME}
            aria-pressed={view.pressed}
            // aria-disabled rather than disabled, so the tooltip with the reason still shows.
            aria-disabled={!view.applies}
            aria-busy={saving}
            onClick={() => void flip()}
            className={[
              "inline-flex h-8 items-center justify-center rounded-md px-2 transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
              view.pressed ? "bg-primary text-primary-foreground" : "text-muted-foreground",
              view.applies ? (view.pressed ? "" : "hover:bg-state-hover") : "cursor-default opacity-50",
            ].join(" ")}
          >
            <Icon name={CODE_MODE_ICON} className="size-4" aria-hidden />
          </button>
        </TooltipTrigger>
        <TooltipContent>{view.tooltip}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
