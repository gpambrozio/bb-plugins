// Run with `node --test ".github/scripts/*.test.mjs"` from the repository root.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const SCRIPT = join(import.meta.dirname, "check-changelog-bump.mjs");

function git(root, ...args) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function setVersion(root, id, version) {
  mkdirSync(join(root, id), { recursive: true });
  writeFileSync(join(root, id, "package.json"), JSON.stringify({ name: `@test/bb-plugin-${id}`, version }));
  writeFileSync(join(root, id, "CHANGELOG.md"), `# Changelog\n\n## ${version}\n\n- Version ${version}.\n`);
}

function commit(root, message) {
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", message);
  return git(root, "rev-parse", "HEAD");
}

function run(root, base) {
  const result = spawnSync(process.execPath, [SCRIPT, base], { cwd: root, encoding: "utf8" });
  return { status: result.status, output: result.stdout + result.stderr };
}

/**
 * A pull request's checkout as GitHub builds it, with main moved under it: the branch forks from
 * `forkPoint` and bumps herald; main then releases skills; `HEAD` is the test merge of the branch
 * into that newer main. `forkPoint` is what `github.event.pull_request.base.sha` can still name.
 */
function pullRequestOnMovedMain() {
  const root = mkdtempSync(join(tmpdir(), "changelog-bump-"));
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "user.email", "test@example.com");
  git(root, "config", "user.name", "Test");
  git(root, "config", "commit.gpgsign", "false");
  git(root, "config", "tag.gpgsign", "false");
  mkdirSync(join(root, ".bb"));
  writeFileSync(
    join(root, ".bb", "plugins.json"),
    JSON.stringify({
      schemaVersion: 1,
      name: "test-plugins",
      plugins: [
        { name: "herald", source: "./herald" },
        { name: "skills", source: "./skills" },
      ],
    }),
  );
  setVersion(root, "herald", "0.1.0");
  setVersion(root, "skills", "0.1.0");
  const forkPoint = commit(root, "both at 0.1.0");
  git(root, "tag", "herald/v0.1.0");
  git(root, "tag", "skills/v0.1.0");

  git(root, "checkout", "-q", "-b", "branch");
  setVersion(root, "herald", "0.2.0");
  commit(root, "herald 0.2.0");

  git(root, "checkout", "-q", "main");
  setVersion(root, "skills", "0.2.0");
  commit(root, "skills 0.2.0");
  git(root, "tag", "skills/v0.2.0"); // release.yml tagged it after the merge

  git(root, "checkout", "-q", "--detach", "main");
  git(root, "merge", "-q", "--no-ff", "-m", "test merge", "branch");
  return { root, forkPoint };
}

test("the event's stale base sha counts main's own release as this pull request's bump", () => {
  const { root, forkPoint } = pullRequestOnMovedMain();
  const { status, output } = run(root, forkPoint);
  assert.equal(status, 1);
  assert.match(output, /skills moves to 0\.2\.0, but skills\/v0\.2\.0 already exists/);
});

test("the test merge's base side counts only the pull request's own bump", () => {
  const { root } = pullRequestOnMovedMain();
  const { status, output } = run(root, "HEAD^1");
  assert.equal(status, 0, output);
  assert.match(output, /✓ herald: version 0\.1\.0 → 0\.2\.0/);
  assert.match(output, /✓ skills: CHANGELOG\.md and version unchanged/);
});
