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
  /** The connection's statistics, for the debug log; empty when they cannot be read. */
  stats(): Promise<RTCStatsReport | null>;
  close(): void;
}

/** A server event from the data channel. */
export type RealtimeEvent = { type: string; [key: string]: unknown };

export async function openLeg(options: {
  stream: MediaStream;
  audio: HTMLAudioElement;
  onSpeaking(state: Partial<SpeakingState>): void;
  onFailed(): void;
}): Promise<Leg> {
  const pc = new RTCPeerConnection();
  for (const track of options.stream.getAudioTracks()) pc.addTrack(track, options.stream);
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
  pc.ontrack = (event) => {
    options.audio.srcObject = event.streams[0] ?? new MediaStream([event.track]);
    void options.audio.play().catch(() => undefined);
  };
  let failed = false;
  const waiters: { resolve(): void; reject(error: Error): void }[] = [];
  pc.onconnectionstatechange = () => {
    if (pc.connectionState === "connected") for (const waiter of waiters.splice(0)) waiter.resolve();
    if ((pc.connectionState === "failed" || pc.connectionState === "closed") && !failed) {
      failed = true;
      for (const waiter of waiters.splice(0)) waiter.reject(new Error("The audio connection to OpenAI failed."));
      options.onFailed();
    }
  };
  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);
  return {
    offer: offer.sdp ?? "",
    accept: (answerSdp) => pc.setRemoteDescription({ type: "answer", sdp: answerSdp }),
    connected: () =>
      pc.connectionState === "connected"
        ? Promise.resolve()
        : new Promise((resolve, reject) => waiters.push({ resolve, reject })),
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
    stats: () => pc.getStats().catch(() => null),
    close: () => {
      failed = true;
      listeners.clear();
      pc.onconnectionstatechange = null;
      channel.close();
      pc.close();
    },
  };
}
