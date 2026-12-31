// The shell around one session's core, which is pure (core/step.ts): the runner is where it meets time. It gives
// each thing that happens the time it arrived at, steps them one at a time in that order, does what each step
// asks through its Shell, and keeps one timer at the session's next deadline. A tool, an action and the greeting's
// facts are started and not waited for, and the core gets exactly one answer for each, whatever they do. `push` never
// throws: it is called from sockets, timers and promises, where a throw would be the bb server's.
// AGENTS.md's Orientation table says the rest.
import type { EndReason, LogKind, Signal } from "../../shared/protocol";
import type { ActionOutcome, Proposal } from "../catalog/types";
import { end, nextWake, step } from "../core/step";
import type { Effect, Event, Out, State } from "../core/types";
import type { Clock } from "../service/ports";
import type { ToolAbout, ToolResult } from "../tools/run";
import type { Relay } from "./relay";

/** How long a tool has to answer. After that the voice is told it took too long, and a late answer is dropped. */
export const TOOL_TIMEOUT_MS = 20_000;
/** How long bb has to answer for an action. After that the voice says nobody knows whether it was done, and a late answer goes to the log only. */
export const ACTION_TIMEOUT_MS = 20_000;
/** How long the greeting's facts have to arrive. After that the greeting is said without them (G-3). */
export const GREETING_TIMEOUT_MS = 10_000;
/** The least a deadline is waited for: a timer that fires a moment early is set again, and never in a tight loop. */
const WAKE_FLOOR_MS = 10;

/** What the voice is told of a tool that could not answer: a sentence, never the error itself. */
const TOOL_FAILED = "bb could not be read just now.";
const TOOL_TOO_SLOW = "bb took too long to answer.";
/** What the voice says of an action that has no outcome of bb's to tell (F-3): a sentence, never the error itself. */
const ACTION_FAILED = "Not done: it could not be carried out.";
/** The call to bb is not taken back when its time is up, so it may still land: the sentence must not say it was not done. */
const ACTION_TOO_SLOW = "bb did not answer in time, so it may or may not have been done. Look in bb before asking again.";

export interface LogEntry {
  at: number;
  kind: LogKind;
  title: string;
  text: string | null;
}

/** Everything a session reaches outside itself for. The runner calls it; `sessions.ts` is the real one. */
export interface Shell {
  /** Sends one event to the voice service. */
  send(event: Record<string, unknown>): void;
  /** Closes the session's connection to the voice service, and its sound: there is nothing else to close. */
  close(): void;
  /** The session's sound in its window: a reply held, taken up again, or dropped. */
  relay: Pick<Relay, "hold" | "resume" | "cut">;
  /** Tells the windows. */
  signal(signal: Signal): void;
  log(entry: LogEntry): void;
  /** Runs one of the voice's tools for the request `about` says. A rejection is told to the voice as a plain sentence and kept in the log. */
  tool(name: string, args: string, about: ToolAbout): Promise<ToolResult>;
  /**
   * Carries out what the user said yes to, and answers what became of it. A rejection is said as not done and kept
   * in the log. `wanted` answers false once the action's time is up or the session is over: what has not begun
   * its change to bb by then is not to begin it.
   */
  act(proposal: Proposal, wanted: () => boolean): Promise<ActionOutcome>;
  /** What bb's threads are doing, for the greeting. */
  greetingFacts(): Promise<string>;
  /** The session ended. Told once, after the effects of its ending. */
  ended(reason: EndReason, at: number): void;
}

/** The session core as the runner uses it. bb gets the real one; a test hands in one that fails. */
export interface Core {
  step(state: State, event: Event): Out;
  nextWake(state: State): number | null;
}

/** Something that happened, before it has its time: the runner gives it the time it arrived at. */
export type Happening = Event extends infer E ? (E extends Event ? Omit<E, "at"> : never) : never;

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class Runner {
  private current: State;
  private readonly queue: Event[] = [];
  /** Set while events are being stepped: one that arrives meanwhile joins the queue and is stepped in its turn. */
  private stepping = false;
  private wake: { at: number; handle: unknown } | null = null;
  /** The time limits of the tools, the actions and the facts that are still out. */
  private readonly limits = new Set<unknown>();
  /** The proposals that were handed on to be carried out, by their numbers: none is handed on twice (CF-4). */
  private readonly acted = new Set<number>();
  private over = false;

  constructor(
    state: State,
    private readonly clock: Clock,
    private readonly shell: Shell,
    private readonly core: Core = { step, nextWake },
  ) {
    this.current = state;
    this.rewake();
  }

  /** The session as it now is. */
  get state(): State {
    return this.current;
  }

  /** Something happened, now. It is stepped after everything that arrived before it. */
  push(happening: Happening): void {
    this.queue.push({ ...happening, at: this.clock.now() } as Event);
    if (this.stepping) return;
    this.stepping = true;
    try {
      for (let event = this.queue.shift(); event !== undefined; event = this.queue.shift()) this.take(event);
    } finally {
      this.stepping = false;
    }
    this.rewake();
  }

  private take(event: Event): void {
    // An ended session is over for good. The core would say so itself, and a core that threw is not asked again.
    if (this.over) return;
    let out: Out;
    try {
      out = this.core.step(this.current, event);
    } catch (error) {
      out = this.broken(error, event.at);
    }
    this.apply(out, event.at);
  }

  /**
   * The core threw. What it would have made of the event is not known, and neither is whether it throws at the
   * next one: a tick that throws leaves its deadline in the past, to be tried again every few milliseconds for
   * as long as the session lasts. So the session ends here, as it does when the plugin stops.
   */
  private broken(error: unknown, at: number): Out {
    this.failed(error, at);
    return end(this.current, "the plugin stopped");
  }

  private apply(out: Out, at: number): void {
    this.current = out.state;
    for (const effect of out.effects) this.attempt(() => this.run(effect, at), at);
    if (this.current.phase.kind !== "ended" || this.over) return;
    this.over = true;
    this.stop();
    const { reason } = this.current.phase;
    this.attempt(() => this.shell.ended(reason, at), at);
  }

  /** Sets the timer for the session as it now is. A core that cannot tell its next deadline has thrown like any other. */
  private rewake(): void {
    if (this.over) return;
    try {
      this.setWake();
    } catch (error) {
      const at = this.clock.now();
      this.apply(this.broken(error, at), at);
    }
  }

  /** One thing failing does not keep the rest from being done: an ending is still logged, shown and told. */
  private attempt(work: () => void, at: number): void {
    try {
      work();
    } catch (error) {
      this.failed(error, at);
    }
  }

  private failed(error: unknown, at: number): void {
    this.shell.log({ at, kind: "error", title: "Voice Pilot failed at something it had to do", text: messageOf(error) });
  }

  private run(effect: Effect, at: number): void {
    switch (effect.type) {
      case "service.send":
        return this.shell.send(effect.event);
      case "service.close":
        return this.shell.close();
      case "sound.hold":
        return this.shell.relay.hold(effect.responseId);
      case "sound.resume":
        return this.shell.relay.resume(effect.responseId);
      case "sound.cut":
        return this.shell.relay.cut(effect.responseId);
      case "window.signal":
        return this.shell.signal(effect.signal);
      case "log":
        return this.shell.log({ at, kind: effect.kind, title: effect.title, text: effect.text });
      case "tool.run":
        return this.runTool(effect);
      case "action.run":
        return this.runAction(effect);
      case "greeting.gather":
        return this.gatherFacts();
      default: {
        const unknown: never = effect;
        throw new Error(`The session core asked for something the runner cannot do: ${JSON.stringify(unknown)}`);
      }
    }
  }

  private runTool(call: Extract<Effect, { type: "tool.run" }>): void {
    const done = (output: string, control: ToolResult["control"]): void => this.push({ type: "tool.done", callId: call.callId, output, control });
    const sentence = (said: string): void => done(JSON.stringify({ error: said }), null);
    this.within(TOOL_TIMEOUT_MS, () => this.shell.tool(call.name, call.args, { words: call.words, beganAt: call.beganAt }), {
      answered: (result) => done(result.output, result.control),
      failed: (error) => {
        this.note("A lookup failed", messageOf(error));
        sentence(TOOL_FAILED);
      },
      late: () => {
        this.note("A lookup took too long", `${call.name} had not answered after ${TOOL_TIMEOUT_MS / 1000} seconds.`);
        sentence(TOOL_TOO_SLOW);
      },
    });
  }

  /**
   * The core asked for it after a plain yes, and is told exactly once what became of it. Only an outcome bb gave
   * is said as done (P-7): an action that failed here is said as not done, and of one bb has not answered in
   * time nobody knows (`ok: null`), since the call is not taken back. What bb answers after that, or after the
   * session's end, is told to nobody any more, so it is kept in the session's log (D-1): an ended session's log
   * still takes it while it is kept. Once the plugin has stopped nothing can be written, and such an outcome is
   * recorded nowhere. The core asks for a proposal once. Were it to ask again, that would be a fault of its own
   * with no yes behind it, so it is not carried out again, and the log says so.
   */
  private runAction(run: Extract<Effect, { type: "action.run" }>): void {
    if (this.acted.has(run.proposalId)) throw new Error(`The session core asked for action ${run.proposalId} a second time. It was not carried out again.`);
    this.acted.add(run.proposalId);
    const done = (ok: boolean | null, sentence: string): void => this.push({ type: "action.done", proposalId: run.proposalId, ok, sentence });
    // What lay behind an outcome's "Not done" when it was no answer of bb's: kept in the log, never said (F-3).
    const fault = (outcome: ActionOutcome): void => {
      const behind = (outcome as { fault?: string | null }).fault;
      if (typeof behind === "string") this.note("An action could not be carried out", behind);
    };
    this.within(ACTION_TIMEOUT_MS, (wanted) => this.shell.act(run.proposal, wanted), {
      answered: (outcome) => {
        fault(outcome);
        done(outcome.ok, outcome.sentence);
      },
      failed: (error) => {
        this.note("An action could not be carried out", messageOf(error));
        done(false, ACTION_FAILED);
      },
      late: () => {
        this.note("An action took too long", `${run.proposal.action} had not been answered after ${ACTION_TIMEOUT_MS / 1000} seconds.`);
        done(null, ACTION_TOO_SLOW);
      },
      afterwards: (outcome) => {
        fault(outcome);
        this.shell.log({ at: this.clock.now(), kind: "session", title: "An action bb answered late", text: outcome.sentence });
      },
    });
  }

  private gatherFacts(): void {
    const facts = (told: string | null): void => this.push({ type: "greeting.facts", facts: told });
    this.within(GREETING_TIMEOUT_MS, () => this.shell.greetingFacts(), {
      answered: facts,
      failed: (error) => {
        this.note("The threads could not be read for the greeting", messageOf(error));
        facts(null);
      },
      late: () => {
        this.note("The threads could not be read for the greeting", `They had not been read after ${GREETING_TIMEOUT_MS / 1000} seconds.`);
        facts(null);
      },
    });
  }

  /**
   * Starts `work` and tells exactly one of its three outcomes: it answered, it failed, or it had done neither
   * within `limitMs`. Whatever it does after the limit is dropped, and so is everything once the session ended,
   * but for an answer `afterwards` asks for: that one is handed over there, and the core hears nothing of it.
   * `work` is handed a way to ask whether it is still wanted: not once its time is up or the session is over.
   */
  private within<T>(
    limitMs: number,
    work: (wanted: () => boolean) => Promise<T>,
    outcome: { answered(value: T): void; failed(error: unknown): void; late(): void; afterwards?(value: T): void },
  ): void {
    let settled = false;
    let timeUp = false;
    /** False when the outcome came too late to be told. */
    const settle = (tell: () => void): boolean => {
      if (settled || this.over) return false;
      settled = true;
      this.clock.clearTimeout(limit);
      this.limits.delete(limit);
      tell();
      return true;
    };
    const limit = this.clock.setTimeout(() => {
      timeUp = true;
      settle(outcome.late);
    }, limitMs);
    this.limits.add(limit);
    // Started inside a promise, so that work which throws before it returns one is a failure like any other.
    new Promise<T>((resolve) => resolve(work(() => !timeUp && !this.over))).then(
      (value) => {
        if (!settle(() => outcome.answered(value))) outcome.afterwards?.(value);
      },
      (error: unknown) => void settle(() => outcome.failed(error)),
    );
  }

  /** An entry of the runner's own in the session's log, for what the voice is told only as a plain sentence. */
  private note(title: string, text: string): void {
    this.shell.log({ at: this.clock.now(), kind: "error", title, text });
  }

  /** Keeps the one timer at the session's next deadline, and sets it again only when the deadline moved. */
  private setWake(): void {
    const at = this.core.nextWake(this.current);
    if (this.wake !== null && this.wake.at === at) return;
    if (this.wake !== null) this.clock.clearTimeout(this.wake.handle);
    if (at === null) {
      this.wake = null;
      return;
    }
    const handle = this.clock.setTimeout(() => {
      // Forgotten before the tick, so that the timer is set again whatever the tick finds, at the same deadline too.
      this.wake = null;
      this.push({ type: "tick" });
    }, Math.max(at - this.clock.now(), WAKE_FLOOR_MS));
    this.wake = { at, handle };
  }

  /** The session ended: nothing is waited for any more. */
  private stop(): void {
    if (this.wake !== null) this.clock.clearTimeout(this.wake.handle);
    this.wake = null;
    for (const limit of this.limits) this.clock.clearTimeout(limit);
    this.limits.clear();
  }
}
