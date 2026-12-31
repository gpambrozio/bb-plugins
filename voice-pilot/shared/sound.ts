// The sound connection between the window that holds a session and the server: where it is, what a frame is,
// and the few words each side says. The app loads this module at run time, so it imports nothing.

/** Where the plugin's own routes are mounted in bb. */
export const PLUGIN_HTTP = "/api/v1/plugins/voice-pilot/http";
/** The sound socket, and the script of the window's two sound processors (shared/worklets.ts). */
export const SOUND_ROUTE = "/sound";
export const WORKLETS_ROUTE = "/worklets.js";

/** Sound on the wire, both ways: 16-bit little-endian samples, one channel, this many a second. */
export const SOUND_RATE = 24_000;
/** Upward a binary frame is 20 ms of microphone and nothing else: 480 samples, 960 bytes. */
export const UP_FRAME_SAMPLES = 480;
/** Downward a binary frame is its reply's number (uint32, little-endian) and then that reply's sound. */
export const DOWN_HEADER_BYTES = 4;

/** What follows the socket's address: the session, and the ticket its Talk was answered with, which is good once. */
export function soundQuery(sessionId: string, ticket: string): string {
  return `?session=${encodeURIComponent(sessionId)}&ticket=${encodeURIComponent(ticket)}`;
}

/**
 * What the window tells the server, as a text frame: how many milliseconds of a reply it has played, and what
 * it is doing with it. "playing" comes with the first sound and about ten times a second after; "held" answers
 * a hold; "ended" says the reply played out after its end was told; "cut" answers a cut.
 */
export interface Played {
  t: "played";
  reply: number;
  ms: number;
  state: "playing" | "held" | "ended" | "cut";
}

/**
 * What the server tells the window, as text frames. Replies are numbered upward from 1 within a connection.
 * "ready": the connection is the session's, and sound may flow. "end": all of that reply's sound has been
 * sent. "hold": stop playing it at once and keep it. "resume": go on where it was held. "cut": drop what is
 * left of it, and any of its sound that still arrives.
 *
 * A close with code 1000 means the side that closed let go itself: the window after End, a failed start or
 * leaving the screen (its own word follows over the RPCs, and the server waits a moment for it); the server at
 * a session's end (the reason follows in the session's view and stays in its log). Any other close is a
 * connection lost.
 */
export type ToWindow = { t: "ready" } | { t: "end" | "hold" | "resume" | "cut"; reply: number };
