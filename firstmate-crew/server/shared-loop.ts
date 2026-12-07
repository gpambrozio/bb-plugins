/**
 * One loop shared by everyone holding it: it starts with the first holder and stops when the last one lets
 * go. The board and every crewmate's header row are separate watched reads that need the same periodic
 * refresh; each watch holds this loop, so the fleet is re-read once a period however many are open.
 */
export function sharedLoop(run: (signal: AbortSignal) => Promise<void>, onError: (error: unknown) => void) {
  let holders = 0;
  let running: AbortController | null = null;
  /** Holds the loop until `signal` aborts; resolves then. */
  return function hold(signal: AbortSignal): Promise<void> {
    if (signal.aborted) return Promise.resolve();
    holders += 1;
    if (running === null) {
      const controller = new AbortController();
      running = controller;
      run(controller.signal).catch(onError);
    }
    return new Promise<void>((resolve) => {
      signal.addEventListener(
        "abort",
        () => {
          holders -= 1;
          if (holders === 0 && running !== null) {
            running.abort();
            running = null;
          }
          resolve();
        },
        { once: true },
      );
    });
  };
}
