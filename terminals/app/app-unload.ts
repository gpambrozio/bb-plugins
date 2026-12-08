/**
 * What must happen when bb drops this copy of the plugin's app (a reload or
 * the plugin turned off), kept apart from the code that needs it.
 *
 * The overlay that notices the drop (`TerminalsLifetime` in app.tsx) loads at
 * startup; the terminals it has to let go of live in app/live-terminals.ts,
 * which pulls in xterm and loads with the page's own chunk. Importing that
 * module from app.tsx would put xterm back in the startup bundle, so
 * live-terminals.ts registers its clean-up here instead when it loads. A window
 * that never loaded the page has no terminals and nothing to run.
 */
const cleanups = new Set<() => void>();

/** Runs `cleanup` when this copy of the app is dropped. Registering the same function twice runs it once. */
export function onAppUnload(cleanup: () => void): void {
  cleanups.add(cleanup);
}

/** Runs every registered clean-up; the lifetime overlay calls it as it unmounts. */
export function runAppUnload(): void {
  for (const cleanup of cleanups) cleanup();
}
