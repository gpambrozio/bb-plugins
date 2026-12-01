// @vitest-environment jsdom
/**
 * A tab's terminal as the page shows it: the real xterm, opened by
 * `attach`, with its socket replaced. A finger dragged over it on a phone
 * did nothing (xterm 6 scrolls on a wheel only); this checks the page's
 * terminal is the one that listens for it. jsdom has no `matchMedia` or
 * canvas, which xterm's `open()` uses, and no layout: the stubs below give
 * it a 17-pixel row, but an opened xterm there still has no row height of
 * its own to move its viewport by, so this checks the call that scrolls it
 * (`app/touch-scroll.test.ts` shows that call moving the real buffer).
 */
import { Terminal } from "@xterm/xterm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ConnectionOptions } from "./connection";

const connections: ConnectionOptions[] = [];

vi.mock("./connection", () => ({
  terminalSocketUrl: () => "ws://test/ws/terminals/x",
  TerminalConnection: class {
    current = { state: "live" };
    constructor(options: ConnectionOptions) {
      connections.push(options);
    }
    connect() {}
    dispose() {}
    sendInput() {}
    sendBytes() {}
  },
}));

const { liveTerminal, releaseAllTerminals } = await import("./live-terminals");

const ROWS = 24;
const CELL = 17;
const backend = { output: async () => ({ chunks: [], exitCode: null }), resize: async () => undefined };

function touch(element: Element, type: string, clientY: number): Event {
  const event = new Event(type, { bubbles: true, cancelable: true });
  const points = type === "touchend" ? [] : [{ clientX: 100, clientY }];
  Object.defineProperty(event, "touches", { value: points });
  Object.defineProperty(event, "changedTouches", { value: [{ clientX: 100, clientY }] });
  element.dispatchEvent(event);
  return event;
}

beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    measureText: (text: string) => ({ width: text.length * 9 }),
  } as unknown as CanvasRenderingContext2D);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({
    x: 0, y: 0, top: 0, left: 0, width: 400, height: ROWS * CELL, right: 400, bottom: ROWS * CELL, toJSON: () => ({}),
  } as DOMRect);
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    addListener: () => undefined,
    removeListener: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
  // No glide after the drag: it would add calls after the ones counted.
  vi.stubGlobal("requestAnimationFrame", () => 0);
  vi.stubGlobal("cancelAnimationFrame", () => undefined);
});

afterEach(() => {
  releaseAllTerminals();
  connections.length = 0;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("a tab's terminal on a touch screen", () => {
  it("scrolls back through its output when a finger drags down over it", async () => {
    const tab = liveTerminal("term_touch", backend);
    const parent = document.createElement("div");
    document.body.append(parent);
    tab.attach(parent);
    const output = Array.from({ length: 200 }, (_, index) => `line ${index}\r\n`).join("");
    await new Promise<void>((resolve) => connections[0]!.write(new TextEncoder().encode(output), resolve));

    const scrollLines = vi.spyOn(Terminal.prototype, "scrollLines");
    const host = parent.firstElementChild!;
    touch(host, "touchstart", 100);
    const moves = [touch(host, "touchmove", 100 + 5 * CELL), touch(host, "touchmove", 100 + 10 * CELL)];
    touch(host, "touchend", 100 + 10 * CELL);

    expect(moves.every((move) => move.defaultPrevented)).toBe(true);
    // Ten rows of finger travel, ten lines back into the scrollback.
    expect(scrollLines.mock.calls.reduce((sum, [lines]) => sum + lines, 0)).toBe(-10);
  });
});
