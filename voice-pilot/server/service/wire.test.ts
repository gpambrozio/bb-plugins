import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ServiceEvent } from "../core/types";
import { ConnectionError } from "./credentials";
import { realtimePort, redact, type WireRequest, type WireSocket } from "./wire";

/** A socket the test opens, feeds and drops by hand. */
class FakeWs implements WireSocket {
  static made: FakeWs[] = [];
  readyState = 0;
  binaryType = "blob";
  onopen: (() => void) | null = null;
  onmessage: ((message: { data: unknown }) => void) | null = null;
  onclose: ((close: { code: number }) => void) | null = null;
  onerror: (() => void) | null = null;
  sent: string[] = [];
  closedWith: number | undefined;

  constructor(
    readonly url: string,
    readonly init: { headers: Record<string, string> },
  ) {
    FakeWs.made.push(this);
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(code?: number): void {
    this.closedWith = code;
    this.readyState = 2;
  }

  open(): void {
    this.readyState = 1;
    this.onopen?.();
  }

  drop(code: number): void {
    this.readyState = 3;
    this.onclose?.({ code });
  }
}

beforeEach(() => {
  FakeWs.made = [];
});

function answering(response: () => Response) {
  return vi.fn(async (_url: string, _init: WireRequest) => response());
}

const neverFetch = answering(() => {
  throw new Error("this test makes no HTTP request");
});

describe("making a call", () => {
  it("posts the offer and the session with the bearer, and returns the answer and the call id", async () => {
    const fetch = answering(() => new Response("v=0 answer", { status: 201, headers: { location: "/v1/realtime/calls/rtc_abc" } }));
    const port = realtimePort({ fetch, WebSocket: FakeWs });
    await expect(port.createCall({ offerSdp: "v=0 offer", session: { type: "realtime" }, bearer: "tok" })).resolves.toEqual({
      callId: "rtc_abc",
      answerSdp: "v=0 answer",
    });
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe("https://api.openai.com/v1/realtime/calls");
    expect(init.method).toBe("POST");
    expect(init.headers.authorization).toBe("Bearer tok");
    expect(init.body?.get("sdp")).toBe("v=0 offer");
    expect(JSON.parse(String(init.body?.get("session")))).toEqual({ type: "realtime" });
  });

  it("hands the caller's abort signal to the request", async () => {
    const fetch = answering(() => new Response("v=0 answer", { status: 201, headers: { location: "/v1/realtime/calls/rtc_abc" } }));
    const signal = new AbortController().signal;
    await realtimePort({ fetch, WebSocket: FakeWs }).createCall({ offerSdp: "v=0 offer", session: {}, bearer: "tok", signal });
    expect(fetch.mock.calls[0][1].signal).toBe(signal);
  });

  it("says that the service refused, with its status and its own reason", async () => {
    const body = JSON.stringify({ error: { message: "The model does not exist.", type: "invalid_request_error" } });
    const port = realtimePort({ fetch: answering(() => new Response(body, { status: 400 })), WebSocket: FakeWs });
    const refused = port.createCall({ offerSdp: "v=0 offer", session: {}, bearer: "tok" });
    await expect(refused).rejects.toThrow(ConnectionError);
    await expect(refused).rejects.toThrow("The voice service refused the call (400): The model does not exist.");
  });

  it("never puts the bearer in an error message", async () => {
    const bearer = "sk-test-0123456789 with a space";
    const echo = `{"error":{"message":"Bad header 'Authorization: Bearer ${bearer}' for key ${bearer}."}}`;
    const refusing = realtimePort({ fetch: answering(() => new Response(echo, { status: 401 })), WebSocket: FakeWs });
    const refused = await refusing.createCall({ offerSdp: "v=0 offer", session: {}, bearer }).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(ConnectionError);
    expect((refused as Error).message).toContain("(401)");
    expect((refused as Error).message).not.toContain("sk-test");
    expect((refused as Error).message).not.toContain("with a space");

    const throwing = realtimePort({
      fetch: answering(() => {
        throw new TypeError(`Headers.append: "Bearer ${bearer}" is an invalid header value.`);
      }),
      WebSocket: FakeWs,
    });
    const failed = await throwing.createCall({ offerSdp: "v=0 offer", session: {}, bearer }).catch((error: unknown) => error);
    expect(failed).toBeInstanceOf(ConnectionError);
    expect((failed as Error).message).toMatch(/^The voice service could not be reached: /u);
    expect((failed as Error).message).not.toContain("sk-test");
    expect((failed as Error).cause).toBeUndefined();
  });

  it("fails the same way when the answer breaks off while it is read", async () => {
    const broken = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.error(new Error("socket closed after Bearer tok-secret"));
      },
    });
    const fetch = answering(() => new Response(broken, { status: 201, headers: { location: "/v1/realtime/calls/rtc_abc" } }));
    const failed = await realtimePort({ fetch, WebSocket: FakeWs })
      .createCall({ offerSdp: "v=0 offer", session: {}, bearer: "tok-secret" })
      .catch((error: unknown) => error);
    expect(failed).toBeInstanceOf(ConnectionError);
    expect((failed as Error).message).toBe("The voice service could not be reached: socket closed after Bearer [token]");
  });

  it("cuts a long refusal short", async () => {
    const port = realtimePort({ fetch: answering(() => new Response("x".repeat(5_000), { status: 502 })), WebSocket: FakeWs });
    const refused = await port.createCall({ offerSdp: "v=0 offer", session: {}, bearer: "tok" }).catch((error: unknown) => error);
    expect((refused as Error).message.length).toBeLessThan(400);
  });

  it("fails when the service accepts the call without naming it", async () => {
    const port = realtimePort({ fetch: answering(() => new Response("v=0 answer", { status: 201 })), WebSocket: FakeWs });
    await expect(port.createCall({ offerSdp: "v=0 offer", session: {}, bearer: "tok" })).rejects.toThrow(
      "The voice service accepted the call without giving it an id.",
    );
  });
});

describe("hanging up", () => {
  it("posts the hang-up for that call with the bearer", async () => {
    const fetch = answering(() => new Response(null, { status: 200 }));
    await realtimePort({ fetch, WebSocket: FakeWs }).hangup({ callId: "rtc_abc/1", bearer: "tok" });
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe("https://api.openai.com/v1/realtime/calls/rtc_abc%2F1/hangup");
    expect(init.method).toBe("POST");
    expect(init.headers.authorization).toBe("Bearer tok");
  });

  it("treats a hang-up of a call that is already gone as done", async () => {
    const gone = JSON.stringify({ error: { message: "Call not found.", code: "call_id_not_found" } });
    const port = realtimePort({ fetch: answering(() => new Response(gone, { status: 404 })), WebSocket: FakeWs });
    await expect(port.hangup({ callId: "rtc_abc", bearer: "tok" })).resolves.toBeUndefined();
  });

  it("fails on any other refusal, without the bearer", async () => {
    const port = realtimePort({ fetch: answering(() => new Response("Bearer tok-secret is not welcome", { status: 500 })), WebSocket: FakeWs });
    const refused = await port.hangup({ callId: "rtc_abc", bearer: "tok-secret" }).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(ConnectionError);
    expect((refused as Error).message).toMatch(/^The voice service refused the hang-up \(500\): /u);
    expect((refused as Error).message).not.toContain("tok-secret");
  });
});

describe("the control connection", () => {
  function open() {
    const seen: Array<ServiceEvent | string> = [];
    const sideband = realtimePort({ fetch: neverFetch, WebSocket: FakeWs }).openSideband({
      callId: "rtc_abc 1",
      bearer: "tok",
      onOpen: () => seen.push("open"),
      onEvent: (event) => seen.push(event),
      onClose: (code) => seen.push(`closed ${code}`),
    });
    return { sideband, socket: FakeWs.made[0], seen };
  }

  it("opens on the call, with the bearer as a header and never in the address", () => {
    const { socket, seen } = open();
    expect(socket.url).toBe("wss://api.openai.com/v1/realtime?call_id=rtc_abc+1");
    expect(socket.init).toEqual({ headers: { authorization: "Bearer tok" } });
    expect(seen).toEqual([]);
    socket.open();
    expect(seen).toEqual(["open"]);
  });

  it("hands on the service's events in the order they arrive, text or bytes", () => {
    const { socket, seen } = open();
    socket.open();
    expect(socket.binaryType).toBe("arraybuffer");
    const bytes = new TextEncoder().encode('{"type":"response.done"}');
    socket.onmessage?.({ data: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) });
    socket.onmessage?.({ data: '{"type":"response.created","response":{"id":"r1"}}' });
    expect(seen.slice(1)).toEqual([{ type: "response.done" }, { type: "response.created", response: { id: "r1" } }]);
  });

  it("drops a frame that is not an event", () => {
    const { socket, seen } = open();
    socket.open();
    for (const data of ["not json", "null", "[]", '{"no":"type"}', '{"type":7}', 42]) socket.onmessage?.({ data });
    expect(seen).toEqual(["open"]);
  });

  it("reports the close code when the service drops it", () => {
    const { socket, seen } = open();
    socket.open();
    socket.drop(1006);
    expect(seen).toEqual(["open", "closed 1006"]);
  });

  it("sends events as JSON once it is open, and nothing before or after", () => {
    const { sideband, socket } = open();
    sideband.send({ type: "too.early" });
    socket.open();
    sideband.send({ type: "response.create", response: { tool_choice: "none" } });
    socket.drop(1006);
    sideband.send({ type: "too.late" });
    expect(socket.sent).toEqual(['{"type":"response.create","response":{"tool_choice":"none"}}']);
  });

  it("closes normally, and reports nothing once this side closed it", () => {
    const { sideband, socket, seen } = open();
    socket.open();
    sideband.close();
    expect(socket.closedWith).toBe(1000);
    socket.onmessage?.({ data: '{"type":"response.done"}' });
    socket.drop(1000);
    expect(seen).toEqual(["open"]);
    sideband.close();
  });

  it("closes a connection that has not opened yet", () => {
    const { sideband, socket, seen } = open();
    sideband.close();
    expect(socket.closedWith).toBe(1000);
    socket.open();
    expect(seen).toEqual([]);
  });

  it("fails to open without quoting the header", () => {
    class Refusing extends FakeWs {
      constructor(url: string, init: { headers: Record<string, string> }) {
        super(url, init);
        throw new SyntaxError(`Invalid header value "${init.headers.authorization}"`);
      }
    }
    const port = realtimePort({ fetch: neverFetch, WebSocket: Refusing });
    const opening = () => port.openSideband({ callId: "rtc_abc", bearer: "tok-secret", onOpen() {}, onEvent() {}, onClose() {} });
    expect(opening).toThrow(ConnectionError);
    expect(opening).toThrow("The control connection to the voice service could not be opened (SyntaxError).");
  });
});

describe("redact", () => {
  it("takes out the token itself, bearer headers, client secrets and JWT-shaped strings", () => {
    expect(redact("key abc123 here", "abc123")).toBe("key [token] here");
    expect(redact("Authorization: Bearer sk-live.0123+/=")).toBe("Authorization: Bearer [redacted]");
    expect(redact("secret ek_68af0123_x-y")).toBe("secret ek_[redacted]");
    expect(redact("token eyJhbGciOiJSUzI1NiJ9.eyJleHAiOjF9.c2lnbmF0dXJl end")).toBe("token [jwt] end");
    expect(redact("nothing to hide")).toBe("nothing to hide");
  });
});
