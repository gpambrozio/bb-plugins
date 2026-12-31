import { describe, expect, it } from "vitest";

import { threadLink } from "./links";

describe("threadLink", () => {
  it("keeps a thread mention, with the message it points at", () => {
    expect(threadLink("thr_abc123")).toBe("bb:thread/thr_abc123");
    expect(threadLink("thr_abc123", "4")).toBe("bb:thread/thr_abc123#msg=4");
  });
});
