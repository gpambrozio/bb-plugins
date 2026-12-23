// @vitest-environment jsdom
/** The board's Catchup button: beside Bearings, one request however often it is pressed, and a word on what came of it. */
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Fleet } from "../shared/types";
import { Board } from "./board";

vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const FLEET: Fleet = { home: "/h", homeReady: true, mate: null, mateMissing: false, cards: [], suggestions: [], charter: { edited: false, outdated: false }, watches: [], holdLabel: "Captain's call" };

const renderBoard = (catchup: () => unknown) =>
  renderSlot({ component: Board }, { fleet: FLEET, mateThreadId: "thr_mate", onChanged: () => undefined }, { rpc: { "mate.catchup": catchup } });

const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;

describe("the board's Catchup", () => {
  it("sends once for a double press, and shuts Bearings too until it lands", async () => {
    let land: (value: unknown) => void = () => {};
    const view = renderBoard(() => new Promise((resolve) => (land = resolve)));
    expect(button("Bearings").nextElementSibling).toBe(button("Catchup"));

    fireEvent.click(button("Catchup"));
    fireEvent.click(button("Catchup"));
    await waitFor(() => expect(button("Bearings").disabled).toBe(true));
    land({ outcome: "asked" });
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Asked the first mate for a catch-up."));
    expect(view.rpcCalls).toEqual([{ method: "mate.catchup", input: {} }]);
    await waitFor(() => expect(button("Catchup").disabled).toBe(false));
  });

  it("says when one is already under way, and shows a refusal", async () => {
    renderBoard(() => ({ outcome: "already" }));
    fireEvent.click(button("Catchup"));
    await waitFor(() => expect(toast.info).toHaveBeenCalledWith(expect.stringContaining("already under way")));
    cleanup();
    renderBoard(() => Promise.reject(new Error("The first mate's thread is archived.")));
    fireEvent.click(button("Catchup"));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("archived")));
  });
});
