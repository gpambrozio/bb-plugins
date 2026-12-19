// @vitest-environment jsdom
/** A clamped text is measured again when only its label changes, since the label is drawn in the box. */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ClampedText } from "./clamped-text";

/** jsdom lays nothing out: a box past 100 characters reports four lines (80 px) in a three-line (60 px) box. */
let restore: () => void = () => undefined;
beforeEach(() => {
  const scroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollHeight");
  const client = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight");
  Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
    configurable: true,
    get(this: HTMLElement) {
      return (this.textContent ?? "").length > 100 ? 80 : 60;
    },
  });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => 60 });
  restore = () => {
    if (scroll !== undefined) Object.defineProperty(HTMLElement.prototype, "scrollHeight", scroll);
    if (client !== undefined) Object.defineProperty(HTMLElement.prototype, "clientHeight", client);
  };
});
afterEach(() => {
  cleanup();
  restore();
});

/** A hold that fits after "Held: " (98 characters) and not after "Captain's call: " (108). */
const HOLD = "q".repeat(92);

function Hold({ label }: { label: string }) {
  return (
    <ClampedText text={HOLD} label={label}>
      <span>{label}: </span>
      {HOLD}
    </ClampedText>
  );
}

describe("ClampedText", () => {
  it("offers Show more when a longer label pushes the text past its lines, and drops it for a shorter one", () => {
    const view = render(<Hold label="Held" />);
    expect(screen.queryByRole("button")).toBeNull();

    view.rerender(<Hold label="Captain's call" />);
    expect(screen.getByRole("button", { name: "Show all of the Captain's call" })).toBeTruthy();

    view.rerender(<Hold label="Held" />);
    expect(screen.queryByRole("button")).toBeNull();
  });
});
