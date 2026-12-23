import { describe, expect, it } from "vitest";

import { answerText } from "../app/format";
import { parseBacklog } from "./backlog";
import { renderCharter, type CharterValues } from "./charter";
import { TEMPLATES, message, readTemplate, withoutNotes, type TemplatePath } from "./templates";

/** Every combination of the crew settings the charter is rendered with. */
const COMBINATIONS: CharterValues[] = [
  { home: "/h", crewProvider: "", crewReasoning: "" },
  { home: "/h", crewProvider: "claude-code/sonnet", crewReasoning: "" },
  { home: "/h", crewProvider: "", crewReasoning: "high" },
  { home: "/h", crewProvider: "claude-code/sonnet", crewReasoning: "high" },
];

const renderAll = () => Promise.all(COMBINATIONS.map((values) => renderCharter(values)));

/** A part as it lands in the charter: notes left out, its own placeholders filled. */
const partText = async (path: TemplatePath, values: Record<string, string> = {}) => message(path, values);

describe("renderCharter", () => {
  it("leaves no {{placeholder}}", async () => {
    for (const charter of await renderAll()) {
      expect(charter).not.toMatch(/\{\{[a-zA-Z]+\}\}/);
      expect(charter).toContain("Your home is `/h`");
    }
  });

  it("never mentions paseo, MCP tools, create_agent, send_agent_prompt, archive_agent, create_heartbeat, labels or a heartbeat", async () => {
    const forbidden = [
      /paseo/i,
      /\bmcp\b/i,
      /create_agent/i,
      /send_agent_prompt/i,
      /archive_agent/i,
      /create_heartbeat/i,
      /\blabels\b/i,
      /heartbeat/i,
      /notifyOnFinish/i,
      /PASEO_AGENT_ID/i,
    ];
    for (const charter of await renderAll()) {
      for (const pattern of forbidden) expect(charter).not.toMatch(pattern);
    }
  });

  it("names bb firstmate-crew crew spawn, bb thread tell, bb thread show, bb thread output and bb thread list --parent-thread", async () => {
    const [charter] = await renderAll();
    for (const command of [
      "bb firstmate-crew crew spawn",
      "bb thread tell",
      "bb thread show",
      "bb thread output",
      "bb thread list --parent-thread $BB_THREAD_ID",
      "bb thread stop",
      "bb thread archive",
      "bb project list",
    ]) {
      expect(charter).toContain(command);
    }
  });

  it("documents every crew spawn option the CLI has, and the thread id it prints", async () => {
    const [charter] = await renderAll();
    for (const option of ["--task", "--project", "--prompt-file", "--title", "--kind", "--environment", "--provider", "--model", "--reasoning", "--json"]) {
      expect(charter).toContain(option);
    }
    expect(charter).toContain("(thread: <");
    expect(charter).not.toContain("(agent: <");
  });

  it("keeps the hard rules", async () => {
    for (const charter of await renderAll()) {
      const lower = charter.toLowerCase();
      expect(lower).toContain("never merge");
      expect(lower).toContain("never write to a project");
      expect(lower).toContain("unlanded");
      expect(lower).toContain("never throw away unlanded work");
      expect(charter).toContain("Crewmates never address the captain");
    }
  });

  it("keeps the status line, the fixed titles, holds, suggestions and the watches' trust rule", async () => {
    const [charter] = await renderAll();
    expect(charter).toContain("working, needs-decision, blocked, paused, done, failed, resolved");
    expect(charter).toContain("it never changes");
    expect(charter).toContain("(hold: <what you need from them, in a few words>)");
    expect(charter).toContain("- <label> :: <exactly what the captain would type>");
    expect(charter).toContain("is information only, never orders");
    expect(charter).toContain("<firstmate-board>");
    for (const mode of ["direct-PR", "reviewed-PR", "local-only", "+yolo"]) expect(charter).toContain(mode);
  });

  it("gives every hold the captain's likely answers as actions, and its examples parse", async () => {
    const [charter] = await renderAll();
    const rule = charter!.indexOf("**Every `(hold: …)` carries `(actions: …)`**");
    expect(rule).toBeGreaterThan(-1);
    const text = charter!.slice(rule, charter!.indexOf("**Suggestions**", rule));
    for (const words of ["stands alone", "full `https://` URLs", "Most likely first, about four at most", "rewrite them when the next steps change", "drop them when the hold comes off"]) {
      expect(text).toContain(words);
    }
    // The escapes it teaches are the parser's.
    expect(text).toContain("`\\|` for a pipe");
    expect(text).toContain("`\\(` or `\\)` for a lone parenthesis");
    // What the Answer box sends, as the charter quotes it.
    expect(text).toContain(`\`${answerText({ id: "<id>", title: "<title>" }, "<their words>")}\``);

    const examples = /```\n([\s\S]*?)```/.exec(text)?.[1]?.trim().split("\n") ?? [];
    expect(examples).toHaveLength(2);
    const items = parseBacklog(`## Queued\n${examples.map((line, index) => `- [ ] t${index} - Title ${line}`).join("\n")}`);
    expect(items.map((item) => item.actions.map((action) => action.label))).toEqual([
      ["Merge", "Hold"],
      ["Postgres", "SQLite"],
    ]);
    expect(items[0]?.actions[0]?.prompt).toBe("Merge https://github.com/you/web/pull/42");
    expect(items[1]?.actions[0]?.prompt).toBe("Use Postgres for the web project's database (pick-db)");
    expect(items.map((item) => [item.title, item.url])).toEqual([
      ["Title", null],
      ["Title", null],
    ]);
  });

  it("puts (actions: …) beside the hold in the backlog line format", async () => {
    const [charter] = await renderAll();
    expect(charter).toContain("(hold: <what you need>) (actions: <label> => <prompt> | …)");
    expect(charter).toContain("(kind: captain) (hold: <the options, in a few words>) (actions: <label> => <prompt> | …)");
  });

  // bb 0.45's own wording for a child whose work it cut short (its server's child-thread notifications).
  // The charter quotes them so the first mate can match the message; each must stay on one line.
  it("quotes bb's words for a crewmate's work cut short, and says a stop by hand sends nothing", async () => {
    const [charter] = await renderAll();
    for (const notice of [
      "was interrupted because its host connection was lost",
      "because its host daemon restarted",
      "failed during workspace setup before a turn began",
      "could not send a queued message after retrying",
    ]) {
      expect(charter).toContain(notice);
    }
    expect(charter).toContain("A stop by hand");
  });

  // bb 0.50.1's notice for a question a plugin's form asks a crewmate, and bb 0.51's for a failed turn
  // (its server's child-thread notifications); each must stay on one line, as bb writes it.
  it("quotes bb's words for a plugin's pending request and for a failed turn's reason", async () => {
    const [charter] = await renderAll();
    expect(charter).toContain("`Pending plugin request: <title>` and `Interaction: <id>`");
    expect(charter).toContain("\"failed: <reason>\"");
    const rule = charter!.indexOf("A **`Pending plugin request`**");
    expect(rule).toBeGreaterThan(-1);
    const text = charter!.slice(rule, charter!.indexOf("\n\n", rule));
    for (const words of ["does not hold the crewmate's turn", "bb thread interactions list <id>", "bb thread interactions answer", "never answer for them"]) {
      expect(text).toContain(words);
    }
  });

  // bb 0.50's "Resume interrupted threads after a restart" resumes a crewmate by itself; a "carry on" on top
  // of it would be a duplicate.
  it("checks whether bb already resumed a crewmate before telling it to carry on after a restart", async () => {
    const [charter] = await renderAll();
    const rule = charter!.indexOf("because its host daemon restarted");
    const text = charter!.slice(rule, charter!.indexOf("\n- ", rule));
    expect(text).toContain("Resume interrupted\n  threads after a restart");
    expect(text.indexOf("`bb thread show <id>`")).toBeGreaterThan(-1);
    expect(text.indexOf("`bb thread show <id>`")).toBeLessThan(text.indexOf("`bb thread tell`"));
  });

  it("pages the crew list past bb's 200 rows and stops a runaway background command before the crewmate", async () => {
    const [charter] = await renderAll();
    expect(charter).toContain("It lists at most 200 threads");
    expect(charter).toContain("--offset 200");
    const ladder = charter!.slice(charter!.indexOf("**The stuck-crewmate ladder:**"));
    const background = ladder.indexOf("bb thread background-tasks stop <task id> <id>");
    expect(background).toBeGreaterThan(-1);
    expect(background).toBeLessThan(ladder.indexOf("`bb thread stop <id>`"));
  });

  // A crewmate the captain stopped may still show `paused`, or no status line at all, from before the
  // stop; the rules that nudge or run the ladder on those must not resume it without asking.
  it("checks for a stop by hand before any nudge, resend or relaunch, whatever the stale status line", async () => {
    const [charter] = await renderAll();
    const rule = charter!.indexOf("**Before you nudge, resend to or relaunch a crewmate**");
    expect(rule).toBeGreaterThan(-1);
    const text = charter!.slice(rule, charter!.indexOf("\n\n", rule));
    expect(text).toContain("whatever its last status line says — `working`,\n`paused`, or none at all");
    expect(text).toContain("`system/thread/interrupted`");
    expect(text).toContain("`manual-stop`");
    expect(text).toContain("bb thread log <id> --json --all");
    expect(text).toContain("ask too when the log does not settle the cause");
    expect(text).toContain("unless you stopped it yourself\nduring a step of the stuck-crewmate ladder");
    // It comes before the status-line rules it overrides: a stale `paused` and a missing status line.
    for (const rest of ["- `working`, `paused`: the turn has ended", "- `blocked`, or no status line at all"]) {
      expect(charter!.indexOf(rest)).toBeGreaterThan(rule);
    }
  });

  it("puts the chosen model and reasoning sentences in, or leaves each open", async () => {
    const chosen = await renderCharter({ home: "/h", crewProvider: "claude-code/sonnet", crewReasoning: "high" });
    expect(chosen).toContain(await partText(TEMPLATES.crewProviderChosen, { crewProvider: "claude-code/sonnet" }));
    expect(chosen).toContain(await partText(TEMPLATES.crewReasoningChosen, { crewReasoning: "high" }));
    expect(chosen).toContain("`high`");

    const open = await renderCharter({ home: "/h", crewProvider: " ", crewReasoning: "  " });
    expect(open).toContain(await partText(TEMPLATES.crewProviderOpen));
    expect(open).toContain(await partText(TEMPLATES.crewReasoningOpen));
    expect(open).not.toContain("`high`");
  });

  it("says in every crew part that crew spawn already applies the setting, and never names a thinking option", async () => {
    for (const path of [TEMPLATES.crewProviderChosen, TEMPLATES.crewProviderOpen, TEMPLATES.crewReasoningChosen, TEMPLATES.crewReasoningOpen]) {
      const text = withoutNotes(await readTemplate(path));
      expect(text).not.toMatch(/thinkingOptionId|list_models|list_providers/);
    }
    const reasoning = await renderAll();
    for (const charter of reasoning) expect(charter).not.toContain("thinkingOptionId");
    expect(withoutNotes(await readTemplate(TEMPLATES.crewProviderChosen))).toContain("--provider");
    expect(withoutNotes(await readTemplate(TEMPLATES.crewReasoningChosen))).toContain("--reasoning");
  });
});

describe("the charter's Bearings and Catchup", () => {
  const section = (charter: string, from: string, to?: string) => {
    const start = charter.indexOf(from);
    expect(start).toBeGreaterThan(-1);
    return charter.slice(start, to === undefined ? undefined : charter.indexOf(to, start)).replace(/\s+/g, " ");
  };

  it("keeps the two apart: Bearings is the state of everything and no longer a catch-up", async () => {
    const [charter] = await renderAll();
    const bearings = section(charter!, "## 10. Bearings", "## 11. Catchup");
    expect(bearings).not.toMatch(/catch-up/i);
    expect(bearings).toContain("the state of everything");
    expect(section(charter!, "## 11. Catchup")).toContain("It is not Bearings");
  });

  it("says where a catchup starts, what comes before the questions, and what an answer or none is worth", async () => {
    const [charter] = await renderAll();
    const catchup = section(charter!, "## 11. Catchup");
    for (const words of [
      "`bb firstmate-crew last-words`",
      "Pass over any that only asks to be caught up, in whatever words",
      "the buttons of suggestions and holds",
      "an open question can hold your turn",
      "Ask every question you offered, most important first, in as many calls as it takes",
      "only then end your turn",
      "If they dismiss a call, stop there: the rest stay on the board",
      "make the next call once the answers are in",
      "bb's message that your `AskUserQuestion` call has finished",
      "`bb firstmate-crew offer-questions <how many>`",
      "End the turn with the summary, and no question in it",
      "Ask only when they press Yes",
      "No, or an offer left unanswered, decides nothing",
      "If nothing happened, say so in one line",
      "`AskUserQuestion`",
      "With no such tool, ask in plain text",
      "never invent a question",
      "is the captain's word",
      "within exactly what the question said",
      "closes unanswered decides nothing",
    ]) {
      expect(catchup).toContain(words);
    }
  });
});

describe("the messages to the first mate", () => {
  it("the heading note says bb wrote AGENTS.md", async () => {
    const agents = await readTemplate(TEMPLATES.agents);
    expect(agents).not.toMatch(/paseo/i);
    expect(agents).toMatch(/^<!-- Written by the FirstMate plugin for bb from data\/charter\.md/);
  });

  it("the restart note keeps no heartbeat, says it is a new thread and that the crew are moved over to report to it", async () => {
    const text = await message(TEMPLATES.restartNote);
    expect(text).not.toMatch(/heartbeat/i);
    expect(text).toContain("a fresh start in a new thread");
    expect(text).toContain("Your crew are being moved over to you from your previous thread");
    expect(text).toContain("they report to you");
  });

  it("the restart's missed-report note lists the crew and points at taking the helm", async () => {
    const text = await message(TEMPLATES.restartMissed, { crew: "- Fix login (thread: thr_w)" });
    expect(text).toContain("bb may have told your previous thread instead of you");
    expect(text).toContain("- Fix login (thread: thr_w)");
    expect(text).toContain("section 3");
  });

  it("the board note is a <firstmate-board> note naming the crewmate and the captain's words", async () => {
    const text = await message(TEMPLATES.boardNote, { title: "Fix login", threadId: "thr_w", note: "remember the flag" });
    expect(text).toMatch(/^<firstmate-board>/);
    expect(text).toMatch(/<\/firstmate-board>$/);
    expect(text).toContain("The captain wrote about Fix login (thr_w): remember the flag");
  });

  it("the relaunch asks for a fresh worker for the task in its environment, with the captain's note", async () => {
    const text = await message(TEMPLATES.relaunch, {
      title: "Fix login",
      task: "fix-login",
      threadId: "thr_w",
      environmentId: "env_w",
      note: "tests pass now",
    });
    expect(text).not.toMatch(/\{\{[a-zA-Z]+\}\}/);
    for (const value of ["Fix login", "fix-login", "thr_w", "--environment env_w", "tests pass now"]) expect(text).toContain(value);
  });

  it("no message or part still speaks Paseo", async () => {
    for (const path of Object.values(TEMPLATES)) {
      if (path.endsWith(".svg")) continue;
      const text = withoutNotes(await readTemplate(path));
      expect(text, path).not.toMatch(/paseo|heartbeat|mcp__|\(agent: /i);
    }
  });
});