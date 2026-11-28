// The toolbar toggle's sticky answer: "my new threads start in Code Mode". One boolean in the plugin's
// key-value store, kept in memory: the dispatch hook reads it under bb's server-wide dispatch lock, so it
// must not cost a storage read per send. It sits beside the project switches (shared/config.ts) and
// never changes them; the dispatch hook applies it only to a thread a person starts from the app.
export const TOGGLE_KEY = "newThreadsToggle";

export interface ToggleStoreDeps {
  kv: { get<T>(key: string): Promise<T | undefined>; set(key: string, value: unknown): Promise<void> };
  /** The toggle changed: tell every window. */
  changed(): void;
}

export function createToggleStore(deps: ToggleStoreDeps) {
  let cached: boolean | null = null;
  let loading: Promise<boolean> | null = null;
  /** Writes in order, each over the one before. */
  let writes: Promise<unknown> = Promise.resolve();

  function get(): Promise<boolean> {
    if (cached !== null) return Promise.resolve(cached);
    loading ??= deps.kv
      .get<unknown>(TOGGLE_KEY)
      .then((stored) => (cached = stored === true))
      .finally(() => {
        loading = null;
      });
    return loading;
  }

  function set(on: boolean): Promise<boolean> {
    const next = writes.then(async () => {
      await deps.kv.set(TOGGLE_KEY, on);
      cached = on;
      deps.changed();
      return on;
    });
    writes = next.catch(() => undefined);
    return next;
  }

  return { get, set };
}

export type ToggleStore = ReturnType<typeof createToggleStore>;
