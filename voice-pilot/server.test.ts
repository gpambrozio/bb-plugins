/**
 * The whole server against the SDK's fake host, for the wiring the unit tests cannot see.
 */
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { afterEach, describe, expect, it } from "vitest";

import plugin from "./server";
import { PROMPT_EDIT_TAG } from "./shared/prompt-edit";

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});

describe("the Voice page's review of a staged edit", () => {
  it("is read again when the Instructions setting changes, so its diff is drawn against what is in force", async () => {
    const host = createFakePluginHost({ pluginId: "voice-pilot" });
    cleanup.push(() => host.harness.lifecycle.dispose());
    await plugin(host.bb);
    const invalidations = host.harness.inspection.experimental_rpcInvalidations;
    const before = invalidations.length;
    await host.harness.behavior.setSettings({ instructions: "Greet me like a ship's captain." });
    expect(invalidations.slice(before)).toContainEqual([PROMPT_EDIT_TAG]);
  });
});
