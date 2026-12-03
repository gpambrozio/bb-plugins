/**
 * Opening a machine's hook script in bb's own file panel from the settings page. bb's settings page has no
 * file panel (bb 0.50.1: `experimental_openFilePreview` answers false there), so the request is handed to the
 * Voice page, a plugin page with a side panel, which opens it as it mounts. One request per window, dropped
 * after `HOOK_OPEN_WAIT_MS` so a later visit to the Voice page does not open a stale one.
 */
export const HOOK_OPEN_WAIT_MS = 10_000;

export interface HookFileTarget {
  kind: "host";
  hostId: string;
  path: string;
}

export interface HookOpenWanted {
  target: HookFileTarget;
  /** The machine's name, for a note if bb cannot open it there either. */
  machine: string;
  at: number;
}

export interface HookOpenRequest {
  readonly wanted: HookOpenWanted | null;
  ask(target: HookFileTarget, machine: string): void;
  /** The request still fresh, taken off the queue; null when there is none. */
  take(): HookOpenWanted | null;
  subscribe(listener: () => void): () => void;
}

export function makeHookOpenRequest(now: () => number = Date.now): HookOpenRequest {
  let wanted: HookOpenWanted | null = null;
  const listeners = new Set<() => void>();
  const changed = () => {
    for (const listener of listeners) listener();
  };
  return {
    get wanted() {
      return wanted;
    },
    ask(target, machine) {
      wanted = { target, machine, at: now() };
      changed();
    },
    take() {
      const taken = wanted;
      if (taken === null) return null;
      wanted = null;
      changed();
      return now() - taken.at <= HOOK_OPEN_WAIT_MS ? taken : null;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export const hookOpen = makeHookOpenRequest();

/** The id of Voice Pilot's hook editor (`app/hook-editor.tsx`), the file opener Open the script names. */
export const HOOK_EDITOR_ID = "hook-editor";

/**
 * Where each opened script is. bb may not pass the machine to the editor, and the name is for its messages. The
 * same home-relative script has the same path on two machines, so the name is kept by machine and path: kept by
 * path alone, A's editor once said "on B" while it saved to A (astra review pass 2, finding 20).
 */
const opened = new Map<string, string>();
/** The machines a script at each path was opened on, for an editor bb did not tell its machine. */
const hostsAt = new Map<string, Set<string>>();

const key = (hostId: string, path: string) => `${hostId}\u0000${path}`;

/** Notes the machine of a script being opened, for its editor. */
export function rememberEditorMachine(target: HookFileTarget, machine: string): void {
  opened.set(key(target.hostId, target.path), machine);
  const hosts = hostsAt.get(target.path) ?? new Set<string>();
  hosts.add(target.hostId);
  hostsAt.set(target.path, hosts);
}

/**
 * The machine an editor saves to and its name: `hostId` (bb's word for where the file is), or, when bb did not
 * say, the one machine a script at `path` was opened on. A path opened on more than one machine is `ambiguous`:
 * following the last one opened once moved a tab's loads and saves to another machine (astra review pass 3,
 * finding 20). The editor takes its answer once, as it opens, and keeps it.
 */
export function editorMachine(path: string, hostId: string | null = null): { hostId: string; machine: string } | { ambiguous: true } | undefined {
  let host = hostId;
  if (host === null) {
    const hosts = [...(hostsAt.get(path) ?? [])];
    if (hosts.length > 1) return { ambiguous: true };
    host = hosts[0] ?? null;
  }
  if (host === null) return undefined;
  return { hostId: host, machine: opened.get(key(host, path)) ?? "its machine" };
}

/** Opens a hook script in Voice Pilot's editor, in the file panel of the surface `open` belongs to. */
export function openHookEditor(open: (options: { target: HookFileTarget; location: null; opener: string }) => boolean, target: HookFileTarget, machine: string): boolean {
  rememberEditorMachine(target, machine);
  return open({ target, location: null, opener: HOOK_EDITOR_ID });
}

/** What to say when bb could not open the script, so the owner can find it. */
export function hookOpenFailed(wanted: Pick<HookOpenWanted, "target" | "machine">): string {
  return `bb could not open the hook script. It is ${wanted.target.path} on ${wanted.machine}.`;
}
