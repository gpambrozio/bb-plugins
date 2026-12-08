/**
 * A row in the thread's Info tab: how many review comment threads its workspace has open, with a
 * button that opens the Review tab. Nothing for a workspace with none.
 */
import { experimental_DetailRow as DetailRow, experimental_useAppPanel, type ExperimentalThreadInfoProps } from "@get-bb/plugin-sdk/app";

import { Button } from "@/components/ui/button";

import { useReviewCounts } from "./reviews";
import { openReviewTab } from "./tab";

/** A workspace's open and all comment threads, as the Info row and the thread context card say them. */
export function countsSentence({ open, total }: { open: number; total: number }): string {
  return open === 0 ? `${total} comment thread${total === 1 ? "" : "s"}, all closed` : `${open} open of ${total} comment threads`;
}

export function ReviewInfoRow({ environment }: ExperimentalThreadInfoProps) {
  const panel = experimental_useAppPanel();
  const { data } = useReviewCounts(environment?.id ?? "none");
  if (environment === null || data === undefined || data.total === 0) return null;
  return (
    <DetailRow label="Review" icon="FileDiff">
      <span className="flex items-center gap-2">
        <span>{countsSentence(data)}</span>
        <Button type="button" variant="ghost" size="sm" className="h-6 px-1.5 text-xs" onClick={() => openReviewTab(panel)}>
          Open
        </Button>
      </span>
    </DetailRow>
  );
}
