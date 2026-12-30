// The narrow slices of the outside world a voice session needs, so that the session is tested against
// plain fakes: the voice service (one call, its control connection), time, and a log. `wire.ts` is
// the real voice service; `server.ts` builds the rest.
import type { ServiceEvent } from "../core/types";

/** The control connection: a server-side socket on one call, beside the window's audio. */
export interface Sideband {
  /** Sends one event to the service; dropped when the connection is not open. */
  send(event: Record<string, unknown>): void;
  /** Closes it. Nothing is reported after this, the close included. */
  close(): void;
}

export interface RealtimePort {
  /** Posts a window's offer with the session; answers the service's answer and the call's id, or throws a sentence. */
  createCall(a: { offerSdp: string; session: unknown; bearer: string; signal?: AbortSignal }): Promise<{ callId: string; answerSdp: string }>;
  /** Ends a call from the server. A call that is already gone (404 call_id_not_found) is done, not an error. */
  hangup(a: { callId: string; bearer: string }): Promise<void>;
  /** Opens the control connection of a call. Events are handed on in the order the service sent them. */
  openSideband(a: { callId: string; bearer: string; onOpen(): void; onEvent(e: ServiceEvent): void; onClose(code: number): void }): Sideband;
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

export interface Log {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}
