import { describe, expect, it, vi } from "vitest";

import { createToggleStore, TOGGLE_KEY } from "./toggle-store";

function memoryKv(initial: Record<string, unknown> = {}) {
  const values = new Map(Object.entries(initial));
  const reads: string[] = [];
  const kv = {
    get: async <T,>(key: string): Promise<T | undefined> => {
      reads.push(key);
      return values.get(key) as T | undefined;
    },
    set: async (key: string, value: unknown) => {
      values.set(key, value);
    },
  };
  return { kv, values, reads };
}

describe("the toggle store", () => {
  it("is off until it is turned on", async () => {
    const { kv } = memoryKv();
    expect(await createToggleStore({ kv, changed: () => undefined }).get()).toBe(false);
  });

  it("keeps what was saved, and reads storage once", async () => {
    const { kv, reads } = memoryKv({ [TOGGLE_KEY]: true });
    const store = createToggleStore({ kv, changed: () => undefined });
    expect(await store.get()).toBe(true);
    expect(await store.get()).toBe(true);
    expect(reads).toHaveLength(1);
  });

  it("saves a change, answers it from memory, and tells the app", async () => {
    const { kv, values } = memoryKv();
    const changed = vi.fn();
    const store = createToggleStore({ kv, changed });
    expect(await store.set(true)).toBe(true);
    expect(values.get(TOGGLE_KEY)).toBe(true);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(await store.get()).toBe(true);
    await store.set(false);
    expect(await store.get()).toBe(false);
  });

  it("reads anything but true as off", async () => {
    const { kv } = memoryKv({ [TOGGLE_KEY]: "yes" });
    expect(await createToggleStore({ kv, changed: () => undefined }).get()).toBe(false);
  });
});
