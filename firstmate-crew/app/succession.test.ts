import { describe, expect, it } from "vitest";

import { createFollowState, RECENTLY_SHOWN_MS } from "./succession";

const OLD = "thr_old";
const NEW = "thr_new";

describe("following the first mate to its new thread", () => {
  it("follows a hand-over from a thread on screen", () => {
    const state = createFollowState();
    state.observe(null, 0);
    state.noteShown([OLD], 10);

    expect(state.observe({ from: OLD, to: NEW, at: 100 }, 100)).toBe(NEW);
  });

  it("follows when the previous thread left the screen a moment ago, as archiving makes it", () => {
    const state = createFollowState();
    state.observe(null, 0);
    state.noteShown([OLD], 10);
    state.noteShown([], 50);

    expect(state.observe({ from: OLD, to: NEW, at: 60 }, 50 + RECENTLY_SHOWN_MS)).toBe(NEW);
  });

  it("does not follow once the previous thread has been off screen for long", () => {
    const state = createFollowState();
    state.observe(null, 0);
    state.noteShown([OLD], 10);
    state.noteShown([], 50);

    expect(state.observe({ from: OLD, to: NEW, at: 60 }, 51 + RECENTLY_SHOWN_MS)).toBeNull();
  });

  it("stays put in a window the captain took from the previous thread to another one", () => {
    const state = createFollowState();
    state.observe(null, 0);
    state.noteShown([OLD], 10);
    state.noteShown(["thr_other"], 20);

    expect(state.observe({ from: OLD, to: NEW, at: 30 }, 30)).toBeNull();
    expect(state.restarted(OLD, NEW, 31)).toBeNull();
  });

  it("stays put when another thread came on screen after the previous one left", () => {
    const state = createFollowState();
    state.observe(null, 0);
    state.noteShown([OLD], 10);
    state.noteShown([], 20);
    state.noteShown(["thr_other"], 25);

    expect(state.observe({ from: OLD, to: NEW, at: 30 }, 30)).toBeNull();
  });

  it("still follows from a split pane whose other thread stays on screen", () => {
    const state = createFollowState();
    state.observe(null, 0);
    state.noteShown([OLD, "thr_other"], 10);
    state.noteShown(["thr_other"], 20);

    expect(state.observe({ from: OLD, to: NEW, at: 30 }, 30)).toBe(NEW);
  });

  it("stays put in a window that was showing something else", () => {
    const state = createFollowState();
    state.observe(null, 0);
    state.noteShown(["thr_other"], 10);

    expect(state.observe({ from: OLD, to: NEW, at: 100 }, 100)).toBeNull();
  });

  it("does not follow a hand-over from before the window's first read", () => {
    const state = createFollowState();
    state.noteShown([OLD], 0);

    expect(state.observe({ from: OLD, to: NEW, at: 5 }, 10)).toBeNull();
    expect(state.observe({ from: OLD, to: NEW, at: 5 }, 20)).toBeNull();
  });

  it("follows a later hand-over after one it started from", () => {
    const state = createFollowState();
    state.observe({ from: "thr_first", to: OLD, at: 5 }, 10);
    state.noteShown([OLD], 20);

    expect(state.observe({ from: OLD, to: NEW, at: 30 }, 30)).toBe(NEW);
  });

  it("follows once when the restart's answer and the record both arrive", () => {
    const state = createFollowState();
    state.observe(null, 0);
    state.noteShown([OLD], 10);

    expect(state.restarted(OLD, NEW, 20)).toBe(NEW);
    expect(state.observe({ from: OLD, to: NEW, at: 15 }, 21)).toBeNull();
  });

  it("follows once when the record comes before the restart's answer", () => {
    const state = createFollowState();
    state.observe(null, 0);
    state.noteShown([OLD], 10);

    expect(state.observe({ from: OLD, to: NEW, at: 15 }, 20)).toBe(NEW);
    expect(state.restarted(OLD, NEW, 21)).toBeNull();
  });

  it("follows the restart's answer before the window's first read has come", () => {
    const state = createFollowState();
    state.noteShown([OLD], 10);

    expect(state.restarted(OLD, NEW, 20)).toBe(NEW);
  });
});
