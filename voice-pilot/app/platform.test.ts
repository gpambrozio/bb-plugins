// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";

import { windowClient } from "./platform";

type Shells = { bbDesktop?: unknown; bb?: unknown };

describe("which bb client a window runs in", () => {
  afterEach(() => {
    delete (window as Shells).bbDesktop;
    delete (window as Shells).bb;
  });

  it("is the desktop app where the desktop shell is", () => {
    (window as Shells).bbDesktop = {};
    expect(windowClient()).toBe("desktop");
  });

  it("is the phone app where the native bridge is", () => {
    (window as Shells).bb = { native: {} };
    expect(windowClient()).toBe("phone");
  });

  it("is a browser tab where neither is, and where bb's own object has no native bridge", () => {
    expect(windowClient()).toBe("browser");
    (window as Shells).bb = {};
    expect(windowClient()).toBe("browser");
  });
});
