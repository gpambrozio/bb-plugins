import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { makeLeg, play } from "./webrtc";

/** The browser's connection, as far as a leg uses it. */
class FakePeer {
  static made: FakePeer[] = [];
  connectionState = "new";
  ontrack: ((event: { streams: unknown[]; track: unknown }) => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;
  readonly sending: unknown[] = [];
  readonly channels: string[] = [];
  local: unknown = null;
  remote: unknown = null;

  constructor() {
    FakePeer.made.push(this);
  }

  addTrack(track: unknown): void {
    this.sending.push(track);
  }

  createDataChannel(label: string): object {
    this.channels.push(label);
    return {};
  }

  async createOffer(): Promise<{ type: "offer"; sdp: string }> {
    return { type: "offer", sdp: "v=0 the offer" };
  }

  async setLocalDescription(description: unknown): Promise<void> {
    this.local = description;
  }

  async setRemoteDescription(description: unknown): Promise<void> {
    this.remote = description;
  }

  close(): void {
    this.connectionState = "closed";
  }

  /** The connection changes state, as the browser reports it. */
  becomes(state: string): void {
    this.connectionState = state;
    this.onconnectionstatechange?.();
  }
}

class FakeAudio {
  srcObject: unknown = null;
  plays = 0;
  refusal: Error | null = null;

  play(): Promise<void> {
    this.plays += 1;
    return this.refusal === null ? Promise.resolve() : Promise.reject(this.refusal);
  }
}

function microphone() {
  const track = { kind: "audio" };
  return { track, stream: { getAudioTracks: () => [track] } as unknown as MediaStream };
}

function named(name: string): Error {
  return Object.assign(new Error(name), { name });
}

async function settled(): Promise<void> {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
}

describe("one leg of a call", () => {
  let audio: FakeAudio;
  let onLost: ReturnType<typeof vi.fn<() => void>>;

  const offered = async () => {
    const leg = makeLeg();
    const { stream, track } = microphone();
    const sdp = await leg.offer({ stream, audio: audio as unknown as HTMLAudioElement, onLost });
    const peer = FakePeer.made[0];
    if (peer === undefined) throw new Error("The leg made no connection.");
    return { leg, peer, sdp, track };
  };

  beforeEach(() => {
    FakePeer.made = [];
    audio = new FakeAudio();
    onLost = vi.fn<() => void>();
    vi.stubGlobal("RTCPeerConnection", FakePeer);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("offers the microphone's sound and the service's events channel", async () => {
    const { peer, sdp, track } = await offered();
    expect(sdp).toBe("v=0 the offer");
    expect(peer.sending).toEqual([track]);
    expect(peer.channels).toEqual(["oai-events"]);
    expect(peer.local).toEqual({ type: "offer", sdp: "v=0 the offer" });
  });

  it("takes the voice service's answer", async () => {
    const { leg, peer } = await offered();
    await leg.accept("v=0 the answer");
    expect(peer.remote).toEqual({ type: "answer", sdp: "v=0 the answer" });
  });

  it("puts what the call sends on the audio element and plays it", async () => {
    const { peer } = await offered();
    const sound = { id: "the voice" };
    peer.ontrack?.({ streams: [sound], track: {} });
    expect(audio.srcObject).toBe(sound);
    expect(audio.plays).toBe(1);
  });

  it("says a connection that failed is lost, once, and says nothing of one that only wavers", async () => {
    const { peer } = await offered();
    peer.becomes("connecting");
    peer.becomes("connected");
    peer.becomes("disconnected");
    expect(onLost).not.toHaveBeenCalled();
    peer.becomes("failed");
    peer.becomes("failed");
    expect(onLost).toHaveBeenCalledTimes(1);
  });

  it("closes the connection, and says nothing of it afterwards", async () => {
    const { leg, peer } = await offered();
    leg.close();
    expect(peer.connectionState).toBe("closed");
    peer.becomes("failed");
    expect(onLost).not.toHaveBeenCalled();
  });

  it("makes no connection until it is asked for an offer, and closes without one", () => {
    const leg = makeLeg();
    leg.close();
    expect(FakePeer.made).toHaveLength(0);
  });

  it("refuses an answer before its offer, and a second offer", async () => {
    await expect(makeLeg().accept("v=0 the answer")).rejects.toThrow("The leg was given an answer before it made an offer.");
    const { leg } = await offered();
    const { stream } = microphone();
    await expect(leg.offer({ stream, audio: audio as unknown as HTMLAudioElement, onLost })).rejects.toThrow("The leg has already made its offer.");
  });

  it("refuses to go on when the browser's offer has no description", async () => {
    vi.spyOn(FakePeer.prototype, "createOffer").mockResolvedValue({ type: "offer" } as never);
    await expect(offered()).rejects.toThrow("The browser made an offer with no description.");
  });
});

describe("starting the sound", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("says in the console when the browser refuses to play, since nothing else would say why a session is silent", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const audio = new FakeAudio();
    audio.refusal = named("NotAllowedError");
    play(audio as unknown as HTMLAudioElement);
    await settled();
    expect(warn).toHaveBeenCalledWith("[voice-pilot] the browser did not play the call's sound", audio.refusal);
  });

  it("says nothing when the sound was stopped again before it began", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const audio = new FakeAudio();
    audio.refusal = named("AbortError");
    play(audio as unknown as HTMLAudioElement);
    await settled();
    expect(warn).not.toHaveBeenCalled();
  });
});
