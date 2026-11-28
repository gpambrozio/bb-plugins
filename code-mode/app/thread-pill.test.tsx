// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CodeModePill, PILL_TEXT } from "./thread-pill";

let scope: unknown = { kind: "thread", threadId: "thr_cm" };
let rows: Record<string, { state: string }> = {};
const queried: unknown[] = [];

vi.mock("@get-bb/plugin-sdk/app", () => ({
  experimental_Icon: (props: { name: string }) => <i data-icon={props.name} />,
  experimental_THREAD_ACTION_GROUPS: { state: "1_state" },
  useComposer: () => ({ scope }),
  experimental_useRpcKeyedQuery: (options: { keys: string[]; select: (rows: Record<string, { state: string }>) => unknown }) => {
    queried.push(options.keys);
    return { data: options.select(Object.fromEntries(options.keys.filter((key) => rows[key]).map((key) => [key, rows[key]!]))) };
  },
}));

afterEach(() => {
  cleanup();
  scope = { kind: "thread", threadId: "thr_cm" };
  rows = {};
  queried.length = 0;
});

describe("the Code Mode pill", () => {
  it("shows above a Code Mode thread's composer", () => {
    rows = { thr_cm: { state: "on" } };
    render(<CodeModePill />);
    expect(screen.getByText(PILL_TEXT)).toBeTruthy();
    expect(queried).toContainEqual(["thr_cm"]);
  });

  it("shows nothing for a thread without Code Mode, or one the plugin never decided", () => {
    rows = { thr_cm: { state: "off" } };
    const { container, rerender } = render(<CodeModePill />);
    expect(container.textContent).toBe("");
    rows = {};
    rerender(<CodeModePill />);
    expect(container.textContent).toBe("");
  });

  it("shows nothing outside a thread", () => {
    scope = { kind: "queued-message", threadId: "thr_cm", queuedMessageId: "q1" };
    rows = { thr_cm: { state: "on" } };
    const { container } = render(<CodeModePill />);
    expect(container.textContent).toBe("");
  });
});
