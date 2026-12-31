/**
 * P-2: the calls this plugin never makes, as a scan of its own source. AGENTS.md lists them under "Calls this
 * plugin never makes"; a capability that list lacks is reached by asking an agent in a message, never by adding
 * one of these.
 *
 * The scan reads every .ts and .tsx file of the product: this folder without its tests, its "testing" folders,
 * node_modules, dist and scripts/ (the live run, which drives a throwaway bb by hand and is no part of the plugin).
 * It reads the text, comments included: these names have no business in this source, and a scan that skipped
 * comments would need a parser to be trusted. It is a tripwire for a call written the plain way, not a proof: a
 * call reached through another name gets past it, and past nothing else that keeps P-2.
 */
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

const pluginRoot = join(import.meta.dirname, "..");

/** A member reached on what stands before it: ".", or "?.", over any line break. */
const DOT = String.raw`\s*(?:\?\.|\.)\s*`;

interface Rule {
  /** What the plugin would be doing, as the finding says it. */
  what: string;
  pattern: RegExp;
  /** Where the rule does not hold; nowhere unless given. */
  exceptIn?: (file: string) => boolean;
}

const RULES: Rule[] = [
  // Nothing here that is no thread list has a method of these three names, so any receiver counts: a thread list
  // held under another name is found with it.
  { what: "archives or unarchives threads", pattern: new RegExp(String.raw`${DOT}(?:archive|archiveAll|unarchive)\s*\(`, "g") },
  // A Map's and a Set's delete are everywhere, so this one needs the receiver's name.
  { what: "deletes a thread", pattern: new RegExp(String.raw`\bthreads${DOT}delete\s*\(`, "g") },
  { what: "resolves an interaction with an allow decision", pattern: /\ballow_(?:once|for_session)\b/g },
  { what: 'names "merge", the pull request plugin\'s method', pattern: /(["'`])merge\1/g },
  { what: "reaches bb's terminals", pattern: new RegExp(String.raw`\bterminals${DOT}`, "g") },
  { what: "writes a file or makes a folder through bb", pattern: new RegExp(String.raw`\bfiles${DOT}(?:write|mkdir)\b`, "g") },
  { what: "reaches bb's automations", pattern: new RegExp(String.raw`\bautomations${DOT}|pluginId\s*:\s*["'][^"'\n]*automations`, "g") },
  { what: "changes a plugin's settings through bb", pattern: new RegExp(String.raw`${DOT}updateSettings\s*\(`, "g") },
  // A host entry runs on the user's machine and may need a process of its own; nothing else starts one.
  { what: "can start a process", pattern: /\bchild_process\b|plugin-sdk\/process\b/g, exceptIn: (file) => file.startsWith("host/") },
];

/** What a source text holds of the calls above, one line each: where, what, and the text that matched. */
function forbiddenIn(file: string, source: string): string[] {
  const found: string[] = [];
  for (const { what, pattern, exceptIn } of RULES) {
    if (exceptIn?.(file) === true) continue;
    for (const match of source.matchAll(pattern)) {
      const line = source.slice(0, match.index).split("\n").length;
      found.push(`${file}:${line}: ${what}: ${match[0].replace(/\s+/g, " ").trim()}`);
    }
  }
  return found;
}

const SKIPPED_FOLDERS = new Set(["node_modules", "dist", "testing"]);

/** The product's source files under `root`, as paths from it with forward slashes, in a fixed order. */
function productSources(root: string, folder = ""): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(join(root, folder), { withFileTypes: true })) {
    const path = folder === "" ? entry.name : `${folder}/${entry.name}`;
    if (entry.isDirectory()) {
      const skipped = entry.name.startsWith(".") || SKIPPED_FOLDERS.has(entry.name) || path === "scripts";
      if (!skipped) files.push(...productSources(root, path));
    } else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
      files.push(path);
    }
  }
  return files.sort();
}

/** Everything the scan finds in the product's source under `root`. */
function scan(root: string): string[] {
  return productSources(root).flatMap((file) => forbiddenIn(file, readFileSync(join(root, file), "utf8")));
}

describe("the scan for calls this plugin never makes", () => {
  it.each([
    ["await bb.sdk.threads.archive({ threadId });", "archives or unarchives threads"],
    ["await sdk.threads.unarchive({ threadId });", "archives or unarchives threads"],
    ["await bb.sdk.threads.archiveAll({ projectId });", "archives or unarchives threads"],
    ["const threads = bb.sdk.threads;\nawait threads?.archive({ threadId });", "archives or unarchives threads"],
    ["await all.archive({ threadId });", "archives or unarchives threads"],
    ["await bb.sdk.threads.delete({ threadId });", "deletes a thread"],
    ["await bb.sdk.threads\n  .delete({ threadId });", "deletes a thread"],
    ['resolve({ interactionId, decision: "allow_once" });', "resolves an interaction with an allow decision"],
    ["const decision = 'allow_for_session';", "resolves an interaction with an allow decision"],
    ['callRpc({ pluginId: "bb--github", method: "merge", input });', 'names "merge", the pull request plugin\'s method'],
    ["const method = 'merge';", 'names "merge", the pull request plugin\'s method'],
    ['await bb.sdk.terminals.create({ scope, start: { mode: "command", command: "bb thread list" } });', "reaches bb's terminals"],
    ["await bb.sdk.files.write({ hostId, path, content });", "writes a file or makes a folder through bb"],
    ["await sdk.files?.mkdir({ hostId, path, recursive: true });", "writes a file or makes a folder through bb"],
    ["await bb.sdk.automations.create({ prompt });", "reaches bb's automations"],
    ['callRpc({ pluginId: "bb--automations", method: "create", input });', "reaches bb's automations"],
    ['await bb.sdk.plugins.updateSettings({ pluginId: "codex-realtime", values });', "changes a plugin's settings through bb"],
    ['import { execFile } from "node:child_process";', "can start a process"],
    ['const { spawn } = await import("child_process");', "can start a process"],
    ['import { experimental_execHostFile } from "@get-bb/plugin-sdk/process";', "can start a process"],
  ])("bites on %j", (source, what) => {
    const found = forbiddenIn("server/scratch.ts", source);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain(`: ${what}: `);
  });

  it.each([
    // The voice service's own event, which takes an audio item out of the conversation.
    'send({ type: "conversation.item.delete", item_id: itemId })',
    // A Map's and a Set's delete, and the plugin's own key in its own storage.
    "return () => listeners.delete(listener);",
    "this.talks.delete(talk);",
    "ctx.replies.delete(id);",
    "await kv.delete(STAGED_EDIT_KEY);",
    // The card, put away.
    "toast.dismiss(CARD_ID);",
    // Reading, which is all the plugin does with bb's threads and files, and an answer that allows nothing.
    "await sdk.threads.list({ limit: 200 });",
    "await bb.sdk.files.read({ hostId, path });",
    'resolve({ interactionId, decision: "deny" });',
    // Words that only look alike.
    'import { twMerge } from "tailwind-merge";',
    "const match = THREAD_HANDLE.exec(handle);",
    'const settings = bb.settings.define({ style: { type: "string" } });',
    'const title = "Merge the branch";',
  ])("leaves %j alone", (source) => {
    expect(forbiddenIn("server/scratch.ts", source)).toEqual([]);
  });

  it("says where: the file, and the line the call begins on", () => {
    const source = ["const one = 1;", "const two = 2;", "await bb.sdk.threads", "  .archive({ threadId });"].join("\n");
    expect(forbiddenIn("server/tools/run.ts", source)).toEqual(["server/tools/run.ts:3: archives or unarchives threads: .archive("]);
  });

  it("lets a host entry start a process, and nothing else", () => {
    const source = 'import { execFile } from "node:child_process";';
    expect(forbiddenIn("host/entry.ts", source)).toEqual([]);
    expect(forbiddenIn("server/host/entry.ts", source)).toHaveLength(1);
    expect(forbiddenIn("server.ts", source)).toHaveLength(1);
    // The exception is for processes only.
    expect(forbiddenIn("host/entry.ts", "await bb.sdk.threads.archive({ threadId });")).toHaveLength(1);
  });

  describe("over a folder", () => {
    const folders: string[] = [];

    function tree(files: Record<string, string>): string {
      const root = mkdtempSync(join(tmpdir(), "voice-pilot-scan-"));
      folders.push(root);
      for (const [path, source] of Object.entries(files)) {
        mkdirSync(dirname(join(root, path)), { recursive: true });
        writeFileSync(join(root, path), source);
      }
      return root;
    }

    afterEach(() => {
      for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
    });

    it("finds a call in any product file, however deep, in .ts and .tsx", () => {
      const call = "await bb.sdk.threads.archive({ threadId });\n";
      const root = tree({ "server.ts": call, "server/tools/deep/run.ts": `\n${call}`, "app/card.tsx": call, "shared/fine.ts": "export const fine = 1;\n" });
      expect(scan(root)).toEqual([
        "app/card.tsx:1: archives or unarchives threads: .archive(",
        "server.ts:1: archives or unarchives threads: .archive(",
        "server/tools/deep/run.ts:2: archives or unarchives threads: .archive(",
      ]);
    });

    it("reads no test, no testing folder, no live-run script, no dependency, no build and no document", () => {
      const call = "await bb.sdk.threads.archive({ threadId });\n";
      const root = tree({
        "server/run.test.ts": call,
        "app/card.test.tsx": call,
        "server/testing/fakes.ts": call,
        "app/testing/fake-leg.ts": call,
        "scripts/live.ts": call,
        "node_modules/some/index.ts": call,
        "dist/server.ts": call,
        "AGENTS.md": call,
        "server/fine.ts": "export const fine = 1;\n",
      });
      expect(productSources(root)).toEqual(["server/fine.ts"]);
      expect(scan(root)).toEqual([]);
      // Only the plugin's own scripts/ is the live run: a folder of that name further in is product source.
      expect(scan(tree({ "server/scripts/run.ts": call }))).toHaveLength(1);
    });
  });
});

describe("the plugin's source", () => {
  const sources = productSources(pluginRoot);

  it("is what the scan reads: the server, the app and what they share, and nothing that is not the product", () => {
    expect(sources).toEqual(
      expect.arrayContaining(["server.ts", "app.tsx", "shared/contract.ts", "server/tools/run.ts", "server/reading/bb-reads.ts", "app/overlay.tsx", "components/ui/button.tsx"]),
    );
    expect(sources.filter((file) => /\.test\.|(^|\/)testing\/|^scripts\/|node_modules|^dist\//.test(file))).toEqual([]);
  });

  it("P-2: makes none of the calls this plugin never makes", () => {
    expect(scan(pluginRoot)).toEqual([]);
  });
});
