import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { expect, it } from "vitest";

import plugin from "./server";

async function load() {
  const { bb, harness } = createFakePluginHost({ pluginId: "voice-pilot" });
  await plugin(bb);
  return harness;
}

it("loads and registers its RPC contract", async () => {
  const harness = await load();
  expect(harness.registrations.rpcMethods).toContain("session.view");
});

it("tells the app there is no session", async () => {
  const harness = await load();
  expect(await harness.callRpc("session.view", {})).toBeNull();
});

it("PS-3: refuses another plugin's call", async () => {
  const harness = await load();
  await expect(harness.callRpc("session.view", {}, { experimental_caller: { kind: "plugin", pluginId: "other" } })).rejects.toThrow(
    "Voice Pilot answers only bb's own app and command line.",
  );
});
