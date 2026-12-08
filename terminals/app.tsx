// terminals — the app entry.
//
// One sidebar page, Terminals (app/terminals-page.tsx): tabs of shells on any
// machine connected to bb, each in that machine's home folder — and an
// invisible overlay that closes this copy's sockets when bb unloads it, and
// another that puts a selection sent with "Add to chat" into the chat's
// composer once that composer is on screen (app/chat-delivery.tsx).
//
// The page, with xterm and the agent panel, is most of the app, so it loads
// from its own chunk (`experimental_lazy`, bb 0.51) instead of with every
// window. Keep this file's own imports clear of it and of xterm:
// app/startup-bundle.test.ts walks them.
import { useEffect } from "react";
import { definePluginApp, experimental_lazy } from "@get-bb/plugin-sdk/app";

import { AgentInstructionsSection } from "./app/agent-instructions-section";
import { runAppUnload } from "./app/app-unload";
import { ChatDelivery } from "./app/chat-delivery";
import { PANEL_PATH } from "./app/panel-path";

const TerminalsPage = experimental_lazy(() => import("./app/terminals-page"));

/**
 * Mounted once per window for as long as this copy of the app is loaded, and
 * rendering nothing: its unmount is the one sign that bb has reloaded or
 * disabled the plugin, when this copy's sockets must close.
 */
function TerminalsLifetime() {
  useEffect(() => runAppUnload, []);
  return null;
}

export default definePluginApp((app) => {
  app.slots.navPanel({
    id: "terminals",
    title: "Terminals",
    icon: "Terminal",
    path: PANEL_PATH,
    component: TerminalsPage,
  });

  app.slots.settingsSection({
    id: "agent-instructions",
    title: "Agent instructions",
    description: "What a terminal tab's agent chat is told: edit it, add to it, or go back to the built-in text.",
    component: AgentInstructionsSection,
  });

  app.slots.experimental_appOverlay({ id: "lifetime", component: TerminalsLifetime });
  app.slots.experimental_appOverlay({ id: "chat-delivery", component: ChatDelivery });
});
