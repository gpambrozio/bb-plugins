import { describe, expect, it } from "vitest";

import { URL_MAX, linkLabel, linkTarget, threadLink } from "./links";

describe("linkTarget", () => {
  it("L-2: a web address is opened as the address it is, and shown without its scheme", () => {
    expect(linkTarget(" https://www.example.com/docs/start?tab=2#top ")).toEqual({
      kind: "web",
      url: "https://www.example.com/docs/start?tab=2#top",
      label: "example.com/docs/start?tab=2#top",
    });
    expect(linkTarget("http://example.com")).toEqual({ kind: "web", url: "http://example.com/", label: "example.com" });
  });

  it("L-2: a link to a thread is the thread, as a mention or as a mention is kept", () => {
    expect(linkTarget("@thread:thr_abc123")).toEqual({ kind: "thread", threadId: "thr_abc123" });
    expect(linkTarget(threadLink("thr_abc123"))).toEqual({ kind: "thread", threadId: "thr_abc123" });
    expect(linkTarget(threadLink("thr_abc123", "4"))).toEqual({ kind: "thread", threadId: "thr_abc123" });
  });

  it("L-2: an address that carries a user name or a password is never opened", () => {
    const refused = { error: "A link with a user name or password in it is not opened." };
    expect(linkTarget("https://me:secret@example.com/")).toEqual(refused);
    expect(linkTarget("https://me@example.com/")).toEqual(refused);
  });

  it("refuses another scheme, what is no address and an address too long, each with a sentence", () => {
    expect(linkTarget("javascript:alert(1)")).toEqual({ error: "Only web links (http or https) and bb's own links can be opened." });
    expect(linkTarget("file:///etc/passwd")).toEqual({ error: "Only web links (http or https) and bb's own links can be opened." });
    expect(linkTarget("not a link")).toEqual({ error: "That is not a link." });
    expect(linkTarget(`https://example.com/${"a".repeat(URL_MAX)}`)).toEqual({ error: "That link is too long to open." });
  });
});

describe("linkLabel", () => {
  it("cuts a long address short, and shows what is no address as it is", () => {
    const label = linkLabel(`https://example.com/${"a".repeat(200)}`);
    expect(label).toHaveLength(80);
    expect(label.endsWith("…")).toBe(true);
    expect(linkLabel("not a link")).toBe("not a link");
  });
});

describe("threadLink", () => {
  it("keeps a thread mention, with the message it points at", () => {
    expect(threadLink("thr_abc123")).toBe("bb:thread/thr_abc123");
    expect(threadLink("thr_abc123", "4")).toBe("bb:thread/thr_abc123#msg=4");
  });
});
