/**
 * Keeps a patch Pierre cannot draw to its own file. Pierre throws on a patch that is not exactly one
 * file diff (an empty one, say, when a file reverted while its patch loaded); without this the throw
 * reaches bb's slot boundary, which disables the whole tab for the session.
 */
import { Component, type ReactNode } from "react";

import { Button } from "@/components/ui/button";

interface Props {
  /** The patch drawn: a new one (a reload) clears the error and draws again. */
  patch: string;
  onRetry: () => void;
  children: ReactNode;
}

export class PatchBoundary extends Component<Props, { error: Error | null; patch: string }> {
  state = { error: null as Error | null, patch: this.props.patch };

  static getDerivedStateFromError(error: unknown) {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  static getDerivedStateFromProps(props: Props, state: { error: Error | null; patch: string }) {
    return props.patch === state.patch ? null : { error: null, patch: props.patch };
  }

  // Draws the same patch again at once (what threw may have passed), and asks for a fresh one. One that
  // still throws settles back on the error: nothing clears it again until a new patch or another click.
  private retry = () => {
    this.setState({ error: null });
    this.props.onRetry();
  };

  componentDidCatch(error: unknown) {
    console.warn("[diff-review] could not draw a file's diff", error);
  }

  render() {
    if (this.state.error === null) return this.props.children;
    return (
      <div className="flex items-center gap-2 px-3 py-2 text-xs text-muted-foreground">
        Could not show this file's diff ({this.state.error.message}).
        <Button type="button" variant="outline" size="sm" onClick={this.retry}>
          Try again
        </Button>
      </div>
    );
  }
}
