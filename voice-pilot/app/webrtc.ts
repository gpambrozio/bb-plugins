// One leg of a call: the window's own connection to the voice service (WebRTC), with the microphone going out
// and the voice coming back onto an audio element. The offer it makes is taken to the service by the bb server
// (`session.start`), which brings back the answer, so the page never holds a credential.
//
// The offer also opens the data channel the service sends its events on. Nothing here reads it, since the
// server hears the same events on its own connection to the call, but this is the offer the service was seen
// to answer, so it stays as it was.

export interface LegOptions {
  /** The microphone. */
  stream: MediaStream;
  /** Where the voice is played. It must have been started inside the user's tap, or a browser plays nothing. */
  audio: HTMLAudioElement;
  /**
   * Called once, if the connection fails after it was up. Not called for a leg that was closed, nor for a
   * connection that never came up: `accept` tells of that.
   */
  onLost(): void;
}

export interface Leg {
  /** Makes the connection and resolves with its offer, for the voice service to answer. Once per leg. */
  offer(options: LegOptions): Promise<string>;
  /**
   * Takes the voice service's answer to the offer, and resolves once the connection is up: only then can sound
   * flow either way. Rejects when the answer cannot be taken, when the connection fails or is closed first, and
   * when it has not come up within CONNECT_WAIT_MS.
   */
  accept(answerSdp: string): Promise<void>;
  /** Lets the connection go. */
  close(): void;
}

/**
 * Starts `audio`. A browser that refuses to play (it does outside a tap) is said in the console, since nothing
 * else would say why a session is silent. One stopped again before it began was not refused.
 */
export function play(audio: HTMLAudioElement): void {
  audio.play().catch((error: unknown) => {
    if ((error as { name?: unknown } | null)?.name === "AbortError") return;
    console.warn("[voice-pilot] the browser did not play the call's sound", error);
  });
}

/** How long a call's connection has to come up once its answer was taken. */
export const CONNECT_WAIT_MS = 15_000;

export function makeLeg(): Leg {
  let pc: RTCPeerConnection | null = null;
  /** Whether the connection has been up. Until then what becomes of it is `accept`'s to tell, not `onLost`'s. */
  let up = false;
  /** Tells the `accept` that is waiting for the connection what state it is in now. */
  let joining: ((state: string) => void) | null = null;
  return {
    async offer({ stream, audio, onLost }) {
      if (pc !== null) throw new Error("The leg has already made its offer.");
      const connection = new RTCPeerConnection();
      pc = connection;
      for (const track of stream.getAudioTracks()) connection.addTrack(track, stream);
      connection.createDataChannel("oai-events");
      connection.ontrack = (event) => {
        audio.srcObject = event.streams[0] ?? new MediaStream([event.track]);
        play(audio);
      };
      connection.onconnectionstatechange = () => {
        const state = connection.connectionState;
        if (!up) {
          up = state === "connected";
          joining?.(state);
          return;
        }
        if (state !== "failed") return;
        connection.onconnectionstatechange = null;
        onLost();
      };
      const offer = await connection.createOffer();
      await connection.setLocalDescription(offer);
      if (offer.sdp === undefined) throw new Error("The browser made an offer with no description.");
      return offer.sdp;
    },
    async accept(answerSdp) {
      if (pc === null) throw new Error("The leg was given an answer before it made an offer.");
      const connection = pc;
      await connection.setRemoteDescription({ type: "answer", sdp: answerSdp });
      await new Promise<void>((resolve, reject) => {
        const settle = (tell: () => void): void => {
          clearTimeout(limit);
          joining = null;
          tell();
        };
        const never = (how: string): void =>
          settle(() => {
            // Nothing more is told of a connection that did not come up: not as lost, should it fail later.
            connection.onconnectionstatechange = null;
            reject(new Error(`The call's connection ${how}.`));
          });
        const limit = setTimeout(() => never(`had not come up after ${CONNECT_WAIT_MS / 1000} seconds`), CONNECT_WAIT_MS);
        joining = (state) => {
          if (state === "connected") settle(resolve);
          else if (state === "failed" || state === "closed") never(`${state === "failed" ? "failed" : "was closed"} before it came up`);
        };
        // It may have come up, or failed, while the answer was being taken.
        joining(connection.connectionState);
      });
    },
    close() {
      if (pc === null) return;
      pc.onconnectionstatechange = null;
      pc.ontrack = null;
      pc.close();
      // The browser reports nothing for a connection closed here: an `accept` still waiting is told.
      joining?.("closed");
    },
  };
}
