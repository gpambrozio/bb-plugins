// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { DOUBLE_TAP_MS, nextTap, releaseSpeed, ScrollLane, scrollTarget, STALE_MS, type Sample } from "./scroll-lane";

// The unfolded Duo: 951 × 669, the strip the right 85 pt.
const WIDTH = 951;
const HEIGHT = 669;
const STRIP = 85;

function setBox(element: Element, left: number, top: number, width: number, height: number): void {
  element.getBoundingClientRect = () => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) });
}

/** A scrollable element: `content` px of content in a `height` px box, scrolled to `scrollTop`. */
function scroller(box: [number, number, number, number], content: number, scrollTop = 0): HTMLElement {
  const element = document.createElement("div");
  element.style.overflowY = "auto";
  setBox(element, ...box);
  Object.defineProperty(element, "clientHeight", { configurable: true, value: box[3] });
  Object.defineProperty(element, "scrollHeight", { configurable: true, value: content });
  let top = scrollTop;
  Object.defineProperty(element, "scrollTop", {
    configurable: true,
    get: () => top,
    set: (value: number) => {
      top = Math.max(0, Math.min(content - box[3], value));
    },
  });
  document.body.appendChild(element);
  return element;
}

beforeEach(() => {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: WIDTH });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: HEIGHT });
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
  delete (document as { elementsFromPoint?: unknown }).elementsFromPoint;
});

describe("releaseSpeed", () => {
  it("flings at the speed of the last movement when the finger lifts while moving", () => {
    // 100 px up in 20 ms, lifted right away: scrolls down the thread at 5 px/ms.
    const samples: Sample[] = [
      { t: 0, y: 400 },
      { t: 10, y: 350 },
      { t: 20, y: 300 },
    ];
    expect(releaseSpeed(samples, 25)).toBeCloseTo(5);
  });

  it("does not fling after a drag, a hold and a lift", () => {
    // The same drag, then a second of holding still before lifting: a deliberate stop.
    const samples: Sample[] = [
      { t: 0, y: 400 },
      { t: 10, y: 350 },
      { t: 20, y: 300 },
    ];
    expect(releaseSpeed(samples, 1020)).toBe(0);
    expect(releaseSpeed(samples, 20 + STALE_MS + 1)).toBe(0);
  });

  it("counts only the movement just before the lift", () => {
    // Fast at first, then slow for the last 100 ms: the slow part decides.
    const samples: Sample[] = [
      { t: 0, y: 600 },
      { t: 10, y: 400 },
      { t: 200, y: 390 },
      { t: 250, y: 385 },
      { t: 300, y: 380 },
    ];
    expect(releaseSpeed(samples, 300)).toBeCloseTo(0.1);
  });

  it("is zero with a single sample", () => {
    expect(releaseSpeed([{ t: 0, y: 100 }], 0)).toBe(0);
  });
});

describe("nextTap", () => {
  it("jumps on two taps within the window", () => {
    const first = nextTap(null, "tap", 1000);
    expect(first).toEqual({ jump: false, pendingTapAt: 1000 });
    expect(nextTap(first.pendingTapAt, "tap", 1000 + DOUBLE_TAP_MS - 1)).toEqual({ jump: true, pendingTapAt: null });
  });

  it("does not jump on two taps further apart", () => {
    expect(nextTap(1000, "tap", 1000 + DOUBLE_TAP_MS)).toEqual({ jump: false, pendingTapAt: 1000 + DOUBLE_TAP_MS });
  });

  it("never jumps or primes a tap on a cancelled contact", () => {
    expect(nextTap(1000, "cancel", 1100)).toEqual({ jump: false, pendingTapAt: null });
    expect(nextTap(null, "cancel", 1100)).toEqual({ jump: false, pendingTapAt: null });
    // A cancel between two taps breaks the pair.
    const afterCancel = nextTap(nextTap(1000, "cancel", 1050).pendingTapAt, "tap", 1100);
    expect(afterCancel.jump).toBe(false);
  });

  it("clears the pending tap on a drag", () => {
    expect(nextTap(1000, "drag", 1100)).toEqual({ jump: false, pendingTapAt: null });
  });
});

describe("scrollTarget", () => {
  const lane = () => {
    const element = document.createElement("div");
    document.body.appendChild(element);
    return element;
  };

  it("prefers bb's page viewport over the pane beside the strip", () => {
    const timeline = scroller([320, 48, 330, 600], 6000);
    timeline.setAttribute("data-page-scroll-viewport", "");
    const files = scroller([736, 81, 130, 588], 2000);
    document.elementsFromPoint = () => [files];
    expect(scrollTarget(lane(), "right", STRIP, 300)).toBe(timeline);
  });

  it("falls back to what scrolls beside the strip when bb shows no page viewport", () => {
    const files = scroller([736, 81, 130, 588], 2000);
    const inner = document.createElement("p");
    files.appendChild(inner);
    document.elementsFromPoint = () => [inner, files];
    expect(scrollTarget(lane(), "right", STRIP, 300)).toBe(files);
  });

  it("skips a page viewport that is off screen or does not scroll, and takes the largest that does", () => {
    const offScreen = scroller([-900, 48, 330, 600], 6000);
    offScreen.setAttribute("data-page-scroll-viewport", "");
    const short = scroller([0, 48, 600, 600], 600);
    short.setAttribute("data-page-scroll-viewport", "");
    const small = scroller([0, 48, 200, 300], 3000);
    small.setAttribute("data-page-scroll-viewport", "");
    const large = scroller([200, 48, 400, 600], 3000);
    large.setAttribute("data-page-scroll-viewport", "");
    document.elementsFromPoint = () => [];
    expect(scrollTarget(lane(), "right", STRIP, 300)).toBe(large);
  });
});

describe("ScrollLane", () => {
  function setup() {
    const timeline = scroller([320, 48, 330, 600], 10000, 4000);
    timeline.setAttribute("data-page-scroll-viewport", "");
    document.elementsFromPoint = () => [];
    render(<ScrollLane side="right" width={STRIP} geometry={{ top: 0, bottom: 200 }} covered={false} />);
    const laneElement = screen.getByTestId("duo-rail-scroll-lane");
    return { timeline, laneElement };
  }

  const tap = (element: HTMLElement, pointerId: number, y = 200) => {
    fireEvent.pointerDown(element, { pointerId, clientY: y });
    fireEvent.pointerUp(element, { pointerId, clientY: y });
  };

  it("is marked by a faint line", () => {
    setup();
    expect(screen.getByTestId("duo-rail-scroll-track")).toBeTruthy();
  });

  it("scrolls the thread with the finger and announces each step as a wheel", () => {
    const { timeline, laneElement } = setup();
    const wheels: number[] = [];
    timeline.addEventListener("wheel", (event) => wheels.push(event.deltaY));
    fireEvent.pointerDown(laneElement, { pointerId: 1, clientY: 200 });
    fireEvent.pointerMove(laneElement, { pointerId: 1, clientY: 260 });
    expect(timeline.scrollTop).toBe(3940);
    expect(wheels).toEqual([-60]);
    fireEvent.pointerCancel(laneElement, { pointerId: 1, clientY: 260 });
  });

  it("jumps to the newest message on a double tap", () => {
    const { timeline, laneElement } = setup();
    tap(laneElement, 1);
    tap(laneElement, 2);
    expect(timeline.scrollTop).toBe(10000 - 600);
  });

  it("does not jump when the second contact is cancelled", () => {
    const { timeline, laneElement } = setup();
    tap(laneElement, 1);
    fireEvent.pointerDown(laneElement, { pointerId: 2, clientY: 200 });
    fireEvent.pointerCancel(laneElement, { pointerId: 2, clientY: 200 });
    expect(timeline.scrollTop).toBe(4000);
    // Nor does the cancel prime the tap after it.
    tap(laneElement, 3);
    expect(timeline.scrollTop).toBe(4000);
  });
});
