// What the voice said: one entry per reply the server asked the service for, under a key the server chose,
// joined to the service's response id once the service names it. The service reports a reply done before
// the window has played its sound, so "heard to its end" needs both reports, and no cut. One reply is active
// at a time: from when it is asked for until it is done and its sound is over (ended, cut, or there was
// none), or until the service refused it. One that completed with written words has a sound to wait for.
// Plain data and pure functions: each returns a new ledger, and every time is an argument.

export type ReplyPurpose = "greeting" | "request" | "after-tool" | "script";

export interface Reply {
  key: string;
  /** The service's id for the reply; null until the service has created it. */
  responseId: string | null;
  purpose: ReplyPurpose;
  /** The user's request this reply answers; null for a reply nobody asked for. */
  requestId: number | null;
  askedAt: number;
  /** How often it was asked for before and ended without a sound (talk.ts asks for it again, up to a limit). */
  retries: number;
  /** The sentence a reply of purpose "script" says, word for word; no other reply has one. */
  script?: string;
  /** The reply's words as the service wrote them down, every part of it. */
  said: string;
  /** The service reported the reply finished, whatever its status. */
  done: boolean;
  /** It finished with the status "completed". */
  completed: boolean;
  audioStartedAt: number | null;
  /**
   * When its audio played to the end; null until then, and it stays null for a reply cut first. A reply
   * cut after its audio ended keeps this time and is marked cut, so to know whether a reply was heard
   * read `heardToItsEnd`, not this.
   */
  heardAt: number | null;
  /** The rest of its sound was dropped, or it finished any other way than completed. */
  cut: boolean;
}

export interface Speech {
  byKey: Record<string, Reply>;
  /** Reply keys in the order they were asked for. */
  order: string[];
  activeKey: string | null;
}

export const noSpeech: Speech = { byKey: {}, order: [], activeKey: null };

/** The reply an event belongs to: the one with that response id, or the active one when the event names none. */
export function replyOf(s: Speech, responseId: string | null): Reply | null {
  if (responseId === null) return s.activeKey === null ? null : s.byKey[s.activeKey];
  const key = s.order.find((candidate) => s.byKey[candidate].responseId === responseId);
  return key === undefined ? null : s.byKey[key];
}

function isOver(reply: Reply): boolean {
  if (!reply.done) return false;
  if (reply.cut || reply.heardAt !== null) return true;
  // Done before its sound was reported at all: it made none, unless it completed with words written down.
  return reply.audioStartedAt === null && !(reply.completed && reply.said !== "");
}

/** An event for a reply this ledger does not hold changes nothing: the same ledger comes back. */
function change(s: Speech, reply: Reply | null, fields: Partial<Reply>): Speech {
  if (reply === null) return s;
  const next: Reply = { ...reply, ...fields };
  const activeKey = s.activeKey === next.key && isOver(next) ? null : s.activeKey;
  return { byKey: { ...s.byKey, [next.key]: next }, order: s.order, activeKey };
}

/** The server asked the service for a reply. It becomes the active one, so none may be active. */
export function asked(s: Speech, reply: Pick<Reply, "key" | "purpose" | "requestId" | "askedAt" | "retries" | "script">): Speech {
  if (Object.hasOwn(s.byKey, reply.key)) throw new Error(`The reply "${reply.key}" was already asked for.`);
  if (s.activeKey !== null) throw new Error(`The reply "${reply.key}" was asked for while "${s.activeKey}" is still active.`);
  const added: Reply = {
    key: reply.key,
    responseId: null,
    purpose: reply.purpose,
    requestId: reply.requestId,
    askedAt: reply.askedAt,
    retries: reply.retries,
    script: reply.script,
    said: "",
    done: false,
    completed: false,
    audioStartedAt: null,
    heardAt: null,
    cut: false,
  };
  return { byKey: { ...s.byKey, [added.key]: added }, order: [...s.order, added.key], activeKey: added.key };
}

/** The service created the reply asked for under `key`, and named it. */
export function created(s: Speech, key: string, responseId: string): Speech {
  return change(s, Object.hasOwn(s.byKey, key) ? s.byKey[key] : null, { responseId });
}

/**
 * The service refused to make the reply asked for under `key`, so it never got a response id. The reply
 * leaves the ledger and no longer counts as active: the same key can be asked for again, or another reply.
 * A reply the service did create is left as it is, and so is a key this ledger does not hold: the same
 * ledger comes back.
 */
export function refused(s: Speech, key: string): Speech {
  if (!Object.hasOwn(s.byKey, key) || s.byKey[key].responseId !== null) return s;
  const byKey = Object.fromEntries(Object.entries(s.byKey).filter(([held]) => held !== key));
  return { byKey, order: s.order.filter((held) => held !== key), activeKey: s.activeKey === key ? null : s.activeKey };
}

/** The service wrote down what the reply said. A reply written down in parts keeps them all, in order. */
export function saidWords(s: Speech, responseId: string, transcript: string): Speech {
  const reply = replyOf(s, responseId);
  if (reply === null) return s;
  return change(s, reply, { said: reply.said === "" ? transcript : `${reply.said} ${transcript}` });
}

/** The service reported the reply finished. Any status but "completed" marks it cut. */
export function finished(s: Speech, responseId: string, status: string): Speech {
  const reply = replyOf(s, responseId);
  if (reply === null) return s;
  const completed = status === "completed";
  return change(s, reply, { done: true, completed, cut: reply.cut || !completed });
}

/** The window played the first of the reply's sound. */
export function audioStarted(s: Speech, responseId: string, at: number): Speech {
  return change(s, replyOf(s, responseId), { audioStartedAt: at });
}

/**
 * The reply's audio played to its end, unless it was cut first. It ended when that was first told: a second
 * report moves nothing, or the thirty seconds for a yes (CF-3) would be counted from the later one.
 */
export function audioEnded(s: Speech, responseId: string, at: number): Speech {
  const reply = replyOf(s, responseId);
  if (reply === null || reply.cut || reply.heardAt !== null) return s;
  return change(s, reply, { heardAt: at });
}

/** The rest of the reply's sound is dropped: the user talked over it, or its end was never reported. */
export function audioCut(s: Speech, responseId: string): Speech {
  return change(s, replyOf(s, responseId), { cut: true });
}

/** True only when the reply completed, its audio played to the end and nothing cut it. */
export function heardToItsEnd(r: Reply): boolean {
  return r.completed && r.heardAt !== null && !r.cut;
}
