/**
 * The card a thread was started on, where bb shows a thread: a row in its
 * Info tab, an item on its sidebar row's metadata line (drawn while the user
 * turns on Organize → Rows → Metadata), and its thread context (bb 0.51) — a
 * row in the thread context card, and a segment of the context row above the
 * composer in panes that show no card. All read the card the board's `send`
 * stored as the thread's plugin metadata; a thread without one — Add to chat
 * writes none — shows nothing.
 */
import { useEffect, useRef, useState } from "react";
import {
  experimental_DetailRow as DetailRow,
  experimental_ThreadContextCardRow as ThreadContextCardRow,
  experimental_THREAD_INFO_ROW_GROUPS,
  experimental_usePluginId,
  UrlLink,
  useBbNavigate,
  useSdk,
  type ExperimentalThreadContextCardProps,
  type ExperimentalThreadContextSegmentInput,
  type ExperimentalThreadContextSegmentProps,
  type ExperimentalThreadInfoProps,
  type ExperimentalThreadRowMetadataDataInput,
  type ExperimentalThreadRowMetadataProps,
  type PluginAppSlots,
} from "@get-bb/plugin-sdk/app";

import { Icon } from "@/components/ui/icon";
import { isOpenableLink } from "./link";
import { batches, cardFromMetadata, cardReference, threadsToRead, type ThreadCard } from "./thread-card";

/**
 * The card of one thread, read once per mount and again when the thread
 * changes; null while it loads, for a thread without a card, and when the read
 * fails (logged to the console — every surface that shows it is an extra).
 */
export function useThreadCard(threadId: string): ThreadCard | null {
  const sdk = useSdk();
  const sdkRef = useRef(sdk);
  sdkRef.current = sdk;
  const [card, setCard] = useState<ThreadCard | null>(null);

  useEffect(() => {
    setCard(null);
    const controller = new AbortController();
    sdkRef.current.threads.getPluginMetadata({ threadId, signal: controller.signal }).then(
      (metadata) => {
        if (!controller.signal.aborted) setCard(cardFromMetadata(metadata));
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        // Every surface that shows the card is an extra; without it, it shows nothing.
        console.warn(`github-board: could not read the card of thread ${threadId}: ${describe(error)}`);
      },
    );
    return () => controller.abort();
  }, [threadId]);

  return card;
}

/** The Info tab row: the card's reference, linked to GitHub, and its title. */
export function ThreadCardInfoRow({ threadId }: ExperimentalThreadInfoProps) {
  const card = useThreadCard(threadId);
  if (card === null) return null;
  const reference = cardReference(card);
  return (
    <DetailRow label="GitHub card" icon="Github">
      <span className="flex min-w-0 items-baseline gap-2">
        {isOpenableLink(card.url) ? (
          <UrlLink
            href={card.url}
            className="shrink-0 text-primary hover:underline"
            aria-label={`Open ${reference} on GitHub`}
          >
            {reference}
          </UrlLink>
        ) : (
          <span className="shrink-0">{reference}</span>
        )}
        <span className="min-w-0 truncate text-muted-foreground" title={card.title}>
          {card.title}
        </span>
      </span>
    </DetailRow>
  );
}

export type ThreadCards = ReadonlyMap<string, ThreadCard | null>;

/**
 * The thread context card's row: the GitHub mark and `repo#123: title`, which
 * opens the card on GitHub, with the full reference and title in its tooltip.
 */
export function ThreadCardContextRow({ threadId }: ExperimentalThreadContextCardProps) {
  const card = useThreadCard(threadId);
  const navigate = useBbNavigate();
  if (card === null) return null;
  const reference = cardReference(card);
  return (
    <ThreadContextCardRow
      icon="Github"
      label={`${shortReference(card)}: ${card.title}`}
      title={`${reference}: ${card.title}`}
      onClick={isOpenableLink(card.url) ? () => navigate.openUrl(card.url) : undefined}
    />
  );
}

/**
 * The context row's segment, in panes that show no thread context card (a
 * narrow pane, a phone, a thread inside a panel): the GitHub mark and
 * `repo#123`, linked to GitHub, followed by the title while it is the row's
 * only segment, as bb's own Parent thread segment does.
 */
export function ThreadCardContextSegment({ threadId, segments }: ExperimentalThreadContextSegmentProps) {
  const card = useThreadCard(threadId);
  if (card === null) return null;
  const reference = cardReference(card);
  const short = shortReference(card);
  return (
    <div
      className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground"
      title={`${reference}: ${card.title}`}
    >
      <Icon name="Github" className="size-3.5 shrink-0" aria-hidden />
      {isOpenableLink(card.url) ? (
        <UrlLink
          href={card.url}
          className="shrink-0 text-foreground/90 underline underline-offset-2"
          aria-label={`Open ${reference} on GitHub`}
        >
          {short}
        </UrlLink>
      ) : (
        <span className="shrink-0">{short}</span>
      )}
      {segments.length === 1 ? <span className="min-w-0 truncate">{card.title}</span> : null}
    </div>
  );
}

/** Hides the context row's segment for a thread without a card, so bb leaves it out of `segments`. */
export function useThreadCardVisible({ threadId }: ExperimentalThreadContextSegmentInput): boolean {
  return useThreadCard(threadId) !== null;
}

/**
 * The cards of every listed thread the board started, read in batches of 200.
 * bb calls it once for the whole app, and only while a list draws a metadata
 * line — never while the user's Metadata row option is off.
 * A card never changes after the spawn, so each thread is read once; a failed
 * batch is read again the next time bb hands over the list.
 */
export function useThreadCards({ threads }: ExperimentalThreadRowMetadataDataInput): ThreadCards {
  const pluginId = experimental_usePluginId();
  const sdk = useSdk();
  const sdkRef = useRef(sdk);
  sdkRef.current = sdk;
  const [cards, setCards] = useState<ThreadCards>(() => new Map());
  const requested = useRef(new Set<string>());
  const failed = useRef(new Set<string>());
  const key = threadsToRead(threads, pluginId, requested.current).join("\n");
  // While a read has failed, every new list from bb runs the effect again,
  // which asks for the failed threads once more; otherwise only new threads do.
  const retryOn = failed.current.size > 0 ? threads : null;

  useEffect(() => {
    if (key === "") return;
    const ids = key.split("\n");
    for (const id of ids) requested.current.add(id);
    for (const batch of batches(ids)) {
      sdkRef.current.threads.experimental_listPluginMetadata({ threadIds: batch }).then(
        (result) => {
          for (const id of batch) failed.current.delete(id);
          setCards((previous) => {
            const next = new Map(previous);
            for (const id of batch) next.set(id, null);
            for (const row of result.threads) next.set(row.threadId, cardFromMetadata(row.metadata));
            return next;
          });
        },
        (error: unknown) => {
          for (const id of batch) {
            requested.current.delete(id);
            failed.current.add(id);
          }
          console.warn(`github-board: could not read the cards of ${batch.length} threads: ${describe(error)}`);
        },
      );
    }
  }, [key, retryOn]);

  return cards;
}

/** The sidebar row item: the GitHub mark and `repo#123`, the full reference and title in its tooltip. */
export function ThreadCardRowItem({ thread, data }: ExperimentalThreadRowMetadataProps<ThreadCards>) {
  const card = data.get(thread.id);
  if (card === undefined || card === null) return null;
  const reference = cardReference(card);
  return (
    <span
      className="inline-flex min-w-0 items-center gap-1 text-muted-foreground"
      title={`${reference}: ${card.title}`}
      aria-label={`GitHub card ${reference}: ${card.title}`}
    >
      <Icon name="Github" className="size-3 shrink-0" aria-hidden />
      <span className="truncate">{shortReference(card)}</span>
    </span>
  );
}

/**
 * Registers every surface. The thread context item's slot is experimental and
 * new in bb 0.51; it is feature-checked so that a bb without it loses only the
 * context item, not the plugin's whole app.
 */
export function registerThreadCard(slots: PluginAppSlots): void {
  slots.experimental_threadInfoRow({
    id: "card",
    group: experimental_THREAD_INFO_ROW_GROUPS.thread,
    component: ThreadCardInfoRow,
  });
  slots.experimental_threadRowMetadata<ThreadCards>({
    id: "card",
    useData: useThreadCards,
    component: ThreadCardRowItem,
  });
  const partial = slots as Partial<Pick<PluginAppSlots, "experimental_threadContextItem">>;
  if (typeof partial.experimental_threadContextItem === "function") {
    partial.experimental_threadContextItem({
      id: "card",
      title: "GitHub card",
      group: experimental_THREAD_INFO_ROW_GROUPS.thread,
      banner: { summary: ThreadCardContextSegment, useVisible: useThreadCardVisible },
      card: { row: ThreadCardContextRow },
    });
  }
}

/** `repo#123`, the reference without its owner. */
function shortReference(card: ThreadCard): string {
  return `${card.repository.slice(card.repository.lastIndexOf("/") + 1)}#${card.number}`;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
