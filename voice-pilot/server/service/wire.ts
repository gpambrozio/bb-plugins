// The voice service over HTTP and WebSocket: a call made from a window's offer (`POST /v1/realtime/calls`),
// its hang-up, and the control connection on the same call (`?call_id=`).
//
// `fetch` and `WebSocket` are handed in, so tests reach no network. Every error this module throws is a
// ConnectionError whose text passed through `redact`, or a CallAborted, and none carries a cause, so no bearer
// leaves it. A ConnectionError's text is shown to the user and may be spoken.
import type { ServiceEvent } from "../core/types";
import { ConnectionError } from "./credentials";
import { CallAborted, type RealtimePort } from "./ports";

const OPENAI_API = "https://api.openai.com/v1";
const OPENAI_REALTIME_WSS = "wss://api.openai.com/v1/realtime";

/** The most of the service's own reason an error message carries. */
const REASON_MAX = 300;

const SOCKET_CONNECTING = 0;
const SOCKET_OPEN = 1;

export interface WireRequest {
  method: "POST";
  headers: Record<string, string>;
  body?: FormData;
  signal?: AbortSignal;
}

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
  fetch(url: string, init: WireRequest): Promise<Response>;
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

export function realtimePort(deps: WireDeps): RealtimePort {
  async function post(url: string, bearer: string, body?: { body: FormData; signal?: AbortSignal }): Promise<Response> {
    try {
      return await deps.fetch(url, { method: "POST", headers: { authorization: `Bearer ${bearer}` }, ...body });
    } catch (error) {
      // The caller gave the request up: that is not a service that cannot be reached.
      if (body?.signal?.aborted) throw new CallAborted();
      throw unreachable(error, bearer);
    }
  }

  async function hangup(callId: string, bearer: string): Promise<"hung-up" | "not-found"> {
    const response = await post(`${OPENAI_API}/realtime/calls/${encodeURIComponent(callId)}/hangup`, bearer);
    if (response.ok) return "hung-up";
    // 404 call_id_not_found: the window closed its end first and the call has already ended, or the service
    // does not find a call that is up. The caller knows which calls it had reached.
    if (response.status === 404) return "not-found";
    throw await refusal("the hang-up", response, bearer);
  }

  /**
   * The service made the call `callId` and its answer could not be read, so the window will never join it and
   * nobody else knows its id: it is hung up here, before the failure is reported.
   */
  async function answerLost(callId: string, bearer: string, error: unknown, signal: AbortSignal | undefined): Promise<Error> {
    const leftOpen = await hangup(callId, bearer).then(
      () => false,
      () => true,
    );
    if (signal?.aborted) return new CallAborted();
    const failed = unreachable(error, bearer);
    if (!leftOpen) return failed;
    return new ConnectionError(`${failed.message} The call it had made could not be hung up, and may stay open until the service ends it.`);
  }

  return {
    async createCall({ offerSdp, session, bearer, signal }) {
      const form = new FormData();
      form.set("sdp", offerSdp);
      form.set("session", JSON.stringify(session));
      const response = await post(`${OPENAI_API}/realtime/calls`, bearer, { body: form, signal });
      if (!response.ok) throw await refusal("the call", response, bearer);
      const callId = response.headers.get("location")?.split("/").pop();
      if (!callId) throw new ConnectionError("The voice service accepted the call without giving it an id.");
      let answerSdp: string;
      try {
        answerSdp = await response.text();
      } catch (error) {
        throw await answerLost(callId, bearer, error, signal);
      }
      return { callId, answerSdp };
    },

    hangup: ({ callId, bearer }) => hangup(callId, bearer),

    openSideband({ callId, bearer, onOpen, onEvent, onClose }) {
      const url = new URL(OPENAI_REALTIME_WSS);
      url.searchParams.set("call_id", callId);
      let socket: WireSocket;
      try {
        socket = new deps.WebSocket(url.toString(), { headers: { authorization: `Bearer ${bearer}` } });
      } catch (error) {
        // Only the error's name: its message can quote the header.
        throw new ConnectionError(`The control connection to the voice service could not be opened (${error instanceof Error ? error.name : "unknown error"}).`);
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

/** One frame of the control connection as an event, or null for a frame that is not one. */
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

/** The request or its answer did not get through. The error is not kept as a cause: one about a bad header quotes the header. */
function unreachable(error: unknown, bearer: string): ConnectionError {
  return new ConnectionError(`The voice service could not be reached: ${redact(error instanceof Error ? error.message : String(error), bearer)}`);
}

/**
 * "The voice service refused the call (401): its own reason", with the reason redacted and cut; without a reason
 * when the service gave none of its own.
 */
async function refusal(what: string, response: Response, bearer: string): Promise<ConnectionError> {
  const reason = cut(redact(serviceReason(await response.text().catch(() => "")), bearer));
  return new ConnectionError(`The voice service refused ${what} (${response.status})${reason === "" ? "." : `: ${reason}`}`);
}

/**
 * The service's own sentence from an error body (`{ error: { message } }`), or nothing. Any other body (a
 * proxy's page, a trace) is not a sentence for the user, who is shown the message and may hear it.
 */
function serviceReason(body: string): string {
  try {
    const message = (JSON.parse(body) as { error?: { message?: unknown } } | null)?.error?.message;
    return typeof message === "string" ? message.trim() : "";
  } catch {
    return "";
  }
}

function cut(text: string): string {
  return text.length > REASON_MAX ? `${text.slice(0, REASON_MAX)}…` : text;
}
