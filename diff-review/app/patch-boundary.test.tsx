// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PatchBoundary } from "./patch-boundary";

afterEach(() => cleanup());

function Diff({ patch }: { patch: string }) {
  if (patch === "") throw new Error("FileDiff: Provided patch must contain exactly 1 file diff");
  return <p>drawn {patch}</p>;
}

describe("a patch Pierre cannot draw", () => {
  it("fails only its own file, offers a retry, and draws the next patch it gets", () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const onRetry = vi.fn();
    const tree = (patch: string) => (
      <>
        <PatchBoundary patch={patch} onRetry={onRetry}>
          <Diff patch={patch} />
        </PatchBoundary>
        <p>next file</p>
      </>
    );
    const { rerender } = render(tree(""));
    expect(screen.getByText(/Could not show this file's diff/)).toBeTruthy();
    expect(screen.getByText("next file")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(onRetry).toHaveBeenCalledOnce();
    rerender(tree("diff --git a/x b/x"));
    expect(screen.getByText("drawn diff --git a/x b/x")).toBeTruthy();
  });

  it("draws the same patch again when what threw has passed", () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    let failing = true;
    const Flaky = () => {
      if (failing) throw new Error("passing trouble");
      return <p>drawn</p>;
    };
    render(
      <PatchBoundary patch="same" onRetry={() => undefined}>
        <Flaky />
      </PatchBoundary>,
    );
    expect(screen.getByText(/passing trouble/)).toBeTruthy();
    failing = false;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(screen.getByText("drawn")).toBeTruthy();
  });

  it("settles back on the error, without trying again by itself, when the patch still fails", () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    let draws = 0;
    const Broken = () => {
      draws += 1;
      throw new Error("still broken");
    };
    const onRetry = vi.fn();
    render(
      <PatchBoundary patch="same" onRetry={onRetry}>
        <Broken />
      </PatchBoundary>,
    );
    const before = draws;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(screen.getByText(/still broken/)).toBeTruthy();
    expect(onRetry).toHaveBeenCalledOnce();
    // React draws a throwing child twice (once more to recover) per attempt; a loop would keep going.
    expect(draws - before).toBeLessThanOrEqual(2);
  });
});
