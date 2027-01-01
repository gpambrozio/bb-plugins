// What a live run reads of a session's log (the plugin's `log.sessions` and `log.entries`). The sound is relayed
// by the bb server, so a page sees nothing of what the voice service heard and said: the log is where a run
// learns it. Kinds and titles are the ones server/core writes.

/** One kept session, as `log.sessions` lists it (newest first). */
export interface LoggedSession {
  id: string;
  startedAt: number;
  endedAt: number | null;
  reason: string | null;
}

/** One entry of a session's log, as `log.entries` gives it (oldest first). */
export interface LogEntry {
  seq: number;
  at: number;
  kind: string;
  title: string;
  text: string | null;
}

/** The entry for a sound the voice paused for and went on after: a cough, a breath, its own echo. */
export const PAUSED = "Paused for a sound that was not speech";

export type Match = (entry: LogEntry) => boolean;
/** What the voice said, a reply at a time. */
export const said: Match = (entry) => entry.kind === "said";
/**
 * What the user was heard to say, words that could not be written down included. The words taken as a yes have
 * an entry of their own (`yes`), which is not counted here: they would be heard twice.
 */
export const heard: Match = (entry) => entry.kind === "heard" && entry.title !== "Stopped for what was said" && entry.title !== "Yes" && entry.title !== "A yes too soon to count";
export const paused: Match = (entry) => entry.kind === "ignored" && entry.title === PAUSED;

/** An action stored to be read back: its words are the read-back. */
export const proposed: Match = (entry) => entry.kind === "lookup" && entry.title === "Proposed";
/** The words taken as the yes to a read-back. */
export const yes: Match = (entry) => entry.kind === "heard" && entry.title === "Yes";
/** What became of an action a yes was taken for: its words are the sentence the voice says of it. */
export const carriedOut: Match = (entry) => entry.kind === "session" && (entry.title === "Done" || entry.title === "Not done" || entry.title === "Not known");
/** A proposal dropped: its words say why. */
export const notConfirmed: Match = (entry) => entry.kind === "session" && entry.title === "Not confirmed";
/** The voice asking once more after an answer it could not take, before it reads the action back again. */
export const askedAgain: Match = (entry) => said(entry) && (entry.text ?? "").startsWith("I did not catch that.");
/**
 * How the service wrote down something said into the microphone, whatever the server then made of it: words
 * ("Heard", or "Yes" where a log has only that for a yes), a filler or a sound ("Ignored", a pause), or words
 * that could not be written down.
 */
export const writtenDown: Match = (entry) => entry.kind === "ignored" || (entry.kind === "heard" && entry.title !== "Stopped for what was said");

/**
 * Whether words were written down in Latin letters, as English is. The session asks for English: a short word
 * written in another script ("Stop" in Japanese or Korean letters was seen) says the hint did not reach the service.
 */
export function inLatinLetters(text: string): boolean {
  return !/[^\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/u.test(text);
}

/** The session a Talk became: the newest one the log did not know before the tap. Null while there is none yet. */
export function sessionSince(sessions: LoggedSession[], known: string[]): LoggedSession | null {
  return sessions.find((session) => !known.includes(session.id)) ?? null;
}

/** The first entry that matches after the entry numbered `afterSeq` (0 for the log's start). */
export function firstAfter(entries: LogEntry[], afterSeq: number, match: Match): LogEntry | null {
  return entries.find((entry) => entry.seq > afterSeq && match(entry)) ?? null;
}

/** A session's log by what it told, each list in the log's order. */
export interface Told {
  said: string[];
  /** The user's words as the service wrote them down (which shows the language it took them for); null where it could not. */
  heard: (string | null)[];
  /** What each pause was for: the sound's words, or null when there were none. */
  paused: (string | null)[];
  /** Noise while nothing was being said. */
  ignored: (string | null)[];
  lookups: string[];
  /** The read-backs of the actions proposed. */
  proposed: string[];
  /** The words taken as a yes. */
  yes: string[];
  /** What became of each action a yes was taken for, as the log has it: "Done: …" or "Not done: …". */
  done: string[];
  /** Why each proposal that was dropped was dropped. */
  notConfirmed: string[];
  errors: string[];
  /** Why the session ended; null while it has not. */
  ending: string | null;
}

export function toldBy(entries: LogEntry[]): Told {
  const texts = (match: Match): (string | null)[] => entries.filter(match).map((entry) => entry.text);
  return {
    said: texts(said).map((text) => text ?? ""),
    heard: texts(heard),
    paused: texts(paused),
    ignored: texts((entry) => entry.kind === "ignored" && !paused(entry)),
    lookups: texts((entry) => entry.kind === "lookup" && !proposed(entry)).map((text) => text ?? ""),
    proposed: texts(proposed).map((text) => text ?? ""),
    yes: texts(yes).map((text) => text ?? ""),
    done: entries.filter(carriedOut).map((entry) => `${entry.title}: ${entry.text ?? ""}`),
    notConfirmed: texts(notConfirmed).map((text) => text ?? ""),
    errors: entries.filter((entry) => entry.kind === "error").map((entry) => (entry.text === null ? entry.title : `${entry.title}: ${entry.text}`)),
    ending: entries.find((entry) => entry.kind === "session" && entry.title === "Voice ended")?.text ?? null,
  };
}
