// duo-rail — the app entry.
//
// An app overlay: the owner's buttons standing on the bottom of the iPhone Duo's empty side strip, folded
// or unfolded. It draws nothing anywhere else. And a settings section, where the owner picks the buttons.
// See AGENTS.md.
import { definePluginApp } from "@get-bb/plugin-sdk/app";

import { ButtonsEditor } from "./app/editor";
import { DuoRail } from "./app/rail";
import { sidebarBridge } from "./app/sidebar-bridge";
import { SidebarPagesDisclosure } from "./app/sidebar-pages-disclosure";

export default definePluginApp((app) => {
  app.slots.experimental_appOverlay({ id: "rail", component: DuoRail });
  app.slots.settingsSection({
    id: "buttons",
    title: "Buttons",
    description: "Which buttons the rail shows on each display, in what order, and what each one does.",
    component: ButtonsEditor,
  });
  // SPIKE: the rail reaches bb's sidebar pages through this footer disclosure (app/sidebar-bridge.ts).
  sidebarBridge.attach(
    app.experimental_sidebarFooter.register({
      kind: "disclosure",
      id: "sidebar-pages",
      label: "Duo Rail: sidebar pages (test)",
      icon: "Smartphone",
      component: SidebarPagesDisclosure,
    }),
  );
});
