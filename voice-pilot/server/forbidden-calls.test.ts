/**
 * P-2: the calls this plugin never makes, as a scan of its own source. AGENTS.md lists them under "Calls this
 * plugin never makes"; a capability that list lacks is reached by asking an agent in a message, never by adding
 * one of these.
 *
 * The scan reads every .ts and .tsx file of the product: this folder without its tests, its "testing" folders,
 * node_modules, dist and scripts/ (the live run, which drives a throwaway bb by hand and is no part of the plugin).
 * So that nothing goes unread, the product may hold no source of another kind (.js, .mjs, .cjs, .jsx), and no
 * product file may import from scripts/.
 * It reads the text, comments included: these names have no business in this source, and a scan that skipped
 * comments would need a parser to be trusted. It is a tripwire for a call written the plain way, not a proof: a
 * call reached through another name gets past it, and past nothing else that keeps P-2.
 */
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix } from "node:path";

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
  /** Which of the pattern's matches in a file count; all of them unless given. */
  only?: (file: string, match: RegExpExecArray) => boolean;
}

/**
 * Whether what `file` imports as `specifier` is in the plugin's own scripts/ folder: by a path from the file, or
 * by the "@/" that stands for the plugin's folder. A folder of that name further in is product source.
 */
function inScripts(file: string, specifier: string): boolean {
  const target = specifier.startsWith("@/") ? posix.normalize(specifier.slice(2)) : specifier.startsWith(".") ? posix.join(posix.dirname(file), specifier) : null;
  return target !== null && (target === "scripts" || target.startsWith("scripts/"));
}

const RULES: Rule[] = [
  // Nothing here that is no thread list has a method of these three names, so any receiver counts: a thread list
  // held under another name is found with it.
  { what: "archives or unarchives threads", pattern: new RegExp(String.raw`${DOT}(?:archive|archiveAll|unarchive)\s*\(`, "g") },
  // A Map's and a Set's delete are everywhere, so this one needs the receiver's name.
  { what: "deletes a thread", pattern: new RegExp(String.raw`\bthreads${DOT}delete\s*\(`, "g") },
  { what: "resolves an interaction with an allow decision", pattern: /\ballow_(?:once|for_session)\b/g },
  { what: 'names "merge", the pull request plugin\'s method', pattern: /(["'`])merge\1/g },
  // As a member of something, with or without a member of its own after it (`const shells = sdk.terminals`), or
  // with one after it under any name.
  { what: "reaches bb's terminals", pattern: new RegExp(String.raw`${DOT}terminals\b|\bterminals${DOT}`, "g") },
  { what: "writes a file or makes a folder through bb", pattern: new RegExp(String.raw`\bfiles${DOT}(?:write|mkdir)\b`, "g") },
  { what: "reaches bb's automations", pattern: new RegExp(String.raw`${DOT}automations\b|\bautomations${DOT}|pluginId\s*:\s*["'][^"'\n]*automations`, "g") },
  { what: "changes a plugin's settings through bb", pattern: new RegExp(String.raw`${DOT}updateSettings\s*\(`, "g") },
  // What changes a thread is asked of bb in one file, the actions port, where each call is one of the eight that
  // carryOut reaches after a yes. A socket has a send, a recorder a stop and a store an update, so those three need
  // the receiver's name; nothing here but a thread list has the other five, so any receiver counts.
  {
    what: "changes a thread outside the actions port",
    pattern: new RegExp(String.raw`\bthreads${DOT}(?:send|stop|update)\s*\(|(?:\bthreads)?${DOT}(?:spawn|pin|unpin|markRead|markUnread)\s*\(`, "g"),
    exceptIn: (file) => file === "server/actions/sdk-port.ts",
    // carryOut asks the port, whose calls bear bb's names. It is handed no thread list, so one named there counts.
    only: (file, match) => file !== "server/actions/run.ts" || match[0].startsWith("threads"),
  },
  // A host entry runs on the user's machine and may need a process of its own; nothing else starts one.
  { what: "can start a process", pattern: /\bchild_process\b|plugin-sdk\/process\b/g, exceptIn: (file) => file.startsWith("host/") },
  // scripts/ starts processes and drives a bb's command line, and the scan does not read it.
  { what: "imports the live run's scripts", pattern: /\b(?:from|import|require)\s*\(?\s*(["'`])([^"'`\n]+)\1/g, only: (file, match) => inScripts(file, match[2] ?? "") },
];

/** What a source text holds of the calls above, one line each: where, what, and the text that matched. */
function forbiddenIn(file: string, source: string): string[] {
  const found: string[] = [];
  for (const { what, pattern, exceptIn, only } of RULES) {
    if (exceptIn?.(file) === true) continue;
    for (const match of source.matchAll(pattern)) {
      if (only?.(file, match) === false) continue;
      const line = source.slice(0, match.index).split("\n").length;
      found.push(`${file}:${line}: ${what}: ${match[0].replace(/\s+/g, " ").trim()}`);
    }
  }
  return found;
}

const SKIPPED_FOLDERS = new Set(["node_modules", "dist", "testing"]);

/** The source the scan reads: .ts and .tsx, without the tests. */
function isRead(name: string): boolean {
  return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name);
}

/**
 * The product's files under `root` that `wanted` takes by their names, as paths from it with forward slashes, in a
 * fixed order: the source the scan reads, unless another kind is asked for.
 */
function productSources(root: string, wanted: (name: string) => boolean = isRead, folder = ""): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(join(root, folder), { withFileTypes: true })) {
    const path = folder === "" ? entry.name : `${folder}/${entry.name}`;
    if (entry.isDirectory()) {
      const skipped = entry.name.startsWith(".") || SKIPPED_FOLDERS.has(entry.name) || path === "scripts";
      if (!skipped) files.push(...productSources(root, wanted, path));
    } else if (wanted(entry.name)) {
      files.push(path);
    }
  }
  return files.sort();
}

/** Source in the product's folders that the scan would not read: JavaScript of any kind. */
function unreadSources(root: string): string[] {
  return productSources(root, (name) => /\.(?:js|mjs|cjs|jsx)$/.test(name));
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
    // Held under another name first: the member is named with no dot after it.
    ["const shells = bb.sdk.terminals;", "reaches bb's terminals"],
    ["const { create } = sdk?.terminals ?? {};", "reaches bb's terminals"],
    ["const terminals = shells;\nawait terminals.create({ scope });", "reaches bb's terminals"],
    ["await bb.sdk.files.write({ hostId, path, content });", "writes a file or makes a folder through bb"],
    ["await sdk.files?.mkdir({ hostId, path, recursive: true });", "writes a file or makes a folder through bb"],
    ["await bb.sdk.automations.create({ prompt });", "reaches bb's automations"],
    ["const scheduled = bb.sdk.automations;", "reaches bb's automations"],
    ["return sdk\n  .automations;", "reaches bb's automations"],
    ['callRpc({ pluginId: "bb--automations", method: "create", input });', "reaches bb's automations"],
    ['await bb.sdk.plugins.updateSettings({ pluginId: "codex-realtime", values });', "changes a plugin's settings through bb"],
    ['import { execFile } from "node:child_process";', "can start a process"],
    ['const { spawn } = await import("child_process");', "can start a process"],
    ['import { experimental_execHostFile } from "@get-bb/plugin-sdk/process";', "can start a process"],
    ["await bb.sdk.threads.send({ threadId, input });", "changes a thread outside the actions port"],
    ["await sdk.threads?.stop({ threadId });", "changes a thread outside the actions port"],
    // Hiding a thread is an archive by another name, and a new parent moves it: both are an update.
    ['await bb.sdk.threads\n  .update({ threadId, visibility: "hidden" });', "changes a thread outside the actions port"],
    ["await bb.sdk.threads.spawn({ projectId, input });", "changes a thread outside the actions port"],
    ["await bb.sdk.threads.pin({ threadId });", "changes a thread outside the actions port"],
    ["const all = bb.sdk.threads;\nawait all.unpin({ threadId });", "changes a thread outside the actions port"],
    ["await all?.markRead({ threadId });", "changes a thread outside the actions port"],
    ["await port.markUnread(threadId);", "changes a thread outside the actions port"],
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
    // A socket's send, a recorder's stop and a store's update: only a thread list's count.
    "socket.send(frame);",
    "this.voice?.stop();",
    "await store.update(next);",
    "await sdk.threads.search({ query });",
    "const pinned = row.pinnedAt !== null;",
    // The words alone, where no member of that name is reached.
    'const note = "Terminals and automations are not this plugin\'s to use.";',
    "const terminalsShown = 0;",
  ])("leaves %j alone", (source) => {
    expect(forbiddenIn("server/scratch.ts", source)).toEqual([]);
  });

  // scripts/ starts processes and drives a bb's command line. It is outside the scan, so nothing the scan reads may
  // reach into it.
  it.each([
    ["server/sneak.ts", 'import { linkSignIn } from "../scripts/live.ts";'],
    ["server.ts", 'import "./scripts/live";'],
    ["app/deep/card.tsx", 'const live = await import("../../scripts/fake-microphone.ts");'],
    ["shared/protocol.ts", 'export * from "@/scripts/calls";'],
    ["server/tools/run.ts", "import { callsAsked } from '../../scripts/calls.ts';"],
  ])("bites on a product file that imports the live run: %s, %j", (file, source) => {
    const found = forbiddenIn(file, source);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain(": imports the live run's scripts: ");
  });

  it.each([
    // A folder of that name further in is product source, and so is whatever only sounds like it.
    ["server/tools/run.ts", 'import { run } from "./scripts/run";'],
    ["server/scripts/run.ts", 'import { helper } from "./helper";'],
    ["server.ts", 'import { transcripts } from "./server/transcripts/store";'],
    ["app/page.tsx", 'import { Button } from "@/components/ui/button";'],
    ["server/log/store.ts", 'import { z } from "zod";'],
    // Named, and not imported.
    ["server.ts", '// The live run is scripts/live.ts, run by hand.\nconst where = "scripts/live.ts";'],
  ])("leaves an import that is not the live run's alone: %s, %j", (file, source) => {
    expect(forbiddenIn(file, source)).toEqual([]);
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

  // What changes a thread is asked of bb in the actions port alone, and carryOut reaches it through the port.
  it("lets the actions port change a thread, and carryOut ask the port to, and nothing else", () => {
    const eight = ["send", "spawn", "stop", "update", "pin", "unpin", "markRead", "markUnread"];
    for (const call of eight) {
      const source = `await threads.${call}({ threadId });`;
      expect(forbiddenIn("server/actions/sdk-port.ts", source)).toEqual([]);
      // carryOut is handed the port and no thread list: one written there is found.
      expect(forbiddenIn("server/actions/run.ts", source)).toHaveLength(1);
      expect(forbiddenIn("server/tools/run.ts", source)).toHaveLength(1);
      expect(forbiddenIn("app/overlay.tsx", source)).toHaveLength(1);
    }
    for (const source of ["await port.pin(threadId);", "await bb().markRead(held(proposal.threadId));", "await bb().unpin(threadId);"]) {
      expect(forbiddenIn("server/actions/run.ts", source)).toEqual([]);
      expect(forbiddenIn("server/session/sessions.ts", source)).toHaveLength(1);
    }
    // The exception is for these calls only.
    expect(forbiddenIn("server/actions/sdk-port.ts", "await threads.archive({ threadId });")).toHaveLength(1);
    expect(forbiddenIn("server/actions/run.ts", "await threads.delete({ threadId });")).toHaveLength(1);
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

    // The scan reads .ts and .tsx. Source of another kind would go unread, so the product may hold none.
    it("names every source file of a kind the scan does not read, and none of what is no product source", () => {
      const root = tree({
        "sneak.cjs": "",
        "server/sneak.js": "",
        "server/tools/deep/sneak.mjs": "",
        "app/sneak.jsx": "",
        "server/fine.ts": "",
        "app/fine.tsx": "",
        "package.json": "{}",
        "node_modules/some/index.js": "",
        "dist/server.js": "",
        "scripts/tool.mjs": "",
        "server/testing/helper.js": "",
        ".cache/x.js": "",
      });
      expect(unreadSources(root)).toEqual(["app/sneak.jsx", "server/sneak.js", "server/tools/deep/sneak.mjs", "sneak.cjs"]);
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

  it("holds no source the scan does not read: no .js, .mjs, .cjs or .jsx file", () => {
    expect(unreadSources(pluginRoot)).toEqual([]);
  });

  it("P-2: makes none of the calls this plugin never makes", () => {
    expect(scan(pluginRoot)).toEqual([]);
  });
});
