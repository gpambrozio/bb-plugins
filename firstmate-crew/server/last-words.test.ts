import { describe, expect, it } from "vitest";

import { lastWords } from "./last-words";
import type { MateDeps } from "./mate";
import type { Words } from "./ports";
import { RELAY_PREFIX } from "./relay";
import { defaultSettings } from "./settings";
import { TEMPLATES, message } from "./templates";
import { fakeLog, fakeProjects, fakeThreads, memoryStore } from "./testing/fakes";

const AT = Date.UTC(2026, 11, 22, 10, 0);
const wrote = (minute: number, text: string, byPlugin = false): Words => ({ at: AT + minute * 60_000, kind: "message", text, full: text, byPlugin });
const answered = (minute: number, text: string): Words => ({ at: AT + minute * 60_000, kind: "answer", text, full: text, byPlugin: false });

async function setup() {
  const threads = fakeThreads();
  const store = memoryStore();
  const deps: MateDeps = { threads, projects: fakeProjects([]), store, settings: async () => defaultSettings(), log: fakeLog() };
  threads.add({ id: "thr_mate" });
  await store.setMateThreadId("thr_mate");
  return { threads, store, deps };
}

describe("lastWords", () => {
  it("is the answer the captain gave between two catch-ups", async () => {
    const { threads, deps } = await setup();
    threads.say("thr_mate", wrote(1, "Ship it."), wrote(2, "Catchup, please.", true), wrote(3, "Yes, ask me.", true), answered(4, "Serif or sans? Sans"), wrote(5, "Catchup, please.", true));
    expect(await lastWords(deps, "thr_mate")).toEqual(["2026-12-22T10:04:00.000Z answered: Serif or sans? Sans", "2026-12-22T10:01:00.000Z wrote: Ship it."]);
  });

  it("is a button's words from the board, and passes over what the plugin sends for others", async () => {
    const { threads, deps } = await setup();
    const missed = await message(TEMPLATES.restartMissed, { crew: "- Fix login" });
    threads.say(
      "thr_mate",
      wrote(1, "Merge https://github.com/you/web/pull/42", true),
      wrote(2, `${RELAY_PREFIX}, from no thread (a terminal or a script):\n\nhi`, true),
      { ...wrote(3, "Watch note from pr-watch · note.md", true), full: 'Watch note from pr-watch · note.md\n<firstmate-watch name="pr-watch">\nx\n</firstmate-watch>' },
      wrote(4, missed, true),
      wrote(5, "/compact"),
      wrote(6, "Catchup, please."),
    );
    expect(await lastWords(deps, "thr_mate")).toEqual(["2026-12-22T10:01:00.000Z wrote: Merge https://github.com/you/web/pull/42"]);
  });

  it("follows the recorded restarts back, not whichever thread was archived last", async () => {
    const { threads, store, deps } = await setup();
    // Kept live by its restart, with a stranger archived after it.
    for (const id of ["thr_first", "thr_second", "thr_stranger"]) threads.add({ id });
    threads.archiveNow("thr_stranger");
    threads.say("thr_stranger", wrote(9, "Something else"));
    threads.say("thr_first", wrote(1, "Dark mode, please."));
    const retired = await message(TEMPLATES.restartRetired, { threadId: "thr_second", reason: "a crewmate could not be moved" });
    threads.say("thr_first", wrote(3, retired, true));
    threads.say("thr_second", wrote(2, "Catchup, please.", true));
    await store.setSuccession({ from: "thr_first", to: "thr_second", at: AT + 4 * 60_000 });
    await store.setSuccession({ from: "thr_second", to: "thr_mate", at: AT + 5 * 60_000 });
    expect(await lastWords(deps, "thr_mate")).toEqual(["2026-12-22T10:01:00.000Z wrote, to the first mate before you (thr_first): Dark mode, please."]);
  });

  it("counts a first mate before only up to its hand-over", async () => {
    const { threads, store, deps } = await setup();
    threads.add({ id: "thr_first" });
    threads.say("thr_first", wrote(1, "Dark mode, please."), wrote(8, "Something for this old chat"));
    threads.say("thr_mate", wrote(5, "Ship it."));
    await store.setSuccession({ from: "thr_first", to: "thr_mate", at: AT + 3 * 60_000 });
    expect((await lastWords(deps, "thr_mate")).map((line) => line.split(": ")[1])).toEqual(["Ship it.", "Dark mode, please."]);
  });

  it("keeps what it found when a first mate before is deleted, and looks past it", async () => {
    const { threads, store, deps } = await setup();
    threads.add({ id: "thr_first" });
    threads.say("thr_first", wrote(1, "Dark mode, please."));
    threads.say("thr_mate", wrote(5, "Ship it."));
    await store.setSuccession({ from: "thr_first", to: "thr_deleted", at: AT + 2 * 60_000 });
    await store.setSuccession({ from: "thr_deleted", to: "thr_mate", at: AT + 3 * 60_000 });
    expect((await lastWords(deps, "thr_mate")).map((line) => line.split(": ")[1])).toEqual(["Ship it.", "Dark mode, please."]);
    threads.failNext("listWords", new Error("bb is unreachable"));
    await expect(lastWords(deps, "thr_mate")).rejects.toThrow("bb is unreachable");
  });

  it("lists the captain's own way of asking, for the first mate to pass over, with what came before", async () => {
    const { threads, deps } = await setup();
    threads.say("thr_mate", wrote(1, "Ship it."), wrote(2, "catch me up"), wrote(3, "what did I miss?"));
    expect((await lastWords(deps, "thr_mate")).map((line) => line.split(": ")[1])).toEqual(["what did I miss?", "catch me up", "Ship it."]);
    expect(await lastWords(deps, "thr_mate", 1)).toHaveLength(1);
  });

  it("quotes only what the chat shows, and passes over a message with nothing to show", async () => {
    const { threads, deps } = await setup();
    threads.say("thr_mate", { ...wrote(1, "Look at @card"), full: "Look at @card\nHIDDEN-MARKER" }, { ...wrote(2, ""), full: "HIDDEN-MARKER" });
    expect(await lastWords(deps, "thr_mate")).toEqual(["2026-12-22T10:01:00.000Z wrote: Look at @card"]);
  });

  it("gives nothing to a first mate replaced while it looked", async () => {
    const { threads, store, deps } = await setup();
    threads.say("thr_mate", wrote(1, "Ship it."));
    const release = threads.hold("listWords");
    const listing = lastWords(deps, "thr_mate");
    await store.setMateThreadId("thr_next");
    release();
    await expect(listing).rejects.toThrow("no longer the first mate");
  });

  it("is empty when the captain said nothing", async () => {
    expect(await lastWords((await setup()).deps, "thr_mate")).toEqual([]);
  });
});