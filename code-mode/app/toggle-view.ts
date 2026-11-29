// What the New thread toolbar's </> toggle shows for the thread being written: whether the next thread
// the owner starts here runs in Code Mode, where that comes from (their own choice for the project, the
// pre-release switch for every project, or the project's default, shared/choices.ts), what a click does,
// and, when it can't apply to this thread, why. Pure, so the tests can walk every case.
import type { ComposerSelection, PluginComposerScope } from "@get-bb/plugin-sdk/app";

import { toggleState, type Choices, type ToggleState } from "../shared/choices";
import { hostAllowed, type Config } from "../shared/config";
import { notReadyOnMachine, offOnMachine } from "../shared/messages";
import { codeModeSupport, SUPPORTED_MODELS_TEXT } from "../shared/model";

export const CODE_MODE_ICON = "Code";
export const CLAUDE_CODE = "claude-code";
export const TOGGLE_NAME = "Code Mode for your threads in this project";

/** What the toggle reads; null while it loads. */
export interface ToggleFacts {
  config: Config | null;
  choices: Choices | null;
  /** Each machine checked since the plugin loaded. */
  statuses: Readonly<Record<string, { ok: boolean; message: string }>>;
  hostNames: Readonly<Record<string, string>>;
  projectNames: Readonly<Record<string, string>>;
}

/** The machine the composer's environment picker names, when it names one. */
export function selectedHostId(selection: ComposerSelection | null): string | null {
  const environment = selection?.environment as { type?: string; hostId?: string; machine?: { type?: string; hostId?: string } } | undefined;
  if (environment?.type === "host") return environment.hostId ?? null;
  if (environment?.type === "provider" && environment.machine?.type === "existing") return environment.machine.hostId ?? null;
  return null;
}

/** The name of the project the composer is starting a thread in, once known. */
export function selectedProjectName(selection: ComposerSelection | null, scope: PluginComposerScope, facts: ToggleFacts): string | null {
  const projectId = selection?.projectId ?? (scope.kind === "new-thread" ? scope.projectId : null);
  return projectId ? (facts.projectNames[projectId] ?? null) : null;
}

/** Why Code Mode can't start this thread, or null when it can (or the dispatch hook must decide). */
export function blockedReason(selection: ComposerSelection | null, facts: ToggleFacts): string | null {
  if (selection?.providerId !== undefined && selection.providerId !== CLAUDE_CODE) return "Code Mode is for Claude Code threads";
  if (codeModeSupport(selection?.model) === "unsupported") return `Code Mode only works with ${SUPPORTED_MODELS_TEXT}`;
  const hostId = selectedHostId(selection);
  // A machine the picker doesn't name, or switches not loaded yet: the dispatch hook decides.
  if (hostId === null || facts.config === null) return null;
  const name = facts.hostNames[hostId];
  if (!hostAllowed(facts.config, hostId)) return offOnMachine(name);
  const status = facts.statuses[hostId];
  if (status && !status.ok) return notReadyOnMachine(name, status.message);
  return null;
}

function source(state: ToggleState, projectName: string): string {
  if (state.source === "choice") return `your choice for ${projectName}`;
  if (state.source === "earlier") return "your earlier choice for every project";
  return `${projectName}'s default`;
}

export interface ToggleView {
  /** The project the toggle is for; null until it is known, and a click then does nothing. */
  projectName: string | null;
  /** Drawn filled: the next thread the owner starts here runs in Code Mode. */
  pressed: boolean;
  /** Whether it can apply to the thread being written. When not, it is drawn off, faded and disabled. */
  applies: boolean;
  tooltip: string;
}

export function toggleView(facts: ToggleFacts, selection: ComposerSelection | null, scope: PluginComposerScope): ToggleView {
  const projectName = selectedProjectName(selection, scope, facts);
  if (facts.config === null || facts.choices === null) return { projectName: null, pressed: false, applies: false, tooltip: "Code Mode: loading…" };
  if (projectName === null) return { projectName: null, pressed: false, applies: false, tooltip: "Code Mode: pick a project first." };
  const state = toggleState(facts.choices, facts.config, projectName);
  const head = `${state.on ? "On" : "Off"}: ${source(state, projectName)}`;
  const blocked = blockedReason(selection, facts);
  // Off, and not clickable: this thread starts without Code Mode whatever the choice says.
  if (blocked) return { projectName: null, pressed: false, applies: false, tooltip: `Off for this thread: ${blocked}.` };
  return { projectName, pressed: state.on, applies: true, tooltip: `${head}. Click to start your threads here ${state.on ? "without" : "in"} Code Mode.` };
}
