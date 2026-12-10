import { describe, expect, it } from "vitest";

import { LANE_GAP, laneGeometry, MIN_LANE_HEIGHT, railPlacement } from "./placement";

const unfolded = (buttonCount: number, viewportHeight = 669) =>
  railPlacement({ insets: { top: 0, right: 85, bottom: 21, left: 0 }, viewportHeight, cameraClearance: undefined, defaultClearance: 110, buttonCount });

describe("laneGeometry", () => {
  it("spans from the top of the screen to just above the column of buttons, whatever the camera gap", () => {
    const placement = unfolded(3);
    expect(laneGeometry(placement, 3, 669)).toEqual({ top: 0, bottom: 21 + 8 + 3 * 48 + 2 * 6 + LANE_GAP });
  });

  it("is absent where the rail is", () => {
    expect(laneGeometry(null, 3, 669)).toBeNull();
  });

  it("is absent when too short to drag in", () => {
    // A short window, no camera gap and four buttons: the column fits, but leaves under 64 pt above it.
    const placement = railPlacement({ insets: { top: 0, right: 85, bottom: 21, left: 0 }, viewportHeight: 300, cameraClearance: 0, defaultClearance: 110, buttonCount: 4 });
    expect(placement).not.toBeNull();
    const height = 300 - (21 + 8 + 4 * 48 + 3 * 6 + LANE_GAP);
    expect(height).toBeLessThan(MIN_LANE_HEIGHT);
    expect(laneGeometry(placement, 4, 300)).toBeNull();
    expect(laneGeometry(placement, 3, 300)).not.toBeNull();
  });
});
