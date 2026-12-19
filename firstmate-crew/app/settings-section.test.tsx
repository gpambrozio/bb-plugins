// @vitest-environment jsdom
/**
 * The settings section's Restart and Release: one waits for the other, and each goes only for the first
 * mate the captain saw when confirming.
 */
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import type { Fleet } from "../shared/types";
import { RESTART_CONFIRMATION } from "./restart";
import { SettingsSection } from "./settings-section";

vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn(), dismiss: vi.fn() }) }));

beforeAll(() => {
  window.matchMedia ??= ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const FLEET: Fleet = {
  home: "/h",
  homeReady: true,
  mate: { threadId: "thr_old", status: "idle", title: "First mate" },
  mateMissing: false,
  cards: [],
  suggestions: [],
  charter: { edited: false, outdated: false },
  watches: [],
  holdLabel: "Captain's call",
};

const sdk = { providers: { list: async () => [], models: async () => ({ models: [] }) } } as never;

describe("the settings section", () => {
  it("holds Release while a restart runs, and restarts only the first mate it showed", async () => {
    let finish!: (value: unknown) => void;
    const view = renderSlot({ component: SettingsSection }, {}, {
      sdk,
      rpc: {
        "fleet.load": () => FLEET,
        "mate.restart": () => new Promise((done) => (finish = done)),
      },
    });

    fireEvent.click(await screen.findByRole("button", { name: "Restart" }));
    fireEvent.click(await screen.findByRole("button", { name: RESTART_CONFIRMATION.confirmLabel }));

    await waitFor(() => expect(view.rpcCalls.some((call) => call.method === "mate.restart")).toBe(true));
    expect(view.rpcCalls.find((call) => call.method === "mate.restart")?.input).toEqual({ threadId: "thr_old" });
    await waitFor(() => expect((screen.getByRole("button", { name: "Release" }) as HTMLButtonElement).disabled).toBe(true));

    finish({ threadId: "thr_new", previousThreadId: "thr_old", moved: 0, warnings: [] });
    await waitFor(() => expect((screen.getByRole("button", { name: "Release" }) as HTMLButtonElement).disabled).toBe(false));
  });

  it("releases only the first mate the captain confirmed for", async () => {
    const view = renderSlot({ component: SettingsSection }, {}, {
      sdk,
      rpc: { "fleet.load": () => FLEET, "mate.release": () => null },
    });

    fireEvent.click(await screen.findByRole("button", { name: "Release" }));
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(Array.from(dialog.querySelectorAll("button")).find((button) => button.textContent === "Release")!);

    await waitFor(() => expect(view.rpcCalls.some((call) => call.method === "mate.release")).toBe(true));
    expect(view.rpcCalls.find((call) => call.method === "mate.release")?.input).toEqual({ threadId: "thr_old" });
  });
});
