// Which sessions a live run holds, from its flags. A session spends voice time on the sign-in of whoever runs the
// script, so none is held unless the run is asked for it in so many words: --live (--call, as older notes say it).

export interface Sessions {
  /**
   * "short": only the session for the card's buttons. "both": that one and the recorded one. "actions": neither
   * of them, to save voice time: the actions session alone.
   */
  which: "none" | "short" | "both" | "actions";
  /** Whether a short session of its own tries a made-up echo afterwards. */
  echo: boolean;
  /** Whether the actions session is held: after the recorded one, or alone. */
  actions: boolean;
}

export interface Flags {
  live: boolean;
  call: boolean;
  "no-live": boolean;
  "short-only": boolean;
  echo: boolean;
  actions: boolean;
  "actions-only": boolean;
}

/** Throws for flags that say two things. It is asked before anything is started. */
export function sessionsAsked(flags: Flags): Sessions {
  const live = flags.live || flags.call;
  if (live && flags["no-live"]) throw new Error("--live and --no-live were both given: say one of them.");
  for (const name of ["short-only", "echo", "actions", "actions-only"] as const) {
    if (flags[name] && !live) throw new Error(`--${name} holds a session: pass --live with it.`);
  }
  if (flags.actions && flags["actions-only"]) throw new Error("--actions and --actions-only were both given: say one of them.");
  if (flags["short-only"] && flags["actions-only"]) throw new Error("--short-only and --actions-only were both given: say one of them.");
  if (flags["short-only"] && flags.actions) throw new Error("--short-only stops before the recorded session and --actions comes after it: say --actions-only for the actions session alone.");
  if (!live) return { which: "none", echo: false, actions: false };
  if (flags["actions-only"]) return { which: "actions", echo: flags.echo, actions: true };
  return { which: flags["short-only"] ? "short" : "both", echo: flags.echo, actions: flags.actions };
}
