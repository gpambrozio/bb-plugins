import { describe, expect, it, vi } from "vitest";

import { CHOICES_KEY, createToggleStore, LEGACY_TOGGLE_KEY } from "./toggle-store";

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

const log = { warn: () => undefined };

describe("the toggle store", () => {
  it("has no choices until the owner makes one", async () => {
    const { kv } = memoryKv();
    expect(await createToggleStore({ kv, changed: () => undefined, log }).get()).toEqual({ projectNames: {}, allProjects: false });
  });

  it("remembers a choice per project name, answers from memory, and tells the app", async () => {
    const { kv, values, reads } = memoryKv();
    const changed = vi.fn();
    const store = createToggleStore({ kv, changed, log });
    await store.set("SurfTracker", false);
    await store.set("Acme Web", true);
    expect(values.get(CHOICES_KEY)).toEqual({ projectNames: { SurfTracker: false, "Acme Web": true } });
    expect(changed).toHaveBeenCalledTimes(2);
    expect(await store.get()).toEqual({ projectNames: { SurfTracker: false, "Acme Web": true }, allProjects: false });
    expect(reads.filter((key) => key === CHOICES_KEY)).toHaveLength(1);
  });

  it.each([true, false])("answers a read made while a write to %s is pending with that write (review pass 1, finding 1)", async (on) => {
    const values = new Map<string, unknown>([[CHOICES_KEY, { projectNames: { SurfTracker: !on } }]]);
    let finishWrite!: () => void;
    const kv = {
      get: async <T,>(key: string) => values.get(key) as T | undefined,
      set: (key: string, value: unknown) =>
        new Promise<void>((resolve) => {
          finishWrite = () => {
            values.set(key, value);
            resolve();
          };
        }),
    };
    const store = createToggleStore({ kv, changed: () => undefined, log });
    expect((await store.get()).projectNames.SurfTracker).toBe(!on);
    const writing = store.set("SurfTracker", on);
    const read = store.get();
    await new Promise((resolve) => setTimeout(resolve, 0));
    finishWrite();
    expect((await read).projectNames.SurfTracker).toBe(on);
    await writing;
  });

  it("reads the pre-release switch for every project as allProjects, and leaves it in place", async () => {
    const { kv, values } = memoryKv({ [LEGACY_TOGGLE_KEY]: true });
    const store = createToggleStore({ kv, changed: () => undefined, log });
    expect(await store.get()).toEqual({ projectNames: {}, allProjects: true });
    await store.set("SurfTracker", false);
    expect(await store.get()).toEqual({ projectNames: { SurfTracker: false }, allProjects: true });
    expect(values.get(LEGACY_TOGGLE_KEY)).toBe(true);
  });

  it("starts over, with a warning, from choices it can't read", async () => {
    const { kv } = memoryKv({ [CHOICES_KEY]: "nonsense", [LEGACY_TOGGLE_KEY]: "yes" });
    const warn = vi.fn();
    expect(await createToggleStore({ kv, changed: () => undefined, log: { warn } }).get()).toEqual({ projectNames: {}, allProjects: false });
    expect(warn).toHaveBeenCalled();
  });
});
