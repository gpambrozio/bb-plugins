/**
 * What this bb's app offers beyond bb 0.49, the oldest Duo Rail runs on.
 *
 * bb 0.51 brought bb's Archive and Delete flows (`experimental_useThreadRequests`), a route to bb's own
 * Settings (`useBbNavigate().experimental_toSettings`), and thread actions that read only the target's
 * id (`experimental_useThreadActions`). The flows are read through the namespace, not a named import:
 * bb's builder refuses a named import its own app does not have, and compiles a namespace member it does
 * not have to `undefined` (herald/app/bb-features.ts). A git install is built by the bb that runs it, so
 * the answer is that bb's. They stand for the id-only target as well, which has nothing to test for.
 */
import * as sdkApp from "@get-bb/plugin-sdk/app";
import type { BbNavigate, ExperimentalThreadRequests } from "@get-bb/plugin-sdk/app";

export interface BbFeatures {
  /** `experimental_toSettings`: the Settings action. */
  settings: boolean;
  /** `experimental_useThreadRequests`: the Archive thread action, and thread actions resolved from an id. */
  threadRequests: boolean;
}

type FeatureSources = {
  app: { experimental_useThreadRequests?: unknown };
  navigate: Partial<Pick<BbNavigate, "experimental_toSettings">>;
};

/** What a bb offers, from its app module and its navigation. Pure, so an older bb can be tested. */
export function detectFeatures({ app, navigate }: FeatureSources): BbFeatures {
  return {
    settings: typeof navigate.experimental_toSettings === "function",
    threadRequests: typeof app.experimental_useThreadRequests === "function",
  };
}

const threadRequests: (() => ExperimentalThreadRequests) | undefined = (sdkApp as { experimental_useThreadRequests?: () => ExperimentalThreadRequests })
  .experimental_useThreadRequests;

/** This bb's features. */
export function useBbFeatures(): BbFeatures {
  return detectFeatures({ app: { experimental_useThreadRequests: threadRequests }, navigate: sdkApp.useBbNavigate() });
}

/** bb's Archive and Delete flows, or null on a bb before 0.51. Always call it, as any hook. */
export const useThreadRequests: () => ExperimentalThreadRequests | null = threadRequests ?? (() => null);
