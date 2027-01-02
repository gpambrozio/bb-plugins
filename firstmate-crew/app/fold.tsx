/** A titled part of the board that folds to one line, with a few words at its end: what has landed, the watches. */
import { useId, type ReactNode } from "react";

import { Icon } from "../components/ui/icon";
import { cn } from "../lib/utils";
import { BODY, SMALL } from "./sizes";

export function Fold({
  title,
  summary,
  alarming = false,
  folded,
  onFold,
  children,
}: {
  title: string;
  summary: string;
  /** The summary names something that is wrong. */
  alarming?: boolean;
  folded: boolean;
  onFold: () => void;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section aria-label={title} className="flex flex-col">
      <h3>
        <button
          type="button"
          onClick={onFold}
          aria-expanded={!folded}
          aria-controls={folded ? undefined : id}
          className={cn(
            "flex min-h-8 w-full cursor-pointer items-center gap-1.5 rounded-sm text-left font-semibold text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring max-md:pointer-coarse:min-h-11",
            BODY,
          )}
        >
          <Icon name={folded ? "ChevronRight" : "ChevronDown"} className="size-4 shrink-0" />
          <span className="min-w-0 flex-1 truncate">{title}</span>
          <span className={cn("shrink-0 font-medium", SMALL, alarming ? "text-warning-text" : "text-subtle-foreground")}>{summary}</span>
        </button>
      </h3>
      {folded ? null : <div id={id}>{children}</div>}
    </section>
  );
}
