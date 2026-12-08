/**
 * Links to one message of a thread. bb 0.51 (get-bb/bb#7954) numbers each message for links (`messageSeq`,
 * given to message metadata components) and opens a thread at one with `toThread(threadId, { messageSeq })`.
 * Without a seq (a bb before 0.51 gave none) the link opens the thread; a bb before 0.51 ignores the option.
 */
import type { BbNavigate } from "@get-bb/plugin-sdk/app";

/** A seq bb takes: a non-negative integer (bb throws `RangeError` on anything else); null otherwise. */
export function linkSeq(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/** Opens the thread at the message, or the thread itself when there is no seq to open. */
export function openThreadAt(navigate: Pick<BbNavigate, "toThread">, threadId: string, messageSeq: number | null | undefined): void {
  const seq = linkSeq(messageSeq);
  if (seq === null) navigate.toThread(threadId);
  else navigate.toThread(threadId, { messageSeq: seq });
}

/** The newest of these seqs, for "back to the session": its last feedback card; null when none is known. */
export function lastSeq(seqs: readonly (number | null | undefined)[]): number | null {
  let newest: number | null = null;
  for (const value of seqs) {
    const seq = linkSeq(value);
    if (seq !== null && (newest === null || seq > newest)) newest = seq;
  }
  return newest;
}
