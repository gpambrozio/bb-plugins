// code-mode — the app entry. In the new-thread composer: the toolbar's </> toggle ("my new threads start
// in Code Mode") and "Send in Code Mode" / "Send without Code Mode" in the Send menu. On a Code Mode
// thread: a pill above its composer, a badge on its row and a line in its thread menu. And the switches
// on the plugin's settings page. Everything is decided on the server; the app only asks and shows.
import { definePluginApp } from "@get-bb/plugin-sdk/app";

import { ComposerFacts } from "./app/composer-facts";
import { sendInCodeMode, sendWithoutCodeMode } from "./app/send-menu";
import { SettingsSection } from "./app/settings-section";
import { CodeModePill } from "./app/thread-pill";
import { menuLine, rowBadge } from "./app/thread-ui";
import { CodeModeToggle } from "./app/toggle";

export default definePluginApp((app) => {
  app.composer.customize({
    id: "code-mode",
    scopes: ["new-thread"],
    actions: [
      // ComposerFacts draws nothing; it keeps what the rows' greyed-out checks and the toggle read (app/composer-facts.tsx).
      { id: "facts", component: ComposerFacts },
      { id: "toggle", component: CodeModeToggle },
    ],
    sendMenu: [sendInCodeMode, sendWithoutCodeMode],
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
