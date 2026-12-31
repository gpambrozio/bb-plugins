// Which calls a live run places, from its flags. A call spends voice time on the sign-in of whoever runs the
// script, so none is placed unless the run is asked for it in so many words: --call.

export type Calls = "none" | "short" | "both";

/** Throws for flags that say two things. It is asked before anything is started. */
export function callsAsked(flags: { call: boolean; "no-call": boolean; "short-call-only": boolean }): Calls {
  if (flags.call && flags["no-call"]) throw new Error("--call and --no-call were both given: say one of them.");
  if (flags["short-call-only"] && !flags.call) throw new Error("--short-call-only places a call: pass --call with it.");
  if (!flags.call) return "none";
  return flags["short-call-only"] ? "short" : "both";
}
