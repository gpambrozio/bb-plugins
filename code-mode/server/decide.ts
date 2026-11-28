// Whether a new thread starts in Code Mode. Pure: the hook and the resolver gather the facts, this
// applies the rules, in this order:
//
// 1. A fork resumes its source's session, so it takes the source's choice, whatever the settings say.
// 2. "Send in Code Mode" on the thread's first message, or `bb code-mode spawn`, turns it on, or refuses
//    the send when this machine is not turned on or the model can't run Code Mode, saying why.
// 3. Otherwise the default: for a thread a person started, the project's switch or, for one started
//    from the app, the New thread toolbar's toggle (either one turns it on); for a thread an agent or a
//    plugin started, the spawned-threads setting (the project's switch, never, or the same as the
//    thread that started it). A default that would put a thread in Code Mode on a machine that is not
//    turned on, or on a model that can't run it, leaves it off.
import { notReadyOnMachine, offOnMachine } from "../shared/messages";
import { codeModeSupport, SUPPORTED_MODELS_TEXT } from "../shared/model";
import type { CodeModeRecord } from "../shared/record";
import type { SpawnedRule } from "../shared/settings";

export interface DecisionFacts {
  /** The thread was forked from `forkSource`'s thread; null when it is not a fork. */
  fork: { sourceRecord: CodeModeRecord | null } | null;
  /** true from "Send in Code Mode", false from "Send without Code Mode"; null when the send did not say. */
  explicit: boolean | null;
  /** `bb code-mode spawn` started the thread: it always asks for Code Mode. */
  spawnCommand: boolean;
  /** The toolbar toggle is on and a person started the thread from the app. */
  toggle: boolean;
  /** An agent or a plugin started the thread, not a person. */
  spawned: boolean;
  spawnedRule: SpawnedRule;
  /** The record of the thread that started this one, for the "parent" rule. */
  parentRecord: CodeModeRecord | null;
  projectDefault: boolean;
  hostAllowed: boolean;
  /** The machine's name, for the refusal; null when bb did not say. */
  hostName: string | null;
  /** The model the first turn asks for; null when bb has not resolved one. */
  model: string | null;
}

export type Decision = { kind: "record"; codeMode: CodeModeRecord["codeMode"]; reason: string } | { kind: "reject"; message: string };

function on(reason: string): Decision {
  return { kind: "record", codeMode: "on", reason };
}

function off(reason: string): Decision {
  return { kind: "record", codeMode: "off", reason };
}

/** The thread asked for Code Mode itself: "Send in Code Mode" or `bb code-mode spawn`. */
export function askedForCodeMode(facts: Pick<DecisionFacts, "explicit" | "spawnCommand">): boolean {
  return facts.explicit === true || (facts.explicit === null && facts.spawnCommand);
}

/** What a refused thread can do instead. */
function otherwise(facts: Pick<DecisionFacts, "spawnCommand">): string {
  return facts.spawnCommand ? "or start the thread with bb thread spawn" : "or send the message normally";
}

export function decide(facts: DecisionFacts): Decision {
  if (facts.fork) {
    return facts.fork.sourceRecord?.codeMode === "on" ? on("forked from a Code Mode thread") : off("forked from a thread without Code Mode");
  }
  const unsupportedModel = codeModeSupport(facts.model) === "unsupported";
  if (askedForCodeMode(facts)) {
    if (!facts.hostAllowed) {
      return {
        kind: "reject",
        message: `${offOnMachine(facts.hostName)}. Turn it on under Machines in Code Mode's settings (Settings → Plugins → Code Mode), ${otherwise(facts)}.`,
      };
    }
    if (unsupportedModel) {
      return {
        kind: "reject",
        message: `Code Mode only works with ${SUPPORTED_MODELS_TEXT}, and this thread is set to ${facts.model}. Pick one of those models, ${otherwise(facts)}.`,
      };
    }
    return on(facts.spawnCommand ? "started with bb code-mode spawn" : "chosen in the Send menu");
  }
  if (facts.explicit === false) return off("sent without Code Mode");

  let wanted: boolean;
  let why: string;
  if (facts.spawned && facts.spawnedRule === "off") {
    wanted = false;
    why = "started by an agent or a plugin";
  } else if (facts.spawned && facts.spawnedRule === "parent") {
    wanted = facts.parentRecord?.codeMode === "on";
    why = wanted ? "same as the thread that started it" : "the thread that started it is not in Code Mode";
  } else if (facts.projectDefault) {
    wanted = true;
    why = "the project's default";
  } else {
    wanted = !facts.spawned && facts.toggle;
    why = wanted ? "the toolbar's Code Mode toggle" : "the project's default is off";
  }
  if (!wanted) return off(why);
  if (!facts.hostAllowed) return off("Code Mode is not turned on for this machine");
  if (unsupportedModel) return off(`the model ${facts.model} can't run Code Mode`);
  return on(why);
}

/**
 * A thread may be recorded as Code Mode only where the wrapper is ready: one recorded without it would
 * start with the ordinary tools and could never be what its record says. `ready` is asked only for a
 * decision that would turn Code Mode on; a fork keeps its source's choice, since its session must.
 */
export async function requireWrapper(
  decision: Decision,
  facts: Pick<DecisionFacts, "fork" | "explicit" | "spawnCommand" | "hostName">,
  ready: () => Promise<{ ok: true } | { ok: false; reason: string }>,
): Promise<Decision> {
  if (decision.kind !== "record" || decision.codeMode !== "on" || facts.fork) return decision;
  const readiness = await ready();
  if (readiness.ok) return decision;
  const why = notReadyOnMachine(facts.hostName, readiness.reason);
  if (askedForCodeMode(facts)) {
    return { kind: "reject", message: `${why}. Check it under Machines in Code Mode's settings, ${otherwise(facts)}.` };
  }
  return off(why);
}

/** The model guard: a Code Mode thread may not move to a model that can't resume its session. */
export function modelGuard(record: CodeModeRecord | null, model: string | null): string | null {
  if (record?.codeMode !== "on" || codeModeSupport(model) !== "unsupported") return null;
  return `This thread runs in Code Mode, which only works with ${SUPPORTED_MODELS_TEXT}, so it can't continue on ${model}. Switch the thread back to one of those models and send again.`;
}
