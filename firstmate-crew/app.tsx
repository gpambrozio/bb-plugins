import { definePluginApp } from "@get-bb/plugin-sdk/app";

import { PANEL_ACTION_ID, askCatchup, askFirstMate, getStarted, openFirstMate } from "./app/commands";
import { CrewHeaderRow } from "./app/crew-header";
import { SHIP_ICON } from "./app/icons";
import { BoardOpener, IntroOverlay } from "./app/intro";
import { Panel } from "./app/panel";
import { QuestionOffer } from "./app/question-offer";
import { MateFollower } from "./app/restart";
import { SettingsSection } from "./app/settings-section";
import { TAB_TITLE, useWaitingStatus } from "./app/waiting-status";
import { WatchNoteExpander } from "./app/watch-note-expander";

export default definePluginApp((app) => {
  app.slots.experimental_tab({
    id: PANEL_ACTION_ID,
    title: TAB_TITLE,
    icon: SHIP_ICON,
    layout: "padded",
    context: { kind: "thread" },
    availability: "action",
    component: Panel,
    usePresentation: useWaitingStatus,
  });
  app.slots.settingsSection({ id: "firstmate", component: SettingsSection });
  app.slots.experimental_appOverlay({ id: "watch-notes", component: WatchNoteExpander });
  app.slots.experimental_appOverlay({ id: "intro", component: IntroOverlay });
  app.slots.experimental_appOverlay({ id: "follow-mate", component: MateFollower });
  // Experimental: a bb without the slot gets no row, and the board and tab are unchanged.
  if (typeof app.slots.experimental_threadHeaderRow === "function") {
    app.slots.experimental_threadHeaderRow({ id: "crew", component: CrewHeaderRow });
  }
  app.composer.customize({ id: "intro-board", scopes: ["thread"], actions: [{ id: "intro-board", component: BoardOpener }] });
  app.composer.customize({ id: "question-offer", scopes: ["thread"], banners: [{ id: "question-offer", chrome: "card", component: QuestionOffer }] });
  app.commands.register({ id: "open", title: "FirstMate: open", run: openFirstMate });
  app.commands.register({ id: "get-started", title: "FirstMate: get started", run: getStarted });
  app.commands.register({ id: "bearings", title: "FirstMate: bearings", run: (context) => askFirstMate(context, "bearings") });
  app.commands.register({ id: "catchup", title: "FirstMate: catchup", run: askCatchup });
});
