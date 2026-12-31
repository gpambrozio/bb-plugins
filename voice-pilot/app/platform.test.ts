// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";

import { stopsWhenHidden, windowClient } from "./platform";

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

  it("stops when it leaves the screen in bb's phone app, and in a browser on a phone or a tablet, and nowhere else", () => {
    const as = (userAgent: string, touches = 0): void => {
      Object.defineProperty(navigator, "userAgent", { value: userAgent, configurable: true });
      Object.defineProperty(navigator, "maxTouchPoints", { value: touches, configurable: true });
    };
    as("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/159.0.0.0 Safari/537.36");
    expect(stopsWhenHidden("phone")).toBe(true);
    expect(stopsWhenHidden("desktop")).toBe(false);
    expect(stopsWhenHidden("browser")).toBe(false);
    as("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1", 5);
    expect(stopsWhenHidden("browser")).toBe(true);
    as("Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/159.0.0.0 Mobile Safari/537.36", 5);
    expect(stopsWhenHidden("browser")).toBe(true);
    // A tablet that calls itself a Mac still has a touch screen.
    as("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15", 5);
    expect(stopsWhenHidden("browser")).toBe(true);
  });

  it("is a browser tab where neither is, and where bb's own object has no native bridge", () => {
    expect(windowClient()).toBe("browser");
    (window as Shells).bb = {};
    expect(windowClient()).toBe("browser");
  });
});
