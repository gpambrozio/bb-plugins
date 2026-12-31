// Session-scoped names for what the voice model is shown. The model never sees a bb id or an address:
// a thread is T1, T2 …, a link is a number, and each means something only in the session that gave it.

export interface Handles {
  /** The thread's handle, made on first use and the same for the rest of the session. */
  thread(id: string): string;
  /** The thread a handle was given for; null for anything else, a bb id included. */
  threadId(handle: string): string | null;
  /** The link's number, from 1, made on first use and the same for the rest of the session. */
  link(url: string): number;
  /** The address a link number was given for, or null. */
  linkUrl(n: number): string | null;
}

/** `T` and a number with no leading zero, as `thread` writes it; the model may change the case or add spaces. */
const THREAD_HANDLE = /^T([1-9]\d*)$/;

export function newHandles(): Handles {
  const threadIds: string[] = [];
  const threadNumbers = new Map<string, number>();
  const urls: string[] = [];
  const linkNumbers = new Map<string, number>();

  /** The number of `key` in `list`, from 1, added when it is new. */
  function numbered(key: string, list: string[], numbers: Map<string, number>): number {
    const known = numbers.get(key);
    if (known !== undefined) return known;
    list.push(key);
    numbers.set(key, list.length);
    return list.length;
  }

  return {
    thread: (id) => `T${numbered(id, threadIds, threadNumbers)}`,
    threadId(handle) {
      const match = THREAD_HANDLE.exec(handle.trim().toUpperCase());
      return match === null ? null : (threadIds[Number(match[1]) - 1] ?? null);
    },
    link: (url) => numbered(url, urls, linkNumbers),
    linkUrl: (n) => (Number.isInteger(n) ? (urls[n - 1] ?? null) : null),
  };
}
