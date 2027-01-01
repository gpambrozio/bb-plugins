import { describe, expect, it } from "vitest";

import { CATALOG, HAND_OVER_LATER, TEXT_MAX, TITLE_MAX, entryOf, findActions, howToPropose, readBack, textRefusal } from "./catalog";
import type { ActionId } from "./types";

const ids = (query: string): ActionId[] => findActions(query).entries.map((entry) => entry.id);

describe("the catalog", () => {
  it("ACT-1: holds the eight direct actions of this slice and nothing else", () => {
    expect(CATALOG.map((entry) => entry.id)).toEqual(["send", "start", "stop", "rename", "pin", "unpin", "mark_read", "mark_unread"]);
    expect(CATALOG.every((entry) => entry.kind === "direct")).toBe(true);
  });

  it("ACT-3: says of each what a proposal must name, and the word a yes may carry", () => {
    expect(Object.fromEntries(CATALOG.map((entry) => [entry.id, [entry.needs.thread, entry.needs.project, entry.needs.text, entry.verb]]))).toEqual({
      send: [true, false, "message", "send"],
      start: [false, true, "request", "start"],
      stop: [true, false, "none", "stop"],
      rename: [true, false, "title", "rename"],
      pin: [true, false, "none", "pin"],
      unpin: [true, false, "none", "unpin"],
      mark_read: [true, false, "none", "mark"],
      mark_unread: [true, false, "none", "mark"],
    });
    for (const entry of CATALOG) expect(entry.name.length * entry.description.length).toBeGreaterThan(0);
  });

  // M-13: the voice model may repeat these to the user. bb turns a queued message into a steer when the turn only
  // waits on background work, and a stop ends more than a turn: the thread's background tasks too.
  it("says of a send and of a stop no more than bb does", () => {
    expect(entryOf("send")?.description).toBe("Sends a message to a thread's agent. It waits for a running turn to end where bb lets it.");
    expect(entryOf("stop")?.description).toBe("Stops the thread's work.");
  });

  it("ACT-5: nothing at run time changes an entry: its kind and what it needs are fixed", () => {
    const entry = CATALOG[0] as { kind: string; needs: { thread: boolean } };
    expect(() => {
      entry.kind = "delegated";
    }).toThrow(TypeError);
    expect(() => {
      entry.needs.thread = false;
    }).toThrow(TypeError);
    expect(() => (CATALOG as unknown[]).push(entry)).toThrow(TypeError);
  });

  it("finds an entry by its id, whatever the case, and nothing that is not in it", () => {
    expect(entryOf("rename")?.id).toBe("rename");
    expect(entryOf(" Mark_Read ")?.id).toBe("mark_read");
    for (const other of ["archive", "delete", "undo", "", "constructor", "toString"]) expect(entryOf(other)).toBeNull();
  });
});

describe("the read-backs", () => {
  const of = { thread: "Fix the login test", project: "web" };

  it("CF-2: each is the PRD's sentence, word for word", () => {
    expect(readBack("stop", { ...of, text: null })).toBe("Stop Fix the login test in web?");
    expect(readBack("send", { ...of, text: "Add tests." })).toBe("The message is: Add tests. Send it to Fix the login test in web?");
    expect(readBack("start", { thread: null, project: "web", text: "Write the release notes." })).toBe(
      "The request is: Write the release notes. Start it as a new thread in web?",
    );
    expect(readBack("rename", { ...of, text: "Login error path" })).toBe("Rename Fix the login test in web to Login error path?");
    expect(readBack("pin", { ...of, text: null })).toBe("Pin Fix the login test in web?");
    expect(readBack("unpin", { ...of, text: null })).toBe("Unpin Fix the login test in web?");
    expect(readBack("mark_read", { ...of, text: null })).toBe("Mark Fix the login test in web as read?");
    expect(readBack("mark_unread", { ...of, text: null })).toBe("Mark Fix the login test in web as unread?");
  });

  it("CF-2: the text is read whole, and ends its sentence once: a full stop is added only where it has no end of its own", () => {
    expect(readBack("send", { ...of, text: "Add tests" })).toBe("The message is: Add tests. Send it to Fix the login test in web?");
    expect(readBack("send", { ...of, text: "Is it done?" })).toBe("The message is: Is it done? Send it to Fix the login test in web?");
    expect(readBack("start", { thread: null, project: "web", text: "Ship it!" })).toBe("The request is: Ship it! Start it as a new thread in web?");
    const long = `${"word ".repeat(799)}last`;
    expect(readBack("send", { ...of, text: long })).toContain(`The message is: ${long}. Send it to`);
  });
});

describe("textRefusal", () => {
  it("refuses a message or a request that begins with a slash: it is heard as a word and could run as a command of the thread's agent", () => {
    const slash = "That message begins with a slash, which is not said aloud and could run a command. Word it without the slash.";
    expect(textRefusal(needs("send"), "/clear")).toBe(slash);
    expect(textRefusal(needs("send"), "  /compact now")).toBe(slash);
    expect(textRefusal(needs("start"), "/deploy")).toBe(slash.replace("message", "request"));
    expect(textRefusal(needs("send"), "Use the path a/b")).toBeNull();
    expect(textRefusal(needs("rename"), "/etc cleanup")).toBeNull();
  });

  const needs = (id: ActionId) => entryOf(id)?.needs.text ?? "none";

  it("CF-1: a message or a request is there, and is at most 4,000 characters", () => {
    expect(TEXT_MAX).toBe(4000);
    expect(textRefusal(needs("send"), "x".repeat(4000))).toBeNull();
    expect(textRefusal(needs("send"), "x".repeat(4001))).toBe("That message is too long: the most is 4,000 characters.");
    expect(textRefusal(needs("start"), "x".repeat(4001))).toBe("That request is too long: the most is 4,000 characters.");
    expect(textRefusal(needs("send"), "")).toBe("That needs the words of the message.");
    expect(textRefusal(needs("start"), "")).toBe("That needs the words of the request.");
  });

  it("ACT-6: a title is one line of at most 200 characters", () => {
    expect(TITLE_MAX).toBe(200);
    expect(textRefusal(needs("rename"), "t".repeat(200))).toBeNull();
    expect(textRefusal(needs("rename"), "t".repeat(201))).toBe("That title is too long: the most is 200 characters.");
    expect(textRefusal(needs("rename"), "Two\nlines")).toBe("A title is one line.");
    expect(textRefusal(needs("rename"), "")).toBe("That needs the new title.");
  });

  // M-1: the yes is to what was heard. The compare of the read-back with what was said looks at letters and digits
  // only, so a text without any, or with characters nobody hears, could be written without ever being said.
  it("a text with no letter or digit in it has nothing to read back", () => {
    for (const text of ["…", "🔥🔥", "?!", "- - -"]) {
      expect(textRefusal(needs("send"), text)).toBe("That message has no letter or digit in it, so there is nothing to read back.");
      expect(textRefusal(needs("start"), text)).toBe("That request has no letter or digit in it, so there is nothing to read back.");
      expect(textRefusal(needs("rename"), text)).toBe("That title has no letter or digit in it, so there is nothing to read back.");
    }
    expect(textRefusal(needs("start"), "42")).toBeNull();
    expect(textRefusal(needs("rename"), "Größe 7 🔥")).toBeNull();
  });

  it("a text with a character that cannot be said aloud is refused: one that only formats, or only controls", () => {
    const unsaid = (what: string) => `That ${what} holds a character that cannot be said aloud: word it in plain text.`;
    // A NUL, an escape sequence, a bidi override, a zero-width space, a soft hyphen, a next-line control.
    for (const text of ["a\u{0}b", "a\u{1b}[31mb", "\u{202E}evil", "a\u{200B}b", "soft\u{AD}hyphen", "One\u{85}two"]) {
      expect(textRefusal(needs("send"), text)).toBe(unsaid("message"));
      expect(textRefusal(needs("start"), text)).toBe(unsaid("request"));
    }
    for (const text of ["a\u{0}b", "a\u{1b}[31mb", "\u{202E}evil", "a\u{200B}b", "One\ttwo"]) expect(textRefusal(needs("rename"), text)).toBe(unsaid("title"));
  });

  it("a message keeps its line breaks and tabs; a title is one line, whatever ends the line", () => {
    expect(textRefusal(needs("send"), "One\ntwo\r\n\tthree\u{2028}four")).toBeNull();
    for (const text of ["One\rtwo", "One\u{2028}two", "One\u{2029}two", "One\u{85}two"]) expect(textRefusal(needs("rename"), text)).toBe("A title is one line.");
  });

  it("an action that takes no text is never refused for it", () => {
    expect(textRefusal(needs("stop"), "")).toBeNull();
  });
});

describe("findActions", () => {
  it("ACT-4: finds the entries a request is about, in the catalog's order", () => {
    expect(ids("rename a thread")).toEqual(["rename"]);
    expect(ids("give it a new title")).toEqual(["rename"]);
    expect(ids("tell the docs thread to add tests")).toEqual(["send"]);
    expect(ids("start a new thread")).toEqual(["start"]);
    expect(ids("stop it")).toEqual(["stop"]);
    expect(ids("Pin this one")).toEqual(["pin"]);
    expect(ids("unpin")).toEqual(["unpin"]);
    expect(ids("mark as unread")).toEqual(["mark_read", "mark_unread"]);
    expect(ids("unread")).toEqual(["mark_unread"]);
    expect(ids("pin or stop")).toEqual(["stop", "pin"]);
  });

  it("ACT-2: asked for what only an agent can do, it finds no entry and says that handing over comes later", () => {
    for (const query of ["archive the docs thread", "delete it", "merge the pull request", "approve the request", "deploy to production", "Release it"]) {
      expect(findActions(query)).toEqual({ entries: [], later: true });
    }
    expect(HAND_OVER_LATER).toMatch(/later version/);
    expect(HAND_OVER_LATER).toMatch(/tell them/i);
  });

  it("a title in the query that sounds like an agent's work hides no entry: both are told", () => {
    expect(findActions("rename the release thread")).toEqual({ entries: [entryOf("rename")], later: true });
    // Words that fit two entries find both; the voice model chooses, and the read-back says which it chose.
    expect(ids("remove its pin")).toEqual(["pin", "unpin"]);
  });

  it("finds nothing for what is in no entry, and says nothing of a hand-over then", () => {
    expect(findActions("make coffee")).toEqual({ entries: [], later: false });
    expect(findActions("")).toEqual({ entries: [], later: false });
  });

  it("says how each entry is proposed, from what it needs", () => {
    const how = Object.fromEntries(CATALOG.map((entry) => [entry.id, howToPropose(entry)]));
    expect(how.send).toBe('Propose it as "send" with the thread\'s handle and the message as text.');
    expect(how.start).toBe('Propose it as "start" with the project\'s name and the request as text.');
    expect(how.rename).toBe('Propose it as "rename" with the thread\'s handle and the new title as text.');
    expect(how.stop).toBe('Propose it as "stop" with the thread\'s handle.');
    expect(how.mark_unread).toBe('Propose it as "mark_unread" with the thread\'s handle.');
  });
});
