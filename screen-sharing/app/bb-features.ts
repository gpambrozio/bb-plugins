/**
 * What this bb's app offers beyond bb 0.47, the oldest this plugin runs on.
 *
 * bb 0.52 names an icon for each machine. The function is read through the namespace, not a named
 * import: bb's builder refuses a named import its own app does not have, and compiles a namespace
 * member it does not have to `undefined` (as in duo-rail/app/bb-features.ts).
 */
import * as sdkApp from "@get-bb/plugin-sdk/app";

import type { Machine } from "../shared/channels";

const iconName: ((machine: Machine) => string) | undefined = (sdkApp as { experimental_machineIconName?: (machine: Machine) => string })
  .experimental_machineIconName;

/** The name of bb's own icon for a machine, or null on a bb that has none. */
export function machineIconName(machine: Machine): string | null {
  return iconName?.(machine) ?? null;
}
