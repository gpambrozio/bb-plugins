import { describe, expect, it } from "vitest";

import { growth } from "../testing/growth";
import { type Handles, newHandles } from "./handles";
import { type UiCall, type UiObject, flattenUi, parseUi, readableReply } from "./rich";

/** The addresses the session's links stand for, by number from 1. */
function addresses(handles: Handles): string[] {
  const out: string[] = [];
  for (let n = 1; ; n += 1) {
    const url = handles.linkUrl(n);
    if (url === null) return out;
    out.push(url);
  }
}

/** A reply read in a session of its own: its text and the addresses of its links. */
function read(markdown: string): { text: string; links: string[] } {
  const handles = newHandles();
  return { text: readableReply(markdown, handles), links: addresses(handles) };
}

const CARD = `Card("Open pull requests", [
  Row([
    Metric("Open", "3", "2 need you", tone: "warn"),
    Metric("CI", "green", tone: "good")
  ]),
  Table(["PR", "What", "Next"], [
    ["https://github.com/acme/web/pull/20", "Login: remember the device", "You: approve, then merge"],
    ["https://github.com/acme/api/pull/7", "Rate limits per key", "The reviewer, not you"]
  ], source: "GitHub, this morning")
])`;

describe("parseUi", () => {
  it("reads calls, arrays, named arguments, objects and escapes", () => {
    const [card] = parseUi(`Card("A \\"quoted\\" title", [Steps([{title: "Build", status: "done"}])], note: 'n')`) ?? [];
    expect(card).toMatchObject({ kind: "call", name: "Card", args: ['A "quoted" title', [{ kind: "call", name: "Steps" }]], named: { note: "n" } });
  });

  it("keeps a key named like the object's own inner parts as a key, and reaches nothing through it", () => {
    const [object] = parseUi('{ __proto__: "x", title: "T" }') ?? [];
    expect(Object.keys((object as UiObject).entries)).toEqual(["__proto__", "title"]);
    const [call] = parseUi('Card("T", __proto__: "x", constructor: "y", note: "n")') ?? [];
    expect(Object.keys((call as UiCall).named)).toEqual(["__proto__", "constructor", "note"]);
    expect(flattenUi('[{ __proto__: "x", title: "T" }]', newHandles())).toEqual(["- T (__proto__ x)"]);
    expect(({} as Record<string, unknown>).title).toBeUndefined();
  });

  it("answers null for text it cannot read", () => {
    expect(parseUi(`Card("open`)).toBeNull();
    expect(parseUi(`Card(#)`)).toBeNull();
  });
});

describe("flattenUi", () => {
  it("gives a card's metrics and every table row, with the links numbered", () => {
    const handles = newHandles();
    const lines = flattenUi(CARD, handles);
    expect(lines).toEqual([
      "Open pull requests:",
      "- Open: 3 (2 need you; warn)",
      "- CI: green (good)",
      "- Row 1: PR: [link 1]; What: Login: remember the device; Next: You: approve, then merge",
      "- Row 2: PR: [link 2]; What: Rate limits per key; Next: The reviewer, not you",
      "(source: GitHub, this morning)",
    ]);
    expect(addresses(handles)).toEqual(["https://github.com/acme/web/pull/20", "https://github.com/acme/api/pull/7"]);
  });

  it("reads steps and timelines as one line per entry, details and links inside them included", () => {
    const lines = flattenUi(`Card("Today", [Steps([{title: "Decide on the CLI", detail: "https://github.com/acme/cli/pull/3, CI green", status: "current"}]), Timeline([{time: "09:10", text: "Deployed"}])])`, newHandles());
    expect(lines).toEqual(["Today:", "- Decide on the CLI ([link 1], CI green; status current)", "- Deployed (time 09:10)"]);
  });

  it("keeps a block it cannot read as its raw text", () => {
    expect(flattenUi(`Card("Broken", [`, newHandles())).toEqual(["(A card bb shows; its raw text:)", 'Card("Broken", [']);
  });

  // A block nested a few thousand deep parses and then overflowed the stack while it was flattened.
  it("gives a block nested too deep to flatten as its raw text, and never throws", () => {
    const RAW = "(A card bb shows; its raw text:)";
    const shapes: [string, string, string][] = [
      ["[", '"deep"', "]"],
      ["Card(", '"deep"', ")"],
      ["{ a: ", '"deep"', " }"],
      ['Table(["h"], [[', '"deep"', "]])"],
    ];
    for (const [open, middle, close] of shapes) {
      for (const depth of [3, 1_000, 3_000, 10_000, 100_000]) {
        const source = `${open.repeat(depth)}${middle}${close.repeat(depth)}`;
        const lines = flattenUi(source, newHandles());
        // Either it was flattened, or it is given raw and whole: nothing in between, and nothing lost.
        if (lines[0] === RAW) expect(lines).toEqual([RAW, source]);
        else expect(lines.join("\n")).toContain("deep");
        if (depth === 3) expect(lines[0]).not.toBe(RAW);
        if (depth === 100_000) expect(lines[0]).toBe(RAW);
      }
    }
    // And so a whole reply with such a block in it is read.
    const deep = `${"[".repeat(5_000)}"deep"${"]".repeat(5_000)}`;
    expect(readableReply(["Before.", "", "```ui", deep, "```", "", "After."].join("\n"), newHandles())).toBe(["Before.", "", RAW, deep, "", "After."].join("\n"));
  });

  it("names a component it does not know and keeps its content", () => {
    expect(flattenUi(`Gauge("Disk", "71%")`, newHandles())).toEqual(["Gauge: Disk", "71%"]);
  });
});

describe("readableReply", () => {
  it("keeps balanced parentheses in a bare address, and leaves out a closing one or punctuation that ends the sentence", () => {
    const { text, links } = read("See https://en.example.org/wiki/Widget_(v2). Also (https://example.com/a) and https://example.com/b, done.");
    expect(links).toEqual(["https://en.example.org/wiki/Widget_(v2)", "https://example.com/a", "https://example.com/b"]);
    expect(text).toBe("See [link 1]. Also ([link 2]) and [link 3], done.");
  });

  it("keeps balanced parentheses in a Markdown link's destination, and a title out of it", () => {
    const { text, links } = read('See [the widget](https://en.example.org/wiki/Widget_(v2)) and [docs](https://example.com/a "Docs") and ![a chart](https://example.com/c_(1).png).');
    expect(links).toEqual(["https://en.example.org/wiki/Widget_(v2)", "https://example.com/a"]);
    expect(text).toBe("See the widget [link 1] and docs [link 2] and (image: a chart).");
  });

  // An OData filter once ended at its first ")", plain and in a Markdown link.
  it("keeps nested balanced parentheses in an address, bare or in a Markdown link", () => {
    const odata = "https://api.example.com/odata/People?$filter=startswith(tolower(Name),%27a%27)&$top=5";
    const { text, links } = read(`Bare: ${odata}. Linked: [the people](${odata}) and ![chart](https://example.com/c_(a_(b)).png) (${odata}).`);
    expect(links).toEqual([odata]);
    expect(text).toBe("Bare: [link 1]. Linked: the people [link 1] and (image: chart) ([link 1]).");
  });

  // A bare address once ended at the apostrophe of `'a'` inside its parentheses.
  it("keeps apostrophes inside an address's parentheses, and leaves out quotes around it", () => {
    const literal = "https://api.example.com/odata/People?$filter=startswith(tolower(Name),'a')";
    const encoded = "https://api.example.com/odata/People?$filter=startswith(tolower(Name),%27b%27)";
    const { text, links } = read(`Bare: ${literal} and ${encoded}. Quoted: '${literal}' and "${encoded}". Linked: [the people](${literal}).`);
    expect(links).toEqual([literal, encoded]);
    expect(text).toBe("Bare: [link 1] and [link 2]. Quoted: '[link 1]' and \"[link 2]\". Linked: the people [link 1].");
  });

  // A bare address once ended at the apostrophe inside `O'Connor`.
  it("keeps an apostrophe between two characters of a bare address, and leaves out the quotes around one", () => {
    const wiki = "https://en.example.org/wiki/Flannery_O'Connor";
    const { text, links } = read(`Bare: ${wiki}. Quoted: '${wiki}', and '${wiki}'.`);
    expect(links).toEqual([wiki]);
    expect(text).toBe("Bare: [link 1]. Quoted: '[link 1]', and '[link 1]'.");
  });

  it("keeps the prose, flattens the ui block and numbers every link once", () => {
    const reply = [
      "## Status",
      "",
      "Two **pull requests** are open ([the board](https://example.com/board)); see @thread:thr_abc123#msg=4.",
      "",
      "```ui",
      CARD,
      "```",
      "",
      "```sh",
      "npm test",
      "```",
      "",
      "The first is https://github.com/acme/web/pull/20.",
    ].join("\n");
    const { text, links } = read(reply);
    expect(text).toBe(
      [
        "Status",
        "",
        "Two pull requests are open (the board [link 3]); see a thread [link 4].",
        "",
        "Open pull requests:",
        "- Open: 3 (2 need you; warn)",
        "- CI: green (good)",
        "- Row 1: PR: [link 1]; What: Login: remember the device; Next: You: approve, then merge",
        "- Row 2: PR: [link 2]; What: Rate limits per key; Next: The reviewer, not you",
        "(source: GitHub, this morning)",
        "",
        "Code (sh), not to be read aloud:",
        "npm test",
        "",
        "The first is [link 1].",
      ].join("\n"),
    );
    expect(links).toEqual(["https://github.com/acme/web/pull/20", "https://github.com/acme/api/pull/7", "https://example.com/board", "bb:thread/thr_abc123#msg=4"]);
  });

  it("L-1: a link keeps its number for the session, across replies", () => {
    const handles = newHandles();
    readableReply("First https://example.com/a and https://example.com/b", handles);
    expect(readableReply("Again https://example.com/b and https://example.com/c", handles)).toBe("Again [link 2] and [link 3]");
    expect(addresses(handles)).toEqual(["https://example.com/a", "https://example.com/b", "https://example.com/c"]);
  });

  it("gives the voice no address and no thread id, only numbers", () => {
    const text = readableReply("See https://example.com/a, <https://example.com/b>, [the plan](@thread:thr_abc123) and @thread:thr_def456.", newHandles());
    expect(text).toMatch(/^See \[link \d\], \[link \d\], the plan \[link \d\] and a thread \[link \d\]\.$/);
    expect(text).not.toMatch(/https?:|thr_/);
  });

  // Each of these was once read again from every one of its characters, in the bb server's own process: seconds
  // at 50,000 characters, and four times as long for twice the length. reply.test.ts holds the longer table.
  const HOSTILE: [string, (length: number) => string][] = [
    ["a line of backticks", (length) => "`".repeat(length)],
    ["a line of tildes", (length) => "~".repeat(length)],
    ["a code fence and a word that no line end follows", (length) => `${"```"}${"a".repeat(length)}`],
    ["an address of dots that ends in a letter", (length) => `https://x/${".".repeat(length)}a`],
    ["a line of spaces", (length) => `${" ".repeat(length)}x`],
    ["a heading of spaces", (length) => `# ${" ".repeat(length)}x`],
    ...["[", "![", "<!--", "<https://x", "[a](@thread:thr_a"].map((piece): [string, (length: number) => string] => [`${JSON.stringify(piece)} over and over`, (length) => piece.repeat(Math.ceil(length / piece.length))]),
  ];

  it.each(HOSTILE)(
    "Review Focus 4: %s is read in a time that grows with its length, not with its square",
    (_name, shape) => {
      const { took, most } = growth((length) => readableReply(shape(length), newHandles()));
      expect(took).toBeLessThanOrEqual(most);
    },
    300_000,
  );

  it("drops a comment, keeps an unclosed one, and reads a link whose text is long or has brackets in it", () => {
    expect(readableReply("a <!-- one --> b <!-- two\nlines --> c <!-- open", newHandles())).toBe("a  b  c <!-- open");
    const label = "word ".repeat(100).trim();
    expect(readableReply(`[${label}](https://example.com/a) ![${label}](https://example.com/b.png)`, newHandles())).toBe(`${label} [link 1] (image: ${label})`);
    expect(readableReply("[see [1] and [2]](https://example.com/a) and [the [plan]](@thread:thr_abc123)", newHandles())).toBe("see [1] and [2] [link 2] and the [plan] [link 1]");
  });

  // Held blocks are put back where a marker of U+0000 names them. A reply that held the character could name one
  // of its own blocks as often as it liked: 5,019 characters once came back as 2,003,002.
  it("B3: a reply that holds U+0000 cannot name a held block: the character is dropped, and nothing is multiplied", () => {
    const card = `Card("${"x".repeat(1_990)}")`;
    const reply = `\`\`\`ui\n${card}\n\`\`\`\n${"\u00000\u0000".repeat(1_000)}`;
    expect(reply).toHaveLength(5_009);
    const text = readableReply(reply, newHandles());
    // The card's title and a colon, a line end, and the thousand digits that stood between the markers.
    expect(text).toHaveLength(1_990 + 1 + 1 + 1_000);
    expect(text).not.toContain("\u0000");
    expect(text.match(/x{1990}/gu)).toHaveLength(1);
    // A block is still put back where it stood, once.
    expect(readableReply("a\u0000\n```\ncode\n```\nb", newHandles())).toBe("a\nCode, not to be read aloud:\ncode\nb");
  });

  it("C-4: an empty code block is one block, and the prose after it is still prose", () => {
    const reply = ["Before.", "```js", "```", "After it, [a link](https://example.com/a).", "", `${"More prose. ".repeat(80)}The end.`].join("\n");
    const text = readableReply(reply, newHandles());
    expect(text.split("\n").slice(0, 4)).toEqual(["Before.", "Code (js), not to be read aloud:", "", "After it, a link [link 1]."]);
    // Nothing after the block was taken for code, and cut at its beginning.
    expect(text).toMatch(/The end\.$/u);
    expect(text).not.toContain("more characters");
    // A block with one line in it still ends at its closing line.
    expect(readableReply("```js\nlet a;\n```\nAfter.", newHandles())).toBe("Code (js), not to be read aloud:\nlet a;\nAfter.");
  });

  it("keeps an unclosed ui block's content", () => {
    expect(readableReply("```ui\nMetric(\"Tests\", \"281\")", newHandles())).toBe("- Tests: 281");
  });
});
