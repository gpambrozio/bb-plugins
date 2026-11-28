// The New thread toolbar's </> toggle: the owner's own sticky choice, per project name, of whether the
// threads they start from the app there run in Code Mode. Until they click it in a project, it follows
// that project's default switch (shared/config.ts), which it never changes, so threads agents and
// plugins start keep following the default and the spawned-threads setting.
//
// A pre-release build (edd6750) kept one switch for every project, "my new threads start in Code Mode".
// When that one was on, it reads as on for every project the owner hasn't set (`allProjects`).
//
// No SDK import: the app bundles this.
import { z } from "zod";

import { projectDefault, type Config } from "./config";

export const choicesSchema = z.object({
  /** Project name → the owner's choice there. */
  projectNames: z.record(z.string(), z.boolean()),
  /** The pre-release switch for every project was on. */
  allProjects: z.boolean(),
});
export type Choices = z.infer<typeof choicesSchema>;

export const NO_CHOICES: Choices = { projectNames: {}, allProjects: false };

/** Where the toggle's state comes from: the owner's click in this project, the pre-release switch, or the project's default. */
export type ToggleSource = "choice" | "earlier" | "default";

export interface ToggleState {
  on: boolean;
  source: ToggleSource;
}

/** What the next thread the owner starts from the app in this project does. */
export function toggleState(choices: Choices, config: Config, projectName: string | null | undefined): ToggleState {
  if (projectName != null && Object.hasOwn(choices.projectNames, projectName)) return { on: choices.projectNames[projectName] === true, source: "choice" };
  if (choices.allProjects) return { on: true, source: "earlier" };
  return { on: projectDefault(config, projectName), source: "default" };
}

/** Why a thread follows the toggle, for its record. */
export function toggleReason(state: ToggleState): string {
  if (state.source === "choice") return state.on ? "your toolbar choice for this project" : "your toolbar choice for this project is off";
  if (state.source === "earlier") return "your earlier toolbar choice for every project";
  return state.on ? "the project's default" : "the project's default is off";
}
