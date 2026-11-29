// code-mode — the app entry. In the new-thread composer: the toolbar's </> toggle, the owner's own choice
// per project of whether the threads they start there run in Code Mode. On a Code Mode thread: a pill
// above its composer, a badge on its row and a line in its thread menu. And the switches on the plugin's
// settings page. Everything is decided on the server; the app only asks and shows.
import { definePluginApp } from "@get-bb/plugin-sdk/app";

import { SettingsSection } from "./app/settings-section";
import { CodeModePill } from "./app/thread-pill";
import { menuLine, rowBadge } from "./app/thread-ui";
import { CodeModeToggle } from "./app/toggle";

export default definePluginApp((app) => {
  app.composer.customize({
    id: "code-mode",
    scopes: ["new-thread"],
    actions: [{ id: "toggle", component: CodeModeToggle }],
  });
  app.composer.customize({
    id: "code-mode-thread",
    scopes: ["thread"],
    banners: [{ id: "pill", chrome: "bare", component: CodeModePill }],
  });
  app.slots.experimental_threadRowMetadata(rowBadge);
  app.slots.experimental_threadAction(menuLine);
  app.slots.settingsSection({
    id: "switches",
    title: "Where Code Mode runs",
    description: "Machines that may run Code Mode, and projects whose new threads start in it.",
    component: SettingsSection,
  });
});
