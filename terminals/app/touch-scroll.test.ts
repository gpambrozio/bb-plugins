// @vitest-environment jsdom
/**
 * Touch scrolling. xterm 6's viewport scrolls on a wheel or its scrollbar
 * only: a finger dragged over a terminal on a phone moved nothing. These
 * drive the gesture with touch events and a manual clock, and the terminal
 * side against the real xterm package (no layout needed for its buffer).
 */
import { Terminal } from "@xterm/xterm";
import { afterEach, describe, expect, it } from "vitest";

import { followTouchScroll, terminalScroller, type ScrollBy, type TouchScrollClock } from "./touch-scroll";

type Point = { clientX: number; clientY: number };

/** A clock whose frames run only when the test says. */
function manualClock() {
  let time = 0;
  let next = 1;
  const frames = new Map<number, () => void>();
  const clock: TouchScrollClock = {
    now: () => time,
    frame(callback) {
      const id = next++;
      frames.set(id, callback);
      return id;
    },
    cancelFrame: (id) => void frames.delete(id),
  };
  return {
    clock,
    advance(ms: number) {
      time += ms;
    },
    /** Runs one frame `ms` after the last; false when none was asked for. */
    runFrame(ms = 16): boolean {
      time += ms;
      const pending = [...frames.values()];
      frames.clear();
      for (const callback of pending) callback();
      return pending.length > 0;
    },
    pendingFrames: () => frames.size,
  };
}

function touch(element: HTMLElement, type: string, points: Point[]): Event {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "touches", { value: type === "touchend" || type === "touchcancel" ? [] : points });
  Object.defineProperty(event, "changedTouches", { value: points });
  element.dispatchEvent(event);
  return event;
}

const at = (clientY: number, clientX = 100): Point => ({ clientX, clientY });

function setUp(scrollBy?: ScrollBy) {
  const element = document.createElement("div");
  document.body.appendChild(element);
  const time = manualClock();
  const scrolled: number[] = [];
  const follower = followTouchScroll(
    element,
    (pixels, point) => {
      scrolled.push(pixels);
      scrollBy?.(pixels, point);
    },
    time.clock,
  );
  const total = () => scrolled.reduce((sum, pixels) => sum + pixels, 0);
  return { element, time, scrolled, follower, total };
}

/** One finger from `from` to `to`, in `steps` moves `stepMs` apart; returns the move events. */
function drag(setup: ReturnType<typeof setUp>, from: number, to: number, { steps = 10, stepMs = 16, lift = true, clientX = 100 } = {}) {
  const { element, time } = setup;
  const moves: Event[] = [];
  touch(element, "touchstart", [at(from, clientX)]);
  for (let step = 1; step <= steps; step += 1) {
    time.advance(stepMs);
    moves.push(touch(element, "touchmove", [at(from + ((to - from) * step) / steps, clientX)]));
  }
  if (lift) touch(element, "touchend", [at(to, clientX)]);
  return moves;
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("a finger dragged over the terminal", () => {
  it("scrolls by as far as the finger moved, back into the scrollback when it moves down", () => {
    const setup = setUp();
    const moves = drag(setup, 200, 370, { stepMs: 100 });
    // A slow drag: no fling after it.
    while (setup.time.runFrame()) {}
    expect(setup.total()).toBe(-170);
    expect(moves.every((move) => move.defaultPrevented)).toBe(true);
  });

  it("scrolls towards the newest output when it moves up", () => {
    const setup = setUp();
    drag(setup, 400, 300, { stepMs: 100 });
    while (setup.time.runFrame()) {}
    expect(setup.total()).toBe(100);
  });

  it("leaves a tap alone, so tapping still focuses the terminal and brings up the keyboard", () => {
    const setup = setUp();
    const start = touch(setup.element, "touchstart", [at(200)]);
    const move = touch(setup.element, "touchmove", [at(204)]);
    touch(setup.element, "touchend", [at(204)]);
    expect(setup.scrolled).toEqual([]);
    expect(start.defaultPrevented).toBe(false);
    expect(move.defaultPrevented).toBe(false);
  });

  it("leaves a sideways swipe to the page", () => {
    const setup = setUp();
    const { element } = setup;
    touch(element, "touchstart", [at(200, 100)]);
    const moves = [touch(element, "touchmove", [at(203, 140)]), touch(element, "touchmove", [at(230, 200)])];
    touch(element, "touchend", [at(230, 200)]);
    expect(setup.scrolled).toEqual([]);
    expect(moves.some((move) => move.defaultPrevented)).toBe(false);
  });

  it("leaves two fingers alone", () => {
    const setup = setUp();
    const { element } = setup;
    touch(element, "touchstart", [at(200), at(200, 200)]);
    const move = touch(element, "touchmove", [at(300), at(300, 200)]);
    touch(element, "touchend", []);
    expect(setup.scrolled).toEqual([]);
    expect(move.defaultPrevented).toBe(false);
  });

  it("keeps going after a flick, slowing down until it stops", () => {
    const setup = setUp();
    drag(setup, 600, 300, { steps: 6, stepMs: 16 });
    const atRelease = setup.total();
    expect(atRelease).toBe(300);
    const steps: number[] = [];
    let frames = 0;
    while (setup.time.runFrame()) {
      frames += 1;
      steps.push(setup.scrolled.at(-1)!);
      if (frames > 1000) throw new Error("the fling never stopped");
    }
    expect(setup.total()).toBeGreaterThan(atRelease + 300);
    expect(steps.every((pixels) => pixels > 0)).toBe(true);
    expect(steps[steps.length - 1]).toBeLessThan(steps[0]);
  });

  it("does not keep going when the finger rested before it lifted", () => {
    const setup = setUp();
    drag(setup, 600, 300, { steps: 6, stepMs: 16, lift: false });
    setup.time.advance(300);
    touch(setup.element, "touchend", [at(300)]);
    expect(setup.time.pendingFrames()).toBe(0);
    expect(setup.total()).toBe(300);
  });

  it("stops a flick at the next touch, and that touch is not a tap", () => {
    const setup = setUp();
    drag(setup, 600, 300, { steps: 6, stepMs: 16 });
    setup.time.runFrame();
    const before = setup.total();
    const stop = touch(setup.element, "touchstart", [at(400)]);
    expect(stop.defaultPrevented).toBe(true);
    expect(setup.time.runFrame()).toBe(false);
    touch(setup.element, "touchend", [at(400)]);
    expect(setup.total()).toBe(before);
    // The touch after that is a tap again.
    expect(touch(setup.element, "touchstart", [at(400)]).defaultPrevented).toBe(false);
  });

  it("stops listening and stops a flick when disposed", () => {
    const setup = setUp();
    drag(setup, 600, 300, { steps: 6, stepMs: 16 });
    setup.follower.dispose();
    expect(setup.time.pendingFrames()).toBe(0);
    const count = setup.scrolled.length;
    drag(setup, 200, 400);
    expect(setup.scrolled.length).toBe(count);
    expect(setup.element.style.touchAction).toBe("");
  });

  it("keeps vertical panning from the browser from the first touch, so a slow drag's first small move cannot start a page pan", () => {
    const setup = setUp();
    // iOS gives the gesture to native panning when its first touchmove goes
    // unprevented; inside the slop it is, so the element must not allow a
    // vertical pan at all. Sideways panning and zooming stay the browser's.
    expect(setup.element.style.touchAction).toBe("pan-x pinch-zoom");
    const { element, time } = setup;
    touch(element, "touchstart", [at(200)]);
    time.advance(100);
    const first = touch(element, "touchmove", [at(204)]);
    expect(first.defaultPrevented).toBe(false);
    expect(setup.scrolled).toEqual([]);
    const later: Event[] = [];
    for (let y = 220; y <= 300; y += 20) {
      time.advance(100);
      later.push(touch(element, "touchmove", [at(y)]));
    }
    touch(element, "touchend", [at(300)]);
    while (setup.time.runFrame()) {}
    // The terminal still takes the whole drag, the move inside the slop included.
    expect(setup.total()).toBe(-100);
    expect(later.every((move) => move.defaultPrevented)).toBe(true);
  });

  it("ends a flick rather than catching up when frames were paused (a hidden page, a sleeping phone)", () => {
    const setup = setUp();
    drag(setup, 600, 300, { steps: 6, stepMs: 16 });
    setup.time.runFrame();
    const before = setup.total();
    expect(setup.time.runFrame(30_000)).toBe(true);
    expect(setup.total()).toBe(before);
    expect(setup.time.pendingFrames()).toBe(0);
  });

  it("ends a flick when the page is hidden", () => {
    const setup = setUp();
    drag(setup, 600, 300, { steps: 6, stepMs: 16 });
    expect(setup.time.pendingFrames()).toBe(1);
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    try {
      document.dispatchEvent(new Event("visibilitychange"));
    } finally {
      delete (document as { visibilityState?: string }).visibilityState;
    }
    expect(setup.time.pendingFrames()).toBe(0);
  });

  it("ends a flick when told to stop, and still follows the next drag", () => {
    const setup = setUp();
    drag(setup, 600, 300, { steps: 6, stepMs: 16 });
    setup.follower.stop();
    expect(setup.time.pendingFrames()).toBe(0);
    const before = setup.total();
    drag(setup, 200, 300, { stepMs: 100 });
    expect(setup.total()).toBe(before - 100);
  });
});

const write = (term: Terminal, text: string) => new Promise<void>((resolve) => term.write(text, resolve));
const lines = (count: number) => Array.from({ length: count }, (_, index) => `line${index}\r\n`).join("");
const CELL = 17;

async function terminalWithScrollback() {
  const term = new Terminal({ rows: 10, cols: 20, scrollback: 1000 });
  await write(term, lines(100));
  return term;
}

describe("scrolling the terminal by a finger's distance", () => {
  it("moves the scrollback a line per row of height", async () => {
    const term = await terminalWithScrollback();
    const bottom = term.buffer.active.viewportY;
    const wheel: WheelEvent[] = [];
    const scroll = terminalScroller(term, { cellHeight: () => CELL, wheelTarget: () => null, dispatchWheel: (event) => wheel.push(event) });
    scroll(-10 * CELL, at(50));
    expect(term.buffer.active.viewportY).toBe(bottom - 10);
    scroll(4 * CELL, at(50));
    expect(term.buffer.active.viewportY).toBe(bottom - 6);
    expect(wheel).toEqual([]);
    term.dispose();
  });

  it("keeps the part of a row a short move did not cover for the next one", async () => {
    const term = await terminalWithScrollback();
    const bottom = term.buffer.active.viewportY;
    const scroll = terminalScroller(term, { cellHeight: () => CELL, wheelTarget: () => null, dispatchWheel: () => {} });
    scroll(-10, at(50));
    expect(term.buffer.active.viewportY).toBe(bottom);
    scroll(-10, at(50));
    expect(term.buffer.active.viewportY).toBe(bottom - 1);
    term.dispose();
  });

  it("turns rows into wheel notches for a program on the alternate screen (less, vim)", async () => {
    const term = await terminalWithScrollback();
    await write(term, "\x1b[?1049h");
    const target = document.createElement("div");
    const wheel: WheelEvent[] = [];
    const scroll = terminalScroller(term, { cellHeight: () => CELL, wheelTarget: () => target, dispatchWheel: (event, to) => {
      expect(to).toBe(target);
      wheel.push(event);
    } });
    scroll(-2 * CELL - 5, at(50, 60));
    expect(wheel.map((event) => [event.deltaY, event.deltaMode, event.clientX, event.clientY])).toEqual([
      [-1, WheelEvent.DOM_DELTA_LINE, 60, 50],
      [-1, WheelEvent.DOM_DELTA_LINE, 60, 50],
    ]);
    term.dispose();
  });

  it("turns rows into wheel notches for a program that reads the mouse", async () => {
    const term = await terminalWithScrollback();
    await write(term, "\x1b[?1000h");
    const wheel: WheelEvent[] = [];
    const bottom = term.buffer.active.viewportY;
    const scroll = terminalScroller(term, { cellHeight: () => CELL, wheelTarget: () => document.body, dispatchWheel: (event) => wheel.push(event) });
    scroll(CELL, at(50));
    expect(wheel.map((event) => event.deltaY)).toEqual([1]);
    expect(term.buffer.active.viewportY).toBe(bottom);
    term.dispose();
  });

  it("sends a program on the alternate screen no burst of keys after frames were paused mid-flick", async () => {
    const term = await terminalWithScrollback();
    await write(term, "\x1b[?1049h");
    const wheel: WheelEvent[] = [];
    const setup = setUp(
      terminalScroller(term, { cellHeight: () => CELL, wheelTarget: () => document.body, dispatchWheel: (event) => wheel.push(event) }),
    );
    drag(setup, 600, 300, { steps: 6, stepMs: 16 });
    setup.time.runFrame();
    const before = wheel.length;
    setup.time.runFrame(30_000);
    expect(wheel.length).toBe(before);
    // Everything the flick sent, before the pause: its drag and one frame, nowhere near 30 s of glide.
    expect(wheel.length).toBeLessThan(25);
    expect(setup.time.pendingFrames()).toBe(0);
    term.dispose();
  });

  it("does nothing before the terminal has a size on screen", async () => {
    const term = await terminalWithScrollback();
    const bottom = term.buffer.active.viewportY;
    const scroll = terminalScroller(term, { cellHeight: () => 0, wheelTarget: () => null, dispatchWheel: () => {} });
    scroll(-100, at(50));
    expect(term.buffer.active.viewportY).toBe(bottom);
    term.dispose();
  });
});
