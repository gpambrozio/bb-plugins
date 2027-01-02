/**
 * A card's Files button: on every card the board draws (a backlog item, a crewmate, both, a suggestion) that
 * has files, with their count. It opens a popover — a bottom sheet on a phone — listing them, newest first:
 * what the work produced, then the first mate's instructions to the crewmate folded away. The list is read
 * again every time it opens (`card.files`), so files written since the board loaded show up; the count on
 * the button follows the board's own refresh.
 *
 * Picking a file opens it in bb's file preview, through the first mate's workspace, which is the home
 * (`./use-open-home-file`). bb's preview renders text, Markdown, CSV, HTML, images and video, and offers a
 * Download for anything else. It is part of bb's web app, so it works the same from a phone through bb
 * Connect. Which files a card has, and that none leaves the home, is the server's (`server/card-files.ts`).
 */
import { useRpc } from "@get-bb/plugin-sdk/app";
import { useRef, useState } from "react";

import { Button } from "../components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../components/ui/collapsible";
import { Icon } from "../components/ui/icon";
import { Popover, PopoverContent, PopoverTrigger } from "../components/ui/popover";
import { cn } from "../lib/utils";
import type { rpcContract } from "../server";
import type { CardFile, CardFiles } from "../shared/types";
import { fileSize, relativeTime } from "./format";
import { errorText } from "./notify";
import { ErrorBoundary } from "./error-boundary";
import { useOpenHomeFile } from "./use-open-home-file";

type Listing =
  | { state: "loading" }
  | { state: "ready"; files: CardFile[]; more: boolean }
  | { state: "failed"; message: string };

/**
 * The button, or nothing for a card with no files. Opening a file needs the first mate's workspace, so a
 * card shown with no first mate aboard gets no button either. A board read from an older copy of the
 * plugin has no `files` at all: bb keeps the last read of the board across an update of the plugin, and
 * the old server answers until the new one has loaded. Such a card has no button, and anything else that
 * goes wrong in the Files list takes only the button away, never the card or the board.
 */
export function CardFilesButton({
  files,
  mateThreadId,
  subject,
  compact = false,
  className,
}: {
  /** Missing on a board read from a copy of the plugin before Files. */
  files: CardFiles | undefined;
  mateThreadId: string | null;
  /** What the card is, for the button's name: "Files of fix-login". */
  subject: string;
  /** Only the icon and the count, where the card has no room for the word. */
  compact?: boolean;
  className?: string;
}) {
  if (files === undefined || !(files.count > 0) || mateThreadId === null) return null;
  return (
    <ErrorBoundary what={`the Files of ${subject}`} resetKey={files}>
      <FilesPopover files={files} mateThreadId={mateThreadId} subject={subject} compact={compact} className={className} />
    </ErrorBoundary>
  );
}

function FilesPopover({
  files,
  mateThreadId,
  subject,
  compact,
  className,
}: {
  files: CardFiles;
  mateThreadId: string;
  subject: string;
  compact: boolean;
  className?: string;
}) {
  const rpc = useRpc<typeof rpcContract>();
  const openHomeFile = useOpenHomeFile(mateThreadId);
  const [open, setOpen] = useState(false);
  const [listing, setListing] = useState<Listing>({ state: "loading" });
  // bb's sheet keeps its content mounted after it closes, so each opening is a fresh key (and folds the
  // instructions again), and only the latest read may land.
  const [opening, setOpening] = useState(0);
  const latest = useRef(0);
  const count = `${files.count}${files.more ? "+" : ""}`;

  function load(): void {
    const id = ++latest.current;
    rpc
      .call("card.files", { taskId: files.taskId, paths: files.paths })
      .then((result) => {
        if (id === latest.current) setListing({ state: "ready", files: result.files, more: result.more });
      })
      .catch((caught: unknown) => {
        if (id === latest.current) setListing({ state: "failed", message: errorText(caught) });
      });
  }

  function onOpenChange(next: boolean): void {
    setOpen(next);
    if (!next) return;
    setOpening((value) => value + 1);
    // What was listed last stays in view while the fresh read is out.
    if (listing.state !== "ready") setListing({ state: "loading" });
    load();
  }

  function pick(file: CardFile): void {
    setOpen(false);
    openHomeFile(file.path);
  }

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          aria-label={`Files of ${subject}: ${count}`}
          className={cn("h-7 shrink-0 gap-1.5 px-1.5 text-xs text-muted-foreground max-md:pointer-coarse:h-10 max-md:pointer-coarse:text-[13px]", className)}
        >
          <Icon name="Paperclip" />
          <span className="tabular-nums">
            {count}
            {compact ? "" : files.count === 1 && !files.more ? " file" : " files"}
          </span>
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-1 p-2" mobileTitle={`Files of ${subject}`}>
        <FileList key={opening} listing={listing} subject={subject} onPick={pick} />
      </PopoverContent>
    </Popover>
  );
}

function FileList({ listing, subject, onPick }: { listing: Listing; subject: string; onPick: (file: CardFile) => void }) {
  if (listing.state === "loading") return <p className="px-2 py-1.5 text-xs text-muted-foreground">Loading files…</p>;
  if (listing.state === "failed") {
    return (
      <p role="alert" className="px-2 py-1.5 text-xs text-destructive">
        Could not list the files: {listing.message}
      </p>
    );
  }
  const work = listing.files.filter((file) => file.kind === "work");
  const instructions = listing.files.filter((file) => file.kind === "instruction");
  return (
    <div className="flex max-h-[min(24rem,60vh)] flex-col gap-1 overflow-y-auto">
      <div className="px-2 pt-1 text-xs font-semibold text-muted-foreground">
        Files of {subject} ({listing.files.length}
        {listing.more ? "+" : ""})
      </div>
      {listing.files.length === 0 ? <p className="px-2 py-1.5 text-xs text-muted-foreground">No files any more.</p> : null}
      {work.map((file) => (
        <FileRow key={file.path} file={file} onPick={onPick} />
      ))}
      {instructions.length === 0 ? null : (
        <Collapsible defaultOpen={work.length === 0} className="flex flex-col gap-1">
          <CollapsibleTrigger className="group flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-left text-xs font-semibold text-muted-foreground hover:text-foreground">
            <Icon name="ChevronRight" className="size-4 group-data-[state=open]:hidden" />
            <Icon name="ChevronDown" className="hidden size-4 group-data-[state=open]:block" />
            The first mate's instructions ({instructions.length})
          </CollapsibleTrigger>
          <CollapsibleContent className="flex flex-col gap-1">
            {instructions.map((file) => (
              <FileRow key={file.path} file={file} onPick={onPick} />
            ))}
          </CollapsibleContent>
        </Collapsible>
      )}
      {listing.more ? <p className="px-2 py-1 text-[11px] text-muted-foreground">Only the first {listing.files.length} files are listed.</p> : null}
    </div>
  );
}

function FileRow({ file, onPick }: { file: CardFile; onPick: (file: CardFile) => void }) {
  return (
    <button
      type="button"
      onClick={() => onPick(file)}
      aria-label={`Open ${file.path}`}
      title={file.path}
      className="flex w-full min-w-0 cursor-pointer items-start gap-2 rounded-md px-2 py-1.5 text-left hover:bg-state-hover max-md:pointer-coarse:py-2.5"
    >
      <Icon name={iconFor(file.name)} className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      <span className="flex min-w-0 flex-col">
        <span className="truncate text-xs font-medium">{file.name}</span>
        <span className="truncate text-[11px] text-muted-foreground">
          {file.folder} · {fileSize(file.size)} · {relativeTime(new Date(file.modifiedMs).toISOString())}
        </span>
      </span>
    </button>
  );
}

const TEXT = /\.(md|markdown|txt|log)$/i;
const CODE = /\.(html?|json|ya?ml|csv|xml|js|ts|tsx|sh|swift|py)$/i;

/** bb's set has no picture glyph: Markdown and text are a page, markup and data are code, the rest a file. */
export function iconFor(name: string): string {
  if (TEXT.test(name)) return "FileText";
  if (CODE.test(name)) return "Code";
  return "File";
}
