/**
 * Herald's sentence for the phone app's own alerts. bb shell's bridge plugin
 * alerts the phone about a finished or failed turn with the agent's own words
 * unless a plugin supplies others in time (its `alerts.text`, bridge 0.9.6);
 * Herald supplies the sentence it notifies with. See AGENTS.md, "Herald's
 * sentence on the phone app's alerts".
 *
 * Most servers have no such bridge, so a call that fails or gets no answer
 * is the normal case: one log line until a call works, never a retry, and
 * nothing that waits on it.
 */
import type { AttentionReason } from "../shared/herald";
import { pushKindOf } from "../shared/push";
import type { Log } from "./ports";

export interface AlertText {
  threadId: string;
  kind: "turn-finished" | "thread-error";
  body: string;
}

/** Hands one text to the bridge; rejects when there is none, or it is off or too old. */
export type AlertTextPort = (text: AlertText, signal: AbortSignal) => Promise<unknown>;

/** The bridge answers at once, from memory; past this it is taken for missing. */
export const ALERT_TEXT_TIMEOUT_MS = 10_000;

/** Why a call failed, without the error's message, which could quote the sentence. */
function failureOf(error: unknown): string {
  if (typeof error === "object" && error !== null && "status" in error && typeof error.status === "number") return `HTTP ${error.status}`;
  return error instanceof Error ? error.name : "unknown error";
}

export class AlertTexts {
  /** A failure was logged and no call has worked since. */
  private missing = false;
  private closed = false;

  constructor(
    private readonly port: AlertTextPort,
    private readonly log: Log,
  ) {}

  /** Returns at once and never throws. Questions and approvals are the bridge's own. */
  supply(threadId: string, reason: AttentionReason, sentence: string): void {
    const kind = pushKindOf(reason);
    if (kind === "pending-interaction") return;
    void this.call({ threadId, kind, body: sentence });
  }

  /** On unload: a call still out ends unheard, since bb may have stopped this instance's log. */
  close(): void {
    this.closed = true;
  }

  private async call(text: AlertText): Promise<void> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<string>((resolve) => {
      timer = setTimeout(() => {
        resolve(`no answer in ${ALERT_TEXT_TIMEOUT_MS / 1000} seconds`);
        controller.abort();
      }, ALERT_TEXT_TIMEOUT_MS);
      timer.unref?.();
    });
    const answered = (async () => {
      try {
        await this.port(text, controller.signal);
        return null;
      } catch (error) {
        return failureOf(error);
      }
    })();
    const failure = await Promise.race([answered, timedOut]);
    clearTimeout(timer);
    if (this.closed) return;
    if (failure !== null && !this.missing) {
      this.log.info(`No bb shell bridge took Herald's sentence for the phone app's alerts (${failure}). That is normal without the bb shell app; not logged again until one does.`);
    }
    this.missing = failure !== null;
  }
}
