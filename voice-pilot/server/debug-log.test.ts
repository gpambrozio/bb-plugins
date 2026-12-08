import { describe, expect, it } from "vitest";

import { DEBUG_MAX_ENTRIES, DEBUG_MAX_TEXT, type DebugEntry, DebugLog, scrub, scrubText } from "./debug-log";

describe("the debug log", () => {
  it("numbers and times each entry, in order", () => {
    let now = 1_000;
    const log = new DebugLog("vp_1", 1_000, () => now);
    log.add("session", "Listening started");
    now = 1_500;
    log.add("heard", "The user said", "Hold it for now.");
    expect(log.page(0).entries).toEqual([
      { seq: 1, at: 1_000, kind: "session", title: "Listening started" },
      { seq: 2, at: 1_500, kind: "heard", title: "The user said", text: "Hold it for now." },
    ]);
    expect(log.page(1).entries.map((entry) => entry.seq)).toEqual([2]);
  });

  it("drops the oldest entries past the cap, but keeps the briefing", () => {
    const log = new DebugLog("vp_1", 0, () => 0);
    log.add("briefing", "Standing instructions", "Be brief.");
    for (let i = 0; i < DEBUG_MAX_ENTRIES + 5; i += 1) log.add("turn", `Turn ${i}`);
    const all = [];
    for (let after = 0, page = log.page(0); ; page = log.page(after)) {
      all.push(...page.entries);
      after = page.entries.at(-1)?.seq ?? after;
      if (!page.more) break;
    }
    expect(all).toHaveLength(DEBUG_MAX_ENTRIES);
    expect(all[0]?.kind).toBe("briefing");
    expect(all[1]?.title).toBe("Turn 6");
    expect(log.page(0).dropped).toBe(6);
    // The briefing is seq 1, the turns from 2: the first six turns went.
    expect(log.page(0).keptFrom).toEqual({ briefing: 1, other: 8 });
  });

  it("cuts a very long text and says by how much", () => {
    const log = new DebugLog("vp_1", 0, () => 0);
    log.add("context", "A brief", "x".repeat(DEBUG_MAX_TEXT + 10));
    expect(log.page(0).entries[0]?.text?.endsWith("… (10 more characters cut)")).toBe(true);
  });

  it("keeps nothing credential-shaped", () => {
    expect(scrub("Authorization: Bearer abc.def-ghi")).toBe("Authorization: [redacted]");
    expect(scrub("key sk-proj-ABCDEFGHIJKLMNOP and ek_123abc")).toBe("key sk-[redacted] and ek_[redacted]");
    expect(scrub("token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig")).toBe("token [jwt]");
    const log = new DebugLog("vp_1", 0, () => 0);
    log.add("error", "Refused with Bearer abc123", "sk-live-0123456789abcdef");
    expect(JSON.stringify(log.page(0))).not.toMatch(/abc123|0123456789abcdef/u);
  });

  // Astra review pass 6, finding 26: a browser capture lists headers as name/value records, and a "Cookie" record's
  // value was kept: each key was looked at alone. A record whose name is a credential's loses its value.
  it("keeps no value of a name/value record named for a credential, structured or printed", () => {
    const har = {
      request: {
        headers: [
          { name: "Cookie", value: "session=rec0rd-a" },
          { name: "Accept", value: "*/*" },
          { value: "Bearer rec0rd-b", name: "authorization" },
        ],
        cookies: [{ name: "sid", value: "rec0rd-c" }],
        queryString: [{ name: "api_key", value: "rec0rd-d" }],
      },
    };
    const structured = scrubText(JSON.stringify(har));
    expect(structured).not.toContain("rec0rd");
    expect(structured).toContain("*/*");
    // Cut short, so no longer JSON: the text rules catch the record either way round.
    const printed = scrub(`${JSON.stringify(har).slice(0, -12)}`);
    expect(printed).not.toContain("rec0rd-a");
    expect(printed).not.toContain("rec0rd-b");
  });

  // Astra review pass 5, finding 26: a quoted Set-Cookie value ended the header's match at its first quote, and a
  // JSON "Cookie" field was no secret-named field. A credential header's value is taken whole, quoted or not, and
  // anything under a credential-named key goes, whatever it holds.
  it("keeps no value under a secret-named key, whatever its JSON type (astra review 2, pass 1, finding 7)", () => {
    const structured = scrubText(JSON.stringify({ user: "sam", password: 482915, db_password: 7731, api_key: 90210123, token: true, secret: null, card: { passwd: 4417 } }));
    for (const value of ["482915", "7731", "90210123", "4417"]) expect(structured).not.toContain(value);
    expect(JSON.parse(structured)).toMatchObject({ user: "sam", password: "[redacted]", token: "[redacted]", secret: null });
    // Inside a reply's text, as a tool's answer carries it.
    const embedded = scrubText(`Here is the config: {"password": 482915, "port": 8080}`);
    expect(embedded).not.toContain("482915");
    expect(embedded).toContain("8080");
  });

  it("keeps no value under a secret-named key in an entry's title either (astra review 2, pass 2, finding 7)", () => {
    const kept: DebugEntry[] = [];
    const sink = { begin: () => {}, append: (_id: string, entry: DebugEntry) => kept.push(entry), drop: () => {}, end: () => {} };
    const log = new DebugLog("s", 0, () => 0, sink);
    const answer = `"{"password": 482915, "port": 8080}"`;
    log.add("question", `Answered "Fix the login test": ${answer}`, answer);
    const [entry] = log.page(0).entries;
    expect(entry?.title).not.toContain("482915");
    expect(entry?.title).toContain("8080");
    expect(entry?.text).not.toContain("482915");
    expect(kept[0]?.title).not.toContain("482915");
  });

  it("keeps no cookie, quoted or not, in text or under a key of structured data", () => {
    expect(scrub('Set-Cookie: "session=c00k1e-a; Path=/; HttpOnly"')).toBe("Set-Cookie: [redacted]");
    expect(scrub("set-cookie: 'sid=c00k1e-b'")).toBe("set-cookie: [redacted]");
    expect(scrub(`curl -H "Cookie: session=c00k1e-c" -H 'X-Api-Key: c00k1e-d' https://example.com/x`)).toBe(`curl -H "Cookie: [redacted]" -H 'X-Api-Key: [redacted]' https://example.com/x`);
    expect(scrub('log: \\"Cookie: session=c00k1e-e\\" sent')).toBe('log: \\"Cookie: [redacted]\\" sent');
    expect(scrub('{"headers":{"Cookie":"session=c00k1e-f"')).not.toContain("c00k1e");
    const structured = scrubText(JSON.stringify({ headers: { Cookie: "session=c00k1e-g", "set-cookie": ["a=c00k1e-h", "b=c00k1e-i"], "X-Auth-Token": { value: "c00k1e-j" }, Host: "example.com" } }));
    expect(structured).not.toContain("c00k1e");
    expect(structured).toContain("example.com");
  });

  // Astra review pass 4, finding 26: the header rule knew only Bearer, so a Basic credential was kept. A
  // credential header's whole value goes, whatever its scheme or case, and so does a Basic credential written
  // into a URL or a curl command.
  it("keeps no credential header's value, whatever its scheme or case, nor a URL's or curl's password", () => {
    expect(scrub("Authorization: Basic dXNlcjpwYXNz")).toBe("Authorization: [redacted]");
    expect(scrub("authorization: basic dXNlcjpwYXNz\nHost: example.com")).toBe("authorization: [redacted]\nHost: example.com");
    expect(scrub("AUTHORIZATION: bearer abc.def")).toBe("AUTHORIZATION: [redacted]");
    expect(scrub('curl -H "Authorization: Digest username=x, response=abc" https://x')).toBe('curl -H "Authorization: [redacted]" https://x');
    expect(scrub("Proxy-Authorization: NTLM TlRMTVNTUAAB")).toBe("Proxy-Authorization: [redacted]");
    expect(scrub("Cookie: session=abc; csrftoken=def")).toBe("Cookie: [redacted]");
    expect(scrub("curl -u alice:s3cret https://example.com")).toBe("curl -u [redacted] https://example.com");
    expect(scrub("https://alice:s3cret@example.com/x")).toBe("https://alice:[redacted]@example.com/x");
    // Inside a JSON string, the header ends at its escaped line break.
    expect(scrubText('{"log":"GET /\\nAuthorization: Basic Zm9vOmJhcg==\\nHost: a"}')).not.toContain("Zm9vOmJhcg");
    expect(scrub("We like cookies, the chocolate ones.")).toBe("We like cookies, the chocolate ones.");
  });
});
