/**
 * The row under a crewmate's thread header (bb's `experimental_threadHeaderRow`): its task, the title its
 * card has on the board, the board's column and its last status line, with a button back to the board on
 * the first mate's thread. Any other thread gets nothing, and takes no space.
 */
import { experimental_useRpcQuery, useBbNavigate, type BbNavigate, type ExperimentalThreadHeaderRowProps } from "@get-bb/plugin-sdk/app";

import { Button } from "../components/ui/button";
import { Icon } from "../components/ui/icon";
import { rpcContract } from "../shared/contract";
import type { CrewHeader } from "../shared/types";
import { COLUMN_TITLES, STATE_WORDS } from "./format";
import { SHIP_ICON } from "./icons";
import { introStore } from "./intro-store";

/**
 * Opens the first mate's thread with the FirstMate tab beside it. The tab opens from inside that thread's
 * view, once it is on screen (`BoardOpener` in `intro.tsx`), as at the end of the first-run guide.
 */
export function showBoard(navigate: Pick<BbNavigate, "toThread">, mateThreadId: string): void {
  introStore.showBoardFor(mateThreadId);
  navigate.toThread(mateThreadId);
}

export function CrewHeaderRowView({ header, onShowBoard }: { header: CrewHeader; onShowBoard: () => void }) {
  const status = header.report === null ? null : `${STATE_WORDS[header.report.state]}: ${header.report.text}`;
  return (
    <div className="flex min-w-0 items-center gap-2 border-b border-border px-3 py-1 text-xs" aria-label="FirstMate crewmate">
      <Icon name={SHIP_ICON} className="size-3.5 shrink-0 text-muted-foreground" />
      {header.taskId === null ? null : <span className="shrink-0 font-mono text-muted-foreground">{header.taskId}</span>}
      <span className="min-w-0 shrink truncate font-medium" title={header.title}>
        {header.title}
      </span>
      <span className="shrink-0 rounded border border-border px-1.5 text-muted-foreground">{COLUMN_TITLES[header.column]}</span>
      {status === null ? null : (
        <span className="min-w-0 flex-1 truncate text-muted-foreground" title={status}>
          {status}
        </span>
      )}
      <Button type="button" size="sm" variant="ghost" className="ml-auto h-6 shrink-0 px-2 text-xs" onClick={onShowBoard}>
        Board
      </Button>
    </div>
  );
}

export function CrewHeaderRow({ threadId }: ExperimentalThreadHeaderRowProps) {
  const query = experimental_useRpcQuery({ contract: rpcContract, method: "crew.header", input: { threadId } });
  const navigate = useBbNavigate();
  const header = query.data ?? null;
  if (header === null) return null;
  return <CrewHeaderRowView header={header} onShowBoard={() => showBoard(navigate, header.mateThreadId)} />;
}
