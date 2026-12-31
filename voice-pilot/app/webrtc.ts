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
  /** Called once, if the connection fails. Not called for a leg that was closed. */
  onLost(): void;
}

export interface Leg {
  /** Makes the connection and resolves with its offer, for the voice service to answer. Once per leg. */
  offer(options: LegOptions): Promise<string>;
  /** Takes the voice service's answer to the offer. */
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

export function makeLeg(): Leg {
  let pc: RTCPeerConnection | null = null;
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
        if (connection.connectionState !== "failed") return;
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
      await pc.setRemoteDescription({ type: "answer", sdp: answerSdp });
    },
    close() {
      if (pc === null) return;
      pc.onconnectionstatechange = null;
      pc.ontrack = null;
      pc.close();
    },
  };
}
