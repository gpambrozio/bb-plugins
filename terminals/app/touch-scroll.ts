/**
 * Scrolling a terminal with a finger. xterm 6 replaced the native scrolling
 * `.xterm-viewport` of xterm 5 with VS Code's scrollable element, which
 * scrolls on a wheel or a scrollbar drag only, and installs no touch handling
 * of its own: on a phone, a finger dragged over the terminal moved nothing.
 *
 * `followTouchScroll` turns a one-finger vertical drag into distances (and a
 * flick into a slowing glide afterwards); `terminalScroller` applies them as
 * a mouse wheel would: the scrollback moves, and a program on the alternate
 * screen or one that reads the mouse gets a wheel notch per row.
 *
 * A tap is left alone (it focuses the terminal and brings up the keyboard),
 * and so are sideways swipes and two fingers. Desktop never sees a touch
 * event, so its wheel and selection are untouched.
 *
 * The element's `touch-action` keeps vertical panning from the browser from
 * the first touch: iOS hands a gesture to native panning (of the page, or of
 * the visual viewport while the keyboard is up) once its first touchmove goes
 * unprevented, and a slow drag's first move is still inside the slop.
 */
import type { Terminal } from "@xterm/xterm";

/** How far a finger moves before it is a drag rather than a tap. */
const SLOP_PX = 10;
/** The stretch of the drag, before the finger lifts, whose speed a flick keeps. */
const VELOCITY_WINDOW_MS = 100;
/** Slower than this (pixels per millisecond) at the lift, the drag stops where it is. */
const MIN_FLING_SPEED = 0.3;
const MAX_FLING_SPEED = 6;
/** How much of its speed a glide keeps per 16 ms frame. */
const FLING_DECAY = 0.95;
const STOP_SPEED = 0.05;
/**
 * A longer wait for a frame means frames were paused (the page was hidden or
 * the phone slept): the glide ends there rather than catching up the whole
 * wait at its old speed, which would jump thousands of rows, or send as many
 * keys to a program on the alternate screen.
 */
const MAX_FRAME_GAP_MS = 100;
/** The browser pans sideways and zooms; vertical drags are ours. Not every browser knows `pinch-zoom`. */
const TOUCH_ACTIONS = ["pan-x", "pan-x pinch-zoom"];

export interface TouchScrollClock {
  now(): number;
  frame(callback: () => void): number;
  cancelFrame(id: number): void;
}

const browserClock: TouchScrollClock = {
  now: () => performance.now(),
  frame: (callback) => requestAnimationFrame(() => callback()),
  cancelFrame: (id) => cancelAnimationFrame(id),
};

export interface TouchPoint {
  clientX: number;
  clientY: number;
}

/** Positive pixels scroll towards the newest output (the finger moved up), as a wheel's `deltaY`. */
export type ScrollBy = (pixels: number, point: TouchPoint) => void;

interface Drag {
  startX: number;
  startY: number;
  lastY: number;
  point: TouchPoint;
  axis: "undecided" | "vertical" | "horizontal";
  samples: { time: number; y: number }[];
}

function firstTouch(event: Event): TouchPoint | null {
  const touches = (event as TouchEvent).touches;
  if (touches === undefined || touches.length !== 1) return null;
  const { clientX, clientY } = touches[0]!;
  return { clientX, clientY };
}

function touchCount(event: Event): number {
  return (event as TouchEvent).touches?.length ?? 0;
}

export interface TouchScrollHandle {
  /** Ends a glide in progress, as when the terminal leaves the screen. */
  stop(): void;
  dispose(): void;
}

/** Follows one-finger vertical drags over `element` and hands their distances to `scrollBy`. */
export function followTouchScroll(
  element: HTMLElement,
  scrollBy: ScrollBy,
  clock: TouchScrollClock = browserClock,
): TouchScrollHandle {
  let drag: Drag | null = null;
  let fling: number | null = null;

  function stopFling(): boolean {
    if (fling === null) return false;
    clock.cancelFrame(fling);
    fling = null;
    return true;
  }

  function startFling(speed: number, point: TouchPoint): void {
    let velocity = Math.max(-MAX_FLING_SPEED, Math.min(MAX_FLING_SPEED, speed));
    let last = clock.now();
    const step = () => {
      const now = clock.now();
      const elapsed = now - last;
      last = now;
      if (!(elapsed >= 0 && elapsed <= MAX_FRAME_GAP_MS)) {
        fling = null;
        return;
      }
      scrollBy(velocity * elapsed, point);
      velocity *= FLING_DECAY ** (elapsed / 16);
      fling = Math.abs(velocity) < STOP_SPEED ? null : clock.frame(step);
    };
    fling = clock.frame(step);
  }

  const onStart = (event: Event) => {
    // A touch that stops a glide only stops it, as in a native scroll view: it is no tap.
    if (stopFling() && event.cancelable) event.preventDefault();
    const point = firstTouch(event);
    drag =
      point === null
        ? null
        : {
            startX: point.clientX,
            startY: point.clientY,
            lastY: point.clientY,
            point,
            axis: "undecided",
            samples: [{ time: clock.now(), y: point.clientY }],
          };
  };

  const onMove = (event: Event) => {
    const point = firstTouch(event);
    if (drag === null || point === null) {
      drag = null;
      return;
    }
    if (drag.axis === "undecided") {
      const dx = Math.abs(point.clientX - drag.startX);
      const dy = Math.abs(point.clientY - drag.startY);
      if (Math.max(dx, dy) < SLOP_PX) return;
      drag.axis = dy >= dx ? "vertical" : "horizontal";
    }
    if (drag.axis !== "vertical") return;
    // Ours now: keep the page from panning or bouncing under it.
    if (event.cancelable) event.preventDefault();
    const now = clock.now();
    drag.samples.push({ time: now, y: point.clientY });
    while (drag.samples.length > 2 && now - drag.samples[0]!.time > VELOCITY_WINDOW_MS) drag.samples.shift();
    const pixels = drag.lastY - point.clientY;
    drag.lastY = point.clientY;
    drag.point = point;
    if (pixels !== 0) scrollBy(pixels, point);
  };

  const onEnd = (event: Event) => {
    const ended = drag;
    drag = null;
    if (ended === null || ended.axis !== "vertical" || event.type !== "touchend" || touchCount(event) !== 0) return;
    const now = clock.now();
    const recent = ended.samples.filter((sample) => now - sample.time <= VELOCITY_WINDOW_MS);
    if (recent.length < 2) return;
    const first = recent[0]!;
    const last = recent[recent.length - 1]!;
    const elapsed = last.time - first.time;
    if (elapsed <= 0) return;
    const speed = (first.y - last.y) / elapsed;
    if (Math.abs(speed) >= MIN_FLING_SPEED) startFling(speed, ended.point);
  };

  const onVisibility = () => {
    if (element.ownerDocument.visibilityState === "hidden") stopFling();
  };

  const touchAction = element.style.touchAction;
  // Assigned in turn: a browser that rejects the second keeps the first.
  for (const value of TOUCH_ACTIONS) element.style.touchAction = value;
  element.addEventListener("touchstart", onStart, { passive: false });
  element.addEventListener("touchmove", onMove, { passive: false });
  element.addEventListener("touchend", onEnd);
  element.addEventListener("touchcancel", onEnd);
  element.ownerDocument.addEventListener("visibilitychange", onVisibility);
  return {
    stop() {
      stopFling();
      drag = null;
    },
    dispose() {
      stopFling();
      drag = null;
      element.style.touchAction = touchAction;
      element.removeEventListener("touchstart", onStart);
      element.removeEventListener("touchmove", onMove);
      element.removeEventListener("touchend", onEnd);
      element.removeEventListener("touchcancel", onEnd);
      element.ownerDocument.removeEventListener("visibilitychange", onVisibility);
    },
  };
}

/** What `terminalScroller` needs of an xterm. */
export interface ScrollableTerminal {
  readonly buffer: { readonly active: { readonly type: "normal" | "alternate" } };
  readonly modes: { readonly mouseTrackingMode: string };
  scrollLines(amount: number): void;
}

export interface TerminalScrollerOptions {
  /** One row's height on screen, in CSS pixels; 0 while the terminal has no size. */
  cellHeight(): number;
  /** Where xterm listens for the wheel (its `.xterm-screen`), or null. */
  wheelTarget(): Element | null;
  dispatchWheel?(event: WheelEvent, target: Element): void;
}

/**
 * Scrolls `term` by pixels, a row at a time, keeping what is left over for the
 * next call. The scrollback moves through `scrollLines`: a constructed wheel
 * event does not move xterm 6's viewport, which reads the deprecated
 * `wheelDeltaY` that browsers fill in their own way for one. A program on the
 * alternate screen, or one that reads the mouse, gets a one-line wheel event
 * per row instead, which xterm turns into arrow keys or a mouse report from
 * `deltaY` alone, exactly as for a wheel.
 */
export function terminalScroller(term: ScrollableTerminal, options: TerminalScrollerOptions): ScrollBy {
  const dispatchWheel = options.dispatchWheel ?? ((event, target) => target.dispatchEvent(event));
  let pending = 0;
  return (pixels, point) => {
    const height = options.cellHeight();
    if (!(height > 0)) {
      pending = 0;
      return;
    }
    pending += pixels;
    const rows = Math.trunc(pending / height);
    if (rows === 0) return;
    pending -= rows * height;
    if (term.buffer.active.type === "normal" && term.modes.mouseTrackingMode === "none") {
      term.scrollLines(rows);
      return;
    }
    const target = options.wheelTarget();
    if (target === null) return;
    for (let row = 0; row < Math.abs(rows); row += 1) {
      dispatchWheel(
        new WheelEvent("wheel", {
          deltaY: Math.sign(rows),
          deltaMode: WheelEvent.DOM_DELTA_LINE,
          clientX: point.clientX,
          clientY: point.clientY,
          bubbles: true,
          cancelable: true,
        }),
        target,
      );
    }
  };
}

/**
 * Lets a finger scroll an xterm opened in `host`. Install it right after
 * `terminal.open()`. It listens on `host`, not on xterm's own element, which
 * is only as tall as its rows: a touch in the strip a fitted terminal leaves
 * below its last row scrolls too.
 */
export function scrollTerminalByTouch(term: Terminal, host: HTMLElement): TouchScrollHandle {
  const screen = () => term.element?.querySelector(".xterm-screen") ?? null;
  return followTouchScroll(
    host,
    terminalScroller(term, {
      cellHeight() {
        const height = screen()?.getBoundingClientRect().height ?? 0;
        return term.rows > 0 ? height / term.rows : 0;
      },
      wheelTarget: screen,
    }),
  );
}
