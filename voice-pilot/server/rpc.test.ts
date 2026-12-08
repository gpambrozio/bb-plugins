import { describe, expect, it } from "vitest";

import { SETTINGS, rpcContract } from "../server";
import { HEADPHONE_MUTE_PAUSES } from "../shared/channel";
import { hostContract } from "../shared/host-contract";
import { sessionHandlers } from "./rpc";

const APP = { experimental_caller: { kind: "client" } } as never;
const PLUGIN = { experimental_caller: { kind: "plugin", pluginId: "not-allowed" } } as never;

/** Whether the fake session is paused with no call, for `session.alive`. */
const serverPaused = { value: false };
const serverPausedFor = { value: null as "away" | "interruption" | "user" | null };

function setup() {
  const calls: string[] = [];
  const sessions = {
    start: async (sdp: string, target: unknown, threadId: string | null, pausable: boolean, place: string | null) => {
      calls.push(`start ${sdp} ${JSON.stringify(target)} ${threadId}${pausable ? " pausable" : ""}${place === null ? "" : ` at ${place}`}`);
      return { sessionId: "vp_1", answerSdp: "answer" };
    },
    renewed: async () => void calls.push("renewed"),
    renew: async () => {
      calls.push("renew");
      return { answerSdp: "answer" };
    },
    end: async () => void calls.push("end"),
    pause: async (_id: string, reason: string, _pauseId?: string, kind?: string, cue?: boolean, intent?: number) => {
      calls.push(`pause ${reason}${kind === undefined || kind === "away" ? "" : ` (${kind})`}${cue === true ? " with its cue" : ""}${intent === undefined ? "" : ` #${intent}`}`);
      return true;
    },
    report: (_id: string, title: string, facts: Record<string, unknown>) => void calls.push(`report ${title} ${JSON.stringify(facts)}`),
    resume: async (_id: string, sdp: string, threadId?: string | null, intent?: number) => {
      calls.push(`resume ${sdp}${threadId === undefined ? "" : ` on ${threadId}`}${intent === undefined ? "" : ` #${intent}`}`);
      return { answerSdp: "answer again" };
    },
    alive: (_id: string, threadId?: string | null) => {
      calls.push(`alive ${threadId}`);
      return true;
    },
    paused: () => serverPaused.value,
    pausedFor: () => serverPausedFor.value,
    focus: (_id: string, threadId: string | null) => void calls.push(`focus ${threadId}`),
    current: () => {
      calls.push("current");
      return null;
    },
    debugPage: (afterSeq: number, sessionId?: string) => {
      calls.push(`debug ${afterSeq}${sessionId === undefined ? "" : ` of ${sessionId}`}`);
      return { sessionId: sessionId ?? "vp_1", startedAt: 1, entries: [], more: false, dropped: 0, live: false };
    },
    debugSessions: () => {
      calls.push("debug sessions");
      return [];
    },
  };
  const hooks = {
    hosts: async () => [{ id: "host_mine", name: "Studio" }],
    statuses: async (hosts: Array<{ id: string; name: string }>) => {
      calls.push(`hook status ${hosts.map((host) => host.id).join(",")}`);
      return hosts.map((host) => ({ hostId: host.id, name: host.name, status: { present: true, executable: true } }));
    },
    read: async (hostId: string) => {
      calls.push(`hook read ${hostId}`);
      return { kind: "missing" as const };
    },
    write: async (hostId: string, input: { name: string }) => {
      calls.push(`hook write ${hostId} ${input.name}`);
      return { outcome: "written" as const, sha256: "b".repeat(64), executable: true };
    },
  };
  return { calls, handlers: sessionHandlers(sessions as never, hooks) };
}

describe("the session RPCs", () => {
  it("refuse another plugin before anything runs: no credential lookup, no takeover", async () => {
    const { calls, handlers } = setup();
    await expect(handlers["session.start"]({ sdp: "v=0 offer from elsewhere" }, PLUGIN)).rejects.toMatchObject({ code: "forbidden" });
    await expect(handlers["session.renew"]({ sessionId: "vp_1", sdp: "v=0 offer" }, PLUGIN)).rejects.toMatchObject({ code: "forbidden" });
    await expect(handlers["session.renewed"]({ sessionId: "vp_1" }, PLUGIN)).rejects.toMatchObject({ code: "forbidden" });
    await expect(handlers["session.end"]({ sessionId: "vp_1", reason: "x" }, PLUGIN)).rejects.toMatchObject({ code: "forbidden" });
    await expect(handlers["session.pause"]({ sessionId: "vp_1", reason: "x" }, PLUGIN)).rejects.toMatchObject({ code: "forbidden" });
    await expect(handlers["session.resume"]({ sessionId: "vp_1", sdp: "v=0 offer" }, PLUGIN)).rejects.toMatchObject({ code: "forbidden" });
    await expect(handlers["session.alive"]({ sessionId: "vp_1" }, PLUGIN)).rejects.toMatchObject({ code: "forbidden" });
    await expect(handlers["session.focus"]({ sessionId: "vp_1", threadId: null }, PLUGIN)).rejects.toMatchObject({ code: "forbidden" });
    await expect(handlers["session.muted"]({ sessionId: "vp_1", muted: true }, PLUGIN)).rejects.toMatchObject({ code: "forbidden" });
    await expect(handlers["session.current"]({}, PLUGIN)).rejects.toMatchObject({ code: "forbidden" });
    await expect(handlers["session.report"]({ sessionId: "vp_1", what: "pause-cue", facts: {} }, PLUGIN)).rejects.toMatchObject({ code: "forbidden" });
    await expect(handlers["debug.log"]({ afterSeq: 0 }, PLUGIN)).rejects.toMatchObject({ code: "forbidden" });
    await expect(handlers["debug.log"]({ afterSeq: 0, sessionId: "vp_0" }, PLUGIN)).rejects.toMatchObject({ code: "forbidden" });
    await expect(handlers["debug.sessions"]({}, PLUGIN)).rejects.toMatchObject({ code: "forbidden" });
    await expect(handlers["hooks.status"]({}, PLUGIN)).rejects.toMatchObject({ code: "forbidden" });
    await expect(handlers["hooks.read"]({ hostId: "host_mine" }, PLUGIN)).rejects.toMatchObject({ code: "forbidden" });
    await expect(handlers["hooks.write"]({ hostId: "host_mine", name: "hook", content: "x", expectedSha256: "a".repeat(64) }, PLUGIN)).rejects.toMatchObject({ code: "forbidden" });
    expect(calls).toEqual([]);
  });

  it("refuse a call that names no caller", async () => {
    const { calls, handlers } = setup();
    await expect(handlers["session.start"]({ sdp: "v=0 offer" }, undefined as never)).rejects.toMatchObject({ code: "forbidden" });
    expect(calls).toEqual([]);
  });

  it("serve bb's app, with the thread on its screen", async () => {
    const { calls, handlers } = setup();
    expect(await handlers["session.start"]({ sdp: "v=0 offer", threadId: "thr_a" }, APP)).toEqual({ sessionId: "vp_1", answerSdp: "answer" });
    expect(await handlers["session.alive"]({ sessionId: "vp_1", threadId: "thr_b" }, APP)).toEqual({ live: true, paused: false });
    expect(await handlers["session.focus"]({ sessionId: "vp_1", threadId: null }, APP)).toBeNull();
    expect(await handlers["debug.log"]({ afterSeq: 3 }, APP)).toMatchObject({ sessionId: "vp_1" });
    expect(await handlers["debug.log"]({ afterSeq: 0, sessionId: "vp_0" }, APP)).toMatchObject({ sessionId: "vp_0" });
    expect(await handlers["debug.sessions"]({}, APP)).toEqual({ sessions: [] });
    expect(await handlers["hooks.status"]({}, APP)).toEqual({ machines: [{ hostId: "host_mine", name: "Studio", status: { present: true, executable: true } }] });
    expect(await handlers["hooks.read"]({ hostId: "host_mine" }, APP)).toEqual({ kind: "missing" });
    expect(await handlers["hooks.write"]({ hostId: "host_mine", name: "hook.sh", content: "x", expectedSha256: "a".repeat(64) }, APP)).toMatchObject({ outcome: "written" });
    expect(calls).toEqual([
      'start v=0 offer {"hostId":null,"why":"a browser tab runs no hooks; bb\'s desktop app does"} thr_a',
      "alive thr_b",
      "focus null",
      "debug 3",
      "debug 0 of vp_0",
      "debug sessions",
      "hook status host_mine",
      "hook read host_mine",
      "hook write host_mine hook.sh",
    ]);
  });

  it("run the hooks on the desktop window's own machine, and only on one of bb's", async () => {
    const { calls, handlers } = setup();
    await handlers["session.start"]({ sdp: "v=0 offer", hostId: "host_mine", client: "desktop" }, APP);
    await handlers["session.start"]({ sdp: "v=0 offer", hostId: "host_elsewhere", client: "desktop" }, APP);
    await handlers["session.start"]({ sdp: "v=0 offer", hostId: "host_mine", client: "mobile" }, APP);
    expect(calls).toEqual([
      'start v=0 offer {"hostId":"host_mine","name":"Studio"} null at Studio',
      'start v=0 offer {"hostId":null,"why":"this window\'s machine (host_elsewhere) is not one of bb\'s active machines"} null',
      'start v=0 offer {"hostId":null,"why":"bb\'s mobile app runs no hooks"} null pausable at bb\'s phone app',
    ]);
  });

  it("pause a phone's session when bb leaves its screen, and resume it with a new offer", async () => {
    const { calls, handlers } = setup();
    expect(await handlers["session.pause"]({ sessionId: "vp_1", reason: "bb left the screen" }, APP)).toEqual({ paused: true });
    expect(await handlers["session.resume"]({ sessionId: "vp_1", sdp: "v=0 offer 2" }, APP)).toEqual({ answerSdp: "answer again" });
    expect(calls).toEqual(["pause bb left the screen", "resume v=0 offer 2"]);
  });

  // Astra review 2, pass 1, findings 1 and 6.
  it("take the thread on screen with a resume, and say whether the session is paused here", async () => {
    const { calls, handlers } = setup();
    await handlers["session.resume"]({ sessionId: "vp_1", sdp: "v=0 offer 2", threadId: "thr_b" }, APP);
    expect(calls).toEqual(["resume v=0 offer 2 on thr_b"]);
    serverPaused.value = true;
    expect(await handlers["session.alive"]({ sessionId: "vp_1" }, APP)).toEqual({ live: true, paused: true });
    // Why it is paused (astra review 2, pass 2, finding 22), and a rollback that names its call (finding 5).
    serverPausedFor.value = "away";
    expect(await handlers["session.alive"]({ sessionId: "vp_1" }, APP)).toEqual({ live: true, paused: true, pausedFor: "away" });
    serverPaused.value = false;
    serverPausedFor.value = null;
    // Each pause and resume goes with its number in the window's order (astra review 2, pass 3, finding 30).
    await handlers["session.pause"]({ sessionId: "vp_1", reason: "the device could not connect", kind: "user", intent: 3 }, APP);
    expect(calls.at(-1)).toBe("pause the device could not connect (user) #3");
    await handlers["session.resume"]({ sessionId: "vp_1", sdp: "v=0 offer 3", threadId: null, intent: 4 }, APP);
    expect(calls.at(-1)).toBe("resume v=0 offer 3 on null #4");
  });

  it("pause for the user's Pause and for an interruption, the older app's word for it included", async () => {
    const { calls, handlers } = setup();
    await handlers["session.pause"]({ sessionId: "vp_1", reason: "paused by you", kind: "user" }, APP);
    await handlers["session.pause"]({ sessionId: "vp_1", reason: "a call", kind: "interruption" }, APP);
    await handlers["session.pause"]({ sessionId: "vp_1", reason: "a call", interruption: true }, APP);
    expect(calls).toEqual(["pause paused by you (user)", "pause a call (interruption)", "pause a call (interruption)"]);
  });

  it("keep the call up for the voice's \"Pausing\" only when the app says it asked for it", async () => {
    const { calls, handlers } = setup();
    await handlers["session.pause"]({ sessionId: "vp_1", reason: "paused by you", kind: "user", cue: true }, APP);
    await handlers["session.pause"]({ sessionId: "vp_1", reason: "paused by you", kind: "user" }, APP);
    expect(calls).toEqual(["pause paused by you (user) with its cue", "pause paused by you (user)"]);
  });

  it("put what the window noticed in the debug log, as short facts only", async () => {
    const { calls, handlers } = setup();
    await handlers["session.report"]({ sessionId: "vp_1", what: "call-audio", facts: { hidden: true, packetsReceived: 12 } }, APP);
    expect(calls).toEqual(['report The window\'s audio, a few seconds into a call {"hidden":true,"packetsReceived":12}']);
    const input = rpcContract["session.report"].input;
    expect(() => input.parse({ sessionId: "vp_1", what: "call-audio", facts: { note: "x".repeat(121) } })).toThrow();
    expect(() => input.parse({ sessionId: "vp_1", what: "call-audio", facts: Object.fromEntries(Array.from({ length: 33 }, (_, at) => [`k${at}`, at])) })).toThrow();
    expect(() => input.parse({ sessionId: "vp_1", what: "anything", facts: {} })).toThrow();
  });
});

/** Every key an object schema (or one nested in it) accepts. */
function inputKeys(schema: unknown): string[] {
  const def = (schema as { def?: { type?: string; shape?: Record<string, unknown>; innerType?: unknown; element?: unknown; options?: unknown[] } }).def;
  if (def === undefined) return [];
  if (def.type === "object" && def.shape !== undefined) return Object.entries(def.shape).flatMap(([key, value]) => [key, ...inputKeys(value)]);
  if (def.innerType !== undefined) return inputKeys(def.innerType);
  if (def.element !== undefined) return inputKeys(def.element);
  return (def.options ?? []).flatMap(inputKeys);
}

describe("the voice hooks' command", () => {
  // bb names its command line a client too, so anything an RPC or a setting could set, an agent could.
  it("is not a setting, and no RPC names a path: only the editor's write saves a hook file, by its fixed name", () => {
    const methods = Object.keys(rpcContract);
    expect(methods.filter((method) => method.startsWith("hooks."))).toEqual(["hooks.status", "hooks.read", "hooks.write"]);
    expect(methods.filter((method) => /set|save|write|update/iu.test(method))).toEqual(["hooks.write"]);
    for (const [method, { input }] of Object.entries(rpcContract)) {
      expect(inputKeys(input).filter((key) => /command|path|file|dir/iu.test(key)), method).toEqual([]);
    }
    expect(inputKeys(rpcContract["hooks.write"].input).sort()).toEqual(["content", "expectedSha256", "hostId", "name"]);
    expect(() => rpcContract["hooks.write"].input.parse({ hostId: "h", name: "/etc/hosts", content: "x", expectedSha256: "a".repeat(64) })).toThrow();
    expect(Object.keys(SETTINGS).filter((key) => /hook|command|script/iu.test(key))).toEqual([]);
  });

  it("is never sent to a machine as a path: running takes the moment and the reason, the editor's write a fixed name", () => {
    expect(inputKeys(hostContract.status.input)).toEqual([]);
    expect(inputKeys(hostContract.run.input)).toEqual(["event", "reason"]);
    expect(() => hostContract.run.input.parse({ event: "listening-started", reason: null, command: "touch /tmp/x" })).toThrow();
    expect(inputKeys(hostContract.read.input)).toEqual([]);
    expect(inputKeys(hostContract.write.input).sort()).toEqual(["content", "expectedSha256", "name"]);
    expect(() => hostContract.write.input.parse({ name: "hook", path: "/tmp/x", content: "x", expectedSha256: "a".repeat(64) })).toThrow();
  });
});

describe("the settings", () => {
  it("keep the API key a secret and the instructions editable, greeting included", () => {
    expect(SETTINGS.openaiApiKey).toMatchObject({ type: "string", secret: true });
    expect(SETTINGS.model.default).toBe("gpt-realtime-2.1");
    expect(SETTINGS.instructions).toMatchObject({ type: "string", experimental_multiline: true });
    expect(SETTINGS.instructions.default).toContain("Greeting:");
  });

  it("leave a headphone mute press a mute unless the owner turns the pause on", () => {
    expect(SETTINGS[HEADPHONE_MUTE_PAUSES]).toMatchObject({ type: "boolean", default: false });
  });
});
