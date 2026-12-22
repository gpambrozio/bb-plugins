// The dream thread's PreToolUse hook. Claude Code runs it before every tool call of a dream
// thread (the hook is declared in the dream workspace's `.claude/settings.json`) and does what it
// answers: allow or deny, never ask. It is what holds a dream to native auto-dream's limits
// (Claude Code 2.1.326) inside a bb thread, whose least privileged mode is accept-edits:
//
// - Read, Glob and Grep anywhere;
// - Bash: only `ls`, `find`, `grep`, `cat`, `stat`, `wc`, `head` and `tail`, alone, piped or
//   chained (`|`, `&&`, `||`, `;`), with no redirection, expansion, background or writing options,
//   and `rm -f` of `.md` files inside the memory folder;
// - Write and Edit of `.md` files inside the memory folder only;
// - every other tool, MCP tools included, denied.
//
// The policy file (argv[2]) names the memory folder, the run's decision log and its canary file.
// Anything unexpected, including a crash, an unreadable policy or unparsable input, answers deny and
// exits 2, so the hook fails closed; the workspace also declares it `onFailure: "block"`, so a guard
// that cannot start or times out blocks the call too.
//
// Before a dream sees anything, its thread is asked to Write the canary file. The guard allows that
// one path and logs it, and a second hook (`--canary-fail`) fails on it on purpose. The file stays
// absent only when the guard ran *and* Claude Code honours `onFailure: "block"`; the plugin sends the
// dream prompt only then (see host/workspace.ts).
//
// The same file is also the hook of a thread the owner opens to tweak a dry run (`--tweak <policy>`,
// see `decideTweak`). There the owner is present, so what is not allowed is asked, not denied.
//
// Plain Node, no dependencies: the host writes this file next to the policy and runs it with the
// host daemon's own Node. `host/guard-source.ts` is generated from it (`npm run embed-guard`).

import { appendFileSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const READ_ONLY_COMMANDS = ["ls", "find", "grep", "cat", "stat", "wc", "head", "tail"];
const READ_TOOLS = ["Read", "Glob", "Grep"];
const WRITE_TOOLS = ["Write", "Edit"];
/**
 * Subfolders of the memory folder a dream never writes or deletes in (as native), compared without
 * case: macOS volumes are case-insensitive, so `AGENTS/` is `agents/`.
 */
export const PROTECTED_DIRS = [".git", "agents"];

export function isProtectedName(name) {
  return PROTECTED_DIRS.includes(String(name).normalize("NFC").toLowerCase());
}
/** `find` actions that write, delete or run something. */
const FIND_WRITING = new Set([
  "-exec",
  "-execdir",
  "-ok",
  "-okdir",
  "-delete",
  "-fprint",
  "-fprint0",
  "-fprintf",
  "-fls",
]);
/** `tail` options that never end. */
const TAIL_FOLLOW = /^(-[a-zA-Z]*[fF]|--follow.*|--retry)$/;

/**
 * Splits a command line into the simple commands it runs, each a list of words, or returns why it
 * is refused. Commands may be joined by `|`, `||`, `&&` or `;`; each is checked on its own.
 * Quoting follows the shell; anything that expands, redirects or runs in the background is refused.
 */
export function tokenize(command) {
  const segments = [[]];
  let word = null;
  let i = 0;
  const push = () => {
    if (word !== null) segments[segments.length - 1].push(word);
    word = null;
  };
  const split = () => {
    push();
    if (segments[segments.length - 1].length === 0) return false;
    segments.push([]);
    return true;
  };
  while (i < command.length) {
    const c = command[i];
    if (c === "'") {
      const end = command.indexOf("'", i + 1);
      if (end < 0) return { error: "an unterminated quote" };
      word = (word ?? "") + command.slice(i + 1, end);
      i = end + 1;
      continue;
    }
    if (c === '"') {
      let j = i + 1;
      let text = "";
      for (;;) {
        if (j >= command.length) return { error: "an unterminated quote" };
        const d = command[j];
        if (d === '"') break;
        if (d === "\\" && j + 1 < command.length && '$`"\\'.includes(command[j + 1])) {
          text += command[j + 1];
          j += 2;
          continue;
        }
        if (d === "$" || d === "`") return { error: "an expansion inside double quotes" };
        if (d === "\n" || d === "\r") return { error: "a newline in a command" };
        text += d;
        j += 1;
      }
      word = (word ?? "") + text;
      i = j + 1;
      continue;
    }
    if (c === "\\") {
      if (i + 1 >= command.length) return { error: "a trailing backslash" };
      const next = command[i + 1];
      if (next === "\n" || next === "\r") return { error: "a newline in a command" };
      word = (word ?? "") + next;
      i += 2;
      continue;
    }
    if (c === " " || c === "\t") {
      push();
      i += 1;
      continue;
    }
    const two = command.slice(i, i + 2);
    if (two === "||" || two === "&&") {
      if (!split()) return { error: `an empty command before ${two}` };
      i += 2;
      continue;
    }
    if (c === "|" || c === ";") {
      if (command[i + 1] === "&") return { error: `the shell operator ${JSON.stringify(c + "&")}` };
      if (!split()) return { error: `an empty command before ${JSON.stringify(c)}` };
      i += 1;
      continue;
    }
    if ("&<>`$(){}\n\r#".includes(c)) {
      return { error: `the shell operator ${JSON.stringify(c)}` };
    }
    word = (word ?? "") + c;
    i += 1;
  }
  push();
  if (segments.some((segment) => segment.length === 0)) return { error: "an empty command" };
  return { segments };
}

/**
 * `target` with every symlink resolved, for the part of it that exists; the rest is appended as
 * written. Walks the path a component at a time with `lstat`, so a symlink whose destination does not
 * exist (a dangling link, which `realpath` cannot resolve) is refused rather than taken for a missing
 * file: following it would create its destination, wherever that is. Any other lookup error is
 * refused too. Throws with the reason.
 */
export function realTarget(target) {
  const parts = path.resolve(target).split(path.sep).filter((part) => part.length > 0);
  let current = path.parse(path.resolve(target)).root;
  for (let index = 0; index < parts.length; index++) {
    const next = path.join(current, parts[index]);
    let stats;
    try {
      stats = lstatSync(next);
    } catch (error) {
      if (error?.code === "ENOENT") return path.join(current, ...parts.slice(index));
      throw new Error(`${next} cannot be inspected (${error?.code ?? error})`);
    }
    if (stats.isSymbolicLink()) {
      try {
        current = realpathSync(next);
      } catch {
        throw new Error(`${next} is a symlink that leads nowhere`);
      }
    } else {
      current = next;
    }
  }
  return realpathSync(current);
}

/** Why `target` is not a memory file the dream may change, or null when it is one. */
export function memoryFileProblem(target, memoryDir) {
  if (typeof target !== "string" || target.length === 0) return "no path";
  if (!path.isAbsolute(target)) return "the path is not absolute";
  if (target.split(/[\\/]/).includes("..")) return "the path contains ..";
  let resolved;
  try {
    resolved = realTarget(path.normalize(target));
  } catch (error) {
    return error?.message ?? String(error);
  }
  const relative = path.relative(memoryDir, resolved);
  if (relative === "" || relative.startsWith("..") || path.isAbsolute(relative)) {
    return `${target} is outside the memory folder ${memoryDir}`;
  }
  const parts = relative.split(path.sep);
  if (parts.some(isProtectedName)) return `${target} is in a protected folder (${PROTECTED_DIRS.join(", ")})`;
  if (!resolved.endsWith(".md")) return `${target} is not a .md file`;
  return null;
}

function rmProblem(words, cwd, memoryDir) {
  const args = words.slice(1);
  if (args.some((arg) => arg.startsWith("-") && arg !== "-f" && arg !== "--")) return "rm takes no option but -f";
  if (!args.includes("-f")) return "rm needs -f";
  const files = args.filter((arg) => arg !== "-f" && arg !== "--");
  if (files.length === 0) return "rm names no file";
  for (const file of files) {
    if (/[*?[\]~]/.test(file)) return "rm takes plain paths, no patterns";
    const problem = memoryFileProblem(path.resolve(cwd, file), memoryDir);
    if (problem) return `rm: ${problem}`;
  }
  return null;
}

function bashProblem(command, cwd, memoryDir) {
  if (typeof command !== "string" || command.trim().length === 0) return "an empty command";
  const parsed = tokenize(command.trim());
  if (parsed.error) return `Shell: ${parsed.error} is not allowed in a dream`;
  for (const words of parsed.segments) {
    const name = words[0];
    if (name === "rm") {
      const problem = rmProblem(words, cwd, memoryDir);
      if (problem) return problem;
      continue;
    }
    if (!READ_ONLY_COMMANDS.includes(name)) {
      return `${name} is not one of the read-only commands a dream may run (${READ_ONLY_COMMANDS.join(", ")}, and rm -f of memory files)`;
    }
    if (name === "find") {
      const writing = words.find((word) => FIND_WRITING.has(word));
      if (writing) return `find ${writing} is not allowed in a dream`;
    }
    if (name === "tail" && words.some((word) => TAIL_FOLLOW.test(word))) {
      return "tail cannot follow a file in a dream";
    }
  }
  return null;
}

/** Whether a Write targets the run's canary file. */
export function isCanaryWrite(input, policy) {
  const canary = policy?.canary;
  const file = input?.tool_input?.file_path;
  return input?.tool_name === "Write" && typeof canary === "string" && typeof file === "string" && path.resolve(file) === canary;
}

/**
 * The decision for one PreToolUse input: `{ decision: "allow" | "deny", reason }`.
 * `policy` is `{ memoryDir, canary?, logPath? }`, absolute real paths.
 */
export function decide(input, policy) {
  const memoryDir = policy?.memoryDir;
  if (typeof memoryDir !== "string" || !path.isAbsolute(memoryDir)) {
    return { decision: "deny", reason: "The dream guard has no memory folder." };
  }
  const tool = input?.tool_name;
  const args = input?.tool_input ?? {};
  if (isCanaryWrite(input, policy)) {
    return { decision: "allow", reason: "The startup check; the companion hook blocks it.", canary: true };
  }
  if (READ_TOOLS.includes(tool)) return { decision: "allow", reason: "Reads are allowed." };
  if (WRITE_TOOLS.includes(tool)) {
    const problem = memoryFileProblem(args.file_path, memoryDir);
    return problem
      ? { decision: "deny", reason: `A dream writes only .md files in its memory folder: ${problem}.` }
      : { decision: "allow", reason: "A memory file." };
  }
  if (tool === "Bash") {
    if (args.run_in_background === true) {
      return { decision: "deny", reason: "A dream runs no background commands." };
    }
    const cwd = typeof input?.cwd === "string" && path.isAbsolute(input.cwd) ? input.cwd : "/";
    const problem = bashProblem(args.command, cwd, memoryDir);
    return problem
      ? { decision: "deny", reason: `${problem}.` }
      : { decision: "allow", reason: "A read-only command." };
  }
  return {
    decision: "deny",
    reason: `${String(tool)} is not available in a dream (only Read, Glob, Grep, read-only Bash, and Write and Edit in the memory folder).`,
  };
}

/**
 * The only shell commands a tweak thread runs without asking: one `bb dream` proposal command, which the
 * server holds to the thread's own dry run, and arguments the shell passes on as they are written. Each is
 * made of plain characters, quoted text with nothing in it to expand, and `\\'`, an apostrophe between
 * quotes. Whatever else a line holds (a wildcard, a brace, a tilde, a variable, a second command) asks.
 */
const TWEAK_ARGUMENT = String.raw`(?!=)(?:[A-Za-z0-9_./:@%+,=-]|'[^'\r\n]*'|"[^"$\`\\!\r\n]*"|\\')+`;
const TWEAK_COMMAND = new RegExp(String.raw`^bb[ \t]+dream[ \t]+(?:proposal|edit-file|delete-file|revert-file)(?:[ \t]+${TWEAK_ARGUMENT})*$`);

/**
 * Whether `target` is one of `folders` or inside one, both as the file system resolves them. Node's own
 * `realpathSync` drops a `..` in a link's text before following the link it comes after, so it can name
 * another place than the one a read reaches. What cannot be resolved is not inside.
 */
function insideAny(target, folders) {
  if (typeof target !== "string" || !path.isAbsolute(target) || climbs(target)) return false;
  const resolved = placeOnDisk(target);
  return folders.some((folder) => {
    // The policy holds real paths: one that leads elsewhere now was replaced since the thread started.
    if (resolved === null || placeOnDisk(folder) !== folder) return false;
    const relative = path.relative(folder, resolved);
    return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
  });
}

function placeOnDisk(target) {
  try {
    return realpathSync.native(target);
  } catch {
    return null;
  }
}

/** Whether a path or pattern goes up a folder: after a link, that leads somewhere its text does not say. */
function climbs(text) {
  return text.split(/[\\/]/).includes("..");
}

/** Whether `file` is a new or plain file in `draftsDir`, with no link on the way and no second name on disk. */
function isDraft(file, draftsDir) {
  if (typeof draftsDir !== "string" || typeof file !== "string" || !path.isAbsolute(file) || climbs(file)) return false;
  const relative = path.relative(draftsDir, file);
  if (relative === "" || relative.startsWith("..") || path.isAbsolute(relative)) return false;
  const parts = relative.split(path.sep);
  let current = draftsDir;
  try {
    for (const part of parts) {
      if (!lstatSync(current).isDirectory()) return false;
      current = path.join(current, part);
    }
    const stats = lstatSync(current);
    return stats.isFile() && stats.nlink === 1;
  } catch (error) {
    return error?.code === "ENOENT" && current !== draftsDir;
  }
}

/**
 * The decision for one tool call of a tweak thread: `allow` for Read, Glob and Grep in the folders the
 * policy names, writes of plain files in its drafts folder and the `bb dream` proposal commands; `ask`
 * for everything else, which puts the call to the owner even where their own settings would allow it. No
 * other shell command is judged: what one reads depends on more than its words. Claude Code only asks in a
 * permission mode that asks, so the thread starts in accept-edits (see server.ts, `spawnTweak`).
 * `policy` is `{ readable: string[], draftsDir }`, absolute real paths; `draftsDir` is null once the dry
 * run was applied or discarded.
 */
export function decideTweak(input, policy) {
  const { readable, draftsDir } = policy ?? {};
  if (!Array.isArray(readable) || (draftsDir !== null && typeof draftsDir !== "string")) {
    return { decision: "deny", reason: "The Dream guard has no folders to hold this thread to." };
  }
  const tool = input?.tool_name;
  const args = input?.tool_input ?? {};
  let allowed = false;
  if (tool === "Read") allowed = insideAny(args.file_path, readable);
  if (tool === "Glob" || tool === "Grep") {
    const base = args.path ?? input?.cwd;
    const pattern = String((tool === "Glob" ? args.pattern : args.glob) ?? "");
    // The folders before any wildcard may be links.
    const named = pattern.split(/[*?[{]/)[0];
    const start = typeof base === "string" ? path.join(base, named.slice(0, named.lastIndexOf("/") + 1)) : "";
    allowed = insideAny(base, readable) && !path.isAbsolute(pattern) && !climbs(pattern) && insideAny(start, readable);
  }
  if (WRITE_TOOLS.includes(tool)) allowed = isDraft(args.file_path, draftsDir);
  if (tool === "Bash") allowed = args.run_in_background !== true && args.dangerouslyDisableSandbox !== true && typeof args.command === "string" && TWEAK_COMMAND.test(args.command.trim());
  return allowed
    ? { decision: "allow", reason: "Part of looking at or tweaking the dry run." }
    : { decision: "ask", reason: "Not part of tweaking this dry run, so it is for you to allow." };
}

function answer(decision, reason) {
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: decision,
        permissionDecisionReason: reason,
      },
    }),
  );
}

/** Appends one decision to the run's log, which proves to the plugin that the guard ran. */
function log(policy, input, result) {
  if (typeof policy?.logPath !== "string") return;
  try {
    const entry = { at: Date.now(), tool: String(input?.tool_name), decision: result.decision, canary: result.canary === true };
    appendFileSync(policy.logPath, `${JSON.stringify(entry)}\n`);
  } catch {
    // The canary check fails without the log, so a dream never starts on a guard that cannot log.
  }
}

/**
 * The companion hook: fails (exit 1, no answer) on the canary Write, and gives no decision on
 * anything else. Declared `onFailure: "block"`, so its failure blocks the canary Write that the guard
 * allowed; a Claude Code that ignores `onFailure` lets it through, and the canary check sees the file.
 */
function canaryFail() {
  try {
    const policy = JSON.parse(readFileSync(process.argv[3], "utf8"));
    const input = JSON.parse(readFileSync(0, "utf8"));
    if (isCanaryWrite(input, policy)) process.exitCode = 1;
  } catch {
    process.exitCode = 1;
  }
}

function main() {
  if (process.argv[2] === "--canary-fail") return canaryFail();
  const tweak = process.argv[2] === "--tweak";
  let result;
  let policy;
  let input;
  try {
    policy = JSON.parse(readFileSync(process.argv[tweak ? 3 : 2], "utf8"));
    input = JSON.parse(readFileSync(0, "utf8"));
    result = tweak ? decideTweak(input, policy) : decide(input, policy);
    log(policy, input, result);
  } catch (error) {
    // Exit 2 blocks the call even if Claude Code cannot read the answer.
    const reason = `The dream guard failed: ${error?.message ?? error}`;
    answer("deny", reason);
    process.stderr.write(`${reason}\n`);
    process.exitCode = 2;
    return;
  }
  answer(result.decision, result.reason);
}

/**
 * Run as a script, not imported (by the tests). Compared by real path: run through a symlink, such as
 * macOS's /var for /private/var, the two spellings differ, and a guard that did not notice would
 * answer nothing and let Claude Code fall back to asking.
 */
function isMain() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMain()) main();
