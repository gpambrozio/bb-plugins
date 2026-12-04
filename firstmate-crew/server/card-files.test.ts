import { mkdir, mkdtemp, realpath, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { rpcContract } from "../shared/contract";
import { NO_FILES } from "../shared/types";
import {
  MAX_CARD_FILES,
  MAX_TEXT_PATHS,
  fileKind,
  isHiddenName,
  isTaskId,
  listCardFiles,
  pathsInText,
  resolveWrittenPath,
  summarizeCardFiles,
  walkTaskFolder,
  type OpenDir,
} from "./card-files";
import { opendir } from "node:fs/promises";

const tempDirs: string[] = [];
afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

/** A home with the given files (relative path → content), each written with its folders. */
async function home(files: Record<string, string> = {}): Promise<string> {
  const dir = await tempDir("firstmate-card-files-");
  for (const [path, content] of Object.entries(files)) {
    await mkdir(join(dir, path, ".."), { recursive: true });
    await writeFile(join(dir, path), content);
  }
  return dir;
}

async function touch(dir: string, path: string, seconds: number): Promise<void> {
  await utimes(join(dir, path), seconds, seconds);
}

describe("isHiddenName", () => {
  it.each([".env", ".env.local", ".git", ".DS_Store", "AuthKey_ABC123.p8", "cert.pem", "server.key", "id_rsa", "id_ed25519.pub", "prod.env", "credentials.json", "secrets.md", "service-account-prod.json", "store.p12", "id_ed25519_sk", "id_ecdsa_sk", "id_ecdsa_sk.pub", "credentials.backup.json", "credentials-prod.json", "secrets.production.json", "prod-credentials", "secrets_production", "credential.txt", "app.secret.yaml", "credentials backup.json", "Production secrets.json", "secrets (production)", "my_secret"])(
    "hides %s",
    (name) => expect(isHiddenName(name)).toBe(true),
  );

  it.each(["report.md", "brief.md", "checklist-phone.md", "home.png", "result.json", "report.html", "pass-2.md", "backup.tar.gz", "environment.md", "keynote.md", "id_card.png", "secretary-notes.md", "credentialing.md"])(
    "shows %s",
    (name) => expect(isHiddenName(name)).toBe(false),
  );
});

describe("isTaskId", () => {
  it("takes the backlog's id shape and nothing that leaves data/", () => {
    expect(isTaskId("fix-login")).toBe(true);
    expect(isTaskId("v0.2_release")).toBe(true);
    for (const bad of ["", ".", "..", "../x", "a/b", ".hidden", "with space", "x".repeat(65)]) expect(isTaskId(bad)).toBe(false);
  });
});

describe("fileKind", () => {
  it("tells the first mate's instructions from what the work produced", () => {
    for (const name of ["brief.md", "brief-2.md", "relaunch.md", "relaunch-3.md", "steer-1.md", "pass-2-request.md"]) expect(fileKind(name)).toBe("instruction");
    for (const name of ["report.md", "pass-2.md", "briefing-notes.png", "checklist.md", "steering.png"]) expect(fileKind(name)).toBe("work");
  });
});

describe("pathsInText", () => {
  it("finds paths in prose, without the punctuation around them, once each, what is set off first", () => {
    expect(
      pathsInText([
        "- [x] fix-login - Fix login (merged 2026-09-21) see data/fix-login/report.md, then `data/fix-login/phone.md`.",
        "done: PR https://github.com/you/web/pull/42 (report: data/fix-login/report.md:12)",
        null,
      ]),
    ).toEqual(["data/fix-login/phone.md", "data/fix-login/report.md"]);
  });

  it("leaves out URLs, words and versions with no folder or letter extension", () => {
    expect(pathsInText(["merged https://x.io/a.md in v0.11.0 at 3.5 e.g. fine"])).toEqual([]);
  });

  it("keeps the spaces and brackets of a path in backticks, quotes or a Markdown link", () => {
    expect(
      pathsInText([
        "Read `notes/Final report (v2).md` and \"notes/report(v2).md\", then 'notes/plan b.md'.",
        "See [the report](data/t/Final report (v2).md \"title\") and [shots](<data/t/phone shots.png>); the captain's call.",
      ]),
    ).toEqual(["notes/Final report (v2).md", "notes/report(v2).md", "notes/plan b.md", "data/t/Final report (v2).md", "data/t/phone shots.png"]);
  });

  it("still finds the paths in a quoted sentence", () => {
    expect(pathsInText(['Run "check data/t/report.md for the numbers" now'])).toEqual(["data/t/report.md"]);
  });

  it("stops at a cap", () => {
    const many = Array.from({ length: MAX_TEXT_PATHS + 5 }, (_, index) => `data/x/f${index}.md`).join(" ");
    expect(pathsInText([many])).toHaveLength(MAX_TEXT_PATHS);
  });
});

describe("resolveWrittenPath", () => {
  it("takes a file in the home written relative, absolute or under ~", async () => {
    const dir = await home({ "data/t/report.md": "r" });
    const root = await realpath(dir);
    expect(await resolveWrittenPath(root, "data/t/report.md")).toBe("data/t/report.md");
    expect(await resolveWrittenPath(root, "./data/t/../t/report.md")).toBe("data/t/report.md");
    expect(await resolveWrittenPath(root, join(root, "data/t/report.md"))).toBe("data/t/report.md");
    if (root.startsWith(homedir() + "/")) {
      expect(await resolveWrittenPath(root, `~/${relative(homedir(), root)}/data/t/report.md`)).toBe("data/t/report.md");
    }
  });

  it("refuses what is missing, a folder, outside the home, hidden or a secret", async () => {
    const dir = await home({ "data/t/report.md": "r", "data/t/.env": "TOKEN=1", "data/t/AuthKey.p8": "key", "notes.md": "n" });
    const outside = await tempDir("firstmate-outside-");
    await writeFile(join(outside, "secret.md"), "no");
    await symlink(outside, join(dir, "data", "escape"));
    await symlink(join(dir, "data/t/.env"), join(dir, "data/t/env-link.md"));
    const root = await realpath(dir);
    for (const written of [
      "data/t/missing.md",
      "data/t",
      "../outside.md",
      "data/../../etc/passwd",
      join(outside, "secret.md"),
      "data/escape/secret.md",
      "data/t/.env",
      "data/t/AuthKey.p8",
      "data/t/env-link.md",
      "/etc/hosts",
    ]) {
      expect(await resolveWrittenPath(root, written), written).toBeNull();
    }
  });
});

describe("listCardFiles", () => {
  it("lists the task's folder recursively, newest first, with name, folder, size and kind", async () => {
    const dir = await home({
      "data/fix-login/brief.md": "brief",
      "data/fix-login/report.md": "a report",
      "data/fix-login/shots/home.png": "png",
      "data/other/report.md": "not this task",
    });
    await touch(dir, "data/fix-login/brief.md", 1_000);
    await touch(dir, "data/fix-login/report.md", 3_000);
    await touch(dir, "data/fix-login/shots/home.png", 2_000);

    const { files, more } = await listCardFiles(dir, { taskId: "fix-login", paths: [] });
    expect(more).toBe(false);
    expect(files).toEqual([
      { path: "data/fix-login/report.md", name: "report.md", folder: "data/fix-login", size: 8, modifiedMs: 3_000_000, kind: "work" },
      { path: "data/fix-login/shots/home.png", name: "home.png", folder: "data/fix-login/shots", size: 3, modifiedMs: 2_000_000, kind: "work" },
      { path: "data/fix-login/brief.md", name: "brief.md", folder: "data/fix-login", size: 5, modifiedMs: 1_000_000, kind: "instruction" },
    ]);
  });

  it("adds the files the card's words name, once, and refuses the rest", async () => {
    const dir = await home({ "data/t/report.md": "r", "notes/plan.md": "p" });
    const { files } = await listCardFiles(dir, { taskId: "t", paths: ["data/t/report.md", "notes/plan.md", "../../etc/passwd", "/etc/hosts"] });
    expect(files.map((file) => file.path).sort()).toEqual(["data/t/report.md", "notes/plan.md"]);
  });

  it("never lists hidden files, secrets, or anything a link leads to outside the home", async () => {
    const dir = await home({
      "data/t/report.md": "r",
      "data/t/.env": "TOKEN=1",
      "data/t/AuthKey_X.p8": "key",
      "data/t/.git/config": "x",
      "data/t/sub/cert.pem": "pem",
      "data/shared/notes.md": "shared",
    });
    const outside = await tempDir("firstmate-outside-");
    await writeFile(join(outside, "secret.md"), "no");
    await symlink(outside, join(dir, "data/t/escape"));
    await symlink(join(outside, "secret.md"), join(dir, "data/t/secret-link.md"));
    await symlink(join(dir, "data/t/.env"), join(dir, "data/t/env.md"));
    // A link inside the home is followed, and a loop is walked once.
    await symlink(join(dir, "data/shared"), join(dir, "data/t/shared"));
    await symlink(join(dir, "data/t"), join(dir, "data/t/sub/loop"));

    const { files } = await listCardFiles(dir, { taskId: "t", paths: [] });
    expect(files.map((file) => file.path).sort()).toEqual(["data/t/report.md", "data/t/shared/notes.md"]);
  });

  it("lists nothing for a task folder that is a link to the home itself", async () => {
    const dir = await home({ "AGENTS.md": "charter", "data/backlog.md": "b" });
    await symlink(dir, join(dir, "data", "loop"));
    expect(await listCardFiles(dir, { taskId: "loop", paths: [] })).toEqual({ files: [], more: false });
  });

  it("is empty, not an error, for a home that does not exist yet", async () => {
    const dir = join(await tempDir("firstmate-no-home-"), "FirstMate");
    expect(await listCardFiles(dir, { taskId: "t", paths: ["data/t/report.md"] })).toEqual({ files: [], more: false });
    expect(await summarizeCardFiles(dir, "t", ["data/t/report.md"])).toEqual(NO_FILES);
  });

  it("refuses a task id that would leave data/", async () => {
    const dir = await home({ "AGENTS.md": "charter", "data/backlog.md": "b" });
    for (const taskId of ["..", "../..", ".", "a/../..", ".hidden"]) {
      expect((await listCardFiles(dir, { taskId, paths: [] })).files, taskId).toEqual([]);
    }
  });

  it("stops at its cap and says there are more", async () => {
    const files: Record<string, string> = {};
    for (let index = 0; index < MAX_CARD_FILES + 3; index++) files[`data/big/f${String(index).padStart(3, "0")}.md`] = "x";
    const dir = await home(files);
    const listed = await listCardFiles(dir, { taskId: "big", paths: [] });
    expect(listed.files).toHaveLength(MAX_CARD_FILES);
    expect(listed.more).toBe(true);
  });
});

describe("summarizeCardFiles", () => {
  it("counts the task's folder and the paths its words name", async () => {
    const dir = await home({ "data/t/report.md": "r", "data/t/brief.md": "b", "notes/plan.md": "p" });
    expect(await summarizeCardFiles(dir, "t", ["- [x] t - Thing data/t/report.md notes/plan.md"])).toEqual({
      taskId: "t",
      paths: ["data/t/report.md", "notes/plan.md"],
      count: 3,
      more: false,
    });
  });

  it("finds files from words alone, for a card with no task", async () => {
    const dir = await home({ "data/old/report.html": "<p>r</p>" });
    expect(await summarizeCardFiles(dir, null, ["Review data/old/report.html", "and nothing else"])).toEqual({
      taskId: null,
      paths: ["data/old/report.html"],
      count: 1,
      more: false,
    });
  });

  it("is no files for a task with no folder and words that name none", async () => {
    const dir = await home({ "data/backlog.md": "b" });
    expect(await summarizeCardFiles(dir, "queued-task", ["- [ ] queued-task - Later data/missing.md"])).toEqual(NO_FILES);
    expect(await summarizeCardFiles(dir, "../..", [null])).toEqual(NO_FILES);
  });
});

describe("review pass 1", () => {
  it("lists no key or credential file, by its name, a folder's or a link's target", async () => {
    const dir = await home({
      "data/t/report.md": "r",
      "data/t/id_ed25519_sk": "key",
      "data/t/id_ecdsa_sk": "key",
      "data/t/credentials.backup.json": "{}",
      "data/t/credentials-prod.json": "{}",
      "data/t/secrets.production.json": "{}",
      "data/t/prod-credentials/notes.md": "n",
      "data/t/secrets_production/notes.md": "n",
      "vault/credentials-prod.json": "{}",
      "vault/id_ed25519_sk": "key",
    });
    await symlink(join(dir, "vault/credentials-prod.json"), join(dir, "data/t/plain.json"));
    await symlink(join(dir, "vault/id_ed25519_sk"), join(dir, "data/t/plain.md"));
    const written = ["vault/credentials-prod.json", "vault/id_ed25519_sk", "data/t/secrets_production/notes.md", "data/t/plain.md"];
    const listed = await listCardFiles(dir, { taskId: "t", paths: written });
    expect(listed.files.map((file) => file.path)).toEqual(["data/t/report.md"]);
    const summary = await summarizeCardFiles(dir, "t", [written.join(" ")]);
    expect(summary).toMatchObject({ count: 1, paths: [] });
  });

  it("finds a quoted or linked file whose name has spaces or brackets, not a file named by a piece of it", async () => {
    const dir = await home({
      "notes/Final report (v2).md": "f",
      "notes/report(v2).md": "r",
      "notes/Final": "a file the prose's first piece would name",
      "notes/plan b.md": "p",
    });
    const summary = await summarizeCardFiles(dir, null, [
      "Read `notes/Final report (v2).md` first.",
      'Then "notes/report(v2).md" and [the plan](<notes/plan b.md>).',
    ]);
    expect(summary).toEqual({ taskId: null, paths: ["notes/Final report (v2).md", "notes/plan b.md", "notes/report(v2).md"], count: 3, more: false });
    const listed = await listCardFiles(dir, { taskId: null, paths: summary.paths });
    expect(listed.files.map((file) => file.name).sort()).toEqual(["Final report (v2).md", "plan b.md", "report(v2).md"]);
  });

  it("reads no more of a huge folder than the walk's budget", async () => {
    const dir = await home({});
    await mkdir(join(dir, "data/t"), { recursive: true });
    await Promise.all(Array.from({ length: 2500 }, (_, index) => writeFile(join(dir, "data/t", `f${index}.md`), "")));
    let read = 0;
    const counting: OpenDir = async (path) => {
      const folder = await opendir(path);
      return {
        async *[Symbol.asyncIterator]() {
          for await (const entry of folder) {
            read += 1;
            yield entry;
          }
        },
      };
    };
    const walked = await walkTaskFolder(await realpath(dir), "t", counting);
    expect(walked.more).toBe(true);
    expect(walked.files).toHaveLength(MAX_CARD_FILES);
    expect(read).toBeGreaterThan(0);
    expect(read).toBeLessThanOrEqual(2001);
  });
});

describe("review pass 2", () => {
  it("lists no credential or secret named with spaces or brackets, by its name, a folder's or a link's target", async () => {
    const dir = await home({
      "data/t/report.md": "r",
      "data/t/secretary-notes.md": "s",
      "data/t/credentialing.md": "c",
      "data/t/credentials backup.json": "{}",
      "data/t/Production secrets.json": "{}",
      "data/t/secrets (production)/notes.md": "n",
      "vault/Production secrets.json": "{}",
    });
    await symlink(join(dir, "vault/Production secrets.json"), join(dir, "data/t/plain.json"));
    const written = ['"vault/Production secrets.json"', '"data/t/secrets (production)/notes.md"', '"data/t/credentials backup.json"', "data/t/plain.json"];
    const listed = await listCardFiles(dir, { taskId: "t", paths: written.map((path) => path.replaceAll('"', "")) });
    expect(listed.files.map((file) => file.path).sort()).toEqual(["data/t/credentialing.md", "data/t/report.md", "data/t/secretary-notes.md"]);
    const summary = await summarizeCardFiles(dir, null, [written.join(" and ")]);
    expect(summary).toEqual(NO_FILES);
  });

  it("finds the file a quoted instruction ends with, and still prefers a whole quoted file name to its pieces", async () => {
    const dir = await home({
      "notes/report.md": "r",
      "notes/Final report (v2).md": "f",
      "notes/Final": "a file the quote's first piece would name",
    });
    const instruction = await summarizeCardFiles(dir, null, ['Follow "Read notes/report.md".', "The note says 'see notes/report.md'."]);
    expect(instruction).toMatchObject({ paths: ["notes/report.md"], count: 1 });
    const whole = await summarizeCardFiles(dir, null, ['Read "notes/Final report (v2).md" first.']);
    expect(whole).toMatchObject({ paths: ["notes/Final report (v2).md"], count: 1 });
  });
});

describe("review pass 3: one budget for written paths", () => {
  /** A summary of the card's words, the popover's read of it as the app sends it, and what that read lists. */
  async function roundTrip(fileCount: number, quotes: string[]) {
    const dir = await home(Object.fromEntries(Array.from({ length: fileCount }, (_, index) => [`notes/r${index}.md`, "r"])));
    const summary = await summarizeCardFiles(dir, null, quotes);
    const request = rpcContract["card.files"].input.parse({ taskId: summary.taskId, paths: summary.paths });
    const listed = await listCardFiles(dir, request);
    return { summary, listed };
  }

  /** A quoted instruction naming the given reports, so each is a fallback piece. */
  const quote = (from: number, to: number) =>
    `"Read ${Array.from({ length: to - from }, (_, index) => `notes/r${from + index}.md`).join(" and ")}"`;

  it("keeps two quoted instructions naming 11 reports each to the budget, in the summary and the popover", async () => {
    const { summary, listed } = await roundTrip(22, [quote(0, 11), quote(11, 22)]);
    expect(summary.paths).toHaveLength(MAX_TEXT_PATHS);
    expect(summary.count).toBe(MAX_TEXT_PATHS);
    expect(listed.files).toHaveLength(summary.count);
    expect([summary.more, listed.more]).toEqual([true, true]);
  });

  it("sends a valid read for three quoted instructions naming 20 reports each (60 paths, over the RPC's 50)", async () => {
    const { summary, listed } = await roundTrip(60, [quote(0, 20), quote(20, 40), quote(40, 60)]);
    expect(summary.paths.length).toBeLessThanOrEqual(50);
    expect(summary.count).toBe(MAX_TEXT_PATHS);
    expect(listed.files).toHaveLength(summary.count);
    expect([summary.more, listed.more]).toEqual([true, true]);
  });

  it("says nothing is left out below the budget", async () => {
    const { summary, listed } = await roundTrip(19, [quote(0, 10), quote(10, 19)]);
    expect(summary.count).toBe(19);
    expect(listed.files).toHaveLength(19);
    expect([summary.more, listed.more]).toEqual([false, false]);
  });
});
