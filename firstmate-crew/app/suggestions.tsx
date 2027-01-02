/**
 * The first mate's suggestions, one line each: a button per next step it wrote in `data/suggestions.md`.
 * Pressing one sends its prompt to the first mate; once the send has landed, the suggestion is taken out of the
 * file, and the first mate's thread is brought into view. A send that fails leaves the line where it was.
 *
 * Beside the button, never inside it, so that none of them can send: the files its words name, a chevron that
 * opens the whole message under the line (shown only when something is cut), and a trash, which takes the line
 * out of the file without sending anything and records it as dismissed, so the board hides it should the first
 * mate write it again. A removed suggestion can be taken back with Undo; a sent one is not recorded.
 *
 * Bringing the thread into view is `toThread`, and the board is a panel on that same thread, so on a wide
 * layout the chat is already beside it. bb gives a plugin no way to close a thread's side panel, so on a phone
 * the board stays open over the chat; the line going away is what shows the send landed.
 */
import { useBbNavigate, useRpc } from "@get-bb/plugin-sdk/app";
import { useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";

import { Icon } from "../components/ui/icon";
import { cn } from "../lib/utils";
import type { rpcContract } from "../server";
import type { Suggestion, SuggestionCard as SuggestionWithFiles } from "../shared/types";
import { CardFilesButton } from "./card-files";
import { ErrorBoundary } from "./error-boundary";
import { reportError } from "./notify";
import { BODY, SMALL } from "./sizes";
import { suggestionRemovals } from "./suggestion-removals";
import { useMateSender } from "./use-mate-sender";

export function Suggestions({
  suggestions,
  mateThreadId,
  onChanged,
}: {
  suggestions: readonly SuggestionWithFiles[];
  mateThreadId: string;
  onChanged: () => void;
}) {
  const rpc = useRpc<typeof rpcContract>();
  const navigate = useBbNavigate();
  const mate = useMateSender();
  // Removals outlive this list: a tab switch can unmount it while a request is out. See ./suggestion-removals.
  useSyncExternalStore(suggestionRemovals.subscribe, suggestionRemovals.version);

  if (suggestions.length === 0) return null;

  function pick(suggestion: Suggestion): void {
    // Refused while another message is on its way, so a double press sends the prompt once. The removal is
    // by label and prompt, so a file the first mate rewrote meanwhile loses this suggestion or nothing.
    mate.ask(suggestion.prompt, () => {
      take(suggestion, "suggestion.remove");
      navigate.toThread(mateThreadId);
    });
  }

  // Sent: taken out of the file. Trashed: also recorded as dismissed.
  function take({ label, prompt }: Suggestion, method: "suggestion.remove" | "suggestion.dismiss", onTaken?: () => void): void {
    void suggestionRemovals.run({ label, prompt }, () =>
      rpc
        .call(method, { label, prompt })
        .then(() => {
          onTaken?.();
          onChanged();
        })
        .catch(reportError),
    );
  }

  function dismiss(suggestion: Suggestion, next: Suggestion | undefined): void {
    take(suggestion, "suggestion.dismiss", () =>
      toast("Suggestion removed", {
        description: suggestion.label,
        action: { label: "Undo", onClick: () => restore(suggestion, next) },
      }),
    );
  }

  function restore({ label, prompt }: Suggestion, next: Suggestion | undefined): void {
    const before = next === undefined ? null : { label: next.label, prompt: next.prompt };
    rpc.call("suggestion.restore", { label, prompt, before }).then(onChanged).catch(reportError);
  }

  return (
    <section aria-label="Suggestions" className="flex flex-col gap-1.5">
      <h3 className={cn("font-semibold text-subtle-foreground", SMALL)}>Suggestions</h3>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,300px),1fr))] items-start gap-x-2 gap-y-1.5">
        {suggestions.map((suggestion, index) => (
          <ErrorBoundary key={`${index}:${suggestion.label}`} what={`the suggestion "${suggestion.label}"`} resetKey={suggestion}>
            <SuggestionLine
              suggestion={suggestion}
              mateThreadId={mateThreadId}
              busy={suggestionRemovals.pending(suggestion)}
              sending={mate.sending}
              onPick={() => pick(suggestion)}
              onRemove={() => dismiss(suggestion, suggestions[index + 1])}
            />
          </ErrorBoundary>
        ))}
      </div>
    </section>
  );
}

function SuggestionLine({
  suggestion,
  mateThreadId,
  busy,
  sending,
  onPick,
  onRemove,
}: {
  suggestion: SuggestionWithFiles;
  mateThreadId: string;
  busy: boolean;
  sending: boolean;
  onPick: () => void;
  onRemove: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const clipped = useClipped(expanded, suggestion);
  const fullId = useId();

  const side = "flex shrink-0 cursor-pointer items-center rounded-md px-1.5 text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring max-md:pointer-coarse:px-2.5";

  return (
    <div className="flex min-w-0 flex-col rounded-lg border border-border bg-background text-foreground data-[busy=true]:opacity-50" data-busy={busy}>
      <div className="flex items-stretch pr-1">
        <button
          type="button"
          disabled={busy || sending}
          onClick={onPick}
          aria-label={`${suggestion.label}: send "${suggestion.prompt}" to the first mate`}
          className="flex min-w-0 flex-1 cursor-pointer items-baseline gap-2 rounded-l-[7px] py-1.5 pl-2.5 pr-1 text-left hover:bg-state-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed max-md:pointer-coarse:min-h-11 max-md:pointer-coarse:items-center"
        >
          <span ref={clipped.label} className={cn("font-semibold", BODY, expanded ? "min-w-0 [overflow-wrap:anywhere]" : "min-w-0 truncate")}>
            {suggestion.label}
          </span>
          {expanded ? null : (
            <span ref={clipped.prompt} className={cn("min-w-0 flex-1 truncate text-subtle-foreground", SMALL)}>
              {suggestion.prompt}
            </span>
          )}
        </button>
        <CardFilesButton
          files={suggestion.files}
          mateThreadId={mateThreadId}
          subject={`the suggestion "${suggestion.label}"`}
          compact
          className="h-auto self-stretch max-md:pointer-coarse:h-auto"
        />
        {expanded || clipped.cut ? (
          <button
            type="button"
            onClick={() => setExpanded(!expanded)}
            aria-expanded={expanded}
            aria-controls={expanded ? fullId : undefined}
            aria-label={`${expanded ? "Hide" : "Show"} the whole suggestion: ${suggestion.label}`}
            className={side}
          >
            <Icon name={expanded ? "ChevronUp" : "ChevronDown"} className="size-4" />
          </button>
        ) : null}
        <button type="button" disabled={busy} onClick={onRemove} aria-label={`Remove suggestion: ${suggestion.label}`} className={cn(side, "disabled:cursor-not-allowed")}>
          <Icon name="Trash2" className="size-4" />
        </button>
      </div>
      {expanded ? (
        <p id={fullId} className={cn("cursor-text select-text whitespace-pre-wrap border-t border-border px-2.5 py-2 text-muted-foreground [overflow-wrap:anywhere]", SMALL)}>
          {suggestion.prompt}
        </p>
      ) : null}
    </div>
  );
}

/**
 * Whether the closed line cuts its label or prompt, measured again whenever either line changes size.
 * Assumed cut where the browser cannot say (no `ResizeObserver`), so the whole text is always one press
 * away. While expanded nothing is measured; the chevron stays to fold it again.
 */
function useClipped(expanded: boolean, suggestion: Suggestion) {
  const label = useRef<HTMLSpanElement>(null);
  const prompt = useRef<HTMLSpanElement>(null);
  const [cut, setCut] = useState(true);

  useLayoutEffect(() => {
    if (expanded || typeof ResizeObserver === "undefined") return;
    const lines = [label.current, prompt.current].filter((line) => line !== null);
    const measure = () => setCut(lines.some((line) => line.scrollWidth > line.clientWidth || line.scrollHeight > line.clientHeight));
    const observer = new ResizeObserver(measure);
    lines.forEach((line) => observer.observe(line));
    measure();
    return () => observer.disconnect();
  }, [expanded, suggestion.label, suggestion.prompt]);

  return { label, prompt, cut };
}
