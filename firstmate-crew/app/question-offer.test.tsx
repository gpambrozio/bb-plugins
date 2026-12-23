// @vitest-environment jsdom
/** The banner above the first mate's message box: how many questions, Yes and No, and nothing anywhere else. */
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";

import { QuestionOffer } from "./question-offer";

vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const render = (offer: unknown, answer: () => unknown = () => null) =>
  renderSlot({ component: QuestionOffer }, {}, { composer: { scope: { kind: "thread", threadId: "thr_mate", projectId: "proj_home", environmentId: null } }, rpc: { "questions.offer": () => offer, "questions.answer": answer } });

describe("the offer of questions", () => {
  it.each([["Yes", true], ["No", false]])("%s answers once and goes at once", async (label, yes) => {
    const view = render({ id: 7, count: 3 }, () => new Promise(() => {}));
    expect(await screen.findByRole("group", { name: "Ready for 3 questions?" })).toBeTruthy();
    expect(screen.getByRole("button", { name: label, description: "Ready for 3 questions?" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: label }));
    await waitFor(() => expect(screen.queryByText("Ready for 3 questions?")).toBeNull());
    expect(view.rpcCalls.filter((call) => call.method === "questions.answer")).toEqual([{ method: "questions.answer", input: { id: 7, yes } }]);
  });

  it("speaks of one question, and comes back with the reason when the answer fails", async () => {
    render({ id: 7, count: 1 }, () => Promise.reject(new Error("offline")));
    fireEvent.click(await screen.findByRole("button", { name: "Yes" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("offline")));
    expect(screen.getByRole("group", { name: "Ready for 1 question?" })).toBeTruthy();
  });

  it("draws nothing without an offer", async () => {
    const view = render(null);
    await waitFor(() => expect(view.rpcCalls).toHaveLength(1));
    expect(screen.queryByRole("button")).toBeNull();
  });
});