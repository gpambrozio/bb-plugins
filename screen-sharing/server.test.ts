/**
 * The plugin against bb's fake host: the relay route is registered with
 * "local" auth, tickets are only for machines bb has and only for the bb app,
 * and nothing is ever exposed.
 *
 * The route is driven only with tickets it must refuse, so no test here
 * connects to this machine's real port 5900; server/relay.test.ts covers the
 * relay against a fake Screen Sharing, server/remote.test.ts the other Macs.
 */
import { createFakePluginHost, makeHostResponse } from "@get-bb/plugin-sdk/testing";
import { afterEach, describe, expect, it } from "vitest";

import plugin from "./server";
import { CloseCode, FLOW_VERSION, SESSIONS_CHANGED, VNC_ROUTE, type HostList, type ScreenStatus } from "./shared/channels";
import { SETTINGS } from "./shared/settings";

const hosts: { harness: { dispose(): Promise<void> } }[] = [];

afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.harness.dispose()));
});

async function load() {
  const host = createFakePluginHost({ pluginId: "screen-sharing" });
  hosts.push(host);
  host.harness.sdk.stub("system.config", () => ({ primaryHostId: "host_mini" }));
  host.harness.sdk.stub("hosts.list", () => [
    makeHostResponse({ id: "host_mini", name: "MacMini" }),
    makeHostResponse({ id: "host_laptop", name: "MacBook Pro" }),
  ]);
  await plugin(host.bb);
  return host;
}

describe("the screen-sharing plugin", () => {
  it("registers its relay as a same-origin WebSocket route", async () => {
    const { harness } = await load();
    expect(harness.registrations.websocketRoutes.map((route) => [route.path, route.auth])).toEqual([[VNC_ROUTE, "local"]]);
    expect(harness.registrations.httpRoutes).toEqual([]);
    expect(harness.sharedPortDeclarations).toEqual([]);
  });

  it("offers the scroll speed in its settings", async () => {
    const { harness } = await load();
    expect(harness.registrations.settingsDescriptors).toEqual(SETTINGS);
  });

  describe("which machines are Macs", () => {
    const os = (family: "macos" | "windows" | "linux" | "other", id: string | null = null) => ({ family, id, idLike: [], name: null, version: null });

    /** The plugin on a bb with these machines, and every call it makes to one. */
    async function loadWith(machines: unknown[]) {
      const calls: string[] = [];
      const host = createFakePluginHost({
        pluginId: "screen-sharing",
        experimental_callHostRpc: ({ hostId }) => {
          calls.push(hostId);
          return { state: "unsupported", rfbVersion: null, securityTypes: [], signInSupported: false, refusedReason: null };
        },
      });
      hosts.push(host);
      host.harness.sdk.stub("system.config", () => ({ primaryHostId: "host_mini" }));
      host.harness.sdk.stub("hosts.list", () => machines as never);
      await plugin(host.bb);
      const list = async () => ((await host.harness.callRpc("hosts", {})) as HostList).hosts;
      const status = async (hostId: string) => (await host.harness.callRpc("status", { hostId })) as ScreenStatus;
      return { calls, list, status };
    }

    const mini = makeHostResponse({ id: "host_mini", name: "MacMini", kind: "desktop", os: os("macos") });
    const linux = makeHostResponse({ id: "host_linux", name: "buildbox", kind: "server", os: os("linux", "ubuntu") });
    const laptop = makeHostResponse({ id: "host_laptop", name: "MacBook Pro", kind: "laptop", os: os("macos") });
    const unknown = makeHostResponse({ id: "host_new", name: "New machine" });

    it("lists the machines known not to be Macs last, and the rest in the usual order", async () => {
      const windows = makeHostResponse({ id: "host_windows", name: "Arcade", kind: "desktop", os: os("windows") });
      const { list, calls } = await loadWith([linux, unknown, windows, laptop, mini]);
      expect((await list()).map((host) => host.name)).toEqual(["MacMini", "MacBook Pro", "New machine", "Arcade", "buildbox"]);
      expect(calls).toEqual([]);
    });

    it("tells the app each machine's kind and system", async () => {
      const { list } = await loadWith([mini, linux, unknown]);
      expect((await list()).map((host) => host.machine)).toEqual([
        { kind: "desktop", os: { family: "macos", id: null, idLike: [] } },
        { kind: null, os: null },
        { kind: "server", os: { family: "linux", id: "ubuntu", idLike: [] } },
      ]);
    });

    it("answers for a machine known not to be a Mac without calling it, even while it is offline", async () => {
      const asleep = makeHostResponse({ id: "host_asleep", name: "Arcade", status: "disconnected", os: os("windows") });
      const { status, calls } = await loadWith([mini, linux, asleep]);
      expect(await status("host_linux")).toMatchObject({ hostName: "buildbox", state: "unsupported" });
      expect(await status("host_asleep")).toMatchObject({ hostName: "Arcade", state: "unsupported" });
      expect(calls).toEqual([]);
    });

    it("still asks a Mac, and a machine whose system bb does not know yet", async () => {
      const { status, calls } = await loadWith([mini, laptop, unknown]);
      await status("host_laptop");
      await status("host_new");
      expect(calls).toEqual(["host_laptop", "host_new"]);
    });

    it("works on a bb whose machines have no kind or system: the usual order, and every one asked", async () => {
      const older = [linux, laptop, mini].map(({ kind: _kind, os: _os, ...host }) => host);
      const { list, status, calls } = await loadWith(older);
      expect((await list()).map((host) => [host.name, host.machine])).toEqual([
        ["MacMini", { kind: null, os: null }],
        ["buildbox", { kind: null, os: null }],
        ["MacBook Pro", { kind: null, os: null }],
      ]);
      await status("host_linux");
      expect(calls).toEqual(["host_linux"]);
    });

    it("takes a kind or system it does not know as unknown", async () => {
      const odd = { ...linux, kind: "watch", os: { ...os("linux"), family: "plan9" } };
      const { list, status, calls } = await loadWith([mini, odd]);
      expect((await list())[1]?.machine).toEqual({ kind: null, os: null });
      await status("host_linux");
      expect(calls).toEqual(["host_linux"]);
    });
  });

  it("gives the app a ticket for the server's Mac", async () => {
    const { harness } = await load();
    const ticket = (await harness.callRpc("openSession", { hostId: "host_mini" })) as { token: string; expiresAt: number };
    expect(ticket.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(ticket.expiresAt).toBeGreaterThan(Date.now());
  });

  it("refuses a machine bb does not have", async () => {
    const { harness } = await load();
    await expect(harness.callRpc("openSession", { hostId: "host_elsewhere" })).rejects.toThrow("bb has no such machine");
  });

  it("refuses other plugins", async () => {
    const { harness } = await load();
    await expect(
      harness.callRpc("openSession", { hostId: "host_mini" }, { experimental_caller: { kind: "plugin", pluginId: "nosy" } }),
    ).rejects.toThrow("other plugins cannot open a session");
  });

  it("closes a WebSocket that brings no valid ticket", async () => {
    const { harness } = await load();
    const forged = await harness.experimental_openWebSocket(`${VNC_ROUTE}?host=host_mini&flow=${FLOW_VERSION}&token=forged`);
    expect(forged.closeCalls).toEqual([{ code: CloseCode.policy, reason: "unknown or already used ticket" }]);

    const ticket = (await harness.callRpc("openSession", { hostId: "host_mini" })) as { token: string };
    const elsewhere = await harness.experimental_openWebSocket(`${VNC_ROUTE}?host=host_laptop&flow=${FLOW_VERSION}&token=${ticket.token}`);
    expect(elsewhere.closeCalls).toEqual([{ code: CloseCode.policy, reason: "ticket is for another Mac" }]);
    expect(await harness.callRpc("sessions", {})).toEqual({ sessions: [] });
  });

  it("Close all voids a ticket whose WebSocket has not arrived yet", async () => {
    const { harness } = await load();
    const ticket = (await harness.callRpc("openSession", { hostId: "host_mini" })) as { token: string };
    await harness.callRpc("closeAll", {});
    const late = await harness.experimental_openWebSocket(`${VNC_ROUTE}?host=host_mini&flow=${FLOW_VERSION}&token=${ticket.token}`);
    expect(late.closeCalls).toEqual([{ code: CloseCode.policy, reason: "unknown or already used ticket" }]);
  });

  it("Close all voids a ticket request still on its way", async () => {
    const { harness } = await load();
    let release: () => void = () => {};
    const configured = new Promise<void>((resolve) => (release = resolve));
    harness.sdk.stub("system.config", async () => {
      await configured;
      return { primaryHostId: "host_mini" };
    });
    const pending = harness.callRpc("openSession", { hostId: "host_mini" });
    await harness.callRpc("closeAll", {});
    release();
    await expect(pending).rejects.toThrow("Close all ended sessions while this one was starting");
  });

  it("answers the session list and Close all with nothing open", async () => {
    const { harness } = await load();
    expect(await harness.callRpc("sessions", {})).toEqual({ sessions: [] });
    expect(await harness.callRpc("closeAll", {})).toEqual({ closed: 0 });
    expect(harness.realtimeSignals.filter((signal) => signal.channel === SESSIONS_CHANGED)).toEqual([]);
  });
});
