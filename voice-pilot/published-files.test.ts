import { readdirSync, readFileSync, statSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The plugin's folder is published with its release tag. Astra review 2, pass 1, finding 18: recorded runs kept
 * provider session and request ids from a dev run, and a doc named a private folder of the owner's. Recorded
 * runs use fixture labels instead. The machine's own home folder and account name come from the machine running the
 * test, so this file names none either (pass 2, finding 18); tests name fixture accounts (`/Users/someone`).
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

function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

const PRIVATE: [string, RegExp][] = [
  ["a private FirstMate folder", /firstmate\/data\//u],
  ["the home folder of the machine running this", new RegExp(`${escape(homedir())}(?![\\w.-])`, "u")],
  ["the account of the machine running this, as a home folder", new RegExp(`/(?:Users|home)/${escape(userInfo().username)}(?![\\w.-])`, "u")],
  ["a provider request or thread id (a UUID)", /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/u],
  ["a Claude Code tool-use id", /\btoolu_[A-Za-z0-9]{16,}/u],
  ["an OpenAI call id", /\brtc_[A-Za-z0-9_]{20,}/u],
];

describe("the files the release publishes", () => {
  it("name no private folder and no real provider id", () => {
    const found: string[] = [];
    for (const file of files(ROOT)) {
      const text = readFileSync(file, "utf8");
      for (const [what, pattern] of PRIVATE) if (pattern.test(text)) found.push(`${relative(ROOT, file)}: ${what}`);
    }
    expect(found).toEqual([]);
  });
});

describe("the marketplace listing", () => {
  // Astra review 2, pass 4, finding 39: the listing said switching away on a phone pauses the session, but in bb shell
  // with its background audio the microphone and the call keep going. It says both, as the README does.
  it("says leaving bb pauses only in bb's mobile app, and that bb shell keeps listening in the background", () => {
    const overview = readFileSync(join(ROOT, "PLUGIN_OVERVIEW.md"), "utf8").replace(/\s+/gu, " ");
    expect(overview).toContain("In bb's mobile app, switching away from bb pauses the session");
    expect(overview).toMatch(/In bb shell, [^.]*switching apps or locking the phone does not pause it: the microphone stays on/u);
  });
});
