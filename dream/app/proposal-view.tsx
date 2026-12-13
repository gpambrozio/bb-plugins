/**
 * A waiting dry run's proposal: the counts, then every memory file the dream would add, change or
 * delete, as a line diff against the memory as it is now (MEMORY.md included), with Apply and
 * Discard. Apply and Discard are the same calls the project card makes. When a file Apply would
 * change has changed in the memory since the dry run, the view says so and Apply is off, because the
 * server refuses it then.
 *
 * Before applying, each file can be edited (the text it will have after Apply) or deleted (it will
 * not exist after Apply), and either undone by going back to the dream's version. Each change is
 * saved with the proposal on the dream machine at once, so it survives a reload; the diff, the counts
 * and the dangling-links check then show what Apply will write, and Apply sends the revision it shows
 * so a change made elsewhere since is refused rather than applied unseen.
 */
import { Markdown, useRpc } from "@get-bb/plugin-sdk/app";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

import type { RpcContract } from "../shared/contract";
import { changeText, when } from "../shared/format";
import { lineDiff } from "../shared/line-diff";
import type { FileEdit, ProposalDiff, ProposalFile } from "../shared/types";
import { DanglingLinks } from "./dangling-links";
import { errorText } from "./use-dream";

const KIND_TEXT: Record<ProposalFile["kind"], string> = { added: "Added", changed: "Changed", deleted: "Deleted" };

/** The file as Apply will leave it; a server before 0.2.0 sends no `result`, and had no edits. */
function resultOf(file: ProposalFile): string | null {
  return file.result === undefined ? file.proposed : file.result;
}

/** What the owner's edit does to the file, said plainly; null when there is none. */
function editText(file: ProposalFile): string | null {
  if (file.edit === "deleted") return file.kind === "added" ? "You deleted this file: Apply will not add it." : "You deleted this file: Apply removes it from the memory.";
  if (file.edit === "edited") return "Your edit: the diff shows the memory now against the text Apply will write.";
  return null;
}

function FileDiff({ file, disabled, onEdit }: { file: ProposalFile; disabled: boolean; onEdit(edit: FileEdit | null): Promise<boolean> }) {
  const [draft, setDraft] = useState<string | null>(null);
  const result = resultOf(file);
  const edit = file.edit ?? null;
  const rows = lineDiff(file.current, result);
  // The editor starts from what Apply would write, or, for a file that would not exist, the dream's
  // text, or for one the dream deletes, the memory's.
  const startText = result ?? file.proposed ?? file.current ?? "";

  async function save(next: FileEdit | null) {
    if (await onEdit(next)) setDraft(null);
  }

  return (
    <section className="rounded-md border border-border">
      <header className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2">
        <span className={cn("rounded-full border px-2 py-0.5 text-xs", file.kind === "deleted" ? "border-destructive text-destructive" : file.kind === "added" ? "border-success text-success" : "border-border text-muted-foreground")}>
          {KIND_TEXT[file.kind]}
        </span>
        {edit ? (
          <span className={cn("rounded-full border px-2 py-0.5 text-xs", edit === "deleted" ? "border-destructive text-destructive" : "border-warning text-warning-text")}>
            {edit === "deleted" ? "Deleted by you" : "Edited by you"}
          </span>
        ) : null}
        <span className="min-w-0 flex-1 truncate font-mono text-xs">{file.path}</span>
        {file.baseChanged ? <span className="text-xs text-warning-text">changed in the memory since the dry run</span> : null}
        {draft === null ? (
          <div className="flex flex-wrap gap-1">
            <Button size="sm" variant="ghost" aria-label={`Edit ${file.path}`} disabled={disabled || file.truncated} onClick={() => setDraft(startText)}>
              <Icon name="Edit" />
              Edit
            </Button>
            {result !== null ? (
              <Button size="sm" variant="ghost" aria-label={`Delete ${file.path}`} disabled={disabled} onClick={() => void save({ kind: "deleted" })}>
                <Icon name="Trash2" />
                Delete
              </Button>
            ) : null}
            {edit ? (
              <Button size="sm" variant="ghost" aria-label={`Use the dream's version of ${file.path}`} disabled={disabled} onClick={() => void save(null)}>
                <Icon name="RotateCcw" />
                Use the dream's version
              </Button>
            ) : null}
          </div>
        ) : null}
      </header>
      {editText(file) ? <p className="border-b border-border px-3 py-1.5 text-xs text-muted-foreground">{editText(file)}</p> : null}
      {draft !== null ? (
        <div className="flex flex-col gap-2 px-3 py-2">
          <Textarea
            aria-label={`Text of ${file.path} after Apply`}
            className="font-mono text-xs"
            rows={Math.min(30, Math.max(6, draft.split("\n").length + 1))}
            value={draft}
            disabled={disabled}
            onChange={(event) => setDraft(event.target.value)}
          />
          <div className="flex flex-wrap gap-2">
            <Button size="sm" disabled={disabled} onClick={() => void save({ kind: "edited", text: draft })}>
              Save edit
            </Button>
            <Button size="sm" variant="outline" disabled={disabled} onClick={() => setDraft(null)}>
              Cancel
            </Button>
          </div>
        </div>
      ) : null}
      <div className="overflow-x-auto py-1 font-mono text-xs" role="table" aria-label={`Changes to ${file.path}`}>
        {rows.length === 0 ? <p className="px-3 py-1 text-muted-foreground">{file.current === null && result === null ? "This file will not be added." : "No line changes."}</p> : null}
        {rows.map((row, index) =>
          row.kind === "skip" ? (
            <div key={index} className="bg-state-hover px-3 py-0.5 text-muted-foreground" role="row">
              … {row.count} unchanged {row.count === 1 ? "line" : "lines"}
            </div>
          ) : (
            <div
              key={index}
              role="row"
              data-kind={row.kind}
              className={cn("flex whitespace-pre px-3", row.kind === "add" && "text-success", row.kind === "del" && "text-destructive")}
            >
              <span className="w-4 shrink-0 select-none">{row.kind === "add" ? "+" : row.kind === "del" ? "−" : " "}</span>
              <span>{row.text}</span>
            </div>
          ),
        )}
        {file.truncated ? <p className="px-3 py-1 text-muted-foreground">The file is too long to show in full; this is its beginning.</p> : null}
      </div>
    </section>
  );
}

export function ProposalView({ projectId, projectName, busy, onClose, onChanged }: { projectId: string; projectName: string; busy: boolean; onClose(): void; onChanged(): void }) {
  const rpc = useRpc<RpcContract>();
  const [proposal, setProposal] = useState<ProposalDiff | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);

  const load = useCallback(() => {
    rpc
      .call("proposal", { projectId })
      .then((next) => {
        setProposal(next);
        setError(null);
      })
      .catch((caught: unknown) => setError(errorText(caught)));
  }, [rpc, projectId]);

  useEffect(load, [load]);

  /** Saves one file's edit, and shows the proposal as it now stands; answers whether it was saved. */
  async function editFile(file: string, edit: FileEdit | null): Promise<boolean> {
    if (proposal === null) return false;
    setWorking(true);
    try {
      setProposal(await rpc.call("editProposal", { projectId, stamp: proposal.stamp, path: file, edit }));
      return true;
    } catch (caught) {
      toast.error(`${edit === null ? "Undo" : edit.kind === "deleted" ? "Delete" : "Edit"}: ${errorText(caught)}`);
      load();
      return false;
    } finally {
      setWorking(false);
    }
  }

  async function act(label: string, work: () => Promise<string>) {
    setWorking(true);
    try {
      toast.success(await work());
      onChanged();
      onClose();
    } catch (caught) {
      toast.error(`${label}: ${errorText(caught)}`);
      load();
    } finally {
      setWorking(false);
    }
  }

  const stale = proposal?.files.filter((file) => file.baseChanged).map((file) => file.path) ?? [];
  const edited = proposal?.files.filter((file) => file.edit === "edited").length ?? 0;
  const deleted = proposal?.files.filter((file) => file.edit === "deleted").length ?? 0;

  return (
    <div className="flex flex-col gap-4 px-4 py-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="ghost" onClick={onClose}>
          <Icon name="ChevronLeft" />
          Projects
        </Button>
        <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">
          Dry run for {projectName}
          {proposal ? <span className="font-normal text-muted-foreground"> · {when(proposal.createdAt)}</span> : null}
        </h2>
      </div>
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
      {proposal === null && error === null ? <p className="text-sm text-muted-foreground">Loading…</p> : null}
      {proposal ? (
        <>
          <p className="text-sm">
            Would {changeText(proposal.changes, true).toLowerCase()}: {proposal.changes.changed.length} changed, {proposal.changes.added.length} added,{" "}
            {proposal.changes.deleted.length} deleted.
            {edited + deleted > 0 ? (
              <span className="text-muted-foreground">
                {" "}
                With your changes: {[edited > 0 ? `${edited} edited` : null, deleted > 0 ? `${deleted} deleted` : null].filter((part) => part !== null).join(", ")}.
              </span>
            ) : (
              <span className="text-muted-foreground"> You can edit or delete any of these files before applying.</span>
            )}
          </p>
          {stale.length > 0 ? (
            <div className="rounded-md border border-warning px-3 py-2 text-sm text-warning-text" role="alert">
              The memory has changed since this dry run: {stale.join(", ")}. Applying it would undo those changes, so Apply is off. Discard it and dream
              again.
            </div>
          ) : null}
          <DanglingLinks links={proposal.danglingLinks} />
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              disabled={working || busy || stale.length > 0}
              onClick={() =>
                void act("Apply", async () => {
                  // A server before 0.2.0 sends no revision; a key holding undefined is not plain JSON.
                  const reviewed = proposal.revision === undefined ? {} : { revision: proposal.revision };
                  const result = await rpc.call("apply", { projectId, stamp: proposal.stamp, ...reviewed });
                  const yours = (result.edited?.length ?? 0) + (result.removed?.length ?? 0);
                  return `Applied to ${projectName}: ${changeText(result.changes)}${yours > 0 ? ", with your changes" : ""}.`;
                })
              }
            >
              Apply
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={working || busy}
              onClick={() =>
                void act("Discard", async () => {
                  await rpc.call("discard", { projectId, stamp: proposal.stamp });
                  return `Discarded the dry run for ${projectName}.`;
                })
              }
            >
              Discard
            </Button>
          </div>
          {proposal.summary ? (
            <details className="rounded-md border border-border px-3 py-2">
              <summary className="cursor-pointer text-sm">The dream's summary</summary>
              <Markdown content={proposal.summary} className="mt-2 text-sm" />
            </details>
          ) : null}
          {proposal.files.map((file) => (
            <FileDiff key={file.path} file={file} disabled={working || busy} onEdit={(edit) => editFile(file.path, edit)} />
          ))}
        </>
      ) : null}
    </div>
  );
}
