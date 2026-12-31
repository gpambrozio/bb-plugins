// The narrow slices of the outside world a voice session needs, so that the session is tested against plain
// fakes: the voice service (one session's connection) and time. `wire.ts` is the real voice service.
import type { ServiceEvent } from "../core/types";

/** The server's connection to one session of the voice service. */
export interface VoiceSocket {
  /** Sends one event to the service; dropped when the connection is not open. */
  send(event: Record<string, unknown>): void;
  /** Closes it, which ends the session at the service. Nothing is reported after this, the close included. */
  close(): void;
}

export interface RealtimePort {
  /**
   * Opens a session of `model`, or throws a sentence when it cannot even be tried. `onOpen` once the service
   * took the connection; then every event in the order the service sent it; `onClose` when it closed, opened
   * or not. The bearer goes in a header, never in the address.
   */
  open(a: { model: string; bearer: string; onOpen(): void; onEvent(e: ServiceEvent): void; onClose(code: number): void }): VoiceSocket;
}

export interface Clock {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export const systemClock: Clock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};
