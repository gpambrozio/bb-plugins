// The voice service's side of a session: one WebSocket to `wss://api.openai.com/v1/realtime?model=…`, the
// bearer in a request header. `WebSocket` is handed in, so tests reach no network.
//
// Every error this module makes is a ConnectionError whose text is safe to show and to speak: what the service
// said passed through `redact`, nothing is read from a socket's own error, and none carries a cause.
import type { ServiceEvent } from "../core/types";
import { ConnectionError } from "./credentials";
import type { RealtimePort } from "./ports";

const OPENAI_REALTIME_WSS = "wss://api.openai.com/v1/realtime";

/** The most of the service's own reason an error message carries. */
const REASON_MAX = 300;

const SOCKET_CONNECTING = 0;
const SOCKET_OPEN = 1;

/** The part of a WebSocket this module uses. */
export interface WireSocket {
  readyState: number;
  binaryType: string;
  onopen: (() => void) | null;
  onmessage: ((message: { data: unknown }) => void) | null;
  onclose: ((close: { code: number }) => void) | null;
  onerror: (() => void) | null;
  send(data: string): void;
  close(code?: number): void;
}

export interface WireDeps {
  /**
   * A WebSocket that takes request headers in an init object, as Node's own does where a browser's takes
   * protocols: the bearer goes in a header, never in the address.
   */
  WebSocket: new (url: string, init: { headers: Record<string, string> }) => WireSocket;
}

/** Replaces the token, any bearer header, JWT-shaped strings and `ek_` secrets. */
export function redact(text: string, token?: string): string {
  let out = text;
  if (token) out = out.split(token).join("[token]");
  return out
    .replace(/\b(Bearer)\s+[A-Za-z0-9._~+/=-]+/giu, "$1 [redacted]")
    .replace(/\bek_[A-Za-z0-9_-]+/gu, "ek_[redacted]")
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/gu, "[jwt]");
}

/**
 * The service answered a session's settings with `error`: "The voice service refused the session: its own
 * reason", the reason redacted and cut; without one when the service gave no sentence of its own.
 */
export function refusedSession(event: ServiceEvent, bearer: string): ConnectionError {
  const message = (event.error as { message?: unknown } | null | undefined)?.message;
  const reason = redact(typeof message === "string" ? message.trim() : "", bearer);
  const cut = reason.length > REASON_MAX ? `${reason.slice(0, REASON_MAX)}…` : reason;
  return new ConnectionError(`The voice service refused the session${cut === "" ? "." : `: ${cut}`}`);
}

export function realtimePort(deps: WireDeps): RealtimePort {
  return {
    open({ model, bearer, onOpen, onEvent, onClose }) {
      const url = new URL(OPENAI_REALTIME_WSS);
      url.searchParams.set("model", model);
      let socket: WireSocket;
      try {
        socket = new deps.WebSocket(url.toString(), { headers: { authorization: `Bearer ${bearer}` } });
      } catch (error) {
        // Only the error's name: its message can quote the header.
        throw new ConnectionError(`The connection to the voice service could not be opened (${error instanceof Error ? error.name : "unknown error"}).`);
      }
      let closed = false;
      // Bytes, not a Blob: reading a Blob takes a turn of the event loop, and a later event could overtake it.
      socket.binaryType = "arraybuffer";
      socket.onopen = () => {
        if (!closed) onOpen();
      };
      socket.onmessage = (message) => {
        if (closed) return;
        const event = eventFrom(message.data);
        if (event !== null) onEvent(event);
      };
      socket.onclose = (close) => {
        if (!closed) onClose(close.code);
      };
      socket.onerror = () => {
        // The close that follows says the rest; an error's text can quote a header, so nothing is read from it.
      };
      return {
        send(event) {
          if (socket.readyState === SOCKET_OPEN) socket.send(JSON.stringify(event));
        },
        close() {
          closed = true;
          if (socket.readyState === SOCKET_OPEN || socket.readyState === SOCKET_CONNECTING) socket.close(1000);
        },
      };
    },
  };
}

/** One frame of the connection as an event, or null for a frame that is not one. */
function eventFrom(data: unknown): ServiceEvent | null {
  const text = typeof data === "string" ? data : data instanceof ArrayBuffer ? new TextDecoder().decode(data) : null;
  if (text === null) return null;
  let event: unknown;
  try {
    event = JSON.parse(text);
  } catch {
    return null;
  }
  return isEvent(event) ? event : null;
}

function isEvent(value: unknown): value is ServiceEvent {
  return typeof value === "object" && value !== null && typeof (value as { type?: unknown }).type === "string";
}
