// The narrow port the server acts through: the direct actions of this slice and nothing else (P-2). Answering a
// question and denying an approval join it in slice 3. Whatever is not here cannot be done by voice.
export interface ActionsPort {
  /**
   * Queues behind a running turn, never cuts into one (S-1). `note` goes with it for the agent only (S-2).
   * `waitsFor` says what a queued message waits for, as bb answered: the running turn, the thread's own
   * pending question, or something else; null for a message that was sent.
   */
  send(a: { threadId: string; text: string; note: string }): Promise<{ delivery: "sent" | "queued"; waitsFor: "turn" | "question" | "other" | null }>;
  /** A new thread in the project, with the project's defaults and the request as its first message (S-3). */
  start(a: { projectId: string; text: string; note: string }): Promise<void>;
  /** Ends the thread's running turn. */
  stop(threadId: string): Promise<void>;
  rename(threadId: string, title: string): Promise<void>;
  pin(threadId: string): Promise<void>;
  unpin(threadId: string): Promise<void>;
  markRead(threadId: string): Promise<void>;
  markUnread(threadId: string): Promise<void>;
}
