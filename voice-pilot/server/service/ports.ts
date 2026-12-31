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

/**
 * The caller of `createCall` aborted it. It is nobody's failure: nothing is shown for it, and no call is left
 * open by it.
 */
export class CallAborted extends Error {
  override name = "CallAborted";

  constructor() {
    super("The call was given up before the voice service answered.");
  }
}

export interface RealtimePort {
  /**
   * Posts a window's offer with the session; answers the service's answer and the call's id, or throws a
   * sentence. When `signal` is aborted it throws CallAborted instead, and a call the service had already made
   * is hung up first.
   */
  createCall(a: { offerSdp: string; session: unknown; bearer: string; signal?: AbortSignal }): Promise<{ callId: string; answerSdp: string }>;
  /**
   * Ends a call from the server. "not-found" is the service's 404 (call_id_not_found): no error, since a call
   * whose window closed its end first is gone, and no proof either that the call has ended.
   */
  hangup(a: { callId: string; bearer: string }): Promise<"hung-up" | "not-found">;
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
