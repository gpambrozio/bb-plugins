/**
 * Keeps one part of the board from taking the rest down. bb draws a whole slot that throws as a single
 * "plugin crashed" chip, so without this one card bb's data surprises (a board read from an older copy of
 * the plugin, say) would blank the FirstMate tab. What failed is logged and replaced by `fallback`, or by
 * nothing; a new `resetKey` (the next read of the board) tries again.
 */
import { Component, type ReactNode } from "react";

type Props = {
  /** What is drawn inside, for the log: "the card fix-login". */
  what: string;
  /** Drawn in place of what failed. Nothing by default. */
  fallback?: (error: Error) => ReactNode;
  /** Told once something inside could not be drawn. */
  onFailed?: (() => void) | undefined;
  /** When it changes, what failed is drawn again. */
  resetKey?: unknown;
  children: ReactNode;
};

type State = { error: Error | null; resetKey: unknown };

export class ErrorBoundary extends Component<Props, State> {
  override state: State = { error: null, resetKey: this.props.resetKey };

  static getDerivedStateFromError(error: unknown): Partial<State> {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  static getDerivedStateFromProps(props: Props, state: State): Partial<State> | null {
    return Object.is(props.resetKey, state.resetKey) ? null : { error: null, resetKey: props.resetKey };
  }

  override componentDidCatch(error: unknown): void {
    console.error(`FirstMate: ${this.props.what} could not be drawn`, error);
    this.props.onFailed?.();
  }

  override render(): ReactNode {
    if (this.state.error === null) return this.props.children;
    return this.props.fallback?.(this.state.error) ?? null;
  }
}
