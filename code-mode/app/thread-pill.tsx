// A "Code Mode" pill above a Code Mode thread's composer, always in view while writing in that thread.
// It reads the thread's sticky record through the same keyed query as the row badge and the thread-menu
// line (app/thread-states.ts): the record is written before the first launch, and the server's tag
// invalidation refreshes it, so there is nothing to poll.
//
// Adapted from bb-plugin-claude-code-mode's thread banner (app.tsx, MIT, © 2026 JonniK,
// https://github.com/jonnik-bb-plugins/bb-plugin-claude-code-mode): a bare composer banner, styled as a
// pill.
import { experimental_Icon as Icon, useComposer } from "@get-bb/plugin-sdk/app";
import { useMemo } from "react";

import { CODE_MODE_ICON } from "./toggle-view";
import { useThreadStates } from "./thread-states";
import { FIXED_TEXT } from "./thread-ui";

export const PILL_TEXT = "Code Mode";

export function CodeModePill() {
  const { scope } = useComposer();
  const threadId = scope.kind === "thread" ? scope.threadId : null;
  const keys = useMemo(() => (threadId ? [threadId] : []), [threadId]);
  const states = useThreadStates(keys);
  if (threadId === null || states[threadId] !== "on") return null;
  return (
    <div
      title={`This thread runs in Claude Code's experimental Code Mode. ${FIXED_TEXT}.`}
      className="inline-flex w-fit items-center gap-1 rounded-full bg-primary/15 px-2 py-0.5 text-xs font-medium text-primary"
    >
      <Icon name={CODE_MODE_ICON} className="size-3" aria-hidden />
      {PILL_TEXT}
    </div>
  );
}
