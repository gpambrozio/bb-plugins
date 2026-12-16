import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CONNECT_TIMEOUT_MS, openLeg } from "./webrtc";

/** Just enough of a peer connection for `openLeg`: its state is set by the test. */
class FakePeer {
  static last: FakePeer | null = null;
  connectionState: RTCPeerConnectionState = "new";
  onconnectionstatechange: (() => void) | null = null;
  ontrack: unknown = null;
  constructor() {
    FakePeer.last = this;
  }
  addTrack(): void {}
  createDataChannel() {
    return { readyState: "connecting", onmessage: null, close: () => undefined, send: () => undefined };
  }
  async createOffer() {
    return { type: "offer", sdp: "v=0 offer" };
  }
  async setLocalDescription(): Promise<void> {}
  async setRemoteDescription(): Promise<void> {}
  getStats() {
    return Promise.resolve(null);
  }
  close(): void {}
  move(state: RTCPeerConnectionState): void {
    this.connectionState = state;
    this.onconnectionstatechange?.();
  }
}

async function leg() {
  const failed: number[] = [];
  const opened = await openLeg({
    stream: { getAudioTracks: () => [] } as unknown as MediaStream,
    audio: {} as HTMLAudioElement,
    onSpeaking: () => undefined,
    onFailed: () => failed.push(1),
  });
  return { leg: opened, peer: FakePeer.last as FakePeer, failed };
}

beforeEach(() => {
  vi.stubGlobal("RTCPeerConnection", FakePeer);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// Astra review 2, pass 2, finding 28: a peer that failed before the wait began drained an empty list, and the
// wait never settled, so a resume stayed on "Coming back…" without reaching its rollback.
describe("waiting for a leg to connect", () => {
  it("fails at once for a peer that already failed or was closed", async () => {
    const failed = await leg();
    failed.peer.move("failed");
    await expect(failed.leg.connected()).rejects.toThrow("failed");
    const closed = await leg();
    closed.leg.close();
    await expect(closed.leg.connected()).rejects.toThrow("failed");
  });

  it("settles when the peer connects or fails later, and when the leg is closed meanwhile", async () => {
    const one = await leg();
    const connects = one.leg.connected();
    one.peer.move("connected");
    await expect(connects).resolves.toBeUndefined();
    const two = await leg();
    const fails = two.leg.connected();
    two.peer.move("failed");
    await expect(fails).rejects.toThrow("failed");
    const three = await leg();
    const closes = three.leg.connected();
    three.leg.close();
    await expect(closes).rejects.toThrow("closed");
  });

  it("gives up after a bound when the peer never connects", async () => {
    vi.useFakeTimers();
    const { leg: stuck } = await leg();
    const waiting = stuck.connected();
    const outcome = expect(waiting).rejects.toThrow("did not connect");
    await vi.advanceTimersByTimeAsync(CONNECT_TIMEOUT_MS);
    await outcome;
  });
});
