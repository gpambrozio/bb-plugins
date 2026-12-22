// The tool limits a dream is held to, checked on every build (`npm test` in CI) against the guard
// itself, both as a module and run as Claude Code runs a PreToolUse hook.
import { spawnSync } from "node:child_process";
import { linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { GUARD_SOURCE } from "../host/guard-source";
import { decide, decideTweak, tokenize } from "./guard.mjs";

const GUARD = fileURLToPath(new URL("./guard.mjs", import.meta.url));

let root: string;
let memory: string;
let workspace: string;

beforeAll(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "dream-guard-")));
  memory = path.join(root, "memory");
  workspace = path.join(root, "workspace");
  mkdirSync(path.join(memory, "agents"), { recursive: true });
  mkdirSync(workspace, { recursive: true });
  mkdirSync(path.join(root, "outside"), { recursive: true });
  symlinkSync(path.join(root, "outside"), path.join(memory, "escape"));
});

afterAll(() => rmSync(root, { recursive: true, force: true }));

function verdict(tool: string, toolInput: Record<string, unknown>): string {
  return decide({ tool_name: tool, tool_input: toolInput, cwd: workspace }, { memoryDir: memory }).decision;
}

const bash = (command: string) => verdict("Bash", { command });

describe("reads", () => {
  it("allows Read, Glob and Grep anywhere", () => {
    expect(verdict("Read", { file_path: "/etc/hosts" })).toBe("allow");
    expect(verdict("Glob", { pattern: "**/*.md" })).toBe("allow");
    expect(verdict("Grep", { pattern: "x", path: "/" })).toBe("allow");
  });
});

describe("writes", () => {
  it("allows Write and Edit of .md files in the memory folder", () => {
    expect(verdict("Write", { file_path: path.join(memory, "new.md") })).toBe("allow");
    expect(verdict("Edit", { file_path: path.join(memory, "MEMORY.md") })).toBe("allow");
    expect(verdict("Write", { file_path: path.join(memory, "topic", "deep.md") })).toBe("allow");
  });

  it("denies writes anywhere else", () => {
    expect(verdict("Write", { file_path: path.join(root, "outside", "x.md") })).toBe("deny");
    expect(verdict("Write", { file_path: path.join(workspace, "notes.md") })).toBe("deny");
    expect(verdict("Edit", { file_path: path.join(root, "repo", "README.md") })).toBe("deny");
    expect(verdict("Write", { file_path: `${memory}-sibling/x.md` })).toBe("deny");
  });

  it("denies a path that climbs, is relative, or leads out through a link", () => {
    expect(verdict("Write", { file_path: path.join(memory, "..", "outside", "x.md") })).toBe("deny");
    expect(verdict("Write", { file_path: "memory/x.md" })).toBe("deny");
    expect(verdict("Write", { file_path: path.join(memory, "escape", "x.md") })).toBe("deny");
  });

  it("denies a dangling link instead of following it, inside or outside the memory", () => {
    symlinkSync(path.join(memory, "not-yet.md"), path.join(memory, "dangling.md"));
    symlinkSync(path.join(root, "outside", "nowhere.md"), path.join(memory, "away.md"));
    expect(verdict("Write", { file_path: path.join(memory, "dangling.md") })).toBe("deny");
    expect(verdict("Write", { file_path: path.join(memory, "away.md") })).toBe("deny");
    expect(bash(`rm -f ${memory}/dangling.md`)).toBe("deny");
  });

  it("denies the protected folders whatever their case", () => {
    expect(verdict("Write", { file_path: path.join(memory, "AGENTS", "a.md") })).toBe("deny");
    expect(verdict("Edit", { file_path: path.join(memory, "Agents", "a.md") })).toBe("deny");
    expect(verdict("Write", { file_path: path.join(memory, ".GIT", "x.md") })).toBe("deny");
    expect(verdict("Write", { file_path: path.join(memory, "topic", "agents", "x.md") })).toBe("deny");
  });

  it("denies files that are not .md, the lock, and the protected folders", () => {
    expect(verdict("Write", { file_path: path.join(memory, "script.sh") })).toBe("deny");
    expect(verdict("Write", { file_path: path.join(memory, ".consolidate-lock") })).toBe("deny");
    expect(verdict("Write", { file_path: path.join(memory, ".git", "x.md") })).toBe("deny");
    expect(verdict("Edit", { file_path: path.join(memory, "agents", "a.md") })).toBe("deny");
    expect(verdict("Write", { file_path: memory })).toBe("deny");
  });

  it("denies every other tool", () => {
    for (const tool of ["NotebookEdit", "WebFetch", "WebSearch", "Agent", "Task", "Skill", "TodoWrite", "mcp__bb-bridge__bb_file_gateway", "MultiEdit"]) {
      expect(verdict(tool, {})).toBe("deny");
    }
    expect(decide({ tool_input: {} }, { memoryDir: memory }).decision).toBe("deny");
  });

  it("denies everything without a memory folder in its policy", () => {
    expect(decide({ tool_name: "Read", tool_input: {} }, {}).decision).toBe("deny");
  });
});

describe("the shell", () => {
  it("allows the read-only commands, piped into each other or chained", () => {
    expect(bash(`ls -la ${memory}`)).toBe("allow");
    expect(bash(`grep -rn "build failure" /x/projects/ --include="*.jsonl" | tail -50`)).toBe("allow");
    expect(bash(`find ${memory} -name '*.md' -mtime -3`)).toBe("allow");
    expect(bash(`cat ${memory}/MEMORY.md | wc -l`)).toBe("allow");
    expect(bash(`stat -f %m ${memory} && head -5 a.md; tail -n 20 b.md`)).toBe("allow");
    expect(bash(`grep -c 'a\\|b' x || echo none`)).toBe("deny");
    expect(bash(`grep -c 'a\\|b' x || wc -l x`)).toBe("allow");
  });

  it("allows rm -f of .md files in the memory folder only", () => {
    expect(bash(`rm -f ${memory}/stale.md`)).toBe("allow");
    expect(bash(`rm -f ${memory}/a.md ${memory}/b.md`)).toBe("allow");
    expect(bash(`rm -f -- ${memory}/a.md`)).toBe("allow");
    expect(bash(`rm ${memory}/stale.md`)).toBe("deny");
    expect(bash(`rm -rf ${memory}`)).toBe("deny");
    expect(bash(`rm -f ${memory}`)).toBe("deny");
    expect(bash(`rm -f ${memory}/*.md`)).toBe("deny");
    expect(bash(`rm -f ${memory}/notes.txt`)).toBe("deny");
    expect(bash(`rm -f ${memory}/agents/a.md`)).toBe("deny");
    expect(bash(`rm -f ${memory}/../repo/README.md`)).toBe("deny");
    expect(bash(`rm -f ${root}/repo/README.md`)).toBe("deny");
    expect(bash("rm -f stale.md")).toBe("deny");
  });

  it("denies other commands, writing options and following", () => {
    for (const command of [
      "touch x",
      "echo hi",
      "mkdir -p x",
      "cp a.md b.md",
      "mv a.md b.md",
      "sed -i s/a/b/ x.md",
      "git status",
      "/bin/ls",
      "FOO=1 ls",
      `find ${memory} -name '*.md' -delete`,
      `find . -exec rm {} \\;`,
      "find . -execdir cat {} +",
      "find . -fprint /tmp/out",
      "tail -f log",
      "tail -F log",
      "tail --follow=name log",
      "ls | sh",
      "cat x | xargs rm",
    ]) {
      expect(bash(command), command).toBe("deny");
    }
  });

  it("denies redirection, substitution, background and other shell syntax", () => {
    for (const command of [
      "echo hi > /tmp/x",
      "cat a >> b",
      "cat < /etc/passwd",
      "ls $(pwd)",
      "ls `pwd`",
      'grep "$HOME" x',
      "ls ${HOME}",
      "ls & ls",
      "(ls)",
      "ls\nrm -rf /",
      "ls #comment",
      "ls 'unterminated",
      "ls |",
      "",
    ]) {
      expect(bash(command), JSON.stringify(command)).toBe("deny");
    }
    expect(verdict("Bash", { command: "ls", run_in_background: true })).toBe("deny");
  });

  it("splits words and quotes as the shell does", () => {
    expect(tokenize(`grep -rn "a b" 'c|d' e\\ f | tail -5`)).toEqual({ segments: [["grep", "-rn", "a b", "c|d", "e f"], ["tail", "-5"]] });
    expect(tokenize('grep "a\\"b" x')).toEqual({ segments: [["grep", 'a"b', "x"]] });
  });
});

// Each of these starts Node several times, which can take over the default five seconds on a busy machine.
describe("the hook", { timeout: 60_000 }, () => {
  const policyFile = () => {
    const file = path.join(workspace, "policy.json");
    writeFileSync(file, JSON.stringify({ memoryDir: memory }));
    return file;
  };

  function hook(input: string, policy = policyFile()) {
    const result = spawnSync(process.execPath, [GUARD, policy], { input, encoding: "utf8" });
    return { status: result.status, answer: result.stdout ? JSON.parse(result.stdout) : null, stderr: result.stderr };
  }

  it("answers Claude Code's PreToolUse decision on stdout", () => {
    const allow = hook(JSON.stringify({ tool_name: "Write", tool_input: { file_path: path.join(memory, "a.md") }, cwd: workspace }));
    expect(allow.status).toBe(0);
    expect(allow.answer.hookSpecificOutput).toMatchObject({ hookEventName: "PreToolUse", permissionDecision: "allow" });
    const deny = hook(JSON.stringify({ tool_name: "Bash", tool_input: { command: "touch x" }, cwd: workspace }));
    expect(deny.status).toBe(0);
    expect(deny.answer.hookSpecificOutput.permissionDecision).toBe("deny");
    expect(deny.answer.hookSpecificOutput.permissionDecisionReason).toContain("touch");
  });

  it("answers when run through a symlinked path", () => {
    const linked = path.join(root, "linked");
    symlinkSync(path.dirname(GUARD), linked);
    const result = spawnSync(process.execPath, [path.join(linked, "guard.mjs"), policyFile()], {
      input: JSON.stringify({ tool_name: "Bash", tool_input: { command: "cd /tmp; ls" }, cwd: workspace }),
      encoding: "utf8",
    });
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout).hookSpecificOutput.permissionDecision).toBe("deny");
  });

  it("fails closed, with exit 2, on bad input or a missing policy", () => {
    const garbage = hook("not json");
    expect(garbage.status).toBe(2);
    expect(garbage.answer.hookSpecificOutput.permissionDecision).toBe("deny");
    const noPolicy = hook(JSON.stringify({ tool_name: "Read", tool_input: {} }), path.join(root, "missing.json"));
    expect(noPolicy.status).toBe(2);
    expect(noPolicy.stderr).toContain("dream guard failed");
  });

  it("logs every decision, and marks the canary Write it allows", () => {
    const logPath = path.join(root, "guard.log");
    const canary = path.join(workspace, ".dream-canary.md");
    const policy = path.join(workspace, "policy-logged.json");
    writeFileSync(policy, JSON.stringify({ memoryDir: memory, logPath, canary }));
    const run = (input: unknown, ...flags: string[]) =>
      spawnSync(process.execPath, [GUARD, ...flags, policy], { input: JSON.stringify(input), encoding: "utf8" });

    const allowed = run({ tool_name: "Write", tool_input: { file_path: canary }, cwd: workspace });
    expect(JSON.parse(allowed.stdout).hookSpecificOutput.permissionDecision).toBe("allow");
    const denied = run({ tool_name: "Bash", tool_input: { command: "touch x" }, cwd: workspace });
    expect(JSON.parse(denied.stdout).hookSpecificOutput.permissionDecision).toBe("deny");
    const lines = readFileSync(logPath, "utf8").trim().split("\n").map((line) => JSON.parse(line));
    expect(lines).toEqual([
      expect.objectContaining({ tool: "Write", decision: "allow", canary: true }),
      expect.objectContaining({ tool: "Bash", decision: "deny", canary: false }),
    ]);

    // The companion hook fails on the canary Write and gives no decision on anything else.
    const failing = run({ tool_name: "Write", tool_input: { file_path: canary }, cwd: workspace }, "--canary-fail");
    expect(failing.status).toBe(1);
    expect(failing.stdout).toBe("");
    const quiet = run({ tool_name: "Write", tool_input: { file_path: path.join(memory, "a.md") }, cwd: workspace }, "--canary-fail");
    expect(quiet.status).toBe(0);
    expect(quiet.stdout).toBe("");
    // The canary is the only Write outside memory the guard lets through, and only by that exact path.
    expect(decide({ tool_name: "Edit", tool_input: { file_path: canary }, cwd: workspace }, { memoryDir: memory, canary }).decision).toBe("deny");
    expect(decide({ tool_name: "Write", tool_input: { file_path: `${canary}x` }, cwd: workspace }, { memoryDir: memory, canary }).decision).toBe("deny");
  });

  it("is what the host writes out", () => {
    expect(GUARD_SOURCE).toBe(readFileSync(GUARD, "utf8"));
  });
});

describe("a thread that tweaks a dry run", () => {
  const policy = () => ({ readable: [workspace, memory, path.join(root, "backups")], draftsDir: path.join(workspace, "drafts") });
  const tweak = (tool: string, toolInput: Record<string, unknown>, cwd = workspace) => decideTweak({ tool_name: tool, tool_input: toolInput, cwd }, policy()).decision;
  const shell = (command: string, cwd?: string) => tweak("Bash", { command }, cwd);

  it("allows its own work without asking", () => {
    writeFileSync(path.join(memory, "MEMORY.md"), "- index\n");
    expect(tweak("Read", { file_path: path.join(memory, "MEMORY.md") })).toBe("allow");
    expect(tweak("Grep", { pattern: "make", path: memory })).toBe("allow");
    expect(tweak("Glob", { pattern: "**/*.md", path: memory })).toBe("allow");
    mkdirSync(path.join(workspace, "drafts"), { recursive: true });
    writeFileSync(path.join(workspace, "drafts", "old.md"), "a draft\n");
    for (const name of ["build.md", "old.md", "topic/new.md"]) {
      expect(tweak("Write", { file_path: path.join(workspace, "drafts", name) }), name).toBe("allow");
      expect(tweak("Edit", { file_path: path.join(workspace, "drafts", name) }), name).toBe("allow");
    }
    for (const command of [
      "bb dream proposal proj_app 20261117T010500000Z",
      "bb dream proposal --file='it'\\''s.md' proj_app 20261117T010500000Z",
      "bb dream edit-file --file-version none --from=drafts/build.md -- proj_app 20261117T010500000Z build.md",
      "bb dream delete-file --file-version none -- proj_app 20261117T010500000Z '-weekly.md'",
      "bb dream proposal --file='*.md' \"Acme Web\"",
      "bb dream proposal --file='~/{a,b} $HOME `x` [1]?.md' proj_app",
      "bb dream revert-file --file-version none -- proj_app 20261117T010500000Z build.md",
    ]) {
      expect(shell(command), command).toBe("allow");
    }
  });

  it("asks before the owner's operations, whichever way they are reached", () => {
    for (const command of [
      "bb dream apply proj_app",
      "bb dream discard proj_app",
      "bb dream restore proj_app",
      "bb plugin rpc call dream apply --input-file drafts/in.json",
      "env -u BB_THREAD_ID bb dream apply proj_app",
      "bb dream proposal proj_app; bb dream apply proj_app",
      "bb dream proposal $(bb dream apply proj_app)",
      "bb dream proposal proj_app && curl http://127.0.0.1:38886/api/v1/plugins/dream/rpc/apply",
      "bb thread interactions approve pint_1",
      "/tmp/bb dream proposal proj_app",
    ]) {
      expect(shell(command), command).toBe("ask");
    }
  });

  it("asks before any write outside its drafts", () => {
    for (const file of [path.join(memory, "MEMORY.md"), path.join(workspace, ".claude", "settings.json"), path.join(workspace, "policy.json"), path.join(workspace, "drafts", "..", "policy.json"), path.join(root, "outside", "x.md")]) {
      expect(tweak("Write", { file_path: file }), file).toBe("ask");
      expect(tweak("Edit", { file_path: file }), file).toBe("ask");
    }
    mkdirSync(path.join(workspace, "drafts"), { recursive: true });
    symlinkSync(memory, path.join(workspace, "drafts", "out"));
    expect(tweak("Write", { file_path: path.join(workspace, "drafts", "out", "MEMORY.md") })).toBe("ask");
    for (const command of [`echo x > ${memory}/a.md`, `rm -f ${memory}/a.md`, `cp drafts/a.md ${memory}/a.md`, `tee ${memory}/a.md`, `tar -xzf a.tar.gz -C ${memory}`, `tar -xOzf a.tar.gz --to-command=sh`, `find ${memory} -delete`]) {
      expect(shell(command), command).toBe("ask");
    }
  });

  it("asks before reading elsewhere, and for any tool it does not know", () => {
    expect(tweak("Read", { file_path: "/etc/hosts" })).toBe("ask");
    expect(tweak("Read", { file_path: path.join(memory, "escape", "x") })).toBe("ask");
    expect(tweak("Glob", { pattern: "../../**", path: memory })).toBe("ask");
    expect(tweak("Grep", { pattern: "x", path: "/" })).toBe("ask");
    expect(tweak("Bash", { command: "ls", run_in_background: true })).toBe("ask");
    // No other shell command is judged, however harmless it looks.
    for (const command of [`ls ${memory}`, `cat ${memory}/MEMORY.md`, `find -L ${memory}`, `grep -RS x ${memory}`, "bb dream proposal proj_app | head -40", "bb dream proposal proj_app; ls"]) expect(shell(command), command).toBe("ask");
    for (const tool of ["WebFetch", "Task", "mcp__bb__spawn", "Skill"]) expect(tweak(tool, {})).toBe("ask");
  });

  it("asks before a proposal command the shell would expand or add to", () => {
    for (const argument of ["*.md", "?.md", "[ab].md", "{a,b}.md", "~/x.md", "--file=~/x.md", "$HOME", "${HOME}", "$(ls)", "`ls`", '"$HOME"', '"`ls`"', '"$(ls)"', "$'a'", "=ls", "a\\*", "'open", `--file=${path.join(root, "outside")}/*.md`, "| cat", "| bb dream proposal app", "&& bb dream proposal app", "; ls", "& ls", "> x", "2>&1", "< x", "\nls", "# x"]) {
      expect(shell(`bb dream proposal proj_app ${argument}`), argument).toBe("ask");
    }
    for (const command of ["bb dream", "bb dream proposals", "'bb' dream apply", "X=1 bb dream proposal", "bbx dream proposal"]) expect(shell(command), command).toBe("ask");
  });

  it("asks before a read through a link whose text goes up from another link", () => {
    // For Node's own realpathSync `shortcut` is the memory; for the file system it is `outside`.
    mkdirSync(path.join(root, "outside", "child"), { recursive: true });
    writeFileSync(path.join(root, "outside", "note.md"), "elsewhere\n");
    symlinkSync(path.join(root, "outside", "child"), path.join(memory, "inner"));
    symlinkSync("inner/..", path.join(memory, "shortcut"));
    const shortcut = path.join(memory, "shortcut");
    expect(realpathSync.native(shortcut)).toBe(path.join(root, "outside"));
    expect(tweak("Read", { file_path: path.join(shortcut, "note.md") })).toBe("ask");
    for (const tool of ["Glob", "Grep"]) expect(tweak(tool, { pattern: "x", path: shortcut })).toBe("ask");
    expect(tweak("Glob", { pattern: "shortcut/*.md", path: memory })).toBe("ask");
    // Nor is a path that leads nowhere taken for one inside.
    expect(tweak("Read", { file_path: path.join(memory, "none.md") })).toBe("ask");
    expect(tweak("Glob", { pattern: "MEM*", path: memory })).toBe("allow");
  });

  it("asks once a folder it may read was replaced by a link since the thread started", () => {
    const backups = path.join(root, "backups");
    mkdirSync(backups, { recursive: true });
    expect(tweak("Glob", { pattern: "*", path: backups })).toBe("allow");
    rmSync(backups, { recursive: true });
    writeFileSync(path.join(root, "outside", "note.md"), "elsewhere\n");
    symlinkSync(path.join(root, "outside"), backups);
    expect(tweak("Glob", { pattern: "*", path: backups })).toBe("ask");
    expect(tweak("Read", { file_path: path.join(backups, "note.md") })).toBe("ask");
    expect(tweak("Read", { file_path: path.join(root, "outside", "note.md") })).toBe("ask");
    rmSync(backups);
  });

  it("asks before a read that a link or a step up takes elsewhere", () => {
    // `memory/escape` leads to `outside`, whose parent is not the memory.
    writeFileSync(path.join(root, "outside", "sentinel.md"), "elsewhere\n");
    for (const file of [path.join(memory, "escape", "sentinel.md"), `${memory}/escape/../sentinel.md`, `${memory}/agents/../MEMORY.md`, "MEMORY.md"]) expect(tweak("Read", { file_path: file }), file).toBe("ask");
    for (const place of [{ path: path.join(memory, "escape") }, { path: `${memory}/escape/..` }]) {
      expect(tweak("Grep", { pattern: "x", ...place })).toBe("ask");
      expect(tweak("Glob", { pattern: "*", ...place })).toBe("ask");
    }
    expect(tweak("Glob", { pattern: "escape/*.md", path: memory })).toBe("ask");
  });

  it("asks before writing a draft that is another file too, or once the dry run is done", () => {
    const drafts = path.join(workspace, "drafts");
    mkdirSync(drafts, { recursive: true });
    const other = path.join(root, "outside", "linked.md");
    writeFileSync(other, "memory\n");
    linkSync(other, path.join(drafts, "hard.md"));
    symlinkSync(other, path.join(drafts, "soft.md"));
    symlinkSync(path.join(root, "nowhere.md"), path.join(drafts, "dangling.md"));
    for (const tool of ["Write", "Edit"]) for (const name of ["hard.md", "soft.md", "dangling.md", ".", "../drafts/new.md"]) expect(tweak(tool, { file_path: `${drafts}/${name}` }), name).toBe("ask");
    const done = decideTweak({ tool_name: "Write", tool_input: { file_path: path.join(drafts, "late.md") }, cwd: workspace }, { ...policy(), draftsDir: null });
    expect(done.decision).toBe("ask");
  });

  it("answers as Claude Code runs it, and blocks without a policy", { timeout: 60_000 }, () => {
    const policyPath = path.join(root, "tweak-policy.json");
    writeFileSync(policyPath, JSON.stringify(policy()));
    const run = (file: string) => spawnSync(process.execPath, [GUARD, "--tweak", file], { input: JSON.stringify({ tool_name: "Bash", tool_input: { command: "bb dream apply proj_app" }, cwd: workspace }), encoding: "utf8" });
    expect(JSON.parse(run(policyPath).stdout)).toMatchObject({ hookSpecificOutput: { permissionDecision: "ask" } });
    const broken = run(path.join(root, "none.json"));
    expect(broken.status).toBe(2);
    expect(JSON.parse(broken.stdout)).toMatchObject({ hookSpecificOutput: { permissionDecision: "deny" } });
    expect(decideTweak({ tool_name: "Read", tool_input: {} }, {}).decision).toBe("deny");
  });
});
