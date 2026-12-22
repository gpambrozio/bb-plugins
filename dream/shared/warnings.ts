/**
 * What a waiting dry run's proposal warns about. The one source for everyone who shows it: the proposal
 * view, `bb dream proposal` and the commands that change a file, and what a tweak thread starts with.
 * Computed from the proposal as it stands, so an edit that fixes a warning clears it. No SDK import.
 */
import { linksText, printable } from "./format";
import type { DanglingLinkInfo, ProposalDiff } from "./types";

export type ProposalWarning =
  /** Files a session changed after the dry run copied them: Apply is refused. */
  | { kind: "memory-changed"; title: string; files: string[]; consequence: string }
  /** Links that would point at a memory file that is gone. */
  | { kind: "broken-links"; title: string; links: DanglingLinkInfo[] };

export function proposalWarnings(proposal: Pick<ProposalDiff, "files" | "danglingLinks">): ProposalWarning[] {
  const warnings: ProposalWarning[] = [];
  const changed = proposal.files.filter((file) => file.baseChanged).map((file) => file.path);
  if (changed.length > 0) {
    warnings.push({
      kind: "memory-changed",
      title: "The memory has changed since this dry run",
      files: changed,
      consequence: "Applying it would undo those changes, so Apply is off. Discard it and dream again.",
    });
  }
  const links = linksText(proposal.danglingLinks);
  if (links !== null) warnings.push({ kind: "broken-links", title: links, links: proposal.danglingLinks });
  return warnings;
}

/** A warning on one line, as the CLI prints it. */
export function warningText(warning: ProposalWarning): string {
  return warning.kind === "memory-changed"
    ? `${warning.title}: ${warning.files.map(printable).join(", ")}. ${warning.consequence}`
    : `${warning.title}: ${warning.links.map((entry) => printable(`${entry.file} → ${entry.link}`)).join(", ")}`;
}
