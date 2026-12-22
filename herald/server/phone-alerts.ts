/**
 * Herald's word on the phone app's own alerts. bb shell's bridge plugin
 * alerts the phone about a finished or failed turn with the agent's own words
 * unless a plugin supplies others in time (its `alerts.text`, bridge 0.9.6);
 * Herald supplies the sentence it notifies with. For a finished turn the
 * sentence tool kept quiet, Herald has the bridge drop the alert instead
 * (`alerts.skip`, bridge 0.9.7). See AGENTS.md, "The phone app's alerts".
 *
 * Most servers have no such bridge, so a call that fails or gets no answer
 * is the normal case: one log line per kind of call until one works, never a
 * retry, and nothing that waits on it.
 */
import type { AttentionReason } from "../shared/herald";
import { pushKindOf } from "../shared/push";
import type { Log } from "./ports";

export interface AlertText {
  threadId: string;
  kind: "turn-finished" | "thread-error";
  body: string;
}

/** The bridge's calls; each rejects when there is no bridge, or it is off or too old. */
export interface PhoneAlertsPort {
  /** Resolves while bb still hands this copy of Herald thread events; rejects once it is being turned off or removed. */
  registered(): Promise<unknown>;
  text(text: AlertText, signal: AbortSignal): Promise<unknown>;
  /** Drops the alert still waiting for the thread's finished turn. */
  skip(threadId: string, signal: AbortSignal): Promise<unknown>;
}

/** What each call would have done, for the log. */
const CALLS = {
  text: "took Herald's sentence for the phone app's alerts",
  skip: "could skip a quiet turn's alert on the phone app",
} as const;

/** The bridge answers at once, from memory; past this it is taken for missing. */
export const PHONE_ALERTS_TIMEOUT_MS = 10_000;

/** Why a call failed, without the error's message, which could quote the sentence. */
function failureOf(error: unknown): string {
  if (typeof error === "object" && error !== null && "status" in error && typeof error.status === "number") return `HTTP ${error.status}`;
  return error instanceof Error ? error.name : "unknown error";
}

export class PhoneAlerts {
  /** The calls whose failure was logged and that have not worked since: a bridge can know one and not the other. */
  private readonly missing = new Set<keyof typeof CALLS>();
  private closed = false;

  constructor(
    private readonly port: PhoneAlertsPort,
    private readonly log: Log,
  ) {}

  /** Whether Herald still hears of new turns, and so knows which one an alert is about. Never rejects. */
  hearsEvents(): Promise<boolean> {
    return this.port.registered().then(
      () => true,
      () => false,
    );
  }

  /** Returns at once and never throws. Questions and approvals are the bridge's own. */
  supply(threadId: string, reason: AttentionReason, sentence: string): void {
    const kind = pushKindOf(reason);
    if (kind === "pending-interaction") return;
    void this.call("text", (signal) => this.port.text({ threadId, kind, body: sentence }, signal));
  }

  /** The thread's finished turn needs no alert. Returns at once and never throws. */
  skipFinished(threadId: string): void {
    void this.call("skip", (signal) => this.port.skip(threadId, signal));
  }

  /** On unload: a call still out ends unheard, since bb may have stopped this instance's log. */
  close(): void {
    this.closed = true;
  }

  private async call(what: keyof typeof CALLS, run: (signal: AbortSignal) => Promise<unknown>): Promise<void> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<string>((resolve) => {
      timer = setTimeout(() => {
        resolve(`no answer in ${PHONE_ALERTS_TIMEOUT_MS / 1000} seconds`);
        controller.abort();
      }, PHONE_ALERTS_TIMEOUT_MS);
      timer.unref?.();
    });
    const answered = (async () => {
      try {
        await run(controller.signal);
        return null;
      } catch (error) {
        return failureOf(error);
      }
    })();
    const failure = await Promise.race([answered, timedOut]);
    clearTimeout(timer);
    if (this.closed) return;
    if (failure === null) {
      this.missing.delete(what);
      return;
    }
    if (!this.missing.has(what)) {
      this.log.info(`No bb shell bridge ${CALLS[what]} (${failure}). That is normal without the bb shell app; not logged again until one does.`);
    }
    this.missing.add(what);
  }
}
