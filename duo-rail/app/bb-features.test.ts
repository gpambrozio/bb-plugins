import { describe, expect, it } from "vitest";

import { detectFeatures } from "./bb-features";

describe("detectFeatures", () => {
  it("finds bb 0.51's Settings route and thread flows", () => {
    expect(detectFeatures({ app: { experimental_useThreadRequests: () => ({}) }, navigate: { experimental_toSettings: () => {} } })).toEqual({
      settings: true,
      threadRequests: true,
    });
  });

  it("finds neither on an older bb, whose builder compiles the missing export to undefined", () => {
    expect(detectFeatures({ app: { experimental_useThreadRequests: undefined }, navigate: {} })).toEqual({ settings: false, threadRequests: false });
  });
});
