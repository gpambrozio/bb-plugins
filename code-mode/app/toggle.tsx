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
import { useCallback, useEffect, useRef, useState } from "react";

import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";

import type { Choices } from "../shared/choices";
import { rpcContract, type RpcContract } from "../shared/contract";
import { CODE_MODE_ICON, TOGGLE_NAME, toggleView, type ToggleFacts } from "./toggle-view";

/** The toggle's facts, plus how a click reports what it saved. */
export interface ToggleFactsHandle extends ToggleFacts {
  /** The choices a successful save answered with: shown until a refresh brings newer ones. */
  confirmChoices(choices: Choices): void;
  refetchChoices(): Promise<unknown>;
}

/** Everything the toggle reads: the switches, the owner's choices, the machines' wrapper statuses, and names. */
export function useToggleFacts(): ToggleFactsHandle {
  const sdk = useSdk();
  const config = experimental_useRpcQuery({ contract: rpcContract, method: "config.get", input: {} });
  const statuses = experimental_useRpcQuery({ contract: rpcContract, method: "hosts.status", input: {} });
  const choices = experimental_useRpcQuery({ contract: rpcContract, method: "toggle.get", input: {} });
  const [names, setNames] = useState<{ hostNames: Record<string, string>; projectNames: Record<string, string> }>({ hostNames: {}, projectNames: {} });
  const [namesVersion, setNamesVersion] = useState(0);
  // A project renamed while the composer is open: read the names again, so the button shows, and a click
  // writes, the name the dispatch hook will use (review pass 1, finding 2).
  useEffect(() => sdk.subscribe({ event: "project:changed", callback: () => setNamesVersion((version) => version + 1) }), [sdk]);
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
  }, [sdk, namesVersion]);
  // A save's answer is what the server committed. It stands until the query brings different data, so a
  // refresh that fails after a successful save never puts the old choice back (review pass 2).
  const [confirmed, setConfirmed] = useState<{ choices: Choices; over: unknown } | null>(null);
  const current = confirmed !== null && confirmed.over === choices.data ? confirmed.choices : (choices.data ?? null);
  const confirmChoices = useCallback((saved: Choices) => setConfirmed({ choices: saved, over: choices.data }), [choices.data]);
  return {
    config: config.data ?? null,
    choices: current,
    statuses: statuses.data ?? {},
    ...names,
    confirmChoices,
    refetchChoices: () => choices.refetch(),
  };
}

export function CodeModeToggle() {
  return <ToggleButton facts={useToggleFacts()} />;
}

/** The button itself, for what the facts say. */
export function ToggleButton({ facts }: { facts: ToggleFactsHandle }) {
  const composer = useComposer();
  const rpc = useRpc<RpcContract>();
  /** The choice being saved, drawn at once; null when nothing is being saved. */
  const [saving, setSaving] = useState<boolean | null>(null);
  const computed = toggleView(facts, composer.selection, composer.scope);
  const view = saving === null ? computed : { ...computed, pressed: saving, tooltip: `Saving: ${saving ? "on" : "off"} for ${computed.projectName ?? "this project"}…` };

  // While a click is being saved, the composer can't send: a send then could reach the server before
  // the choice does and start the thread opposite to what the button shows (review pass 1, finding 1).
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const hold = useComposerHold(composer, buttonRef);

  const flip = async () => {
    if (!computed.applies || computed.projectName === null || saving !== null) return;
    const next = !computed.pressed;
    hold(true);
    setSaving(next);
    try {
      let saved: Choices;
      try {
        saved = await rpc.call("toggle.set", { projectName: computed.projectName, on: next });
      } catch {
        // Not saved: the toggle shows the stored choice again.
        return;
      }
      // Saved: show what the server committed, whatever the refresh does.
      facts.confirmChoices(saved);
      try {
        await facts.refetchChoices();
      } catch {
        // The confirmed choice stays on show; a later refresh brings the rest.
      }
    } finally {
      hold(false);
      setSaving(null);
    }
  };

  return (
    <TooltipProvider delayDuration={300}>
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            ref={buttonRef}
            type="button"
            aria-label={TOGGLE_NAME}
            aria-pressed={view.pressed}
            // aria-disabled rather than disabled, so the tooltip with the reason still shows.
            aria-disabled={!view.applies}
            aria-busy={saving !== null}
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

/**
 * Holds the composer while a click is being saved. Its input lock (`setInputLock`) makes the editor read-only,
 * which stops Enter, but not bb's Send button or Send-options menu (checked live, bb 0.50.1), so the hold
 * also swallows, in the capture phase, every pointer, click, key and submit event aimed at the composer's
 * form other than at this button. `hold(true)` takes effect at once, before React re-renders, so a send in
 * the same tick as the click is held too; the hold is released when the save ends, either way, and on
 * unmount.
 */
export function useComposerHold(composer: { setInputLock(locked: boolean): void }, button: { current: HTMLElement | null }): (held: boolean) => void {
  const composerRef = useRef(composer);
  composerRef.current = composer;
  const release = useRef<(() => void) | null>(null);
  const hold = useCallback(
    (held: boolean) => {
      release.current?.();
      release.current = null;
      composerRef.current.setInputLock(held);
      if (!held) return;
      const form = button.current?.closest("form") ?? null;
      const swallow = (event: Event) => {
        const target = event.target instanceof Node ? event.target : null;
        if (form === null || target === null || !form.contains(target) || button.current?.contains(target)) return;
        event.preventDefault();
        event.stopPropagation();
      };
      const types = ["pointerdown", "mousedown", "click", "keydown", "submit"] as const;
      for (const type of types) document.addEventListener(type, swallow, true);
      release.current = () => {
        for (const type of types) document.removeEventListener(type, swallow, true);
        composerRef.current.setInputLock(false);
      };
    },
    [button],
  );
  useEffect(() => () => hold(false), [hold]);
  return hold;
}
