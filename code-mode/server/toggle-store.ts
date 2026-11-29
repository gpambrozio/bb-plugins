// The toolbar toggle's choices (shared/choices.ts), one row in the plugin's key-value store, kept in
// memory: the dispatch hook reads them under bb's server-wide dispatch lock, so they must not cost a
// storage read per send. They sit beside the project switches and never change them.
//
// A pre-release build (edd6750) stored one boolean for every project under LEGACY_TOGGLE_KEY; it is
// read once, as `allProjects`, and left where it is.
import { z } from "zod";

import { choicesSchema, type Choices } from "../shared/choices";

export const CHOICES_KEY = "toggleChoices";
export const LEGACY_TOGGLE_KEY = "newThreadsToggle";

const storedSchema = z.object({ projectNames: z.record(z.string(), z.boolean()) });

export interface ToggleStoreDeps {
  kv: { get<T>(key: string): Promise<T | undefined>; set(key: string, value: unknown): Promise<void> };
  /** The choices changed: tell every window. */
  changed(): void;
  log: { warn(message: string): void };
}

export function createToggleStore(deps: ToggleStoreDeps) {
  let cached: Choices | null = null;
  let loading: Promise<Choices> | null = null;
  /** Writes in order, each over the one before. */
  let writes: Promise<unknown> = Promise.resolve();

  async function load(): Promise<Choices> {
    const [stored, legacy] = await Promise.all([deps.kv.get<unknown>(CHOICES_KEY), deps.kv.get<unknown>(LEGACY_TOGGLE_KEY)]);
    const parsed = stored === undefined ? null : storedSchema.safeParse(stored);
    if (parsed && !parsed.success) deps.log.warn("Code Mode's toolbar choices could not be read; every project follows its default until they are set again.");
    return choicesSchema.parse({ projectNames: parsed?.success ? parsed.data.projectNames : {}, allProjects: legacy === true });
  }

  /** The cached choices, loading them once; does not wait for writes (the writes themselves use it). */
  function read(): Promise<Choices> {
    if (cached) return Promise.resolve(cached);
    loading ??= load()
      .then((choices) => (cached = choices))
      .finally(() => {
        loading = null;
      });
    return loading;
  }

  /**
   * The choices, after every write already asked for has landed: the dispatch hook reads this, and a send
   * that reaches it while a click's write is still pending must see that click (review pass 1, finding 1).
   */
  async function get(): Promise<Choices> {
    await writes;
    return read();
  }

  /** Remembers the owner's choice for one project name. */
  function set(projectName: string, on: boolean): Promise<Choices> {
    const next = writes.then(async () => {
      const current = await read();
      const updated: Choices = { ...current, projectNames: { ...current.projectNames, [projectName]: on } };
      await deps.kv.set(CHOICES_KEY, { projectNames: updated.projectNames });
      cached = updated;
      deps.changed();
      return updated;
    });
    writes = next.catch(() => undefined);
    return next;
  }

  return { get, set };
}

export type ToggleStore = ReturnType<typeof createToggleStore>;

