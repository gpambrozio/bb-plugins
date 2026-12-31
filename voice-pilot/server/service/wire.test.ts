import { beforeEach, describe, expect, it } from "vitest";

import type { ServiceEvent } from "../core/types";
import { ConnectionError } from "./credentials";
import { realtimePort, redact, refusedSession, type WireSocket } from "./wire";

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

describe("the session's connection", () => {
  function open(bearer = "tok") {
    const seen: Array<ServiceEvent | string> = [];
    const voice = realtimePort({ WebSocket: FakeWs }).open({
      model: "gpt-realtime-2.1 mini",
      bearer,
      onOpen: () => seen.push("open"),
      onEvent: (event) => seen.push(event),
      onClose: (code) => seen.push(`closed ${code}`),
    });
    return { voice, socket: FakeWs.made[0], seen };
  }

  it("dials a session of the model, with the bearer as a header and never in the address", () => {
    const { socket, seen } = open("tok-secret");
    expect(socket.url).toBe("wss://api.openai.com/v1/realtime?model=gpt-realtime-2.1+mini");
    expect(socket.url).not.toContain("tok-secret");
    expect(socket.init).toEqual({ headers: { authorization: "Bearer tok-secret" } });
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

  it("reports the close code when the service drops it, opened or not", () => {
    const opened = open();
    opened.socket.open();
    opened.socket.drop(1006);
    expect(opened.seen).toEqual(["open", "closed 1006"]);
    FakeWs.made = [];
    const refused = open();
    refused.socket.drop(1006);
    expect(refused.seen).toEqual(["closed 1006"]);
  });

  it("sends events as JSON once it is open, and nothing before or after", () => {
    const { voice, socket } = open();
    voice.send({ type: "too.early" });
    socket.open();
    voice.send({ type: "response.create", response: { tool_choice: "none" } });
    socket.drop(1006);
    voice.send({ type: "too.late" });
    expect(socket.sent).toEqual(['{"type":"response.create","response":{"tool_choice":"none"}}']);
  });

  it("closes normally, and reports nothing once this side closed it", () => {
    const { voice, socket, seen } = open();
    socket.open();
    voice.close();
    expect(socket.closedWith).toBe(1000);
    socket.onmessage?.({ data: '{"type":"response.done"}' });
    socket.drop(1000);
    expect(seen).toEqual(["open"]);
    voice.close();
  });

  it("closes a connection that has not opened yet", () => {
    const { voice, socket, seen } = open();
    voice.close();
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
    const port = realtimePort({ WebSocket: Refusing });
    const opening = () => port.open({ model: "gpt-realtime-2.1", bearer: "tok-secret", onOpen() {}, onEvent() {}, onClose() {} });
    expect(opening).toThrow(ConnectionError);
    expect(opening).toThrow("The connection to the voice service could not be opened (SyntaxError).");
  });

  it("reads nothing from a socket's error: its text can quote a header", () => {
    const { socket, seen } = open("tok-secret");
    socket.open();
    const telling = socket.onerror as unknown as (event: { message: string }) => void;
    telling({ message: 'Invalid header "Bearer tok-secret"' });
    socket.drop(1006);
    expect(JSON.stringify(seen)).not.toContain("tok-secret");
    expect(seen).toEqual(["open", "closed 1006"]);
  });
});

describe("a session the service refused", () => {
  it("is a sentence with the service's own reason", () => {
    const refused = refusedSession({ type: "error", error: { type: "invalid_request_error", code: "unknown_parameter", message: " Unknown parameter: 'session.audio.input.format.rate'. " } }, "tok");
    expect(refused).toBeInstanceOf(ConnectionError);
    expect(refused.message).toBe("The voice service refused the session: Unknown parameter: 'session.audio.input.format.rate'.");
    expect(refused.cause).toBeUndefined();
  });

  it("never holds the bearer, and cuts a long reason short", () => {
    const bearer = "sk-test-0123456789 with a space";
    const echo = refusedSession({ type: "error", error: { message: `Bad header 'Authorization: Bearer ${bearer}' for key ${bearer}.` } }, bearer);
    expect(echo.message).toMatch(/^The voice service refused the session: /u);
    expect(echo.message).not.toContain("sk-test");
    expect(echo.message).not.toContain("with a space");
    const long = refusedSession({ type: "error", error: { message: "x".repeat(5_000) } }, "tok");
    expect(long.message).toBe(`The voice service refused the session: ${"x".repeat(300)}…`);
  });

  it.each<[string, unknown]>([
    ["no error at all", undefined],
    ["an error without a message", { code: "server_error" }],
    ["a message that is not text", { message: { nested: "trace 9f3c" } }],
    ["an empty message", { message: "  " }],
  ])("says only that it was refused when the service gave %s", (_, error) => {
    expect(refusedSession({ type: "error", error }, "tok").message).toBe("The voice service refused the session.");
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
