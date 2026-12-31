// A thread mention as the link that is kept for it. What a numbered link may open (L-2) comes back with slice 6.

/** A thread mention (`@thread:thr_…`) as the link that is kept for it: bb opens it as the thread. */
export function threadLink(threadId: string, message?: string): string {
  return `bb:thread/${threadId}${message === undefined ? "" : `#msg=${message}`}`;
}
