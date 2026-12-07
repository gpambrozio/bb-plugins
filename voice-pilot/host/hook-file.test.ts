import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { chmodSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { HOOK_EDIT_MAX, HookWriteSchema } from "../shared/hooks";
import { readHookFile, writeHookFile, type WriteBytes } from "./hook-file";

const dirs: string[] = [];
function home(): string {
  const dir = mkdtempSync(join(tmpdir(), "vp-edit-"));
  dirs.push(dir);
  mkdirSync(join(dir, ".config", "voice-pilot"), { recursive: true });
  return dir;
}
function put(at: string, name: string, body: string | Buffer, mode = 0o755): string {
  const file = join(at, ".config", "voice-pilot", name);
  writeFileSync(file, body);
  chmodSync(file, mode);
  return file;
}
const sha = (text: string | Buffer) => createHash("sha256").update(text).digest("hex");
const modeOf = (file: string) => statSync(file).mode & 0o7777;

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    try {
      chmodSync(join(dir, ".config", "voice-pilot"), 0o755);
    } catch {
      // Already gone.
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("loading the hook script for the editor", () => {
  it("loads the hook that runs, as text with its hash and whether it is executable", async () => {
    const at = home();
    const body = "#!/bin/sh\necho hi\n";
    const file = put(at, "hook.sh", body);
    await expect(readHookFile(at)).resolves.toEqual({ kind: "text", name: "hook.sh", path: file, content: body, sha256: sha(body), executable: true });
    put(at, "hook", "#!/bin/sh\n", 0o644);
    await expect(readHookFile(at)).resolves.toMatchObject({ kind: "text", name: "hook", executable: false });
  });

  it("says when there is none, and does not load one that is too large or not text", async () => {
    const at = home();
    await expect(readHookFile(at)).resolves.toEqual({ kind: "missing" });
    put(at, "hook", Buffer.from([0xff, 0xfe, 0x00, 0x41]));
    await expect(readHookFile(at)).resolves.toEqual({ kind: "unsupported", name: "hook", reason: "It is not UTF-8 text." });
    put(at, "hook", "x".repeat(HOOK_EDIT_MAX + 1));
    await expect(readHookFile(at)).resolves.toMatchObject({ kind: "unsupported", reason: expect.stringMatching(/larger than/u) });
  });
});

describe("saving the hook script from the editor", () => {
  it("writes the new text and keeps the file's permissions: an executable hook stays executable", async () => {
    const at = home();
    const file = put(at, "hook.sh", "#!/bin/sh\necho old\n", 0o750);
    const result = await writeHookFile({ name: "hook.sh", content: "#!/bin/sh\necho new\n", expectedSha256: sha("#!/bin/sh\necho old\n") }, at);
    expect(result).toEqual({ outcome: "written", sha256: sha("#!/bin/sh\necho new\n"), executable: true });
    expect(readFileSync(file, "utf8")).toBe("#!/bin/sh\necho new\n");
    expect(modeOf(file)).toBe(0o750);
  });

  // Astra review pass 3, finding 24: the limit was checked in characters; two-byte text past it saved, then
  // would not load again.
  it("refuses text whose bytes are over the limit the editor loads by, leaving the file as it was", async () => {
    const at = home();
    const file = put(at, "hook.sh", "#!/bin/sh\n");
    const content = `#!/bin/sh\n# ${"é".repeat(140_000)}\n`;
    expect(content.length).toBeLessThan(HOOK_EDIT_MAX);
    const result = await writeHookFile({ name: "hook.sh", content, expectedSha256: sha("#!/bin/sh\n") }, at);
    expect(result).toMatchObject({ outcome: "failed", reason: expect.stringContaining("Nothing was saved") });
    expect(readFileSync(file, "utf8")).toBe("#!/bin/sh\n");
    // Under the limit in bytes, it saves and loads again.
    const fits = `#!/bin/sh\n# ${"é".repeat(100_000)}\n`;
    expect(await writeHookFile({ name: "hook.sh", content: fits, expectedSha256: sha("#!/bin/sh\n") }, at)).toMatchObject({ outcome: "written" });
    expect(await readHookFile(at)).toMatchObject({ kind: "text", content: fits });
  });

  it("keeps a file that is not executable as it is", async () => {
    const at = home();
    const file = put(at, "hook", "a", 0o640);
    await expect(writeHookFile({ name: "hook", content: "b", expectedSha256: sha("a") }, at)).resolves.toMatchObject({ outcome: "written", executable: false });
    expect(modeOf(file)).toBe(0o640);
  });

  it("writes through a link, leaving it a link", async () => {
    const at = home();
    const target = join(at, "real-hook.sh");
    writeFileSync(target, "a");
    chmodSync(target, 0o755);
    symlinkSync(target, join(at, ".config", "voice-pilot", "hook.sh"));
    await writeHookFile({ name: "hook.sh", content: "b", expectedSha256: sha("a") }, at);
    expect(readFileSync(target, "utf8")).toBe("b");
    expect(modeOf(target)).toBe(0o755);
  });

  it("writes nothing when the file changed on disk since it was loaded, and says what it has now", async () => {
    const at = home();
    const file = put(at, "hook.sh", "changed elsewhere");
    await expect(writeHookFile({ name: "hook.sh", content: "mine", expectedSha256: sha("as loaded") }, at)).resolves.toEqual({ outcome: "conflict", currentSha256: sha("changed elsewhere") });
    expect(readFileSync(file, "utf8")).toBe("changed elsewhere");
  });

  // Review pass 3: two windows saving the same loaded text both passed the check, and one edit was lost.
  it("lets only one of two saves of the same loaded text through; the other is a conflict", async () => {
    const at = home();
    const file = put(at, "hook.sh", "as loaded");
    const results = await Promise.all(
      ["from window one", "from window two"].map((content) => writeHookFile({ name: "hook.sh", content, expectedSha256: sha("as loaded") }, at)),
    );
    expect(results.map((result) => result.outcome)).toEqual(["written", "conflict"]);
    expect(results[1]).toEqual({ outcome: "conflict", currentSha256: sha("from window one") });
    expect(readFileSync(file, "utf8")).toBe("from window one");
    expect(modeOf(file)).toBe(0o755);
  });

  it("writes nothing when the file is gone, and never creates one", async () => {
    const at = home();
    await expect(writeHookFile({ name: "hook.py", content: "mine", expectedSha256: sha("as loaded") }, at)).resolves.toEqual({ outcome: "conflict", currentSha256: null });
    await expect(readHookFile(at)).resolves.toEqual({ kind: "missing" });
  });

  it("reports a write the machine refused, instead of throwing", async () => {
    const at = home();
    const file = put(at, "hook", "a", 0o555);
    const result = await writeHookFile({ name: "hook", content: "b", expectedSha256: sha("a") }, at);
    expect(result).toMatchObject({ outcome: "failed", reason: expect.stringMatching(/EACCES/u) });
    expect(readFileSync(file, "utf8")).toBe("a");
  });

  // Astra review 2, pass 1, finding 15: truncated first, a full disk or a short write left an empty or partial hook.
  it("leaves the old script whole when the new one cannot be written in full, and says so", async () => {
    const at = home();
    const old = "#!/bin/sh\necho old and working\n";
    const file = put(at, "hook.sh", old);
    const fullDisk: WriteBytes = async (handle, bytes, offset) => {
      if (offset > 0) throw Object.assign(new Error("no space left on device"), { code: "ENOSPC" });
      return (await handle.write(bytes, 0, Math.ceil(bytes.length / 2), 0)).bytesWritten;
    };
    const result = await writeHookFile({ name: "hook.sh", content: "#!/bin/sh\necho the new, longer script\n", expectedSha256: sha(old) }, at, { write: fullDisk });
    expect(result).toMatchObject({ outcome: "failed", reason: expect.stringMatching(/ENOSPC.*left as it was/u) });
    expect(readFileSync(file, "utf8")).toBe(old);
    expect(modeOf(file)).toBe(0o755);
    // Nothing is left behind beside it.
    expect(readdirSync(join(at, ".config", "voice-pilot"))).toEqual(["hook.sh"]);
  });

  it("writes the whole script through short writes, and never reports a write that stopped short", async () => {
    const at = home();
    const file = put(at, "hook.sh", "a");
    const oneByte: WriteBytes = async (handle, bytes, offset) => (await handle.write(bytes, offset, 1, offset)).bytesWritten;
    await expect(writeHookFile({ name: "hook.sh", content: "#!/bin/sh\necho new\n", expectedSha256: sha("a") }, at, { write: oneByte })).resolves.toMatchObject({ outcome: "written" });
    expect(readFileSync(file, "utf8")).toBe("#!/bin/sh\necho new\n");
    const stuck: WriteBytes = async () => 0;
    await expect(writeHookFile({ name: "hook.sh", content: "other", expectedSha256: sha("#!/bin/sh\necho new\n") }, at, { write: stuck })).resolves.toMatchObject({ outcome: "failed" });
    expect(readFileSync(file, "utf8")).toBe("#!/bin/sh\necho new\n");
  });

  // Astra review 2, pass 2, finding 25: an editor saving in place while the new script was written kept the same
  // file, so the save renamed its edit away without a conflict.
  it("writes nothing over an edit saved in place while the new script was being written", async () => {
    const at = home();
    const file = put(at, "hook.sh", "as loaded");
    const meanwhile: WriteBytes = async (handle, bytes, offset) => {
      writeFileSync(file, "saved in place elsewhere");
      return (await handle.write(bytes, offset, bytes.length - offset, offset)).bytesWritten;
    };
    const result = await writeHookFile({ name: "hook.sh", content: "mine", expectedSha256: sha("as loaded") }, at, { write: meanwhile });
    expect(result).toEqual({ outcome: "conflict", currentSha256: sha("saved in place elsewhere") });
    expect(readFileSync(file, "utf8")).toBe("saved in place elsewhere");
    expect(readdirSync(join(at, ".config", "voice-pilot"))).toEqual(["hook.sh"]);
  });

  // Finding 26: a rename makes a new file, which cut a hard link to a dotfiles checkout and dropped an ACL.
  it("does not save a hook with other hard links or an access control list, and says why", async () => {
    const at = home();
    const kept = join(at, "dotfiles-hook.sh");
    writeFileSync(kept, "linked");
    linkSync(kept, join(at, ".config", "voice-pilot", "hook.sh"));
    const linked = await writeHookFile({ name: "hook.sh", content: "mine", expectedSha256: sha("linked") }, at);
    expect(linked).toMatchObject({ outcome: "failed", reason: expect.stringContaining("hard links") });
    expect(readFileSync(kept, "utf8")).toBe("linked");
    expect(statSync(kept).nlink).toBe(2);

    const other = home();
    const file = put(other, "hook.sh", "plain");
    const withAcl = await writeHookFile({ name: "hook.sh", content: "mine", expectedSha256: sha("plain") }, other, { hasAcl: async () => true });
    expect(withAcl).toMatchObject({ outcome: "failed", reason: expect.stringContaining("access control list") });
    expect(readFileSync(file, "utf8")).toBe("plain");
  });

  it.runIf(process.platform === "darwin")("finds a real access control list on macOS", async () => {
    const at = home();
    const file = put(at, "hook.sh", "plain");
    execFileSync("chmod", ["+a", "everyone allow read", file]);
    const result = await writeHookFile({ name: "hook.sh", content: "mine", expectedSha256: sha("plain") }, at);
    expect(result).toMatchObject({ outcome: "failed", reason: expect.stringContaining("access control list") });
    expect(readFileSync(file, "utf8")).toBe("plain");
  });

  it("takes a hook file's name only, never a path", () => {
    expect(() => HookWriteSchema.parse({ name: "../../.zshrc", content: "x", expectedSha256: sha("a") })).toThrow();
    expect(() => HookWriteSchema.parse({ name: "hook", path: "/etc/hosts", content: "x", expectedSha256: sha("a") })).toThrow();
    expect(HookWriteSchema.parse({ name: "hook.rb", content: "x", expectedSha256: sha("a") }).name).toBe("hook.rb");
  });
});
