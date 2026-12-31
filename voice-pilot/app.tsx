// voice-pilot — the app entry.
//
// Registrations only: the holder bb mounts once in every window, which shows the card; the Voice page in the
// sidebar; and Talk in every thread's header and in the command palette.
import { definePluginApp } from "@get-bb/plugin-sdk/app";

import { registerEntryPoints } from "./app/entry";
import { VoiceOverlay } from "./app/overlay";
import { VoicePage } from "./app/page";

export default definePluginApp((app) => {
  app.slots.experimental_appOverlay({ id: "voice", component: VoiceOverlay });
  app.slots.navPanel({ id: "voice", title: "Voice", icon: "Mic", path: "voice", component: VoicePage });
  registerEntryPoints(app);
});
