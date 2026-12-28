/**
 * What bb shows on the FirstMate tab: "FirstMate (2 waiting)", or its plain title at zero. bb runs this for
 * every open FirstMate tab all the time, with the panel closed too, so it reads one number
 * (`fleet.waiting`), and again only when the server says it may have changed. bb before 0.52.1 never calls
 * it, and its tab keeps the plain title.
 */
import { experimental_useRpcQuery, type ExperimentalTabPresentation } from "@get-bb/plugin-sdk/app";
import { useSyncExternalStore } from "react";

import { rpcContract } from "../shared/contract";

export const TAB_TITLE = "FirstMate";

/** bb's own test for a phone-sized window, where its tab strip becomes a pager. */
const COMPACT = "(max-width: 767px)";

function subscribeCompact(onChange: () => void): () => void {
  const query = window.matchMedia(COMPACT);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

const isCompact = () => window.matchMedia(COMPACT).matches;

/**
 * bb 0.52.1's phone pager draws a tab's title and leaves out its status, and cuts the title at about a
 * dozen letters. So there the number goes in the title, short enough to fit.
 */
export function useWaitingStatus({ threadId }: { threadId: string }): ExperimentalTabPresentation {
  const { data: waiting = 0 } = experimental_useRpcQuery({ contract: rpcContract, method: "fleet.waiting", input: { threadId } });
  const compact = useSyncExternalStore(subscribeCompact, isCompact);
  if (waiting === 0) return { status: null };
  return compact ? { title: `${TAB_TITLE} (${waiting})` } : { status: `${waiting} waiting` };
}
