/**
 * Holds direct sends off the previous first mate's thread while a restart hands over from it.
 *
 * A restart checks the first mate is at rest, then starts the new one, moves the crew, copies the tabs and
 * archives the previous thread. Something sent to the previous thread meanwhile — the captain typing in it,
 * a crewmate's `bb thread tell` — would start a turn the restart then stops, or wait in a queue bb never
 * sends once the thread is archived. So, from the last check until the restart is done, bb's
 * `message.dispatch` hook refuses such a send with a message saying where it goes now.
 *
 * It refuses only what a person or an agent sends to that one thread. bb's own notices (`initiator:
 * "system"`: a child finished, a crewmate moved) and FirstMate's own messages (the stand-down note) pass:
 * the restart deals with those itself. FirstMate's other messages to the first mate already wait for the
 * restart under the `mate` lock and then go to the new one.
 *
 * bb lets an explicit Send now on a queued message bypass every hook, so this narrows the gap without
 * closing it; the restart's last checks before the archive (`restart.ts`) catch what gets through.
 */
import type { MessageDispatchHookContext, MessageDispatchHookDecision } from "@get-bb/plugin-sdk";

/** What the captain or the sending agent reads when a send to the previous first mate is refused. */
export const HANDOVER_REFUSAL =
  "The first mate is restarting in a new thread, so this thread no longer takes messages. Send this to the new first mate once the restart is done.";

/** The fields of a dispatch the decision reads. */
export type DispatchFacts = Pick<MessageDispatchHookContext, "initiator" | "originPluginId"> & {
  thread: Pick<MessageDispatchHookContext["thread"], "id">;
  queuedMessages: readonly Pick<MessageDispatchHookContext["queuedMessages"][number], "initiator" | "originPluginId">[];
};

export interface Handover {
  /** Refuses direct sends to the thread until the returned function is called. */
  begin(threadId: string): () => void;
  /** bb's `message.dispatch` hook. */
  decide(dispatch: DispatchFacts): MessageDispatchHookDecision;
}

/** One plugin load's hand-overs; `pluginId` is FirstMate's own, whose messages always pass. */
export function createHandover(pluginId: string): Handover {
  const closed = new Set<string>();
  return {
    begin(threadId) {
      closed.add(threadId);
      return () => closed.delete(threadId);
    },
    decide(dispatch) {
      if (!closed.has(dispatch.thread.id)) return { action: "proceed" };
      // A re-attempt of queued messages names each one's author; a fresh send has only the summary.
      const queued = dispatch.queuedMessages ?? [];
      const authors = queued.length > 0 ? queued : [dispatch];
      const passes = authors.every((author) => author.initiator === "system" || author.originPluginId === pluginId);
      return passes ? { action: "proceed" } : { action: "reject", message: HANDOVER_REFUSAL };
    },
  };
}
