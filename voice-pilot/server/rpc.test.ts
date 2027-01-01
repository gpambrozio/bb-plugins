import { describe, expect, it } from "vitest";

import { rpcContract } from "../shared/contract";
import { ConnectionError } from "./service/credentials";
import { rpcHandlers } from "./rpc";
import { StartEnded } from "./session/sessions";

const CLIENT = { experimental_caller: { kind: "client" } } as never;
const PLUGIN = { experimental_caller: { kind: "plugin", pluginId: "another-plugin" } } as never;

const START = { holderId: "w1", intent: 1, client: "desktop" as const, threadOnScreen: null, hostId: null };

/** An input each method takes. */
const SAMPLE: { [Method in keyof typeof rpcContract]: unknown } = {
  "session.start": START,
  "session.cancel": { holderId: "w1", intent: 1 },
  "session.intent": { sessionId: "s1", seq: 2, action: "end" },
  "session.alive": { sessionId: "s1" },
  "session.screen": { sessionId: "s1", seq: 1, threadId: "thr_a" },
  "session.view": {},
  "log.sessions": {},
  "log.entries": { sessionId: "s1" },
};

function setup(start: () => Promise<{ sessionId: string; ticket: string }> = async () => ({ sessionId: "s1", ticket: "ticket-1" })) {
  const asked: string[] = [];
  const view = { sessionId: "s1", holderId: "w1", phase: { kind: "connecting" as const }, startedAt: 5 };
  const handlers = rpcHandlers(
    {
      start: (a) => {
        asked.push(`start ${a.holderId}`);
        return start();
      },
      cancel: (a) => void asked.push(`cancel ${a.holderId} ${a.intent}${a.reason === undefined ? "" : ` ${a.reason}`}`),
      intent: (a) => void asked.push(`intent ${a.sessionId} ${a.seq} ${a.action}`),
      alive: (sessionId) => {
        asked.push(`alive ${sessionId}`);
        return { live: true, muted: true, reason: null };
      },
      screen: (a) => void asked.push(`screen ${a.sessionId} ${a.seq} ${a.threadId}`),
      view: () => {
        asked.push("view");
        return view;
      },
    },
    {
      sessions: () => {
        asked.push("log sessions");
        return [{ id: "s1", startedAt: 5, endedAt: null, reason: null }];
      },
      entries: (sessionId) => {
        asked.push(`log entries ${sessionId}`);
        return [{ seq: 1, at: 6, kind: "said" as const, title: "Said", text: "Hello." }];
      },
    },
  );
  /** Calls a handler as bb does, with whatever context bb would pass. */
  const call = (method: keyof typeof rpcContract, context: never, input: unknown = SAMPLE[method]): Promise<unknown> => {
    const handler = handlers[method] as (input: never, context: never) => unknown;
    return Promise.resolve().then(() => handler(input as never, context));
  };
  return { asked, call, view };
}

describe("the caller gate (PS-3)", () => {
  it("refuses another plugin on every method, before anything runs", async () => {
    const { asked, call } = setup();
    for (const method of Object.keys(rpcContract) as Array<keyof typeof rpcContract>) {
      const refused = await call(method, PLUGIN).catch((error: unknown) => error);
      expect(refused, method).toMatchObject({ code: "forbidden", message: "Forbidden: Voice Pilot answers only bb's own app and command line." });
    }
    expect(asked).toEqual([]);
  });

  it("refuses a call that names no caller, and one bb passed no context for", async () => {
    const { asked, call } = setup();
    for (const method of Object.keys(rpcContract) as Array<keyof typeof rpcContract>) {
      await expect(call(method, {} as never), method).rejects.toMatchObject({ code: "forbidden" });
      await expect(call(method, undefined as never), method).rejects.toThrow(/forbidden/iu);
    }
    expect(asked).toEqual([]);
  });

  it("serves bb's own app and command line", async () => {
    const { asked, call, view } = setup();
    // A Talk is answered with the session and the ticket for its sound connection, and nothing else.
    expect(await call("session.start", CLIENT)).toEqual({ sessionId: "s1", ticket: "ticket-1" });
    expect(rpcContract["session.start"].output.safeParse({ sessionId: "s1" }).success).toBe(false);
    expect(await call("session.cancel", CLIENT)).toEqual({ ok: true });
    expect(await call("session.intent", CLIENT)).toEqual({ ok: true });
    // B5: the microphone as the server has it goes back with every sign of life.
    expect(await call("session.alive", CLIENT)).toEqual({ live: true, muted: true, reason: null });
    expect(rpcContract["session.alive"].output.safeParse({ live: true }).success).toBe(false);
    expect(await call("session.screen", CLIENT)).toEqual({ ok: true });
    expect(await call("session.view", CLIENT)).toEqual(view);
    expect(await call("log.sessions", CLIENT)).toEqual([{ id: "s1", startedAt: 5, endedAt: null, reason: null }]);
    expect(await call("log.entries", CLIENT)).toEqual([{ seq: 1, at: 6, kind: "said", title: "Said", text: "Hello." }]);
    expect(asked).toEqual(["start w1", "cancel w1 1", "intent s1 2 end", "alive s1", "screen s1 1 thr_a", "view", "log sessions", "log entries s1"]);
  });

  it("hands on why a window gave its start up, as the contract takes it", async () => {
    const { asked, call } = setup();
    const failed = rpcContract["session.cancel"].input.parse({ holderId: "w1", intent: 4, reason: "failed" });
    expect(await call("session.cancel", CLIENT, failed)).toEqual({ ok: true });
    expect(asked).toEqual(["cancel w1 4 failed"]);
  });

  it("hands on a window's word that it lost its connection, as the contract takes it", async () => {
    const { asked, call } = setup();
    const lost = rpcContract["session.intent"].input.parse({ sessionId: "s1", seq: 3, action: "lost" });
    expect(await call("session.intent", CLIENT, lost)).toEqual({ ok: true });
    expect(asked).toEqual(["intent s1 3 lost"]);
  });

  it("hands on that the window shows no thread, as the contract takes it", async () => {
    const { asked, call } = setup();
    const none = rpcContract["session.screen"].input.parse({ sessionId: "s1", seq: 2, threadId: null });
    expect(await call("session.screen", CLIENT, none)).toEqual({ ok: true });
    expect(asked).toEqual(["screen s1 2 null"]);
  });

  it("hands on a phone's word that its page left the screen, as the contract takes it", async () => {
    const { asked, call } = setup();
    const away = rpcContract["session.intent"].input.parse({ sessionId: "s1", seq: 4, action: "away" });
    expect(await call("session.intent", CLIENT, away)).toEqual({ ok: true });
    expect(asked).toEqual(["intent s1 4 away"]);
  });
});

describe("a Talk that does not start", () => {
  it("is refused with its sentence: the window shows it, and bb records no crash for it", async () => {
    const sentence = "Voice Pilot's connection is set to the OpenAI API key, and no key is set. Add one in Voice Pilot's settings.";
    const failed = setup(async () => {
      throw new ConnectionError(sentence, { cause: new Error("/srv/bb/.codex/auth.json") });
    });
    const refused = (await failed.call("session.start", CLIENT).catch((error: unknown) => error)) as Error;
    expect(refused).toMatchObject({ code: "conflict", message: sentence });
    expect(refused.cause).toBeUndefined();

    const ended = setup(async () => {
      throw new StartEnded("a new session took over");
    });
    await expect(ended.call("session.start", CLIENT)).rejects.toMatchObject({ code: "conflict", message: "Voice ended: a new session took over." });
  });

  it("lets an error that is nobody's expected refusal through as it is, for bb to record", async () => {
    const bug = new Error("Voice Pilot could not start the voice session. bb's log of the plugin says why.");
    const { call } = setup(async () => {
      throw bug;
    });
    await expect(call("session.start", CLIENT)).rejects.toBe(bug);
  });
});

/** Every key an object schema, or one nested in it, accepts. */
function inputKeys(schema: unknown): string[] {
  const def = (schema as { def?: { type?: string; shape?: Record<string, unknown>; innerType?: unknown; element?: unknown; options?: unknown[] } }).def;
  if (def === undefined) return [];
  if (def.type === "object" && def.shape !== undefined) return Object.entries(def.shape).flatMap(([key, value]) => [key, ...inputKeys(value)]);
  if (def.innerType !== undefined) return inputKeys(def.innerType);
  if (def.element !== undefined) return inputKeys(def.element);
  return (def.options ?? []).flatMap(inputKeys);
}

describe("the contract", () => {
  it("has the eight methods of this slice", () => {
    expect(Object.keys(rpcContract)).toEqual(["session.start", "session.cancel", "session.intent", "session.alive", "session.screen", "session.view", "log.sessions", "log.entries"]);
  });

  // bb names its command line a client too, so whatever an RPC could be given, an agent with a shell could give it.
  it("no RPC input has a field that takes a path", () => {
    const keys = Object.entries(rpcContract).map(([method, { input }]) => [method, inputKeys(input)] as const);
    expect(Object.fromEntries(keys)).toEqual({
      "session.start": ["holderId", "intent", "client", "threadOnScreen", "hostId"],
      "session.cancel": ["holderId", "intent", "reason"],
      "session.intent": ["sessionId", "seq", "action"],
      "session.alive": ["sessionId"],
      "session.screen": ["sessionId", "seq", "threadId"],
      "session.view": [],
      "log.sessions": [],
      "log.entries": ["sessionId"],
    });
    for (const [method, names] of keys) expect(names.filter((name) => /command|path|file|dir|url|exec/iu.test(name)), method).toEqual([]);
  });

  it("takes a Talk only whole, and a control only with a number a window could have given it", () => {
    const start = rpcContract["session.start"].input;
    expect(start.safeParse(START).success).toBe(true);
    expect(start.safeParse({ ...START, threadOnScreen: "thr_a", hostId: "host_a" }).success).toBe(true);
    const broken = [
      { ...START, holderId: "" },
      { ...START, intent: 0 },
      { ...START, intent: 1.5 },
      { ...START, client: "watch" },
      { ...START, hostId: undefined },
    ];
    for (const input of broken) expect(start.safeParse(input).success, JSON.stringify(input).slice(0, 80)).toBe(false);
    // A Talk is given up by the window and the number the window gave it, both as the Talk took them.
    const cancel = rpcContract["session.cancel"].input;
    expect(cancel.safeParse({ holderId: "w1", intent: 1 }).success).toBe(true);
    // The one reason a window can give: its start failed. It names nothing else.
    expect(cancel.safeParse({ holderId: "w1", intent: 1, reason: "failed" }).success).toBe(true);
    const unknownReason = { holderId: "w1", intent: 1, reason: "ended by voice" };
    for (const input of [{ holderId: "", intent: 1 }, { holderId: "w1", intent: 0 }, { holderId: "w1", intent: 1.5 }, { holderId: "w1" }, { intent: 1 }, unknownReason]) {
      expect(cancel.safeParse(input).success, JSON.stringify(input)).toBe(false);
    }
    const intent = rpcContract["session.intent"].input;
    for (const action of ["end", "mute", "unmute", "lost", "away"]) expect(intent.safeParse({ sessionId: "s1", seq: 1, action }).success, action).toBe(true);
    expect(intent.safeParse({ sessionId: "s1", seq: 0, action: "mute" }).success).toBe(false);
    expect(intent.safeParse({ sessionId: "s1", seq: 1, action: "pause" }).success).toBe(false);
  });

  it("takes a report of the screen only numbered, and with a thread or none", () => {
    const screen = rpcContract["session.screen"].input;
    expect(screen.safeParse({ sessionId: "s1", seq: 1, threadId: "thr_a" }).success).toBe(true);
    expect(screen.safeParse({ sessionId: "s1", seq: 1, threadId: null }).success).toBe(true);
    for (const input of [{ sessionId: "s1", seq: 0, threadId: null }, { sessionId: "s1", seq: 1 }, { sessionId: "s1", seq: 1, threadId: "" }, { seq: 1, threadId: null }]) {
      expect(screen.safeParse(input).success, JSON.stringify(input)).toBe(false);
    }
  });

  it("a sign of life is answered with why the session ended only in the product's own words for it (F-1)", () => {
    const alive = rpcContract["session.alive"].output;
    expect(alive.safeParse({ live: false, muted: false, reason: "a new session took over" }).success).toBe(true);
    expect(alive.safeParse({ live: true, muted: false, reason: null }).success).toBe(true);
    expect(alive.safeParse({ live: false, muted: false, reason: "it crashed" }).success).toBe(false);
    expect(alive.safeParse({ live: false, muted: false }).success).toBe(false);
  });
});
