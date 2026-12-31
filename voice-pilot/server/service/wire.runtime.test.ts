import { createHash } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import type { Duplex } from "node:stream";

import { afterEach, describe, expect, it } from "vitest";

import type { ServiceEvent } from "../core/types";
import { type WireDeps, realtimePort } from "./wire";

/** One unmasked frame from the server: 0x1 is text, 0x2 bytes, 0x8 a close. */
function frame(opcode: number, payload: Buffer): Buffer {
  if (payload.length > 125) throw new Error("this test sends short frames only");
  return Buffer.concat([Buffer.from([0x80 | opcode, payload.length]), payload]);
}

/** The payload of the one short masked frame a client sent. */
function unmasked(data: Buffer): { opcode: number; payload: string } {
  const length = data[1] & 0x7f;
  const mask = data.subarray(2, 6);
  const payload = Buffer.from(data.subarray(6, 6 + length).map((byte, at) => byte ^ mask[at % 4]));
  return { opcode: data[0] & 0x0f, payload: payload.toString("utf8") };
}

/** A WebSocket server on this machine, enough of one to answer a handshake and pass a few frames. */
function listen(onUpgrade: (request: IncomingMessage, socket: Duplex) => void): Promise<{ port: number; close(): void }> {
  const server = createServer();
  server.on("upgrade", (request, socket) => {
    const accept = createHash("sha1").update(`${request.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    onUpgrade(request, socket);
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve({ port: (server.address() as AddressInfo).port, close: () => server.close() }));
  });
}

/** How long each step may take: generous, since a busy machine is slow to pass a frame even to itself. */
const WITHIN = { timeout: 4_000 };

let closeServer: () => void = () => undefined;
afterEach(() => closeServer());

// server.ts hands wire.ts this process's own WebSocket, which must take request headers in an init object.
// A browser's does not, and the DOM types say it does not, so the runtime is asked here. The address is this
// machine's: nothing leaves it.
describe("this runtime's own WebSocket, as the control connection uses it", () => {
  it("sends the bearer as a header, hands on text and bytes in order, sends events, and reports the close", async () => {
    const seenByServer: { authorization?: string; url?: string; received: Array<{ opcode: number; payload: string }> } = { received: [] };
    let serverSocket: Duplex | null = null;
    const server = await listen((request, socket) => {
      seenByServer.authorization = request.headers.authorization;
      seenByServer.url = request.url;
      serverSocket = socket;
      socket.on("data", (data: Buffer) => seenByServer.received.push(unmasked(data)));
      socket.write(frame(0x1, Buffer.from('{"type":"session.created"}')));
      socket.write(frame(0x2, Buffer.from('{"type":"response.done"}')));
    });
    closeServer = server.close;

    const Native = WebSocket as unknown as WireDeps["WebSocket"];
    /** The real WebSocket, sent to this machine instead of the voice service. */
    const Here = function (url: string, init: { headers: Record<string, string> }) {
      return new Native(`ws://127.0.0.1:${server.port}/v1/realtime${new URL(url).search}`, init);
    } as unknown as WireDeps["WebSocket"];
    const noFetch = async (): Promise<Response> => {
      throw new Error("this test makes no HTTP request");
    };

    const events: Array<ServiceEvent | string> = [];
    const sideband = realtimePort({ fetch: noFetch, WebSocket: Here }).openSideband({
      callId: "rtc_abc",
      bearer: "tok-secret",
      onOpen: () => events.push("open"),
      onEvent: (event) => events.push(event),
      onClose: (code) => events.push(`closed ${code}`),
    });

    await expect.poll(() => events, WITHIN).toEqual(["open", { type: "session.created" }, { type: "response.done" }]);
    expect(seenByServer.authorization).toBe("Bearer tok-secret");
    expect(seenByServer.url).toBe("/v1/realtime?call_id=rtc_abc");

    sideband.send({ type: "response.create", response: { tool_choice: "none" } });
    await expect.poll(() => seenByServer.received, WITHIN).toEqual([{ opcode: 0x1, payload: '{"type":"response.create","response":{"tool_choice":"none"}}' }]);

    // The service's side closes the connection: the code reaches the session.
    (serverSocket as unknown as Duplex).end(frame(0x8, Buffer.from([0x03, 0xe9])));
    await expect.poll(() => events.at(-1), WITHIN).toBe("closed 1001");
  });
});
