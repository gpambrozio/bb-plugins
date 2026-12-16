/**
 * One WebRTC leg to OpenAI: the microphone track out, the reply track in, and the `oai-events` data channel,
 * read to show whether the user or the voice is speaking, and written only for the user's pause, whose "Pausing"
 * goes straight to the call (`VoiceController.sayPausing`). The SDP exchange is the bb server's
 * (`session.start`, `session.renew`), so the page never holds a credential. A renewal makes a second leg on
 * the same microphone stream.
 */
export type SpeakingState = { user: boolean; voice: boolean };

export interface Leg {
  offer: string;
  accept(answerSdp: string): Promise<void>;
  /** Resolves once the peer has connected, or rejects when it fails. */
  connected(): Promise<void>;
  /** Sends a client event on the data channel: false when it is not open. */
  send(event: Record<string, unknown>): boolean;
  /** Hears every event on the data channel until the returned function is called. */
  watch(listener: (event: RealtimeEvent) => void): () => void;
  /**
   * Whether the microphone's audio goes out on this leg. A renewal's new leg starts without it and takes it at the
   * switch, so the two calls never hear the same words (astra review 2, pass 5, finding 42).
   */
  useMicrophone(on: boolean): Promise<void>;
  /** The connection's statistics, for the debug log; empty when they cannot be read. */
  stats(): Promise<RTCStatsReport | null>;
  /** How the play of the reply's stream went, once the leg attached it to the audio element. */
  playback(): LegPlayback;
  close(): void;
}

/**
 * The audio element's play of the stream the leg attached: `played` is null until the track came, then whether it
 * played; `refused` names why it did not (`NotAllowedError` off the screen, say).
 */
export type LegPlayback = { played: boolean | null; refused: string | null };

/** How long a leg may take to connect before it counts as failed. */
export const CONNECT_TIMEOUT_MS = 20_000;

/** A server event from the data channel. */
export type RealtimeEvent = { type: string; [key: string]: unknown };

export async function openLeg(options: {
  stream: MediaStream;
  audio: HTMLAudioElement;
  onSpeaking(state: Partial<SpeakingState>): void;
  onFailed(): void;
  /** False: the leg starts without the microphone's audio (`useMicrophone`). */
  microphone?: boolean;
}): Promise<Leg> {
  const pc = new RTCPeerConnection();
  const senders = options.stream.getAudioTracks().map((track) => ({ track, sender: pc.addTrack(track, options.stream) }));
  if (options.microphone === false) await Promise.all(senders.map(({ sender }) => sender.replaceTrack(null)));
  const channel = pc.createDataChannel("oai-events");
  const listeners = new Set<(event: RealtimeEvent) => void>();
  channel.onmessage = (message) => {
    let event: RealtimeEvent;
    try {
      const parsed = JSON.parse(String(message.data)) as { type?: unknown } | null;
      event = { ...parsed, type: String(parsed?.type ?? "") };
    } catch {
      return;
    }
    const { type } = event;
    for (const listener of listeners) listener(event);
    if (type === "input_audio_buffer.speech_started") options.onSpeaking({ user: true });
    if (type === "input_audio_buffer.speech_stopped") options.onSpeaking({ user: false });
    if (type === "output_audio_buffer.started") options.onSpeaking({ voice: true });
    if (type === "output_audio_buffer.stopped" || type === "output_audio_buffer.cleared") options.onSpeaking({ voice: false });
  };
  const playback: LegPlayback = { played: null, refused: null };
  pc.ontrack = (event) => {
    options.audio.srcObject = event.streams[0] ?? new MediaStream([event.track]);
    // Kept for the debug log: a resume in the background once got its track and then was refused playback,
    // and nothing said so (astra review 2, pass 1, finding 13).
    options.audio.play().then(
      () => {
        playback.played = true;
        playback.refused = null;
      },
      (error: unknown) => {
        playback.played = false;
        const name = (error as { name?: unknown } | null)?.name;
        playback.refused = typeof name === "string" ? name.slice(0, 60) : "Error";
      },
    );
  };
  let failed = false;
  const waiters: { resolve(): void; reject(error: Error): void }[] = [];
  const failure = () => new Error("The audio connection to OpenAI failed.");
  pc.onconnectionstatechange = () => {
    if (pc.connectionState === "connected") for (const waiter of waiters.splice(0)) waiter.resolve();
    if ((pc.connectionState === "failed" || pc.connectionState === "closed") && !failed) {
      failed = true;
      for (const waiter of waiters.splice(0)) waiter.reject(failure());
      options.onFailed();
    }
  };
  /**
   * Settles once the peer connects or fails, and within `CONNECT_TIMEOUT_MS`. A peer that failed before anyone
   * waited had drained an empty list, and the wait never settled: a resume stayed on "Coming back…" (astra review 2,
   * pass 2, finding 28).
   */
  const connected = (): Promise<void> => {
    if (pc.connectionState === "connected") return Promise.resolve();
    if (failed || pc.connectionState === "failed" || pc.connectionState === "closed") return Promise.reject(failure());
    return new Promise((resolve, reject) => {
      const waiter = {
        resolve: () => {
          clearTimeout(timer);
          resolve();
        },
        reject: (error: Error) => {
          clearTimeout(timer);
          reject(error);
        },
      };
      const timer = setTimeout(() => {
        const at = waiters.indexOf(waiter);
        if (at >= 0) waiters.splice(at, 1);
        reject(new Error(`The audio connection to OpenAI did not connect within ${CONNECT_TIMEOUT_MS / 1000} s.`));
      }, CONNECT_TIMEOUT_MS);
      waiters.push(waiter);
    });
  };
  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);
  return {
    offer: offer.sdp ?? "",
    accept: (answerSdp) => pc.setRemoteDescription({ type: "answer", sdp: answerSdp }),
    connected,
    send: (event) => {
      if (channel.readyState !== "open") return false;
      try {
        channel.send(JSON.stringify(event));
        return true;
      } catch {
        return false;
      }
    },
    watch: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    useMicrophone: async (on) => {
      await Promise.all(senders.map(({ track, sender }) => sender.replaceTrack(on ? track : null)));
    },
    stats: () => pc.getStats().catch(() => null),
    playback: () => ({ ...playback }),
    close: () => {
      failed = true;
      for (const waiter of waiters.splice(0)) waiter.reject(new Error("The audio connection was closed."));
      listeners.clear();
      pc.onconnectionstatechange = null;
      channel.close();
      pc.close();
    },
  };
}
