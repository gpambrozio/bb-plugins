import { describe, expect, it } from "vitest";

import { lastWord } from "./last-word";
import type { MateDeps } from "./mate";
import type { Words } from "./ports";
import { RELAY_PREFIX } from "./relay";
import { defaultSettings } from "./settings";
import { TEMPLATES, message } from "./templates";
import { fakeLog, fakeProjects, fakeThreads, memoryStore } from "./testing/fakes";

const AT = Date.UTC(2026, 11, 22, 10, 0);
const wrote = (minute: number, text: string, byPlugin = false): Words => ({ at: AT + minute * 60_000, kind: "message", text, byPlugin });
const answered = (minute: number, text: string): Words => ({ at: AT + minute * 60_000, kind: "answer", text, byPlugin: false });

async function setup() {
  const threads = fakeThreads();
  const store = memoryStore();
  const deps: MateDeps = { threads, projects: fakeProjects([]), store, settings: async () => defaultSettings(), log: fakeLog() };
  threads.add({ id: "thr_mate" });
  await store.setMateThreadId("thr_mate");
  return { threads, store, deps };
}

describe("lastWord", () => {
  it("is the answer the captain gave between two catch-ups", async () => {
    const { threads, deps } = await setup();
    threads.say("thr_mate", wrote(1, "Ship it."), wrote(2, "Catchup, please.", true), wrote(3, "Yes, ask me.", true), answered(4, "Serif or sans? Sans"), wrote(5, "Catchup, please.", true));
    expect(await lastWord(deps)).toBe("2026-12-22T10:04:00.000Z the captain answered: Serif or sans? Sans");
  });

  it("is a button's words from the board, and passes over what the plugin sends for others", async () => {
    const { threads, deps } = await setup();
    const missed = await message(TEMPLATES.restartMissed, { crew: "- Fix login" });
    threads.say(
      "thr_mate",
      wrote(1, "Merge https://github.com/you/web/pull/42", true),
      wrote(2, `${RELAY_PREFIX}, from no thread (a terminal or a script):\n\nhi`, true),
      wrote(3, 'Watch note from pr-watch\n<firstmate-watch name="pr-watch">\nx\n</firstmate-watch>', true),
      wrote(4, missed, true),
      wrote(5, "/compact"),
      wrote(6, "Catchup, please."),
    );
    expect(await lastWord(deps)).toBe("2026-12-22T10:01:00.000Z the captain wrote: Merge https://github.com/you/web/pull/42");
  });

  it("follows the recorded restarts back, not whichever thread was archived last", async () => {
    const { threads, store, deps } = await setup();
    // Kept live by its restart, with a stranger archived after it.
    for (const id of ["thr_first", "thr_second", "thr_stranger"]) threads.add({ id });
    threads.archiveNow("thr_stranger");
    threads.say("thr_stranger", wrote(9, "Something else"));
    threads.say("thr_first", wrote(1, "Dark mode, please."));
    threads.say("thr_second", wrote(2, "Catchup, please.", true));
    await store.setSuccession({ from: "thr_first", to: "thr_second", at: 1 });
    await store.setSuccession({ from: "thr_second", to: "thr_mate", at: 2 });
    expect(await lastWord(deps)).toBe("2026-12-22T10:01:00.000Z the captain wrote in the first mate's thread before this one (thr_first): Dark mode, please.");
  });

  it("says so when there is none", async () => {
    expect(await lastWord((await setup()).deps)).toContain("No word of the captain's was found");
  });
});
