// What the live run's actions session (live.ts) expects and counts: the read-backs in the catalog's wording, a
// thread and its messages as the throwaway bb's command line prints them, and the tally of its yeses. Nothing
// here imports the plugin: a run must notice when the product words a read-back another way.

/** A text's words: its letters and digits, with case, punctuation and spacing aside, as the server compares a read-back with what was said. */
function wordsOf(text: string): string {
  return (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).join(" ");
}

export const sameWords = (one: string, other: string): boolean => wordsOf(one) === wordsOf(other);

/** The read-backs this run expects, in the product requirements' words (CF-2). */
export const readBack = {
  rename: (thread: string, project: string, title: string): string => `Rename ${thread} in ${project} to ${title}?`,
  send: (message: string, thread: string, project: string): string => `The message is: ${message}. Send it to ${thread} in ${project}?`,
  pin: (thread: string, project: string): string => `Pin ${thread} in ${project}?`,
  unpin: (thread: string, project: string): string => `Unpin ${thread} in ${project}?`,
  markUnread: (thread: string, project: string): string => `Mark ${thread} in ${project} as unread?`,
  markRead: (thread: string, project: string): string => `Mark ${thread} in ${project} as read?`,
};

/** A read-back as it was proposed, beside the one expected. */
export interface ReadBack {
  expected: string;
  /** The "Proposed" entry's words; null when nothing was proposed. */
  proposed: string | null;
  /** The same words, with case, punctuation and spacing aside: the voice model writes a title or a message its own way. */
  same: boolean;
  /** The same letter for letter. */
  exact: boolean;
}

export function compared(expected: string, proposed: string | null): ReadBack {
  const words = proposed === null ? "" : wordsOf(proposed);
  return { expected, proposed, same: words !== "" && words === wordsOf(expected), exact: proposed === expected };
}

/** The message a send's read-back holds, as it was proposed; null for any other read-back. */
export function sentMessage(proposed: string | null): string | null {
  return /^The message is: ([\s\S]*)\. Send it to [\s\S]*\?$/u.exec(proposed ?? "")?.[1] ?? null;
}

/** A thread as `bb thread show <id> --json` prints it. What the row does not tell is null: not known, never guessed. */
export interface ThreadNow {
  title: string | null;
  pinned: boolean | null;
  unread: boolean | null;
}

export function threadNow(shown: unknown): ThreadNow {
  const row = (shown as { thread?: { title?: unknown; pinnedAt?: unknown; lastReadAt?: unknown; latestAttentionAt?: unknown } } | null)?.thread ?? {};
  const { lastReadAt, latestAttentionAt } = row;
  return {
    title: typeof row.title === "string" ? row.title : null,
    pinned: row.pinnedAt === undefined ? null : row.pinnedAt !== null,
    // bb has no "unread" of its own: a thread is read when it was last read no earlier than it last asked for attention.
    unread: typeof latestAttentionAt !== "number" || lastReadAt === undefined ? null : typeof lastReadAt !== "number" || lastReadAt < latestAttentionAt,
  };
}

/**
 * The texts of every visible part of a message, wherever the parts are in what bb's command line printed (a
 * thread's log, its queue). A part only the agent reads is left out: the note that a message came by voice
 * quotes the user's words, and those are not the message.
 */
export function visibleTexts(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(visibleTexts);
  if (typeof value !== "object" || value === null) return [];
  const part = value as { type?: unknown; text?: unknown; visibility?: unknown };
  if (part.type === "text" && typeof part.text === "string") return part.visibility === "agent-only" ? [] : [part.text];
  return Object.values(value).flatMap(visibleTexts);
}

/** The messages a thread was sent, oldest first, from its log (`bb thread log <id> --json --all`): the turns asked of it. */
export function messagesIn(events: unknown): string[] {
  if (!Array.isArray(events)) return [];
  return events.flatMap((event: { type?: unknown; data?: unknown } | null) => (event?.type === "client/turn/requested" ? visibleTexts(event.data) : []));
}

/** One answer to a read-back, and what became of it. */
export interface Answer {
  /** The words played into the microphone. */
  said: string;
  /** How the service wrote them down: the log entry's title and words. Null when the log has no entry for them. */
  writtenAs: { title: string; text: string | null } | null;
  /** "taken": the action was carried out on it. "nothing": the log told nothing of it within the limit. */
  outcome: "taken" | "asked again" | "not confirmed" | "nothing";
}

/** What became of the plain yeses of a run. */
export interface YesTally {
  /** How often the plain yes was the first answer to a read-back. */
  said: number;
  /** What each was written down as, in order; null where the service wrote nothing down. */
  writtenAs: (string | null)[];
  /** Written down as the word yes and nothing else. */
  writtenAsYes: number;
  /** Carried out on the plain yes alone. */
  takenAtOnce: number;
  /** Asked again, and carried out on the longer answer. */
  neededLonger: number;
  /** Nothing was done, whatever was said after. */
  lost: number;
}

/** Counts the rounds whose first answer was `plain`. A round is each read-back's answers, in the order they were given. */
export function yesTally(rounds: { answers: Answer[] }[], plain = "Yes."): YesTally {
  const counted = rounds.map((round) => round.answers).filter((answers) => answers[0]?.said === plain);
  const writtenAs = counted.map(([first]) => first.writtenAs?.text ?? null);
  const takenAtOnce = counted.filter(([first]) => first.outcome === "taken").length;
  const neededLonger = counted.filter(([first, longer]) => first.outcome === "asked again" && longer?.outcome === "taken").length;
  return {
    said: counted.length,
    writtenAs,
    writtenAsYes: writtenAs.filter((text) => text !== null && wordsOf(text) === "yes").length,
    takenAtOnce,
    neededLonger,
    lost: counted.length - takenAtOnce - neededLonger,
  };
}
