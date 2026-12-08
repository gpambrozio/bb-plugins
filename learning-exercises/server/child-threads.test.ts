/**
 * A session started by hand in a child (sub-agent) thread runs only in a fork of it (issue #123). bb 0.50.1
 * sends a child's parent a needs-attention notice for every `bb.ui.requestInput` card in the child
 * (get-bb/bb#7729), which invites the parent's agent (a first mate, an orchestrator) to answer or cancel the
 * learner's exercise; bb never notifies for a fork, whatever its parent.
 */
import { describe, expect, it } from "vitest";

import { LearningApi } from "./api";
import { OfferEngine } from "./offers";
import { forkOnly } from "./policy";
import { FORK_ONLY_NO_FORK, SessionError, SessionService } from "./sessions";
import { FakePorts, thread } from "./testing/fake-ports";
import { memoryStore, settingsWith } from "./testing/store";

const PARENT = "thr_mate";
const CHILD = "thr_crew";

function setup(settings: Record<string, unknown> = {}) {
  const ports = new FakePorts();
  ports.threads.set(PARENT, thread({ id: PARENT }));
  ports.threads.set(CHILD, thread({ id: CHILD, parentThreadId: PARENT, originPluginId: "firstmate-crew" }));
  const store = memoryStore();
  const read = () => settingsWith(settings);
  const offers = new OfferEngine({ ports, store, settings: read });
  const sessions = new SessionService(ports, store, read);
  const api = new LearningApi({ ports, store, offers, sessions, settings: read });
  const start = (mode?: "here" | "auto") => sessions.start({ sourceThreadId: CHILD, topic: '"Add median"', trigger: "manual", refs: {}, offerId: null, mode });
  return { ports, store, sessions, api, start };
}

describe("forkOnly", () => {
  it("is every child thread, and no top-level one", () => {
    expect(forkOnly({ parentThreadId: PARENT })).toBe(true);
    expect(forkOnly({ parentThreadId: null })).toBe(false);
  });
});

describe("a session started by hand in a child thread", () => {
  it("runs in a fork, and nothing is sent to the child", async () => {
    const { start, ports, store } = setup();
    const started = await start();
    expect(started.mode).toBe("fork");
    expect(ports.forks).toEqual([expect.objectContaining({ sourceThreadId: CHILD })]);
    expect(ports.sends).toEqual([]);
    expect(store.session(started.sessionId)).toMatchObject({ mode: "fork", sourceThreadId: CHILD, threadId: started.threadId });
  });

  it("runs in a fork even when the settings say the work thread", async () => {
    const { start, ports } = setup({ sessionLocation: "here" });
    const started = await start();
    expect(started.mode).toBe("fork");
    expect(ports.sends).toEqual([]);
  });

  it("is refused when the provider cannot fork, and leaves nothing behind", async () => {
    const { start, ports, store } = setup();
    ports.threads.set(CHILD, thread({ id: CHILD, parentThreadId: PARENT, providerId: "acp-cursor" }));
    await expect(start()).rejects.toThrow(FORK_ONLY_NO_FORK);
    expect(ports.sends).toEqual([]);
    expect(store.openSessionFrom(CHILD)).toBeNull();
  });

  it("is refused when the fork fails, instead of falling back to the child itself", async () => {
    const { start, ports, store } = setup();
    ports.forkFails = true;
    const error = await start().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(SessionError);
    expect(String(error)).toContain("Could not start the session in a side thread: fork refused");
    expect(ports.sends).toEqual([]);
    expect(store.openSessionFrom(CHILD)).toBeNull();
    // Nothing is left open: Start works again once the fork does.
    ports.forkFails = false;
    await expect(start()).resolves.toMatchObject({ mode: "fork" });
  });

  it("refuses Run it in this thread", async () => {
    const { start, ports, store } = setup();
    await expect(start("here")).rejects.toThrow("runs only in a side thread");
    expect(ports.forks).toEqual([]);
    expect(ports.sends).toEqual([]);
    expect(store.openSessionFrom(CHILD)).toBeNull();
  });

  it("a top-level thread still runs here when asked, and falls back to here when the fork fails", async () => {
    const { sessions, ports } = setup();
    const here = await sessions.start({ sourceThreadId: PARENT, topic: "x", trigger: "manual", refs: {}, offerId: null, mode: "here" });
    expect(here).toMatchObject({ mode: "here", threadId: PARENT });
    await sessions.finishFromUser(here.sessionId);
    ports.forkFails = true;
    await expect(sessions.start({ sourceThreadId: PARENT, topic: "y", trigger: "manual", refs: {}, offerId: null })).resolves.toMatchObject({ mode: "here" });
  });
});

describe("the view of a child thread", () => {
  it("offers Start in a side thread only, even when the settings say the work thread", async () => {
    const { api } = setup({ sessionLocation: "here" });
    expect(await api.threadView({ threadId: CHILD })).toMatchObject({ eligible: false, canStart: true, sessionWhere: "fork", forkOnly: true, startNote: null });
  });

  it("has no Start, and says why, when the provider cannot fork", async () => {
    const { api, ports } = setup();
    ports.threads.set(CHILD, thread({ id: CHILD, parentThreadId: PARENT, providerId: "acp-cursor" }));
    expect(await api.threadView({ threadId: CHILD })).toMatchObject({ canStart: false, forkOnly: true, startNote: FORK_ONLY_NO_FORK });
  });

  it("a top-level thread is not fork-only and keeps the setting", async () => {
    const { api, ports } = setup({ sessionLocation: "here" });
    expect(await api.threadView({ threadId: PARENT })).toMatchObject({ canStart: true, sessionWhere: "here", forkOnly: false, startNote: null });
    ports.threads.set(PARENT, thread({ id: PARENT, providerId: "acp-cursor" }));
    expect(await api.threadView({ threadId: PARENT })).toMatchObject({ canStart: true, sessionWhere: "here", startNote: null });
  });
});
