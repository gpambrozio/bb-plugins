// voice-pilot — the app entry.
//
// Registrations only. So far: the Voice page in the sidebar, which has nothing on it yet.
import { definePluginApp } from "@get-bb/plugin-sdk/app";

function VoicePage() {
  return (
    <div className="p-6">
      <h1 className="text-lg font-semibold text-foreground">Voice Pilot</h1>
    </div>
  );
}

export default definePluginApp((app) => {
  app.slots.navPanel({ id: "voice", title: "Voice", icon: "Mic", path: "voice", component: VoicePage });
});
