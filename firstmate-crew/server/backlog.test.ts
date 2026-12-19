import { describe, expect, it } from "vitest";

import { parseBacklog, takeActions, takeGroups } from "./backlog";
import { TEMPLATES, readTemplate } from "./templates";

const SAMPLE = `# Backlog

Some prose the first mate wrote, which is not an item.

## In flight
- [ ] fix-flaky-login - Fix the flaky login test (project: web) (kind: ship) (mode: direct-PR) (agent: 3f2a9c) (since 2026-09-20)

## Queued
- [ ] dark-mode - Add dark mode (project: web) blocked-by: fix-flaky-login
- [ ] pick-db - Choose the database (kind: captain) (hold: Postgres or SQLite?)

## Done
- [x] fix-typo - Fix the typo https://github.com/you/web/pull/41 (merged 2026-09-21)
- [x] scout-auth - Why logins time out data/scout-auth/report.md (done 2026-09-19)
`;

describe("parseBacklog", () => {
  it("reads every item under the three headings, in file order", () => {
    expect(parseBacklog(SAMPLE).map((item) => `${item.section}:${item.id}`)).toEqual([
      "in-flight:fix-flaky-login",
      "queued:dark-mode",
      "queued:pick-db",
      "done:fix-typo",
      "done:scout-auth",
    ]);
  });

  it("keeps the fields the board draws and leaves the title clean", () => {
    const [flight, dark, pick, typo, scout] = parseBacklog(SAMPLE);
    expect(flight).toMatchObject({
      title: "Fix the flaky login test",
      project: "web",
      kind: "ship",
      mode: "direct-PR",
      threadId: "3f2a9c",
      since: "2026-09-20",
    });
    expect(dark).toMatchObject({ title: "Add dark mode", blockedBy: "fix-flaky-login" });
    expect(pick).toMatchObject({ kind: "captain", hold: "Postgres or SQLite?" });
    expect(typo).toMatchObject({
      title: "Fix the typo",
      url: "https://github.com/you/web/pull/41",
      outcome: "merged 2026-09-21",
    });
    expect(scout).toMatchObject({ reportPath: "data/scout-auth/report.md", outcome: "done 2026-09-19" });
  });

  it("reads an In flight item's pull request and leaves the review head out of its title", () => {
    const [item] = parseBacklog(
      "## In flight\n- [ ] fix-login - Fix login https://github.com/you/web/pull/42 (project: web) (agent: 3f2a9c) (hold: merge) (review-head: 0a1b2c3d)",
    );
    expect(item).toMatchObject({
      title: "Fix login",
      url: "https://github.com/you/web/pull/42",
      threadId: "3f2a9c",
      hold: "merge",
    });
  });

  it("accepts the headings and dashes an agent drifts into", () => {
    const items = parseBacklog(`### In-flight\n* [ ] a — Alpha\n## Next\n- [ ] b – Beta\n## Landed\n- [X] c - Gamma`);
    expect(items.map((item) => [item.section, item.id, item.title])).toEqual([
      ["in-flight", "a", "Alpha"],
      ["queued", "b", "Beta"],
      ["done", "c", "Gamma"],
    ]);
  });

  it("ignores items outside a known section, and a new home's backlog has none", async () => {
    expect(parseBacklog("- [ ] stray - Not under a heading\n## Ideas\n- [ ] x - Nope")).toEqual([]);
    expect(parseBacklog(await readTemplate(TEMPLATES.backlog))).toEqual([]);
  });

  it("reads (thread: …) as the item's threadId", () => {
    const [item] = parseBacklog("## In flight\n- [ ] T3 - Fix login (project: web) (thread: thr_abc123)");
    expect(item?.threadId).toBe("thr_abc123");
  });

  it("still reads the Paseo (agent: …) spelling as threadId", () => {
    const [item] = parseBacklog("## In flight\n- [ ] T3 - Fix login (project: web) (agent: 3f2a9c)");
    expect(item?.threadId).toBe("3f2a9c");
  });

  it("reads a held item's actions and keeps them out of its title, URL and fields", () => {
    const [item] = parseBacklog(
      "## In flight\n- [ ] fix-login - Fix login https://github.com/you/web/pull/42 (project: web) (hold: merge?) " +
        "(actions: Merge => Merge https://github.com/you/web/pull/42 (project: web) | Wait => Leave web#42 open until Monday) (review-head: 0a1b2c3d)",
    );
    expect(item).toMatchObject({
      title: "Fix login",
      url: "https://github.com/you/web/pull/42",
      project: "web",
      hold: "merge?",
      actions: [
        { label: "Merge", prompt: "Merge https://github.com/you/web/pull/42 (project: web)" },
        { label: "Wait", prompt: "Leave web#42 open until Monday" },
      ],
    });
  });

  it("reads actions on an item with no hold, and none where there is no field", () => {
    const [listed, none] = parseBacklog("## Queued\n- [ ] a - Alpha (actions: Go => Start a)\n- [ ] b - Beta");
    expect(listed?.actions).toEqual([{ label: "Go", prompt: "Start a" }]);
    expect(none?.actions).toEqual([]);
  });

  it("keeps the line as written, groups and actions included, for the paths the board looks for in it", () => {
    const line = "fix-login - Fix login (note: see data/fix-login/phone.md) (actions: Read => Read notes/a.md) data/fix-login/report.md";
    const [item] = parseBacklog(`## Done\n- [x] ${line}\n`);
    expect(item?.line).toBe(line);
  });

  it("drops an unclosed actions field and still reads the rest of the line", () => {
    const [item] = parseBacklog("## Queued\n- [ ] pick-db - Choose the database (kind: captain) (hold: which?) (actions: Postgres => Use (Postgres");
    expect(item).toMatchObject({ id: "pick-db", title: "Choose the database", kind: "captain", hold: "which?", actions: [] });
  });
});

describe("parseBacklog groups with parentheses", () => {
  it("keeps a note holding parentheses out of the title and still reads the groups after it", () => {
    const [item] = parseBacklog(
      "## In flight\n- [ ] my-task - Short title (project: web) (note: merged main (#206) in; runs 1-3 done (phone prompts)) (thread: thr_x)",
    );
    expect(item).toMatchObject({ id: "my-task", title: "Short title", project: "web", threadId: "thr_x" });
  });

  it("reads known groups whose values hold parentheses, nested ones included", () => {
    const [item] = parseBacklog(
      "## Queued\n- [ ] pick-db - Choose the database (kind: captain) (hold: Postgres (fast (enough)) or SQLite?) (mode: direct-PR (yolo))",
    );
    expect(item).toMatchObject({ title: "Choose the database", hold: "Postgres (fast (enough)) or SQLite?", mode: "direct-PR (yolo)" });
  });

  it("takes out unknown groups whatever they hold, and an outcome or URL inside one stays there", () => {
    const [item] = parseBacklog(
      "## Done\n- [x] fix-typo - Fix the typo https://github.com/you/web/pull/41 (merged 2026-09-21) " +
        "(note: retried (twice) after https://github.com/you/web/pull/40 (merged 2026-09-01) failed) (Extra-Bits_2: a (b) c)",
    );
    expect(item).toMatchObject({ title: "Fix the typo", url: "https://github.com/you/web/pull/41", outcome: "merged 2026-09-21" });
  });

  it("leaves plain parentheses that are not a key: group in the title", () => {
    const [item] = parseBacklog("## Queued\n- [ ] phase-1 - Phase 1 (ask and answer) for web at 10:30 (or so) :( (project: web)");
    expect(item).toMatchObject({ title: "Phase 1 (ask and answer) for web at 10:30 (or so) :(", project: "web" });
  });

  it("ends an unbalanced group at its first closing parenthesis or the next group, so the rest of the line still reads", () => {
    const [missing, early] = parseBacklog(
      "## In flight\n- [ ] my-task - Short title (note: merged (#206 in (thread: thr_x) (project: web)\n" +
        "- [ ] other - Other title (hold: which (one) (kind: captain) (since 2026-09-20)",
    );
    expect(missing).toMatchObject({ title: "Short title", threadId: "thr_x", project: "web" });
    expect(early).toMatchObject({ title: "Other title", hold: "which (one", kind: "captain", since: "2026-09-20" });
  });

  it("drops an unbalanced group with no closing parenthesis at all, and the title stays", () => {
    const [item] = parseBacklog("## Queued\n- [ ] my-task - Short title (project: web) (note: merged (main");
    expect(item).toMatchObject({ title: "Short title", project: "web" });
  });
});

describe("parseBacklog notes", () => {
  it("keeps every note in the order written, the newest last", () => {
    const [item] = parseBacklog(
      "## In flight\n- [ ] my-task - Short title (note: started) (project: web) (note: merged main (#206) in) (note: runs 1-3 done (phone))",
    );
    expect(item).toMatchObject({ title: "Short title", project: "web" });
    expect(item?.notes).toEqual(["started", "merged main (#206) in", "runs 1-3 done (phone)"]);
  });

  it("reads escaped parentheses inside a note", () => {
    const [item] = parseBacklog(String.raw`## Queued
- [ ] a - Alpha (note: said :\) twice) (note: a \( alone)`);
    expect(item?.notes).toEqual(["said :) twice", "a ( alone"]);
  });

  it("drops empty notes and has none when the line has none", () => {
    const [blank, none] = parseBacklog("## Queued\n- [ ] a - Alpha (note:  ) (note: kept) (note:)\n- [ ] b - Beta");
    expect(blank?.notes).toEqual(["kept"]);
    expect(none?.notes).toEqual([]);
  });

  it("reads many notes in order, in time that grows with the line", () => {
    const count = 40_000;
    const line = Array.from({ length: count }, (_, index) => `(note: n${index})`).join(" ");
    const started = performance.now();
    const [item] = parseBacklog(`## Queued\n- [ ] a - Alpha ${line}`);
    const elapsed = performance.now() - started;
    expect(item?.notes).toHaveLength(count);
    expect(item?.notes.at(0)).toBe("n0");
    expect(item?.notes.at(-1)).toBe(`n${count - 1}`);
    // Copying the notes so far on each append took well over a second here; a push takes a few milliseconds.
    expect(elapsed).toBeLessThan(400);
  });

  it("leaves a note inside another group as that group's text", () => {
    const [item] = parseBacklog("## Queued\n- [ ] a - Alpha (hold: which? (note: not this)) (note: this)");
    expect(item).toMatchObject({ hold: "which? (note: not this)", notes: ["this"] });
  });
});

describe("takeGroups", () => {
  it("returns the line without its groups and each value by its lower-cased key", () => {
    const taken = takeGroups("x - T (Project : web) (note: a (b) c) :( (see this)");
    expect(taken.rest).toBe("x - T   :( (see this)");
    expect(Object.fromEntries(taken.groups)).toEqual({ project: " web", note: " a (b) c" });
  });

  it("keeps every value of a repeated key, in line order, while groups keeps the last", () => {
    const taken = takeGroups("x - T (note: one) (Note: two) (project: web)");
    expect(taken.groups.get("note")).toBe(" two");
    expect(taken.all.get("note")).toEqual([" one", " two"]);
    expect(taken.all.get("project")).toEqual([" web"]);
  });

  it("reads \\( and \\) as lone parentheses inside a value", () => {
    expect(takeGroups(String.raw`x (hold: say :\) please) (project: web)`).groups.get("hold")).toBe(" say :) please");
  });

  it("never throws on odd input", () => {
    for (const line of ["(a:", "(a:)", "(a: \\", "(a: ((((", "(a: ) ) )", "((((b: c", ")))(d: e"]) {
      expect(() => takeGroups(line)).not.toThrow();
    }
  });
});

describe("takeActions", () => {
  const actionsOf = (field: string) => takeActions(`x - Title ${field} (project: web)`).actions;

  it("returns the line without the field", () => {
    expect(takeActions("x - Title (actions: A => a) (project: web)").rest).toBe("x - Title  (project: web)");
  });

  it("runs the field to its balanced closing parenthesis, URLs with parentheses included", () => {
    expect(actionsOf("(actions: Read => Read https://en.wikipedia.org/wiki/Fish_(disambiguation) and (briefly) sum it up)")).toEqual([
      { label: "Read", prompt: "Read https://en.wikipedia.org/wiki/Fish_(disambiguation) and (briefly) sum it up" },
    ]);
  });

  it("keeps full URLs whole, query strings and fragments included", () => {
    expect(actionsOf("(actions: Open => Look at https://example.com/a?b=c&d=e#f:g)")).toEqual([
      { label: "Open", prompt: "Look at https://example.com/a?b=c&d=e#f:g" },
    ]);
  });

  it("reads \\| as a pipe and \\( \\) as lone parentheses", () => {
    expect(actionsOf(String.raw`(actions: Pipe => Run a \| b | Smile => Reply :\) and 1\( | Slash => Keep a\\b and C:\Users)`)).toEqual([
      { label: "Pipe", prompt: "Run a | b" },
      { label: "Smile", prompt: "Reply :) and 1(" },
      { label: "Slash", prompt: String.raw`Keep a\b and C:\Users` },
    ]);
  });

  it("splits each button at its first spaced =>, so a prompt may hold more", () => {
    expect(actionsOf("(actions: Map => Rename a => b and c=>d)")).toEqual([{ label: "Map", prompt: "Rename a => b and c=>d" }]);
    expect(actionsOf("(actions: a=>b => Use b)")).toEqual([{ label: "a=>b", prompt: "Use b" }]);
  });

  it("skips buttons with no spaced =>, an empty label or an empty prompt", () => {
    expect(actionsOf("(actions: Just words | Tight=>prompt | => no label | No prompt => | Good => yes |  )")).toEqual([
      { label: "Good", prompt: "yes" },
    ]);
  });

  it("is case-insensitive about the key, and the first field gives the buttons", () => {
    const taken = takeActions("x - T (Actions : A => a) (actions: B => b)");
    expect(taken.actions).toEqual([{ label: "A", prompt: "a" }]);
    expect(taken.rest.trim()).toBe("x - T");
  });

  it("leaves an (actions: inside another group as that group's text", () => {
    const line =
      "x - Title (hold: Explain (actions: Merge => Merge https://github.com/you/web/pull/42) before proceeding) " +
      "(actions: Wait => Wait for approval) (project: web)";
    const taken = takeActions(line);
    expect(taken.actions).toEqual([{ label: "Wait", prompt: "Wait for approval" }]);
    expect(taken.rest).toBe(
      "x - Title (hold: Explain (actions: Merge => Merge https://github.com/you/web/pull/42) before proceeding)  (project: web)",
    );
  });

  it("gives no buttons, and suppresses nothing, for an (actions: that only appears inside another group", () => {
    expect(takeActions("x - T (note: write (actions: syntax) like this) (project: web)")).toEqual({
      rest: "x - T (note: write (actions: syntax) like this) (project: web)",
      actions: [],
    });
    expect(takeActions("x - T (note: see (actions: syntax)) (actions: Go => Start x)").actions).toEqual([{ label: "Go", prompt: "Start x" }]);
  });

  it("reads the real field of a line whose hold mentions (actions:", () => {
    const [item] = parseBacklog(
      "## Queued\n- [ ] pick-db - Choose the database (kind: captain) (hold: answer with (actions: Merge => Merge it) later) (actions: Postgres => Use Postgres)",
    );
    expect(item).toMatchObject({
      id: "pick-db",
      title: "Choose the database",
      kind: "captain",
      hold: "answer with (actions: Merge => Merge it) later",
      actions: [{ label: "Postgres", prompt: "Use Postgres" }],
    });
  });

  it("ends other groups where takeGroups does, escaped parentheses included", () => {
    const quoted = takeActions(String.raw`x - T (note: smile :\) (actions: Merge => Merge now) example) (actions: Wait => Wait for review)`);
    expect(quoted.actions).toEqual([{ label: "Wait", prompt: "Wait for review" }]);
    expect(quoted.rest).toBe(String.raw`x - T (note: smile :\) (actions: Merge => Merge now) example) `);

    const opened = takeActions(String.raw`x - T (note: literal \() (actions: Merge => Merge https://github.com/you/web/pull/42)`);
    expect(opened.actions).toEqual([{ label: "Merge", prompt: "Merge https://github.com/you/web/pull/42" }]);
  });

  it("reads a note with escaped parentheses whole, and keeps a quoted prompt's URL out of the card", () => {
    const [quoted, opened] = parseBacklog(
      "## Queued\n" +
        String.raw`- [ ] a - Alpha (note: smile :\) (actions: Merge => Merge now) example) (actions: Wait => Wait for review)` +
        "\n" +
        String.raw`- [ ] b - Beta (note: literal \() (actions: Merge => Merge https://github.com/you/web/pull/42)`,
    );
    expect(quoted).toMatchObject({
      title: "Alpha",
      notes: ["smile :) (actions: Merge => Merge now) example"],
      actions: [{ label: "Wait", prompt: "Wait for review" }],
    });
    expect(opened).toMatchObject({ title: "Beta", notes: ["literal ("], url: null });
    expect(opened?.actions).toHaveLength(1);
  });

  it("finds a field after plain parentheses that open no group, a stray one included", () => {
    expect(takeActions("x - Sad :( (see this) (actions: Go => Start x)").actions).toEqual([{ label: "Go", prompt: "Start x" }]);
  });

  it("finds a field after a stray closing parenthesis outside any group", () => {
    expect(takeActions("x - Smile :) (actions: Go => Start x)")).toEqual({ rest: "x - Smile :) ", actions: [{ label: "Go", prompt: "Start x" }] });
  });

  it("never throws on odd input", () => {
    for (const field of ["(actions:", "(actions:)", "(actions: \\", "(actions: ((((", "(actions: ) ) )", "(actions: =>=>|||)"]) {
      expect(() => takeActions(field)).not.toThrow();
    }
    expect(actionsOf("(actions:)")).toEqual([]);
  });
});
