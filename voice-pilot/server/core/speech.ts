// What the voice said: one entry per reply the server asked the service for, keyed by a key the server
// chose and joined to the service's response id once the service names it. The service reports a reply
// done before its audio has finished playing, so "heard to its end" needs both reports, and no cut.
// Plain data and pure functions: each returns a new ledger, and every time is an argument.
//
// One reply is active at a time: from the moment it is asked for until the service has reported it done
// and its audio is no longer playing (it ended, it was cut, or the reply made no sound).

export type ReplyPurpose = "greeting" | "request" | "after-tool" | "script";

export interface Reply {
  key: string;
  /** The service's id for the reply; null until the service has created it. */
  responseId: string | null;
  purpose: ReplyPurpose;
  /** The user's request this reply answers; null for a reply nobody asked for. */
  requestId: number | null;
  askedAt: number;
  /** The reply's words as the service wrote them down, every part of it. */
  said: string;
  /** The service reported the reply finished, whatever its status. */
  done: boolean;
  /** It finished with the status "completed". */
  completed: boolean;
  audioStartedAt: number | null;
  /** When its audio had played to the end; null until then, and for good once it is cut. */
  heardAt: number | null;
  /** Its audio was cleared, or it finished any other way than completed. */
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
function replyOf(s: Speech, responseId: string | null): Reply | null {
  if (responseId === null) return s.activeKey === null ? null : s.byKey[s.activeKey];
  const key = s.order.find((candidate) => s.byKey[candidate].responseId === responseId);
  return key === undefined ? null : s.byKey[key];
}

function isOver(reply: Reply): boolean {
  return reply.done && (reply.audioStartedAt === null || reply.heardAt !== null || reply.cut);
}

/** An event for a reply this ledger does not hold changes nothing: the same ledger comes back. */
function change(s: Speech, reply: Reply | null, fields: Partial<Reply>): Speech {
  if (reply === null) return s;
  const next: Reply = { ...reply, ...fields };
  const activeKey = s.activeKey === next.key && isOver(next) ? null : s.activeKey;
  return { byKey: { ...s.byKey, [next.key]: next }, order: s.order, activeKey };
}

/** The server asked the service for a reply. It becomes the active one, so none may be active. */
export function asked(s: Speech, reply: Pick<Reply, "key" | "purpose" | "requestId" | "askedAt">): Speech {
  if (Object.hasOwn(s.byKey, reply.key)) throw new Error(`The reply "${reply.key}" was already asked for.`);
  if (s.activeKey !== null) throw new Error(`The reply "${reply.key}" was asked for while "${s.activeKey}" is still active.`);
  const added: Reply = {
    key: reply.key,
    responseId: null,
    purpose: reply.purpose,
    requestId: reply.requestId,
    askedAt: reply.askedAt,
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

export function audioStarted(s: Speech, responseId: string | null, at: number): Speech {
  return change(s, replyOf(s, responseId), { audioStartedAt: at });
}

/** The reply's audio played to its end, unless it was cut first. */
export function audioEnded(s: Speech, responseId: string | null, at: number): Speech {
  const reply = replyOf(s, responseId);
  if (reply === null || reply.cut) return s;
  return change(s, reply, { heardAt: at });
}

/** The reply's audio was cleared before it had all played: the user talked over it, or it was stopped. */
export function audioCleared(s: Speech, responseId: string | null): Speech {
  return change(s, replyOf(s, responseId), { cut: true });
}

/** True only when the reply completed, its audio played to the end and nothing cut it. */
export function heardToItsEnd(r: Reply): boolean {
  return r.completed && r.heardAt !== null && !r.cut;
}
