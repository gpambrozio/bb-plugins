import type * as fs from "node:fs";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { danglingLinks, memoryNames, overlayFiles } from "./links";

/** Counts folder listings: a scan lists the folder a few times, never once per note. */
const listings = vi.hoisted(() => ({ count: 0 }));
vi.mock("node:fs", async (importOriginal) => {
  const real = await importOriginal<typeof fs>();
  const readdirSync = ((...args: Parameters<typeof real.readdirSync>) => {
    listings.count++;
    return real.readdirSync(...args);
  }) as typeof real.readdirSync;
  return { ...real, readdirSync };
});

let dir: string;

beforeEach(() => {
  dir = realpathSync(mkdtempSync(path.join(tmpdir(), "dream-scan-")));
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

it("checks the links over an edit without listing the folder for each note it reads", () => {
  for (let index = 0; index < 200; index++) writeFileSync(path.join(dir, `note-${index}.md`), `note ${index}\n`);
  const before = memoryNames(dir);
  listings.count = 0;
  expect(danglingLinks(overlayFiles(dir, { "note-1.md": "edited\n" }), before)).toEqual([]);
  expect(listings.count).toBeLessThan(10);
});
