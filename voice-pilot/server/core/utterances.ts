// What the user said: one entry per stretch of speech, keyed by the service's audio item id. The service
// reports a stretch in pieces (speech began, the audio was committed, its written form arrived or
// failed), and the pieces of two stretches can interleave, so every piece joins its entry by item id.
// Plain data and pure functions: each returns a new ledger, and every time is an argument.

export interface Utterance {
  itemId: string;
  /** When the service heard speech begin; null when it never said. */
  startedAt: number | null;
  /** When the audio was committed, which is the order things were said in; null until then. */
  committedAt: number | null;
  /** The written form, as the service gave it; null until it arrives. */
  text: string | null;
  /** The service could not write this one down. */
  failed: boolean;
  /** Its words are the voice's own sound come back through the microphone (talk.ts): noise, whatever they say. */
  own: boolean;
  /** It was the answer to a read-back (proposal.ts): used once, and part of no request, whenever its commit comes (P-4). */
  used: boolean;
}

export interface Utterances {
  byId: Record<string, Utterance>;
  /** Item ids in the order they were first seen. */
  order: string[];
}

export const noUtterances: Utterances = { byId: {}, order: [] };

function change(u: Utterances, itemId: string, fields: Partial<Omit<Utterance, "itemId">>): Utterances {
  const known = Object.hasOwn(u.byId, itemId);
  const before: Utterance = known ? u.byId[itemId] : { itemId, startedAt: null, committedAt: null, text: null, failed: false, own: false, used: false };
  return { byId: { ...u.byId, [itemId]: { ...before, ...fields } }, order: known ? u.order : [...u.order, itemId] };
}

/**
 * The service heard the stretch begin. A stretch keeps what it first had: a beginning told again does not move
 * it, and one told only after the stretch was first heard of (its commit, its words) is not believed. A yes
 * must have begun after the read-back's end (CF-3), and a later beginning would make it one.
 */
export function speechStarted(u: Utterances, itemId: string, at: number): Utterances {
  return Object.hasOwn(u.byId, itemId) ? u : change(u, itemId, { startedAt: at });
}

export function committed(u: Utterances, itemId: string, at: number): Utterances {
  return change(u, itemId, { committedAt: at });
}

export function transcribed(u: Utterances, itemId: string, text: string, own = false): Utterances {
  return change(u, itemId, { text, own });
}

export function transcriptFailed(u: Utterances, itemId: string): Utterances {
  return change(u, itemId, { failed: true });
}

export function usedAsAnswer(u: Utterances, itemId: string): Utterances {
  return change(u, itemId, { used: true });
}

type Committed = Utterance & { committedAt: number };

function committedOnes(u: Utterances): Committed[] {
  return u.order.map((itemId) => u.byId[itemId]).filter((utterance): utterance is Committed => utterance.committedAt !== null);
}

/** Committed items whose written form has neither arrived nor failed. */
export function awaitingWords(u: Utterances): Committed[] {
  return committedOnes(u).filter((utterance) => utterance.text === null && !utterance.failed);
}

/** Committed after `at`, oldest first. */
export function since(u: Utterances, at: number): Utterance[] {
  return committedOnes(u)
    .filter((utterance) => utterance.committedAt > at)
    .sort((a, b) => a.committedAt - b.committedAt);
}
