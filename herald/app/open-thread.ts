/**
 * Opens a thread from the Herald page: at the message its sentence was about
 * when Herald knows that message's link sequence (bb 0.51), and as it is
 * otherwise — a sentence from before Herald kept it, or a bb whose timeline
 * has none. bb 0.47 to 0.50 read only `split` from `toThread`'s options, so
 * a sequence would be ignored there all the same; none is ever kept on them.
 */
import type { BbNavigate } from "@get-bb/plugin-sdk/app";

export function openThread(navigate: Pick<BbNavigate, "toThread">, threadId: string, messageSeq: number | undefined): void {
  if (messageSeq === undefined) navigate.toThread(threadId);
  else navigate.toThread(threadId, { messageSeq });
}
