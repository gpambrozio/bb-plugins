import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createBacklogWatch } from "./backlog-watch";
import { fakeLog } from "./testing/fakes";

const dirs: string[] = [];
const runs: AbortController[] = [];
afterEach(async () => {
  for (const run of runs.splice(0)) run.abort();
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function home(prepared = true): Promise<string> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "firstmate-backlog-")));
  dirs.push(dir);
  if (prepared) await mkdir(join(dir, "data"));
  return dir;
}

function start(watch: ReturnType<typeof createBacklogWatch>): AbortController {
  const run = new AbortController();
  runs.push(run);
  void watch.run(run.signal);
  return run;
}

const save = (dir: string) => writeFile(join(dir, "data", "backlog.md"), "## Queued\n");
const settle = () => new Promise((resolve) => setTimeout(resolve, 400));

describe("the backlog watch", () => {
  it("keeps watching when one run ends as the next one starts", async () => {
    const changed = vi.fn();
    const watch = createBacklogWatch(changed, fakeLog());
    const dir = await home();
    watch.follow(dir);
    const first = start(watch);
    first.abort();
    start(watch);
    await settle();
    await save(dir);
    await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
  });

  it("moves to a new home, and starts on one prepared later, without complaint", async () => {
    const changed = vi.fn();
    const log = fakeLog();
    const watch = createBacklogWatch(changed, log);
    const old = await home();
    const next = await home(false);
    start(watch);
    watch.follow(old);
    watch.follow(next);
    await mkdir(join(next, "data"));
    watch.follow(next);
    await settle();
    await save(old);
    await settle();
    expect(changed).not.toHaveBeenCalled();
    await save(next);
    await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
    expect(log.warnings).toEqual([]);
  });
});
