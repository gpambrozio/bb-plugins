// The actions port over bb's SDK: the eight calls of this slice, each one call to bb for one thread or project.
// What bb refuses is thrown on as bb said it; carryOut makes the sentence. Nothing here chooses what to do.
import type { BbPluginApi } from "@get-bb/plugin-sdk";

import type { ActionsPort } from "./port";
import { NotDone } from "./run";

/** A message's parts: the words the user is shown, and the note only the agent is given (S-2). */
function parts(text: string, note: string) {
  return [
    { type: "text" as const, text, mentions: [] },
    { type: "text" as const, text: note, mentions: [], visibility: "agent-only" as const },
  ];
}

export function sdkActions(bb: BbPluginApi): ActionsPort {
  const threads = bb.sdk.threads;
  return {
    async send({ threadId, text, note }) {
      // S-1: behind a running turn, never into it. bb answers which it was, and what a queued message waits for:
      // of its many reasons only a busy thread is a running turn, and only an interaction is the thread's question.
      const sent = await threads.send({ threadId, mode: "queue-if-active", input: parts(text, note) });
      if (sent.delivery !== "queued") return { delivery: "sent", waitsFor: null };
      const kind = sent.queuedMessage.waitingOn?.kind;
      return { delivery: "queued", waitsFor: kind === "thread-busy" ? "turn" : kind === "interaction" ? "question" : "other" };
    },
    async start({ projectId, text, note }) {
      // S-3: where it works, and the provider, model and permissions, are the project's own: none is named here.
      await threads.spawn({ projectId, environment: { type: "project-default" }, input: parts(text, note) });
    },
    async stop(threadId) {
      const { status } = await threads.stop({ threadId });
      // bb answers once it tried: a thread still stopping is one whose machine has not confirmed the interrupt.
      if (status === "stopping") throw new NotDone("the stop was asked for, and bb has not confirmed it yet");
    },
    async rename(threadId, title) {
      await threads.update({ threadId, title });
    },
    async pin(threadId) {
      await threads.pin({ threadId });
    },
    async unpin(threadId) {
      await threads.unpin({ threadId });
    },
    async markRead(threadId) {
      await threads.markRead({ threadId });
    },
    async markUnread(threadId) {
      await threads.markUnread({ threadId });
    },
  };
}
