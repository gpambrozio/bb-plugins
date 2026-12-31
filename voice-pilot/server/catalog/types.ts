// The action catalog's vocabulary, shared by the tools that propose, the core that waits for the yes, and the
// port that carries out: what an action is, and what a proposal fixes. Plain data, importing nothing.

/** The direct actions (ACT-1). The kind of an action is the catalog's, never the voice's (ACT-5). */
export type ActionId = "send" | "start" | "stop" | "rename" | "pin" | "unpin" | "mark_read" | "mark_unread";

export interface CatalogEntry {
  id: ActionId;
  /** Its plain name, and what the voice model searches when it looks for an action. */
  name: string;
  description: string;
  /** Slice 2 holds direct actions only; a delegated entry is a hand-over (slice 5). */
  kind: "direct";
  /** What a proposal of it must name. */
  needs: { thread: boolean; project: boolean; text: "none" | "message" | "request" | "title" };
  /** The word a plain yes may carry after it: "yes, send it". */
  verb: string;
}

/**
 * What a proposal fixes at the moment it is read back, and what the yes then carries out: exactly this, on this
 * target, with this text, once (CF-4). The ids are bb's and never reach the voice.
 */
export interface Proposal {
  action: ActionId;
  threadId: string | null;
  threadTitle: string | null;
  projectId: string | null;
  projectName: string | null;
  /** The message, the new thread's request, or the new title: whole, as it was read back. */
  text: string | null;
  /** The written words of the request that asked for it, for the note that goes with a message (S-2). */
  words: string;
  /** The read-back, in CF-2's wording: the only thing the voice says of it. */
  readBack: string;
  verb: string;
}

/** What became of a proposal the user said yes to, as bb answered (P-7). */
export interface ActionOutcome {
  ok: boolean;
  /** What the voice says: "Sent to …", "Queued for …", "Renamed: it was …, it is now …", or "Not done: …". No bb id in it (P-8). */
  sentence: string;
  /** What "undo that" would propose (ACT-6); null when the action cannot be put back, or was not done. */
  undo: Pick<Proposal, "action" | "threadId" | "threadTitle" | "projectId" | "projectName" | "text"> | null;
}
