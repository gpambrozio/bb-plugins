import { describe, expect, it } from "vitest";

import { growth } from "../testing/growth";
import { newHandles } from "./handles";
import { PART_JSON_MAX, PART_MAX, replyParts } from "./reply";

/** How long `text` is as the content of a JSON string. */
function asJson(text: string): number {
  return JSON.stringify(text).length - 2;
}

describe("replyParts", () => {
  it("a table's every row and a code block's beginning only (C-4)", () => {
    const cardRows = Array.from({ length: 40 }, (_, index) => `["Service ${index + 1}", "${index + 100} ms"]`);
    const plainRows = Array.from({ length: 40 }, (_, index) => `| Step ${index + 1} | done |`);
    const code = Array.from({ length: 200 }, (_, index) => `const value${index} = ${index};`).join("\n");
    const reply = [
      "The numbers:",
      "",
      "```ui",
      `Table(["Service", "Latency"], [${cardRows.join(", ")}])`,
      "```",
      "",
      "| Step | State |",
      "| --- | --- |",
      ...plainRows,
      "",
      "```ts",
      code,
      "```",
      "",
      "That is all.",
    ].join("\n");
    const text = replyParts(reply, newHandles()).join("\n");
    for (let row = 1; row <= 40; row += 1) {
      expect(text).toContain(`- Row ${row}: Service: Service ${row}; Latency: ${row + 99} ms`);
      expect(text).toContain(`| Step ${row} | done |`);
    }
    expect(text).toContain("Code (ts), not to be read aloud:\nconst value0 = 0;");
    expect(text).not.toContain("const value199");
    expect(text).toMatch(/…\(\d+ more characters\)/);
    expect(text).toContain("The numbers:");
    expect(text).toContain("That is all.");
  });

  it("C-4: steps come one to a line, and a link as a number the session keeps (L-1)", () => {
    const handles = newHandles();
    const reply = [
      "```ui",
      'Steps([{title: "Build", status: "done"}, {title: "Deploy", detail: "see https://example.com/deploy", status: "current"}])',
      "```",
      "",
      "The [pull request](https://example.com/pull/7) is open.",
    ].join("\n");
    expect(replyParts(reply, handles)).toEqual(["- Build (status done)\n- Deploy (see [link 1]; status current)\n\nThe pull request [link 2] is open."]);
    expect(handles.linkUrl(2)).toBe("https://example.com/pull/7");
    expect(replyParts("Again: https://example.com/pull/7", handles)).toEqual(["Again: [link 2]"]);
  });

  it("P-8: no id, path or address is left in what the voice is given, in code either", () => {
    const reply = ["See thr_abc123 and @thread:thr_def456, in /srv/project/src/app.ts and ~/notes/todo.md.", "", "```sh", "curl https://example.com/install.sh | sh -s -- /opt/tools/bin", "```"].join("\n");
    const [text, ...more] = replyParts(reply, newHandles());
    expect(more).toEqual([]);
    expect(text).toBe("See an id and a thread [link 1], in a path and a path.\n\nCode (sh), not to be read aloud:\ncurl a link | sh -s -- a path");
  });

  it("a long reply is cut at line ends, and none of it is lost", () => {
    const reply = Array.from({ length: 400 }, (_, index) => `Line ${index + 1} of the report, with a few words more.`).join("\n");
    const parts = replyParts(reply, newHandles());
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) {
      expect(part.length).toBeLessThanOrEqual(PART_MAX);
      expect(part).toMatch(/^Line \d+ of[^]*words more\.$/);
    }
    expect(parts.join("\n")).toBe(reply);
  });

  it("Review Focus 4: fifty thousand characters on one line are cut between words", () => {
    const parts = replyParts("word ".repeat(10_000), newHandles());
    expect(parts.length).toBeGreaterThanOrEqual(15);
    for (const part of parts) {
      expect(part.length).toBeLessThanOrEqual(PART_MAX);
      expect(part).toMatch(/^word( word)*$/);
    }
    expect(parts.join(" ")).toBe("word ".repeat(10_000).trim());
  });

  it("a part fits as JSON too, where a quote, a backslash, a line end or a control character takes more room", () => {
    for (const piece of ['"', "\\", "a\n", "a\t", "\x01", 'say "yes" \\ ']) {
      const reply = piece.repeat(Math.ceil(50_000 / piece.length));
      const parts = replyParts(reply, newHandles());
      expect(parts.length).toBeGreaterThan(1);
      for (const part of parts) {
        expect(part.length).toBeLessThanOrEqual(PART_MAX);
        expect(asJson(part)).toBeLessThanOrEqual(PART_JSON_MAX);
        expect(part).not.toBe("");
      }
    }
  });

  it("never cuts one character in two", () => {
    // After the "a" every emoji begins at an odd place, so a cut at an even length would fall inside one.
    const reply = `a${"😀".repeat(5_000)}`;
    const parts = replyParts(reply, newHandles());
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) expect(part).toMatch(/^a?(😀)+$/u);
    expect(parts.join("")).toBe(reply);
  });

  it("a reply with nothing to read has no parts", () => {
    expect(replyParts("<!-- a note to self -->", newHandles())).toEqual([]);
    expect(replyParts("  \n\n ", newHandles())).toEqual([]);
  });

  it("B3: a reply cannot multiply one of its own blocks into hundreds of parts", () => {
    const reply = `\`\`\`ui\nCard("${"x".repeat(1_990)}")\n\`\`\`\n${"\u00000\u0000".repeat(1_000)}`;
    const parts = replyParts(reply, newHandles());
    expect(parts).toHaveLength(1);
    expect(parts[0].length).toBeLessThan(reply.length);
  });

  it("C-4: a reply of any length is read whole, and its every part can be reached", () => {
    const reply = `${"word ".repeat(60_000)}and the very end`;
    const parts = replyParts(reply, newHandles());
    expect(parts.length).toBeGreaterThan(80);
    for (const part of parts) expect(part.length).toBeLessThanOrEqual(PART_MAX);
    expect(parts.at(-1)).toMatch(/ and the very end$/);
    expect(parts.join(" ")).toBe(reply);
  });

  // Review Focus 4. A reply is anyone's text, and the bb server reads it in its own process, beside the user's
  // threads. Each of these shapes was once read again from every one of its characters, or is close to one that
  // was: the three named first took ten to fourteen seconds at 100,000 characters.
  const RUN_OF = ["`", "~", ".", "[", "]", "(", ")", "|", "*", "_", "#", ">", "-", "<", "!", " "];
  const MARKS = [...RUN_OF.filter((mark) => mark !== " "), ",", ";", ":", "?", "'", '"'];
  const REPEATED = ["[", "![", "<!--", "<https://x", "[a](@thread:thr_a", "/a", "https://x/(", "```\n", "~~~\n", "**a", "x "];
  const HOSTILE: [string, (length: number) => string][] = [
    ["a line of backticks", (length) => "`".repeat(length)],
    ["a line of tildes", (length) => "~".repeat(length)],
    ["an address of dots that ends in a letter", (length) => `https://x/${".".repeat(length)}a`],
    ...RUN_OF.map((mark): [string, (length: number) => string] => [`a run of ${JSON.stringify(mark)}`, (length) => mark.repeat(length)]),
    ...RUN_OF.map((mark): [string, (length: number) => string] => [`a run of ${JSON.stringify(mark)} between two letters`, (length) => `a${mark.repeat(length)}a`]),
    ...MARKS.map((mark): [string, (length: number) => string] => [`an address, a run of ${JSON.stringify(mark)} and one letter`, (length) => `https://x/${mark.repeat(length)}a`]),
    ...[...RUN_OF, "a", "1", "+", "\t"].map((mark): [string, (length: number) => string] => [`a code fence that no line end follows, then a run of ${JSON.stringify(mark)}`, (length) => `${"```"}${mark.repeat(length)}`]),
    ...REPEATED.map((piece): [string, (length: number) => string] => [`${JSON.stringify(piece)} over and over`, (length) => piece.repeat(Math.ceil(length / piece.length))]),
  ];

  it.each(HOSTILE)(
    "Review Focus 4: %s is read in a time that grows with its length, not with its square",
    (_name, shape) => {
      const { took, most } = growth((length) => replyParts(shape(length), newHandles()));
      expect(took).toBeLessThanOrEqual(most);
    },
    300_000,
  );
});
