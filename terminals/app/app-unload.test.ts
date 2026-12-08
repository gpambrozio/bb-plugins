import { describe, expect, it, vi } from "vitest";

import { onAppUnload, runAppUnload } from "./app-unload";

describe("app unload", () => {
  it("runs each registered clean-up once per unload, however often it was registered", () => {
    const cleanup = vi.fn();
    onAppUnload(cleanup);
    onAppUnload(cleanup);
    runAppUnload();
    expect(cleanup).toHaveBeenCalledTimes(1);
  });
});
