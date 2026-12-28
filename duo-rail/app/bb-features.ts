/**
 * What this bb's app offers beyond bb 0.49, the oldest Duo Rail runs on.
 *
 * bb 0.51 brought bb's Archive and Delete flows (`experimental_useThreadRequests`), a route to bb's own
 * Settings (`useBbNavigate().experimental_toSettings`), and thread actions that read only the target's
 * id (`experimental_useThreadActions`). The flows are read through the namespace, not a named import:
 * bb's builder refuses a named import its own app does not have, and compiles a namespace member it does
 * not have to `undefined` (herald/app/bb-features.ts). A git install is built by the bb that runs it, so
 * the answer is that bb's. They stand for the id-only target as well, which has nothing to test for.
 *
 * bb 0.52 brought Settings → Devices, and shows it only while its "Multiple server routes and device
 * sign-in" experiment (`serverRoutes`) is on; asked for it otherwise, bb opens General. bb does not tell a
 * plugin which sections it has, and bb 0.51 has the experiment without the section, so the section is known by the
 * SDK area it is built on (`useSdk().experimental_access`), new in the same release, plus the experiment.
 */
import * as sdkApp from "@get-bb/plugin-sdk/app";
import type { BbNavigate, ExperimentalThreadRequests, PluginBrowserBbSdk } from "@get-bb/plugin-sdk/app";

export interface BbFeatures {
  /** `experimental_toSettings`: the Settings action. */
  settings: boolean;
  /** `experimental_useThreadRequests`: the Archive thread action, and thread actions resolved from an id. */
  threadRequests: boolean;
  /** bb's Settings has a Devices section, and shows it now. */
  devicesSettings: boolean;
}

/** The bb experiment that shows Settings → Devices. */
const DEVICE_SIGN_IN_EXPERIMENT = "serverRoutes";

type FeatureSources = {
  app: { experimental_useThreadRequests?: unknown };
  navigate: Partial<Pick<BbNavigate, "experimental_toSettings">>;
  sdk: Partial<Pick<PluginBrowserBbSdk, "experimental_access">>;
  deviceSignIn: boolean;
};

/** What a bb offers, from its app module, navigation, SDK and device sign-in experiment. Pure, so an older bb can be tested. */
export function detectFeatures({ app, navigate, sdk, deviceSignIn }: FeatureSources): BbFeatures {
  return {
    settings: typeof navigate.experimental_toSettings === "function",
    threadRequests: typeof app.experimental_useThreadRequests === "function",
    devicesSettings: sdk.experimental_access !== undefined && deviceSignIn,
  };
}

const threadRequests: (() => ExperimentalThreadRequests) | undefined = (sdkApp as { experimental_useThreadRequests?: () => ExperimentalThreadRequests })
  .experimental_useThreadRequests;

/** This bb's features. */
export function useBbFeatures(): BbFeatures {
  return detectFeatures({
    app: { experimental_useThreadRequests: threadRequests },
    navigate: sdkApp.useBbNavigate(),
    sdk: sdkApp.useSdk(),
    deviceSignIn: sdkApp.experimental_useExperiment(DEVICE_SIGN_IN_EXPERIMENT),
  });
}

/** bb's Archive and Delete flows, or null on a bb before 0.51. Always call it, as any hook. */
export const useThreadRequests: () => ExperimentalThreadRequests | null = threadRequests ?? (() => null);
