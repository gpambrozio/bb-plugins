/** A card's state as a shape as well as a colour, and the small bars that stand for it in a shelf's heading. */
import type { PieceState } from "./pieces";

const BARS: Readonly<Record<PieceState, string>> = {
  you: "bg-attention",
  stuck: "bg-destructive",
  work: "bg-timeline-accent",
  wait: "bg-muted ring-1 ring-inset ring-input",
  queued: "bg-muted ring-1 ring-inset ring-input",
};

/** One bar per card. The counts beside them say the same in words, so a screen reader skips these. */
export function PieceBars({ states }: { states: readonly PieceState[] }) {
  return (
    <span aria-hidden="true" className="flex flex-wrap gap-[3px]">
      {states.map((state, index) => (
        <i key={index} className={`h-3.5 w-2 rounded-[2px] ${BARS[state]}`} />
      ))}
    </span>
  );
}

const STROKE = { fill: "none", strokeWidth: 1.8, strokeLinecap: "round" } as const;

function Shape({ state }: { state: PieceState | "landed" }) {
  switch (state) {
    case "you":
      return (
        <>
          <circle cx="8" cy="8" r="7" className="fill-attention" />
          <path d="M8 4v4.6M8 11.3v.4" className="stroke-black/80" strokeWidth="2" strokeLinecap="round" />
        </>
      );
    case "stuck":
      return (
        <>
          <path d="M8 1.5 15 14H1z" className="fill-destructive" />
          <path d="M8 6v3.5M8 11.6v.2" className="stroke-background" strokeWidth="1.8" strokeLinecap="round" />
        </>
      );
    case "work":
      return (
        <>
          <circle cx="8" cy="8" r="6" fill="none" className="stroke-timeline-accent/30" strokeWidth="2.5" />
          <path d="M8 2a6 6 0 0 1 6 6" {...STROKE} strokeWidth="2.5" className="origin-center animate-spin stroke-timeline-accent [animation-duration:1.8s] motion-reduce:animate-none" />
        </>
      );
    case "wait":
      return (
        <>
          <circle cx="8" cy="8" r="6" {...STROKE} className="stroke-subtle-foreground" />
          <path d="M8 4.8V8l2 1.5" {...STROKE} className="stroke-subtle-foreground" />
        </>
      );
    case "queued":
      return <circle cx="8" cy="8" r="6" {...STROKE} strokeDasharray="2.4 2.3" className="stroke-subtle-foreground" />;
    case "landed":
      return (
        <>
          <circle cx="8" cy="8" r="7" className="fill-success" />
          <path d="m5 8.2 2.1 2.1L11 6.2" {...STROKE} strokeLinejoin="round" className="stroke-background" />
        </>
      );
  }
}

/** `label` says the state in words; without one, where the words beside it do, a screen reader skips the mark. */
export function PieceMark({ state, label }: { state: PieceState | "landed"; label?: string }) {
  return (
    <svg viewBox="0 0 16 16" {...(label === undefined ? { "aria-hidden": true } : { role: "img", "aria-label": label })} className="block size-4 shrink-0">
      {label === undefined ? null : <title>{label}</title>}
      <Shape state={state} />
    </svg>
  );
}
