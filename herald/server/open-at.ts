/**
 * Opening a thread at the message a sentence was about (bb 0.51's
 * `navigate.toThread(threadId, { messageSeq })`). The message is the one
 * `server/placement.ts` finds for the sentence; its link sequence is kept
 * with the sentence in the history once the place is settled.
 *
 * Two things here. The Herald page's waiting rows are entries, which the
 * history knows by event id, so the list gets each entry's sequence as it is
 * read. And a sentence is placed by the server as soon as it lands and again
 * when its turn ends, so the page can open it whether or not its thread was
 * ever on screen (where the timeline places it too).
 */
import type { AttentionEntry, HistoryItem } from "../shared/herald";
import type { Log } from "./ports";

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Each entry with the link sequence of its sentence's message, when the
 * thread's history has one for that event. One history read per thread; a
 * read that fails leaves that thread's entries as they are, to open the
 * thread as it is.
 */
export async function withMessageSeqs(
  entries: readonly AttentionEntry[],
  history: (threadId: string) => Promise<HistoryItem[]>,
  log: Log,
): Promise<AttentionEntry[]> {
  const reads = new Map<string, Promise<HistoryItem[]>>();
  const itemsOf = (threadId: string) => {
    let read = reads.get(threadId);
    if (read === undefined) {
      read = history(threadId).catch((error: unknown) => {
        log.warn(`Could not read ${threadId}'s sentence history to open it at its message: ${reasonOf(error)}`);
        return [];
      });
      reads.set(threadId, read);
    }
    return read;
  };
  return Promise.all(
    entries.map(async (entry) => {
      const messageSeq = (await itemsOf(entry.threadId)).find((item) => item.eventId === entry.eventId)?.messageSeq;
      return messageSeq === undefined ? entry : { ...entry, messageSeq };
    }),
  );
}

/**
 * Places a thread's sentences in the background, one run per thread at a
 * time: a request while one runs asks for one more run after it, however
 * many come. `placeThread` answers whether it kept a new link sequence,
 * and then `onPlaced` tells the app to read again. Unload aborts the runs
 * and waits for them.
 */
export class BackgroundPlacement {
  private readonly runs = new Map<string, { again: boolean; done: Promise<void> }>();
  private readonly abort = new AbortController();

  constructor(
    private readonly placeThread: (threadId: string, signal: AbortSignal) => Promise<boolean>,
    private readonly onPlaced: () => void,
    private readonly log: Log,
  ) {}

  request(threadId: string): void {
    if (this.abort.signal.aborted) return;
    const running = this.runs.get(threadId);
    if (running !== undefined) {
      running.again = true;
      return;
    }
    const run = { again: true, done: Promise.resolve() };
    this.runs.set(threadId, run);
    run.done = (async () => {
      try {
        while (run.again && !this.abort.signal.aborted) {
          run.again = false;
          await this.placeOnce(threadId);
        }
      } finally {
        this.runs.delete(threadId);
      }
    })();
  }

  /** Resolves once no run is left; for tests. */
  async settled(): Promise<void> {
    while (this.runs.size > 0) await Promise.all([...this.runs.values()].map((run) => run.done));
  }

  async dispose(): Promise<void> {
    this.abort.abort();
    await this.settled();
  }

  private async placeOnce(threadId: string): Promise<void> {
    try {
      if ((await this.placeThread(threadId, this.abort.signal)) && !this.abort.signal.aborted) this.onPlaced();
    } catch (error) {
      if (!this.abort.signal.aborted) this.log.warn(`Could not place ${threadId}'s sentences in its timeline: ${reasonOf(error)}`);
    }
  }
}
