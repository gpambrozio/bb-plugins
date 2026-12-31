// Talk where bb offers a place for it besides the Voice page (SE-1): a button in every thread's header and a
// command in the palette. Each talks in a window that holds nothing and ends in one that is starting or holding a
// session, and each calls the Controller inside its own handler, with nothing awaited before it: the tap is what
// lets the sound start.
//
// bb draws every plugin's header actions as one split button, so in a bb with several the button may be a row of
// another plugin's menu. At a narrow width bb folds them into the thread's own menu.
import type { PluginAppBuilder } from "@get-bb/plugin-sdk/app";

import { talkOrEnd, useVoice } from "./overlay";

/** bb's own names for the two glyphs. */
export const ENTRY_ICONS = { talk: "Mic", end: "Square" } as const;

/** Whether this window is starting or holding a session, which is when the same control ends it. */
function useTalking(): boolean {
  const { kind } = useVoice().device;
  return kind === "starting" || kind === "holding";
}

export function registerEntryPoints(app: PluginAppBuilder): void {
  app.slots.experimental_threadAction<boolean>({
    id: "talk",
    title: "Talk",
    icon: ENTRY_ICONS.talk,
    group: "voice-pilot",
    placement: "header",
    // One hook for the whole app: the button is about the window, not about the thread it is drawn in.
    useData: useTalking,
    item: ({ data: talking }) => ({
      label: talking ? "End voice" : "Talk",
      icon: talking ? ENTRY_ICONS.end : ENTRY_ICONS.talk,
      run: () => talkOrEnd(),
    }),
  });
  app.commands.register({ id: "talk", title: "Voice Pilot: talk or end", run: () => talkOrEnd() });
}
