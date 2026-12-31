import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { afterEach, describe, expect, it } from "vitest";

import { NotDone } from "./run";
import { sdkActions } from "./sdk-port";

type SdkStubs = NonNullable<NonNullable<Parameters<typeof createFakePluginHost>[0]>["sdk"]>;

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
  for (const each of cleanup.splice(0)) await each();
});

function load(sdk: SdkStubs) {
  const host = createFakePluginHost({ pluginId: "voice-pilot", sdk });
  cleanup.push(() => host.harness.lifecycle.dispose());
  return { port: sdkActions(host.bb), calls: (path: string) => host.harness.sdk.callsTo(path) };
}

const NOTE = "This message came by voice through Voice Pilot. The user's words were: “add tests”";

describe("sdkActions", () => {
  it("P-2: the port has the eight calls of this slice and no others", () => {
    expect(Object.keys(load({}).port).sort()).toEqual(["markRead", "markUnread", "pin", "rename", "send", "start", "stop", "unpin"]);
  });

  it("S-1, S-2: a message queues behind a running turn, with the note as a part only the agent is given", async () => {
    const { port, calls } = load({ threads: { send: () => ({ ok: true, delivery: "sent", messageSequence: 7 }) } });
    expect(await port.send({ threadId: "thr_a", text: "Add tests.", note: NOTE })).toEqual({ delivery: "sent", waitsFor: null });
    expect(calls("threads.send")).toEqual([
      [
        {
          threadId: "thr_a",
          mode: "queue-if-active",
          input: [
            { type: "text", text: "Add tests.", mentions: [] },
            { type: "text", text: NOTE, mentions: [], visibility: "agent-only" },
          ],
        },
      ],
    ]);
  });

  // I-2: of all that bb can hold a message for, only a busy thread is "the running turn", and only an interaction is the thread's question.
  it.each([
    [{ kind: "thread-busy" }, "turn"],
    [{ kind: "interaction" }, "question"],
    [{ kind: "host-offline", hostName: "studio" }, "other"],
    [{ kind: "plugin", pluginId: "some-plugin", reason: "held" }, "other"],
    [{ kind: "stopping" }, "other"],
    [null, "other"],
  ])("S-1: says that bb queued the message, and what it waits for: %j is %j", async (waitingOn, waitsFor) => {
    const { port } = load({ threads: { send: () => ({ ok: true, delivery: "queued", queuedMessage: { waitingOn } }) } });
    expect(await port.send({ threadId: "thr_a", text: "Add tests.", note: NOTE })).toEqual({ delivery: "queued", waitsFor });
  });

  it("S-3: a new thread starts in the project with the project's defaults, the request first and the note beside it", async () => {
    const { port, calls } = load({ threads: { spawn: () => ({ id: "thr_new" }) } });
    expect(await port.start({ projectId: "proj_web", text: "Write the release notes.", note: NOTE })).toBeUndefined();
    // The first two are bb's own stamp on a thread a plugin starts; nothing else is named, so the rest is the project's.
    expect(calls("threads.spawn")).toEqual([
      [
        {
          origin: "plugin",
          originPluginId: "voice-pilot",
          projectId: "proj_web",
          environment: { type: "project-default" },
          input: [
            { type: "text", text: "Write the release notes.", mentions: [] },
            { type: "text", text: NOTE, mentions: [], visibility: "agent-only" },
          ],
        },
      ],
    ]);
  });

  it("S-3: a stop that bb confirmed is done", async () => {
    const { port, calls } = load({ threads: { stop: () => ({ ok: true, status: "idle" }) } });
    expect(await port.stop("thr_a")).toBeUndefined();
    expect(calls("threads.stop")).toEqual([[{ threadId: "thr_a" }]]);
  });

  it("P-7: a stop the machine has not confirmed is not said to be done", async () => {
    const { port } = load({ threads: { stop: () => ({ ok: true, status: "stopping" }) } });
    const failed = await port.stop("thr_a").catch((error: unknown) => error);
    expect(failed).toBeInstanceOf(NotDone);
    expect((failed as Error).message).toBe("the stop was asked for, and bb has not confirmed it yet");
  });

  it("the light actions are one call each, for that thread", async () => {
    const thread = () => ({ id: "thr_a" });
    const { port, calls } = load({ threads: { update: thread, pin: thread, unpin: thread, markRead: thread, markUnread: thread } });
    expect(await port.rename("thr_a", "Login error path")).toBeUndefined();
    expect(await port.pin("thr_a")).toBeUndefined();
    expect(await port.unpin("thr_a")).toBeUndefined();
    expect(await port.markRead("thr_a")).toBeUndefined();
    expect(await port.markUnread("thr_a")).toBeUndefined();
    expect(calls("threads.update")).toEqual([[{ threadId: "thr_a", title: "Login error path" }]]);
    for (const call of ["threads.pin", "threads.unpin", "threads.markRead", "threads.markUnread"]) expect(calls(call)).toEqual([[{ threadId: "thr_a" }]]);
  });

  it("what bb refuses is thrown on as it is, for whoever carries out to say", async () => {
    const { port } = load({
      threads: {
        send: () => {
          throw new Error("HTTP 409: The thread is archived.");
        },
      },
    });
    await expect(port.send({ threadId: "thr_a", text: "Add tests.", note: NOTE })).rejects.toThrow("HTTP 409: The thread is archived.");
  });
});
