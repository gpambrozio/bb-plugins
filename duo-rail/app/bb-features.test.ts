import { describe, expect, it } from "vitest";

import { detectFeatures } from "./bb-features";

const on051 = { app: { experimental_useThreadRequests: () => ({}) }, navigate: { experimental_toSettings: () => {} }, sdk: {}, deviceSignIn: false };
/** The SDK area bb's Devices settings are built on, new in bb 0.52. */
const withAccess = { experimental_access: {} as never };

describe("detectFeatures", () => {
  it("finds bb 0.51's Settings route and thread flows", () => {
    expect(detectFeatures(on051)).toEqual({ settings: true, threadRequests: true, devicesSettings: false });
  });

  it("finds neither on an older bb, whose builder compiles the missing export to undefined", () => {
    expect(detectFeatures({ app: { experimental_useThreadRequests: undefined }, navigate: {}, sdk: {}, deviceSignIn: false })).toEqual({
      settings: false,
      threadRequests: false,
      devicesSettings: false,
    });
  });

  it("finds bb 0.52's Devices settings only while bb's device sign-in experiment is on", () => {
    expect(detectFeatures({ ...on051, sdk: withAccess, deviceSignIn: true }).devicesSettings).toBe(true);
    expect(detectFeatures({ ...on051, sdk: withAccess, deviceSignIn: false }).devicesSettings).toBe(false);
  });

  it("does not take bb 0.51's experiment of the same name for the section", () => {
    expect(detectFeatures({ ...on051, deviceSignIn: true }).devicesSettings).toBe(false);
  });
});
