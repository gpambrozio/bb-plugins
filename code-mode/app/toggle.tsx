// The New thread toolbar's </> toggle: "the threads I start from here start in Code Mode". A sticky,
// personal switch, kept on the server (server/toggle-store.ts) so the dispatch hook can read it on a
// plain Enter send, which carries no plugin data. It sits beside the project switches and never changes
// them: either one starts a thread in Code Mode, and Send without Code Mode, in the Send menu, is the
// one-off way out.
//
// It is always shown. Where it can't apply to this thread (another agent, a model without Code Mode, a
// machine where Code Mode is off or its wrapper isn't ready) it is drawn faded and its tooltip says why;
// it can still be switched, since it is about the next threads too. The Send-menu rows stay: they make a
// one-off choice either way, and they are the way in wherever a composer toolbar isn't drawn.
//
// Adapted from bb-plugin-claude-code-mode's toolbar button (app.tsx, MIT, © 2026 JonniK,
// https://github.com/jonnik-bb-plugins/bb-plugin-claude-code-mode): the Code icon, filled when on, and a
// tooltip with the reason. Ours reads the reasons the Send-menu rows use, machines included.
import { experimental_Icon as Icon, useComposer, useRpc, type ComposerSelection, type PluginComposerScope } from "@get-bb/plugin-sdk/app";
import { useState } from "react";

import type { RpcContract } from "../shared/contract";
import { setComposerFacts, useComposerFacts, type ComposerFactsState } from "./composer-facts";
import { CODE_MODE_ICON, projectStartsInCodeMode, sendInBlocked } from "./send-menu";

export const TOGGLE_NAME = "Code Mode for new threads";

export interface ToggleView {
  /** Drawn filled: the toggle is on. */
  pressed: boolean;
  /** Whether it can apply to the thread being written; drawn faded when not. */
  applies: boolean;
  /** The tooltip. */
  tooltip: string;
}

export function toggleView(facts: ComposerFactsState, selection: ComposerSelection | null, scope: PluginComposerScope): ToggleView {
  const on = facts.toggle;
  if (on === null) return { pressed: false, applies: false, tooltip: `${TOGGLE_NAME}: loading…` };
  const state = `${TOGGLE_NAME}: ${on ? "on" : "off"}`;
  const blocked = sendInBlocked(selection, facts);
  if (blocked) return { pressed: on, applies: false, tooltip: `${state}. Not for this thread: ${blocked}.` };
  if (on) return { pressed: true, applies: true, tooltip: `${state}. This thread starts in Code Mode and keeps it. Click to turn it off.` };
  if (projectStartsInCodeMode(selection, scope, facts)) {
    return { pressed: false, applies: true, tooltip: `${state}, but this project starts its new threads in Code Mode. Send without Code Mode, in the Send menu, starts this one without it.` };
  }
  return { pressed: false, applies: true, tooltip: `${state}. Click to start the threads you send from here in Code Mode.` };
}

export function CodeModeToggle() {
  const composer = useComposer();
  const facts = useComposerFacts();
  const rpc = useRpc<RpcContract>();
  const [saving, setSaving] = useState(false);
  const view = toggleView(facts, composer.selection, composer.scope);

  const flip = async () => {
    if (facts.toggle === null || saving) return;
    setSaving(true);
    try {
      const { on } = await rpc.call("toggle.set", { on: !facts.toggle });
      setComposerFacts({ toggle: on });
    } catch {
      // It stays as it was; the toggle shows the stored answer.
    } finally {
      setSaving(false);
    }
  };

  return (
    <button
      type="button"
      title={view.tooltip}
      aria-label={TOGGLE_NAME}
      aria-pressed={view.pressed}
      aria-busy={saving || facts.toggle === null}
      onClick={() => void flip()}
      className={[
        "inline-flex h-8 items-center justify-center rounded-md px-2 transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
        view.pressed ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-state-hover",
        view.applies ? "" : "opacity-50",
      ].join(" ")}
    >
      <Icon name={CODE_MODE_ICON} className="size-4" aria-hidden />
    </button>
  );
}
