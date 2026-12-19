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

  describe("after two restarts in quick succession", () => {
    const A = "thr_a";
    const B = "thr_b";
    const C = "thr_c";

    it("goes to the newest first mate when the record of B → C comes before the late answer for A → B", () => {
      const state = createFollowState();
      state.observe(null, 0);
      state.noteShown([A], 10);
      // A's composer goes as A is archived.
      state.noteShown([], 20);

      expect(state.observe({ from: B, to: C, at: 30 }, 30)).toBeNull();
      expect(state.restarted(A, B, 40)).toBe(C);
    });

    it("goes on to C when B → C comes while B's composer is still mounting", () => {
      const state = createFollowState();
      state.observe(null, 0);
      state.noteShown([A], 10);

      expect(state.observe({ from: A, to: B, at: 20 }, 20)).toBe(B);
      state.noteShown([], 25);
      expect(state.observe({ from: B, to: C, at: 30 }, 30)).toBe(C);
      // C mounts; a late answer for A → B changes nothing.
      state.noteShown([C], 40);
      expect(state.restarted(A, B, 50)).toBeNull();
    });

    it("traces A → B → C from one read of the record, which carries the recent hand-overs", () => {
      const state = createFollowState();
      state.observe(null, 0);
      state.noteShown([A], 10);
      state.noteShown([], 20);

      const recent = [
        { from: A, to: B, at: 20 },
        { from: B, to: C, at: 30 },
      ];
      expect(state.observe({ from: B, to: C, at: 30, recent }, 35)).toBe(C);
    });

    it("does not trace hand-overs from before the window's first read", () => {
      const state = createFollowState();
      state.noteShown([A], 0);
      state.observe({ from: A, to: B, at: 5, recent: [{ from: A, to: B, at: 5 }] }, 10);

      expect(state.observe({ from: B, to: C, at: 30, recent: [{ from: A, to: B, at: 5 }, { from: B, to: C, at: 30 }] }, 30)).toBeNull();
    });

    describe("when the window's first read comes during its own restart", () => {
      const chain = { from: B, to: C, at: 30, recent: [{ from: A, to: B, at: 20 }, { from: B, to: C, at: 30 }] };

      it("goes to C when the first read of A → B → C comes before the answer for A → B", () => {
        const state = createFollowState();
        state.noteShown([A], 10);
        state.noteShown([], 15);

        expect(state.observe(chain, 35)).toBeNull();
        expect(state.restarted(A, B, 40)).toBe(C);
        expect(state.observe(chain, 45)).toBeNull();
      });

      it("goes on to C when the answer for A → B came first and B is still mounting", () => {
        const state = createFollowState();
        state.noteShown([A], 10);
        state.noteShown([], 15);

        expect(state.restarted(A, B, 20)).toBe(B);
        expect(state.observe(chain, 35)).toBe(C);
        expect(state.observe(chain, 40)).toBeNull();
      });

      it("goes on to C when the answer for A → B came first and B is already on screen", () => {
        const state = createFollowState();
        state.noteShown([A], 10);
        expect(state.restarted(A, B, 20)).toBe(B);
        state.noteShown([B], 25);

        expect(state.observe(chain, 35)).toBe(C);
      });

      it("stays put in a window that started no restart, however its first read traces", () => {
        const state = createFollowState();
        state.noteShown([A], 10);

        expect(state.observe(chain, 35)).toBeNull();
        expect(state.observe(chain, 40)).toBeNull();
      });

      it("stays where the captain went after following to B, when the first read comes", () => {
        const state = createFollowState();
        state.noteShown([A], 10);
        expect(state.restarted(A, B, 20)).toBe(B);
        state.noteShown(["thr_elsewhere"], 25);

        expect(state.observe(chain, 35)).toBeNull();
      });
    });

    it("stops following once the captain goes to another thread on the way", () => {
      const state = createFollowState();
      state.observe(null, 0);
      state.noteShown([A], 10);

      expect(state.observe({ from: A, to: B, at: 20 }, 20)).toBe(B);
      state.noteShown(["thr_elsewhere"], 25);
      expect(state.observe({ from: B, to: C, at: 30 }, 30)).toBeNull();
    });
  });
});
