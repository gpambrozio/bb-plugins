// The scroll lane: the strip from the top of the screen down to just above the buttons, turned into a place
// to scroll from. A finger dragged there scrolls the thread, with momentum on release, so the thumb can rest
// on the strip and not on the messages. A faint line marks the lane; while the thread moves, a marker on it
// shows where you are. A double tap jumps to the end (the newest message). Off unless the owner turns it on
// (SCROLL_LANE_SETTING).
//
// It draws only inside the strip, which bb leaves empty (see shared/placement.ts), and steps aside with the
// rail when something of bb's covers it (app/covered.ts).
//
// Coupling to bb internals, neither of which the plugin SDK promises (both checked on bb 0.51):
// - The target is bb's `[data-page-scroll-viewport]`, the thread's timeline. Not "whatever is beside the
//   strip": on the wide layout a thread's right pane (Files) sits between the timeline and the strip. If bb
//   drops the attribute, the lane falls back to the nearest scroller beside the strip at the finger's height,
//   which may be that pane (see `scrollTarget`).
// - bb keeps a running thread pinned to its newest message and pulls a bare `scrollTop` change back to the
//   bottom (300 px up was back within 500 ms). It lets go on a sign of the owner's own scrolling, such as a
//   wheel event, so every step is announced as one first (`scrollStep`). An untrusted wheel event scrolls
//   nothing by itself.
import { useEffect, useRef, type CSSProperties, type PointerEvent as ReactPointerEvent, type WheelEvent as ReactWheelEvent } from "react";

import type { LaneGeometry, RailSide } from "../shared/placement";

/** How far into the page, from the strip's edge, the fallback looks for something to scroll. */
const PROBE_INSET = 24;
/** Momentum: per-frame decay at 60 fps, and the speed (px/ms) below which it stops. */
const FRICTION = 0.95;
const MIN_SPEED = 0.02;
/** Only movement in the last this-many ms before release counts toward the release speed. */
export const VELOCITY_WINDOW = 100;
/** A finger that has not moved for this long before lifting was holding still: no fling. */
export const STALE_MS = 50;
export const DOUBLE_TAP_MS = 300;
const TAP_SLOP = 8;
const THUMB_FADE_MS = 700;

export interface Sample {
  t: number;
  y: number;
}

/**
 * The speed to fling at on release, in px/ms in scroll direction (positive moves further down the thread).
 * Measured over the movement in the last `VELOCITY_WINDOW` ms before `releaseTime`, and 0 when the finger
 * last moved more than `STALE_MS` before it: a deliberate stop must not fling the thread away.
 */
export function releaseSpeed(samples: readonly Sample[], releaseTime: number): number {
  const last = samples[samples.length - 1];
  if (last === undefined || releaseTime - last.t > STALE_MS) return 0;
  const recent = samples.filter((sample) => releaseTime - sample.t <= VELOCITY_WINDOW);
  const first = recent[0];
  if (first === undefined || recent.length < 2 || last.t <= first.t) return 0;
  return -(last.y - first.y) / (last.t - first.t);
}

/** How a contact ended: lifted without moving, lifted after a drag, or cancelled by the system. */
export type ContactEnd = "tap" | "drag" | "cancel";

/**
 * The double-tap bookkeeping: whether this contact completes a double tap, and the tap a next one would pair
 * with. Only two lifted, unmoved contacts within `DOUBLE_TAP_MS` jump; a drag or a cancelled contact clears
 * the pending tap and never primes one.
 */
export function nextTap(pendingTapAt: number | null, end: ContactEnd, at: number): { jump: boolean; pendingTapAt: number | null } {
  if (end !== "tap") return { jump: false, pendingTapAt: null };
  if (pendingTapAt !== null && at - pendingTapAt < DOUBLE_TAP_MS) return { jump: true, pendingTapAt: null };
  return { jump: false, pendingTapAt: at };
}

function scrollsVertically(element: Element): element is HTMLElement {
  if (!(element instanceof HTMLElement)) return false;
  const overflowY = getComputedStyle(element).overflowY;
  return (overflowY === "auto" || overflowY === "scroll" || overflowY === "overlay") && element.scrollHeight > element.clientHeight + 1;
}

/** Whether any of the element's box is on screen and it is not hidden. */
function onScreen(element: HTMLElement): boolean {
  const box = element.getBoundingClientRect();
  if (box.width <= 0 || box.height <= 0) return false;
  if (box.right <= 0 || box.bottom <= 0 || box.left >= window.innerWidth || box.top >= window.innerHeight) return false;
  return typeof element.checkVisibility === "function" ? element.checkVisibility({ visibilityProperty: true }) : true;
}

/** bb's page scroll viewport, the thread's timeline: the largest one on screen that scrolls, if any. */
export function pageScroller(): HTMLElement | null {
  let best: HTMLElement | null = null;
  let bestArea = 0;
  for (const element of Array.from(document.querySelectorAll<HTMLElement>("[data-page-scroll-viewport]"))) {
    if (!onScreen(element) || element.scrollHeight <= element.clientHeight + 1) continue;
    const box = element.getBoundingClientRect();
    const area = box.width * box.height;
    if (area > bestArea) {
      best = element;
      bestArea = area;
    }
  }
  return best;
}

/** The nearest scrollable element under the point, skipping the lane itself; null when nothing scrolls there. */
export function scrollerAt(x: number, y: number, lane: Element): HTMLElement | null {
  const under = document.elementsFromPoint(x, y).find((element) => !lane.contains(element));
  for (let node: Element | null = under ?? null; node !== null; node = node.parentElement) {
    if (scrollsVertically(node)) return node;
  }
  const root = document.scrollingElement;
  return root instanceof HTMLElement && root.scrollHeight > root.clientHeight + 1 ? root : null;
}

/** What the lane scrolls: bb's page viewport first; only without one, what scrolls beside the strip at `y`. */
export function scrollTarget(lane: Element, side: RailSide, width: number, y: number): HTMLElement | null {
  const x = side === "right" ? window.innerWidth - width - PROBE_INSET : width + PROBE_INSET;
  return pageScroller() ?? scrollerAt(x, y, lane);
}

/** One step: announced to bb as the owner's own scrolling (a wheel event), then made. */
export function scrollStep(scroller: HTMLElement, dy: number): void {
  scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: dy, deltaMode: 0, bubbles: true, cancelable: true }));
  scroller.scrollTop += dy;
}

interface Drag {
  pointerId: number;
  scroller: HTMLElement | null;
  startY: number;
  lastY: number;
  moved: boolean;
  samples: Sample[];
}

export function ScrollLane({ side, width, geometry, covered }: { side: RailSide; width: number; geometry: LaneGeometry; covered: boolean }) {
  const lane = useRef<HTMLDivElement | null>(null);
  const thumb = useRef<HTMLDivElement | null>(null);
  const drag = useRef<Drag | null>(null);
  const momentum = useRef<number | null>(null);
  const fade = useRef<number | null>(null);
  const pendingTap = useRef<number | null>(null);

  const stopMomentum = () => {
    if (momentum.current !== null) cancelAnimationFrame(momentum.current);
    momentum.current = null;
  };

  // The marker: where the thread is, shown while it moves, fading out after.
  const showThumb = (scroller: HTMLElement) => {
    const element = thumb.current;
    const host = lane.current;
    if (element === null || host === null) return;
    const track = host.clientHeight;
    const ratio = scroller.scrollHeight > 0 ? scroller.clientHeight / scroller.scrollHeight : 1;
    const size = Math.max(24, Math.min(track, track * ratio));
    const range = scroller.scrollHeight - scroller.clientHeight;
    const position = range > 0 ? (scroller.scrollTop / range) * (track - size) : 0;
    element.style.height = `${size}px`;
    element.style.transform = `translateY(${position}px)`;
    element.style.opacity = "1";
    if (fade.current !== null) clearTimeout(fade.current);
    fade.current = window.setTimeout(() => {
      if (thumb.current) thumb.current.style.opacity = "0";
    }, THUMB_FADE_MS);
  };

  const scrollBy = (scroller: HTMLElement, dy: number) => {
    scrollStep(scroller, dy);
    showThumb(scroller);
  };

  useEffect(
    () => () => {
      stopMomentum();
      if (fade.current !== null) clearTimeout(fade.current);
    },
    [],
  );

  // Covered (bb's drawer slid the page into the strip, or a sheet is up): drop any drag and pending tap.
  useEffect(() => {
    if (covered) {
      stopMomentum();
      drag.current = null;
      pendingTap.current = null;
    }
  }, [covered]);

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (lane.current === null) return;
    stopMomentum();
    const scroller = scrollTarget(lane.current, side, width, event.clientY);
    drag.current = { pointerId: event.pointerId, scroller, startY: event.clientY, lastY: event.clientY, moved: false, samples: [{ t: event.timeStamp, y: event.clientY }] };
    lane.current.setPointerCapture?.(event.pointerId);
    if (scroller) showThumb(scroller);
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const current = drag.current;
    if (current === null || current.pointerId !== event.pointerId) return;
    const dy = event.clientY - current.lastY;
    current.lastY = event.clientY;
    if (Math.abs(event.clientY - current.startY) > TAP_SLOP) current.moved = true;
    current.samples.push({ t: event.timeStamp, y: event.clientY });
    while (current.samples.length > 2 && event.timeStamp - (current.samples[0]?.t ?? 0) > VELOCITY_WINDOW) current.samples.shift();
    // The thread follows the finger, as it does under it: finger up, content up.
    if (current.scroller && dy !== 0) scrollBy(current.scroller, -dy);
  };

  const endContact = (event: ReactPointerEvent<HTMLDivElement>, cancelled: boolean) => {
    const current = drag.current;
    if (current === null || current.pointerId !== event.pointerId) return;
    drag.current = null;
    // A cancelled contact (the system took the touch) neither jumps nor flings, and clears a pending tap.
    const end: ContactEnd = cancelled ? "cancel" : current.moved ? "drag" : "tap";
    const tap = nextTap(pendingTap.current, end, event.timeStamp);
    pendingTap.current = tap.pendingTapAt;
    const scroller = current.scroller;
    if (scroller === null || end === "cancel") return;
    if (tap.jump) {
      scrollBy(scroller, scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop);
      return;
    }
    if (end !== "drag") return;
    let speed = releaseSpeed(current.samples, event.timeStamp);
    if (Math.abs(speed) < MIN_SPEED) return;
    let previous = performance.now();
    const step = (now: number) => {
      const elapsed = Math.min(64, now - previous);
      previous = now;
      const before = scroller.scrollTop;
      scrollBy(scroller, speed * elapsed);
      speed *= Math.pow(FRICTION, elapsed / 16.67);
      // Stops when slow, or at either end.
      if (Math.abs(speed) < MIN_SPEED || scroller.scrollTop === before) {
        momentum.current = null;
        return;
      }
      momentum.current = requestAnimationFrame(step);
    };
    momentum.current = requestAnimationFrame(step);
  };

  const onWheel = (event: ReactWheelEvent<HTMLDivElement>) => {
    if (lane.current === null) return;
    const scroller = scrollTarget(lane.current, side, width, event.clientY);
    if (scroller) scrollBy(scroller, event.deltaY);
  };

  const style: CSSProperties = {
    position: "fixed",
    top: geometry.top,
    bottom: geometry.bottom,
    [side]: 0,
    width,
    zIndex: 46,
    touchAction: "none",
    userSelect: "none",
    WebkitUserSelect: "none",
    pointerEvents: covered ? "none" : "auto",
    opacity: covered ? 0 : 1,
    transition: "opacity 150ms ease-out",
  };

  return (
    <div
      ref={lane}
      aria-hidden
      data-testid="duo-rail-scroll-lane"
      data-covered={covered || undefined}
      style={style}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={(event) => endContact(event, false)}
      onPointerCancel={(event) => endContact(event, true)}
      onWheel={onWheel}
    >
      {/* The lane's mark: a faint line down its middle, so the finger knows where to go. */}
      <div
        data-testid="duo-rail-scroll-track"
        style={{
          position: "absolute",
          top: 12,
          bottom: 12,
          left: "50%",
          width: 2,
          marginLeft: -1,
          borderRadius: 1,
          background: "currentColor",
          color: "var(--muted-foreground, #888)",
          opacity: 0.25,
          pointerEvents: "none",
        }}
      />
      <div
        ref={thumb}
        style={{
          position: "absolute",
          top: 0,
          left: "50%",
          width: 4,
          marginLeft: -2,
          borderRadius: 2,
          background: "currentColor",
          color: "var(--muted-foreground, #888)",
          opacity: 0,
          transition: "opacity 200ms ease-out",
          pointerEvents: "none",
        }}
      />
    </div>
  );
}
