import { describe, expect, it } from "vitest";

import { growth } from "../testing/growth";
import { scrub, scrubText } from "./scrub";

describe("scrubbing a text for the log (D-3)", () => {
  it("keeps nothing credential-shaped", () => {
    expect(scrub("Authorization: Bearer abc.def-ghi")).toBe("Authorization: [redacted]");
    expect(scrub("key sk-proj-ABCDEFGHIJKLMNOP and ek_123abc")).toBe("key sk-[redacted] and ek_[redacted]");
    expect(scrub("token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig")).toBe("token [jwt]");
    expect(scrub("ghp_0123456789abcdefghijABCDEFGHIJ and xoxb-0123456789-abcdef")).toBe("ghp_[redacted] and xoxb-[redacted]");
    expect(scrub('PASSWORD="hunter two" and api_key=abc123 and password: s3cret')).toBe("PASSWORD=[redacted] and api_key=[redacted] and password: [redacted]");
    expect(scrub("https://example.com/x?access_token=abc123&page=2")).toBe("https://example.com/x?access_token=[redacted]&page=2");
  });

  it("leaves ordinary talk as it is", () => {
    const talk = "What is going on? The login test passed, and the token bucket change is still open.";
    expect(scrub(talk)).toBe(talk);
    expect(scrubText(talk)).toBe(talk);
  });

  // A browser capture lists headers as name/value records: a record whose name is a credential's loses its value.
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

  // A credential header's value is taken whole, quoted or not, and anything under a credential-named key goes,
  // whatever it holds.
  it("keeps no cookie, quoted or not, in text or under a key of structured data", () => {
    expect(scrub('Set-Cookie: "session=c00k1e-a; Path=/; HttpOnly"')).toBe("Set-Cookie: [redacted]");
    expect(scrub("set-cookie: 'sid=c00k1e-b'")).toBe("set-cookie: [redacted]");
    expect(scrub(`curl -H "Cookie: session=c00k1e-c" -H 'X-Api-Key: c00k1e-d' https://example.com/x`)).toBe(
      `curl -H "Cookie: [redacted]" -H 'X-Api-Key: [redacted]' https://example.com/x`,
    );
    expect(scrub('log: \\"Cookie: session=c00k1e-e\\" sent')).toBe('log: \\"Cookie: [redacted]\\" sent');
    expect(scrub('{"headers":{"Cookie":"session=c00k1e-f"')).not.toContain("c00k1e");
    const headers = { Cookie: "session=c00k1e-g", "set-cookie": ["a=c00k1e-h", "b=c00k1e-i"], "X-Auth-Token": { value: "c00k1e-j" }, Host: "example.com" };
    const structured = scrubText(JSON.stringify({ headers }));
    expect(structured).not.toContain("c00k1e");
    expect(structured).toContain("example.com");
  });

  // A credential header's whole value goes, whatever its scheme or case, and so does a Basic credential written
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

  it("reads a secret's name whatever stands around its marking word, within the room a name gets", () => {
    expect(scrub("MY_SERVICE_ACCESS_TOKEN_FOR_STAGING=abc123")).toBe("MY_SERVICE_ACCESS_TOKEN_FOR_STAGING=[redacted]");
    expect(scrub("X-Upstream-Service-Auth-Token-V2: abc123")).toBe("X-Upstream-Service-Auth-Token-V2: [redacted]");
  });

  it("still scrubs a capture it does not reach as data, by the text rules", () => {
    const buried = `${"{".repeat(5_000)} {"password":"hunter2","note":"kept"}`;
    const scrubbed = scrubText(buried);
    expect(scrubbed).not.toContain("hunter2");
    expect(scrubbed).toContain("kept");
  });

  // The server scrubs in its own process, and a text may be anyone's: the time must grow in step with the length.
  // Before names had a limit, six thousand characters of "x-a-token-" took half a minute. The time compared is the
  // processor's (`growth`); the timeout is by the clock, and long, because a busy machine makes the test wait.
  it.each<[string]>([
    ["x-a-token-"],
    ["a-"],
    ["--a-token-"],
    ["token-"],
    ['"x-a-token-'],
    ["a."],
    ["{"],
    ['[{"token":"'],
    ["https://a:b"],
    ['password: "x '],
    ["eyJaaaaaaaaaaa."],
    ["Cookie: a\n"],
  ])(
    "takes time in step with the length of a text made of %j",
    (unit) => {
      const { took, most } = growth((length) => scrubText(unit.repeat(Math.ceil(length / unit.length))));
      expect(took).toBeLessThanOrEqual(most);
    },
    300_000,
  );
});
