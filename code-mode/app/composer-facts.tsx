// What the Send-menu rows and the toolbar toggle need to know about the new thread's project and
// machine, kept where the rows' synchronous `disabled` checks can read it. bb asks a row's `disabled`
// with only the composer, so a contribution drawn in the new-thread composer (ComposerFacts, which draws
// nothing) loads Code Mode's switches, the toolbar toggle, each machine's wrapper status, and the
// machines' and projects' names, and keeps them here. The toggle re-renders on a change
// (useComposerFacts); the rows read the latest when bb asks.
import { experimental_useRpcQuery, useSdk } from "@get-bb/plugin-sdk/app";
import { useEffect, useSyncExternalStore } from "react";

import type { Config } from "../shared/config";
import { rpcContract } from "../shared/contract";

export interface ComposerFactsState {
  config: Config | null;
  /** The toolbar toggle: the threads you start from the app start in Code Mode. Null until loaded. */
  toggle: boolean | null;
  /** Each machine checked since the plugin loaded. */
  statuses: Readonly<Record<string, { ok: boolean; message: string }>>;
  hostNames: Readonly<Record<string, string>>;
  projectNames: Readonly<Record<string, string>>;
}

const EMPTY: ComposerFactsState = { config: null, toggle: null, statuses: {}, hostNames: {}, projectNames: {} };
let current: ComposerFactsState = EMPTY;
const listeners = new Set<() => void>();

export function composerFacts(): ComposerFactsState {
  return current;
}

function publish(next: ComposerFactsState): void {
  current = next;
  for (const listener of listeners) listener();
}

export function setComposerFacts(update: Partial<ComposerFactsState>): void {
  publish({ ...current, ...update });
}

export function resetComposerFacts(): void {
  publish(EMPTY);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The facts, re-rendering the caller when they change. */
export function useComposerFacts(): ComposerFactsState {
  return useSyncExternalStore(subscribe, composerFacts);
}

export function ComposerFacts() {
  const sdk = useSdk();
  const config = experimental_useRpcQuery({ contract: rpcContract, method: "config.get", input: {} });
  const statuses = experimental_useRpcQuery({ contract: rpcContract, method: "hosts.status", input: {} });
  const toggle = experimental_useRpcQuery({ contract: rpcContract, method: "toggle.get", input: {} });

  useEffect(() => {
    if (config.data) setComposerFacts({ config: config.data });
  }, [config.data]);
  useEffect(() => {
    if (statuses.data) setComposerFacts({ statuses: statuses.data });
  }, [statuses.data]);
  useEffect(() => {
    if (toggle.data) setComposerFacts({ toggle: toggle.data.on });
  }, [toggle.data]);
  useEffect(() => {
    let live = true;
    void Promise.all([sdk.hosts.list(), sdk.projects.list({ includePersonal: true })])
      .then(([hosts, projects]) => {
        if (!live) return;
        setComposerFacts({
          hostNames: Object.fromEntries(hosts.map((host) => [host.id, host.name])),
          projectNames: Object.fromEntries(projects.map((project) => [project.id, project.name])),
        });
      })
      // Without names a row says "this machine" and offers no opt-out; the dispatch hook still decides.
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [sdk]);
  return null;
}
