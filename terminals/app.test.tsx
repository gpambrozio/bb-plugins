// @vitest-environment jsdom
/**
 * The app entry: the page loads from its own chunk, and what must run in every
 * window from the start (the two overlays, the settings section) does not wait
 * for it. app/startup-bundle.test.ts checks the same split in the imports.
 */
import { cleanup, render } from "@testing-library/react";
import { loadPluginApp } from "@get-bb/plugin-sdk/testing/app";
import { afterEach, describe, expect, it, vi } from "vitest";

import { onAppUnload } from "./app/app-unload";
import { ChatDelivery } from "./app/chat-delivery";
import { AgentInstructionsSection } from "./app/agent-instructions-section";

afterEach(cleanup);

describe("the app entry", () => {
  it("registers the Terminals page as a lazy component, not the page itself", async () => {
    const app = await loadPluginApp(() => import("./app"));
    const { TerminalsPage } = await import("./app/terminals-page");
    expect(app.navPanels).toHaveLength(1);
    const [panel] = app.navPanels;
    expect(panel).toMatchObject({ id: "terminals", title: "Terminals", icon: "Terminal", path: "terminals" });
    expect(panel!.component).not.toBe(TerminalsPage);
  });

  it("keeps the overlays and the settings section eager", async () => {
    const app = await loadPluginApp(() => import("./app"));
    expect(app.appOverlays.map((overlay) => overlay.id)).toEqual(["lifetime", "chat-delivery"]);
    expect(app.appOverlays[1]!.component).toBe(ChatDelivery);
    expect(app.settingsSections.map((section) => section.component)).toEqual([AgentInstructionsSection]);
  });

  it("runs the app's clean-ups when the lifetime overlay unmounts", async () => {
    const app = await loadPluginApp(() => import("./app"));
    const Lifetime = app.appOverlays.find((overlay) => overlay.id === "lifetime")!.component;
    const release = vi.fn();
    onAppUnload(release);
    const view = render(<Lifetime />);
    expect(release).not.toHaveBeenCalled();
    view.unmount();
    expect(release).toHaveBeenCalledTimes(1);
  });
});
