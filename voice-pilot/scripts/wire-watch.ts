// What a live run keeps of what passes between the window and the server: a Talk's answer and the sound socket's
// words. Both carry the ticket the sound socket is opened with, in the answer and in the socket's address, and
// nothing here repeats it: a run's output is kept and shown.
import { PLUGIN_HTTP, SOUND_ROUTE } from "../shared/sound.ts";

/** What to say of a Talk's answer: a refusal as it is (cut to 400 characters), an answer with a ticket never. */
export function talkAnswer(status: number, body: string): string {
  return `${status} ${body.includes("ticket") ? "(a session and the ticket for its sound)" : body.slice(0, 400)}`;
}

/** A text with any ticket taken out, as an address or as JSON carries one: for what is kept of another program's log. */
export function withoutTickets(text: string): string {
  return text.replace(/\b(ticket=)[^&\s"']+/gu, "$1[redacted]").replace(/("ticket"\s*:\s*")[^"]*/gu, "$1[redacted]");
}

/** Whether a socket's address is the plugin's sound socket. The address itself is never kept: it holds the ticket. */
export function isSoundSocket(url: string): boolean {
  const path = url.split("?")[0];
  return path.endsWith(PLUGIN_HTTP + SOUND_ROUTE);
}

const SERVER_WORDS = ["ready", "end", "hold", "resume", "cut"] as const;
const WINDOW_STATES = ["playing", "held", "ended", "cut"] as const;

/** One text frame of the sound socket: a word of the server's, or the state of one of the window's reports. */
export interface SoundWord {
  at: number;
  from: "server" | "window";
  word: (typeof SERVER_WORDS)[number] | (typeof WINDOW_STATES)[number];
  /** The reply it is about; null for "ready". */
  reply: number | null;
  /** How much of the reply the window had played, in a report of its own. */
  ms: number | null;
}

/** Reads a text frame of the sound socket (shared/sound.ts). Null for anything that is not one of its words from that side. */
export function soundWord(from: SoundWord["from"], text: string, at: number): SoundWord | null {
  let frame: { t?: unknown; reply?: unknown; ms?: unknown; state?: unknown } | null;
  try {
    frame = JSON.parse(text) as typeof frame;
  } catch {
    return null;
  }
  if (typeof frame !== "object" || frame === null) return null;
  const reply = typeof frame.reply === "number" ? frame.reply : null;
  if (from === "server") {
    const word = SERVER_WORDS.find((each) => each === frame.t);
    return word === undefined ? null : { at, from, word, reply, ms: null };
  }
  const state = frame.t === "played" ? WINDOW_STATES.find((each) => each === frame.state) : undefined;
  return state === undefined ? null : { at, from, word: state, reply, ms: typeof frame.ms === "number" ? frame.ms : null };
}

/** A sound socket's words, counted. */
export interface SoundTally {
  /** Replies any sound of which was played. */
  replies: number;
  holds: number;
  /** Holds the voice went on after: the sound was no speech. */
  resumed: number;
  /** Replies cut: the user talked over them. */
  cut: number;
  /** Replies the window reported played to their end. */
  playedToTheEnd: number;
}

export function soundTally(words: SoundWord[]): SoundTally {
  const count = (from: SoundWord["from"], word: SoundWord["word"]): number => words.filter((each) => each.from === from && each.word === word).length;
  return {
    replies: new Set(words.filter((each) => each.from === "window" && each.word === "playing").map((each) => each.reply)).size,
    holds: count("server", "hold"),
    resumed: count("server", "resume"),
    cut: count("server", "cut"),
    playedToTheEnd: count("window", "ended"),
  };
}

/**
 * The reply the window began to play last, and how its sound came to its end: played out, cut, or neither yet.
 * Null when the window has played nothing. A read-back counts as heard only once it was played out, so a run
 * looks here before it answers one.
 */
export function lastSounded(words: SoundWord[]): { reply: number | null; how: "ended" | "cut" | "sounding" } | null {
  const began = words.map((each) => each.from === "window" && each.word === "playing").lastIndexOf(true);
  if (began === -1) return null;
  const { reply } = words[began];
  const after = words.slice(began + 1).filter((each) => each.reply === reply);
  if (after.some((each) => each.word === "cut")) return { reply, how: "cut" };
  return { reply, how: after.some((each) => each.from === "window" && each.word === "ended") ? "ended" : "sounding" };
}
