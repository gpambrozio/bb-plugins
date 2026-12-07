import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The plugin's folder is published with its release tag. Astra review 2, pass 1, finding 18: recorded runs kept
 * provider session and request ids from a dev run, and a doc named a private folder of the owner's. Recorded
 * runs use fixture labels instead.
 */
const ROOT = new URL(".", import.meta.url).pathname;
const SKIP = new Set(["node_modules", "dist", ".git"]);

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    if (SKIP.has(name)) return [];
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : /\.(?:json|md|ts|tsx|mjs)$/u.test(name) ? [path] : [];
  });
}

const PRIVATE: [string, RegExp][] = [
  ["a private FirstMate folder", /firstmate\/data\//u],
  ["a home folder of this machine", /\/Users\/ci\b/u],
  ["a provider request or thread id (a UUID)", /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/u],
  ["a Claude Code tool-use id", /\btoolu_[A-Za-z0-9]{16,}/u],
  ["an OpenAI call id", /\brtc_[A-Za-z0-9_]{20,}/u],
];

describe("the files the release publishes", () => {
  it("name no private folder and no real provider id", () => {
    const found: string[] = [];
    for (const file of files(ROOT)) {
      if (file.endsWith("published-files.test.ts")) continue;
      const text = readFileSync(file, "utf8");
      for (const [what, pattern] of PRIVATE) if (pattern.test(text)) found.push(`${relative(ROOT, file)}: ${what}`);
    }
    expect(found).toEqual([]);
  });
});
