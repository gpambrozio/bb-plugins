// Which sessions a live run holds, from its flags. A session spends voice time on the sign-in of whoever runs the
// script, so none is held unless the run is asked for it in so many words: --live (--call, as older notes say it).

export interface Sessions {
  /** "short": only the session for the card's buttons. "both": that one and the recorded one. */
  which: "none" | "short" | "both";
  /** Whether a short session of its own tries a made-up echo afterwards. */
  echo: boolean;
}

/** Throws for flags that say two things. It is asked before anything is started. */
export function sessionsAsked(flags: { live: boolean; call: boolean; "no-live": boolean; "short-only": boolean; echo: boolean }): Sessions {
  const live = flags.live || flags.call;
  if (live && flags["no-live"]) throw new Error("--live and --no-live were both given: say one of them.");
  if (flags["short-only"] && !live) throw new Error("--short-only holds a session: pass --live with it.");
  if (flags.echo && !live) throw new Error("--echo holds a session: pass --live with it.");
  if (!live) return { which: "none", echo: false };
  return { which: flags["short-only"] ? "short" : "both", echo: flags.echo };
}
