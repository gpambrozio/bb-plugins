/**
 * The reviews across projects and their counts, for the Reviews page, its sidebar badge, a thread's
 * Info row and context, and the Review tab's status, and the ones no live thread can open, which the
 * page offers to delete. Each re-reads when any review's threads change (`REVIEWS_CHANNEL`) and when
 * the realtime link comes back, since signals sent while it was down are lost.
 */
import { useRealtime, useRealtimeConnectionState, useRpc } from "@get-bb/plugin-sdk/app";
import { useCallback, useEffect, useRef, useState } from "react";

import type { RpcContract } from "../shared/contract";
import { REVIEWS_CHANNEL, targetKey, type ReviewSummary, type Target } from "../shared/types";

export { parseReviewSubPath, reviewSubPath } from "../shared/routes";

/**
 * Runs `read` now, on every review change and on a reconnect; the latest answer wins. A new `key`
 * (what `read` asks about) reads again, and an answer shows only under the key it was asked for: from
 * the first render of a new key, the previous one's is gone.
 */
function useLiveRead<T>(read: () => Promise<T>, channel: string, key = ""): { data: T | undefined; error: string | null } {
  const [state, setState] = useState<{ key: string; data: T | undefined; error: string | null }>({ key, data: undefined, error: null });
  const generation = useRef(0);
  const latest = useRef({ read, key });
  latest.current = { read, key };
  const refresh = useCallback(() => {
    const mine = ++generation.current;
    const asked = latest.current;
    asked.read().then(
      (data) => mine === generation.current && setState({ key: asked.key, data, error: null }),
      (error: unknown) =>
        mine === generation.current &&
        setState((previous) => ({
          key: asked.key,
          data: previous.key === asked.key ? previous.data : undefined,
          error: error instanceof Error ? error.message : String(error),
        })),
    );
  }, []);
  useEffect(() => refresh(), [refresh, channel, key]);
  useRealtime(channel, () => refresh());
  const connection = useRealtimeConnectionState();
  const last = useRef(connection);
  useEffect(() => {
    if (connection === "connected" && last.current !== "connected") refresh();
    last.current = connection;
  }, [connection, refresh]);
  return state.key === key ? state : { data: undefined, error: null };
}

export function useReviews() {
  const rpc = useRpc<RpcContract>();
  return useLiveRead(async () => (await rpc.call("listReviews", {})).reviews, REVIEWS_CHANNEL);
}

/** The reviews no live thread can open (their threads archived, their workspaces gone). */
export function useOrphanReviews() {
  const rpc = useRpc<RpcContract>();
  return useLiveRead(async () => (await rpc.call("orphanReviews", {})).reviews, REVIEWS_CHANNEL);
}

/** Open and all comment threads in one workspace, or in every review with null. */
export function useReviewCounts(environmentId: string | null) {
  const rpc = useRpc<RpcContract>();
  return useLiveRead(() => rpc.call("reviewCounts", environmentId === null ? {} : { environmentId }), REVIEWS_CHANNEL, environmentId ?? "");
}

/** How many comment threads are open, as the thread context card's row and the Review tab say it. */
export function openLabel(open: number): string {
  return `${open} open`;
}

/** Whether a listed review is the one a subPath names. */
export function isReview(review: ReviewSummary, selected: { threadId: string; target: Target } | null): boolean {
  return selected !== null && review.threadId === selected.threadId && targetKey(review.target) === targetKey(selected.target);
}
