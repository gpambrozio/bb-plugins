import { existsSync, linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { danglingLinks, memoryNames, overlayFiles } from "./links";
import { caseInsensitiveAt } from "./snapshot";

let dir: string;

function write(relative: string, content: string): void {
  const file = path.join(dir, relative);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content);
}

function memory(name: string, body: string): string {
  return `---\nname: ${name}\ndescription: "${name}"\n---\n${body}\n`;
}

beforeEach(() => {
  dir = realpathSync(mkdtempSync(path.join(tmpdir(), "dream-links-")));
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("memory names", () => {
  it("are each file's name, with and without its folder, and its front matter name", () => {
    write("project_ask_tab.md", memory("ask-tab-issue-121", "x"));
    write("notes/build.md", "no front matter");
    expect(memoryNames(dir)).toEqual(["ask-tab-issue-121", "build", "notes/build", "project_ask_tab"]);
  });
});

describe("dangling links over the owner's edits", () => {
  it("reads an edited text in place of the file, and counts a removed file as gone, without writing", () => {
    write("build.md", memory("build", "builds"));
    write("deploy.md", memory("deploy", "after [[build]]"));
    write("MEMORY.md", "- [Build](build.md)\n- [Deploy](deploy.md)\n");
    const before = memoryNames(dir);
    expect(danglingLinks(dir, before)).toEqual([]);

    const files = overlayFiles(dir, { "build.md": null, "deploy.md": memory("deploy", "after [[build]], see [CI](ci.md)"), "ci.md": null });
    expect(files.list()).toEqual(["MEMORY.md", "deploy.md"]);
    expect(danglingLinks(files, before)).toEqual([
      { file: "MEMORY.md", link: "build.md" },
      { file: "deploy.md", link: "[[build]]" },
      { file: "deploy.md", link: "ci.md" },
    ]);
    // An added file, from the overlay only, is a link target too.
    expect(danglingLinks(overlayFiles(dir, { "build.md": null, "notes/new.md": "[Deploy](../deploy.md)\n", "MEMORY.md": "- [New](notes/new.md)\n" }), before)).toEqual([
      { file: "deploy.md", link: "[[build]]" },
    ]);
    expect(memoryNames(dir)).toEqual(before);
  });
});

describe("dangling links", () => {
  it("finds the links a dream left to memories it deleted, by front matter name, file name and path", () => {
    // Before: three memories; the dream deleted two of them and left links to both behind.
    write("project_ask_tab_issue_121.md", memory("ask-tab-issue-121", "the ask tab"));
    write("project_watch_db_orphans.md", memory("project-watch-db-orphans", "orphans"));
    write("reference_devicectl.md", memory("devicectl", "see [[project-watch-db-orphans]]"));
    const before = memoryNames(dir);
    rmSync(path.join(dir, "project_ask_tab_issue_121.md"));
    rmSync(path.join(dir, "project_watch_db_orphans.md"));
    write("reference_foundation_models.md", memory("foundation", "an [[ask-tab-issue-121|Ask tab]] note"));
    write("project_simulator.md", memory("simulator", "([[project_ask_tab_issue_121]]) in a simulator"));
    write("MEMORY.md", "- [Ask](project_ask_tab_issue_121.md) — gone\n- [Devicectl](reference_devicectl.md) — here\n");

    expect(danglingLinks(dir, before)).toEqual([
      { file: "MEMORY.md", link: "project_ask_tab_issue_121.md" },
      { file: "project_simulator.md", link: "[[project_ask_tab_issue_121]]" },
      { file: "reference_devicectl.md", link: "[[project-watch-db-orphans]]" },
      { file: "reference_foundation_models.md", link: "[[ask-tab-issue-121|Ask tab]]" },
    ]);
  });

  it("leaves a [[name]] with no memory yet alone: the memory format allows it", () => {
    write("a.md", memory("a", "see [[worth-writing-later]]"));
    expect(danglingLinks(dir, memoryNames(dir))).toEqual([]);
  });

  it("ignores URLs, anchors, other files, links out of the folder and links inside code", () => {
    write("b.md", "b");
    write(
      "a.md",
      [
        "[site](https://example.com/x.md) [top](#top) [pic](./file.png) [up](../outside.md) [ok](b.md) [ok too](./b.md#part)",
        "`[inline](missing-inline.md)`",
        "```",
        "[fenced](missing-fenced.md) [[b]]",
        "```",
      ].join("\n"),
    );
    expect(danglingLinks(dir, ["missing-fenced"])).toEqual([]);
  });

  it("resolves a Markdown link from the linking file's folder", () => {
    write("topics/a.md", "[sibling](b.md) [root](../MEMORY.md)");
    write("topics/b.md", "b");
    write("MEMORY.md", "[a](topics/a.md) [gone](topics/c.md)");
    expect(danglingLinks(dir, [])).toEqual([{ file: "MEMORY.md", link: "topics/c.md" }]);
  });
});

/** Whether the temporary folder's disk takes `A.md` and `a.md` for one file, by trying it. */
function diskIgnoresCase(): boolean {
  const probe = mkdtempSync(path.join(tmpdir(), "dream-case-"));
  try {
    writeFileSync(path.join(probe, "a.md"), "");
    return existsSync(path.join(probe, "A.md"));
  } finally {
    rmSync(probe, { recursive: true, force: true });
  }
}

describe("how the disk spells names", () => {
  it("is found by asking the disk, in an empty folder too", () => {
    expect(caseInsensitiveAt(dir)).toBe(diskIgnoresCase());
    write("probe.md", "");
    expect(caseInsensitiveAt(dir)).toBe(diskIgnoresCase());
  });

  it.runIf(diskIgnoresCase())("counts a removed file as gone under any spelling the disk takes for it", () => {
    write("private.md", memory("private", "a private note"));
    write("index.md", "- [private](PRIVATE.md)\n");
    const before = memoryNames(dir);
    expect(danglingLinks(dir, before)).toEqual([]);
    // The owner removes private.md: the link spelled PRIVATE.md breaks, as it will on the disk.
    expect(danglingLinks(overlayFiles(dir, { "private.md": null }), before)).toEqual([{ file: "index.md", link: "PRIVATE.md" }]);
  });

  it.runIf(diskIgnoresCase())("warns before Apply as after it about a link that reaches a removed file under another spelling", () => {
    write("straße.md", memory("strasse", "a note"));
    write("MEMORY.md", "- [the street](strasse.md)\n");
    const before = memoryNames(dir);
    const preview = danglingLinks(overlayFiles(dir, { "straße.md": null }), before);
    rmSync(path.join(dir, "straße.md"));
    expect(preview).toEqual([{ file: "MEMORY.md", link: "strasse.md" }]);
    expect(danglingLinks(dir, before)).toEqual(preview);
  });

  it.runIf(diskIgnoresCase())("takes a link to the name it spells, not another name of the same file, when one is removed", () => {
    write("team.md", memory("team", "who is who"));
    linkSync(path.join(dir, "team.md"), path.join(dir, "archive.md"));
    write("MEMORY.md", "- [the team](TEAM.md)\n");
    const before = memoryNames(dir);
    const preview = danglingLinks(overlayFiles(dir, { "archive.md": null }), before);
    rmSync(path.join(dir, "archive.md"));
    expect(preview).toEqual([]);
    expect(danglingLinks(dir, before)).toEqual(preview);
  });

  it.runIf(diskIgnoresCase())("warns about a link to a removed file under another spelling that has a second hard link", () => {
    write("straße.md", memory("strasse", "a note"));
    linkSync(path.join(dir, "straße.md"), path.join(dir, "street.md"));
    write("MEMORY.md", "- [the street](strasse.md)\n");
    const before = memoryNames(dir);
    const preview = danglingLinks(overlayFiles(dir, { "straße.md": null }), before);
    rmSync(path.join(dir, "straße.md"));
    expect(preview).toEqual([{ file: "MEMORY.md", link: "strasse.md" }]);
    expect(danglingLinks(dir, before)).toEqual(preview);
  });

  it.runIf(diskIgnoresCase())("reads a file renamed only in case by its new text, not as removed", () => {
    write("notes.md", "nothing linked\n");
    write("gone.md", memory("gone", "removed by the dream"));
    const before = memoryNames(dir);
    // Apply's overlay lists the writes before the removals, as here.
    const overlay = { "Notes.md": "see [gone](gone.md)\n", "notes.md": null, "gone.md": null };
    expect(danglingLinks(overlayFiles(dir, overlay), before)).toEqual([{ file: "Notes.md", link: "gone.md" }]);
  });
});
