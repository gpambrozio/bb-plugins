// @vitest-environment jsdom
/**
 * The page against a fake server, with noVNC and the relay's WebSocket
 * replaced: it points at System Settings when Screen Sharing is off, a
 * session asks for a ticket and opens the relay with it, the sign-in goes to
 * noVNC and nowhere else, View only reaches noVNC, leaving the page keeps the
 * session for when the user comes back, the pointer stays visible, and every
 * way out — Disconnect, no input, the server ending it — closes the session
 * and says why.
 */
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { PluginNavPanelProps } from "@get-bb/plugin-sdk/app";
import { renderSlot, type PluginRpcTestHandlers } from "@get-bb/plugin-sdk/testing/app";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CloseCode, LOST_AFTER_MS, PING_EVERY_MS, PING_FRAME, PONG_FRAME, SESSIONS_CHANGED, type HostEntry, type Machine, type ScreenStatus } from "../shared/channels";
import type { RpcContract } from "../shared/contract";
import { ScreenPanel, SessionsHeader } from "./screen-panel";
import { hostDirectory } from "./hosts";
import { screenSessions } from "./session-store";
import { LOST_MESSAGE } from "./end-message";
import { clipboardPreference } from "./clipboard";

class FakeSocket extends EventTarget {
  closed = false;
  readyState = 1;
  /** Whether the relay behind it answers pings; false is a server gone with the socket left open. */
  answering = true;
  pings = 0;
  constructor(readonly url: string) {
    super();
  }
  send(data: unknown): void {
    if (data !== PING_FRAME) return;
    this.pings++;
    if (this.answering) this.dispatchEvent(new MessageEvent("message", { data: PONG_FRAME }));
  }
  close(): void {
    this.closed = true;
  }
  /** The relay closing it. */
  closeFromServer(code: number, reason = ""): void {
    this.dispatchEvent(Object.assign(new Event("close"), { code, reason }));
  }
}

class FakeRfb extends EventTarget {
  viewOnly = false;
  credentials: unknown[] = [];
  /** Keys sent with sendKey: [keysym, down]. */
  keys: Array<[number, boolean]> = [];
  disconnects = 0;
  focused = 0;
  constructor(
    readonly target: HTMLElement,
    readonly socket: FakeSocket,
    /** The "Scroll speed" setting, as the store hands it to the wheel handler. */
    readonly scrollSpeed: () => number,
  ) {
    super();
  }
  emit(type: string, detail: unknown = {}): void {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }
  sendCredentials(credentials: unknown): void {
    this.credentials.push(credentials);
  }
  sendKey(keysym: number, _code: string, down: boolean): void {
    if (!this.viewOnly) this.keys.push([keysym, down]);
  }
  focus(): void {
    this.focused++;
  }
  disconnect(): void {
    this.disconnects++;
    this.emit("disconnect", { clean: true });
  }
}

const fakes = vi.hoisted(() => ({ sockets: [] as unknown[], rfbs: [] as unknown[] }));

vi.mock("./rfb", () => ({
  openRelaySocket: (url: string) => {
    const socket = new FakeSocket(url);
    fakes.sockets.push(socket);
    return socket;
  },
  createRfb: (target: HTMLElement, socket: FakeSocket, scrollSpeed: () => number) => {
    const rfb = new FakeRfb(target, socket, scrollSpeed);
    fakes.rfbs.push(rfb);
    return rfb;
  },
  releaseRemoteButtons: () => {},
}));

const bb = vi.hoisted(() => ({ hasMachineIcons: true }));

vi.mock("./bb-features", async (original) => {
  const actual = await original<typeof import("./bb-features")>();
  return { machineIconName: (machine: Machine) => (bb.hasMachineIcons ? actual.machineIconName(machine) : null) };
});

const sockets = fakes.sockets as FakeSocket[];
const rfbs = fakes.rfbs as FakeRfb[];

beforeEach(() => {
  sockets.length = 0;
  rfbs.length = 0;
});

afterEach(() => {
  cleanup();
  // The session belongs to the window, so it outlives each test's page.
  screenSessions.reset();
  hostDirectory.reset();
  clipboardPreference.reset();
});

const ready: ScreenStatus = {
  hostId: "host_mini",
  hostName: "MacMini",
  isServer: true,
  state: "ready",
  rfbVersion: "RFB 003.889",
  securityTypes: [30, 33, 36, 35],
  signInSupported: true,
  refusedReason: null,
  unreachableReason: null,
};

/** What bb before 0.52 says of a machine: neither its kind nor its system. */
const unknownMachine: Machine = { kind: null, os: null };
const mini: HostEntry = { id: "host_mini", name: "MacMini", connected: true, isServer: true, machine: unknownMachine };

function stubs(handlers: Partial<PluginRpcTestHandlers<RpcContract>>): PluginRpcTestHandlers<RpcContract> {
  return {
    hosts: () => ({ hosts: [mini] }),
    sessions: () => ({ sessions: [] }),
    openSession: () => ({ token: "tkt", expiresAt: Date.now() + 30_000 }),
    ...handlers,
  } as PluginRpcTestHandlers<RpcContract>;
}

function renderPanel(handlers: Partial<PluginRpcTestHandlers<RpcContract>> = {}, settings?: Record<string, string | number | boolean>) {
  return renderSlot<PluginNavPanelProps, RpcContract>({ component: ScreenPanel }, { subPath: "" }, {
    rpc: stubs({ status: () => ready, ...handlers }),
    ...(settings === undefined ? {} : { settings }),
  });
}

/** The Connect buttons: the toolbar's, then the one under the page's text. */
async function connectButtons(): Promise<{ toolbar: HTMLButtonElement; body: HTMLButtonElement }> {
  const [toolbar, body, ...rest] = (await screen.findAllByRole("button", { name: "Connect" })) as HTMLButtonElement[];
  expect(rest).toEqual([]);
  if (toolbar === undefined || body === undefined) throw new Error("expected two Connect buttons");
  return { toolbar, body };
}

async function connect(which: "toolbar" | "body" = "body") {
  fireEvent.click((await connectButtons())[which]);
  await waitFor(() => expect(rfbs).toHaveLength(1));
  return rfbs[0] as FakeRfb;
}

describe("the Screen Sharing page", () => {
  it("sends the user to System Settings when Screen Sharing is off, and checks again", async () => {
    let calls = 0;
    const view = renderPanel({
      status: () => {
        calls++;
        return calls === 1 ? { ...ready, state: "off", rfbVersion: null, securityTypes: [] } : ready;
      },
    });
    expect(await screen.findByText("Screen Sharing is off on MacMini")).toBeTruthy();
    expect(screen.getByText("System Settings → General → Sharing")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    await connectButtons();
    expect(view.rpcCalls.filter((call) => call.method === "status")).toHaveLength(2);
  });

  it("will not connect from a page the browser does not treat as secure", async () => {
    const original = Object.getOwnPropertyDescriptor(window, "isSecureContext");
    Object.defineProperty(window, "isSecureContext", { value: false, configurable: true });
    try {
      renderPanel();
      expect(await screen.findByText(/plain http:\/\/ address/)).toBeTruthy();
      const { toolbar, body } = await connectButtons();
      expect(toolbar.disabled).toBe(true);
      expect(body.disabled).toBe(true);
    } finally {
      if (original === undefined) Reflect.deleteProperty(window, "isSecureContext");
      else Object.defineProperty(window, "isSecureContext", original);
    }
  });

  it("says when Screen Sharing is turning connections away", async () => {
    renderPanel({
      status: () => ({ ...ready, state: "refused", securityTypes: [], signInSupported: false, refusedReason: "Too many authentication failures" }),
    });
    expect(await screen.findByText("Screen Sharing on MacMini is turning connections away")).toBeTruthy();
    expect(screen.getByText("“Too many authentication failures”")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
  });

  it("says when the bb server is not on a Mac", async () => {
    renderPanel({ status: () => ({ ...ready, state: "unsupported", rfbVersion: null, securityTypes: [] }) });
    expect(await screen.findByText("Not a Mac")).toBeTruthy();
    expect(screen.getByText(/The bb server is not running on a Mac/)).toBeTruthy();
  });

  it("opens the relay with a fresh ticket, signs in through noVNC only, and shows the screen", async () => {
    const log = vi.spyOn(console, "log");
    const info = vi.spyOn(console, "info");
    const view = renderPanel();
    const rfb = await connect();

    expect(view.rpcCalls.find((call) => call.method === "openSession")?.input).toEqual({ hostId: "host_mini" });
    const url = new URL(rfb.socket.url);
    expect(url.pathname).toBe("/api/v1/plugins/screen-sharing/http/vnc");
    expect(url.protocol).toBe(window.location.protocol === "https:" ? "wss:" : "ws:");
    expect(url.host).toBe(window.location.host);
    expect(url.searchParams.get("host")).toBe("host_mini");
    expect(url.searchParams.get("token")).toBe("tkt");
    expect(screen.getByText("Connecting to MacMini…")).toBeTruthy();

    act(() => rfb.emit("credentialsrequired", { types: ["username", "password"] }));
    fireEvent.change(screen.getByLabelText("User name"), { target: { value: "captain" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "hunter2" } });
    expect((screen.getByLabelText("Password") as HTMLInputElement).type).toBe("password");
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    expect(rfb.credentials).toEqual([{ username: "captain", password: "hunter2" }]);
    expect(screen.queryByLabelText("Password")).toBeNull();
    expect(screen.getByText("Signing in…")).toBeTruthy();
    expect(JSON.stringify(view.rpcCalls)).not.toContain("hunter2");
    for (const spy of [log, info]) expect(JSON.stringify(spy.mock.calls)).not.toContain("hunter2");

    act(() => rfb.emit("connect"));
    expect(screen.queryByText("Signing in…")).toBeNull();
    expect(rfb.focused).toBe(1);
    expect(rfb.target.parentElement).toBe(screen.getByTestId("vnc-screen"));
  });

  it("connects from the button under the page's text and from the toolbar alike", async () => {
    const view = renderPanel();
    const { body } = await connectButtons();
    expect(body.closest("div")?.textContent).toContain("A session keeps running in this bb window");
    const fromBody = await connect("body");
    fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
    expect(fromBody.disconnects).toBe(1);

    rfbs.length = 0;
    const fromToolbar = await connect("toolbar");
    expect(fromToolbar.socket.url).toContain("host=host_mini");
    expect(view.rpcCalls.filter((call) => call.method === "openSession")).toHaveLength(2);
    // While a session is open there is only the toolbar's Disconnect.
    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
  });

  it("hands View only to noVNC, before and during a session", async () => {
    renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: "View only" }));
    const rfb = await connect();
    expect(rfb.viewOnly).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "View only" }));
    expect(rfb.viewOnly).toBe(false);
    expect(screen.getByRole("button", { name: "View only" }).getAttribute("aria-pressed")).toBe("false");
  });

  it("disconnects on Disconnect", async () => {
    renderPanel();
    const rfb = await connect();
    act(() => rfb.emit("connect"));
    fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
    expect(rfb.disconnects).toBe(1);
    expect(await screen.findByText("Disconnected.")).toBeTruthy();
    await connectButtons();
  });

  it("keeps the session when the user leaves the page, and shows the same one on return", async () => {
    const first = renderPanel();
    const rfb = await connect();
    act(() => rfb.emit("credentialsrequired", { types: ["username", "password"] }));
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "hunter2" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    act(() => rfb.emit("connect"));
    first.unmount();

    expect(rfb.disconnects).toBe(0);
    expect(rfb.socket.closed).toBe(false);
    expect(rfb.target.isConnected).toBe(false);

    const second = renderPanel();
    expect(await screen.findByRole("button", { name: "Disconnect" })).toBeTruthy();
    expect(rfb.target.parentElement).toBe(screen.getByTestId("vnc-screen"));
    expect(screen.queryByLabelText("Password")).toBeNull();
    expect(rfbs).toHaveLength(1);
    expect(rfb.credentials).toHaveLength(1);
    expect(second.rpcCalls.some((call) => call.method === "openSession")).toBe(false);
    expect(rfb.focused).toBe(2);
  });

  it("never opens a socket when Disconnect comes before the ticket", async () => {
    let release: (value: { token: string; expiresAt: number }) => void = () => {};
    renderPanel({ openSession: () => new Promise((resolve) => (release = resolve)) });
    fireEvent.click((await connectButtons()).body);
    fireEvent.click(await screen.findByRole("button", { name: "Disconnect" }));
    release({ token: "late", expiresAt: 0 });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(sockets).toEqual([]);
    expect(await screen.findByText("Disconnected.")).toBeTruthy();
  });

  it("Close all cancels this window's session while it is still waiting for its ticket", async () => {
    let release: (value: { token: string; expiresAt: number }) => void = () => {};
    const view = renderSlot<PluginNavPanelProps, RpcContract>(
      {
        component: (props: PluginNavPanelProps) => (
          <>
            <SessionsHeader {...props} />
            <ScreenPanel {...props} />
          </>
        ),
      },
      { subPath: "" },
      {
        rpc: stubs({
          status: () => ready,
          openSession: () => new Promise((resolve) => (release = resolve)),
          closeAll: () => ({ closed: 1 }),
        }),
      },
    );
    fireEvent.click((await connectButtons()).body);
    const session = { id: "elsewhere", hostId: "host_mini", openedAt: 1, lastActivityAt: 1 };
    await view.emitRealtime(SESSIONS_CHANGED, { sessions: [session] });
    fireEvent.click(await screen.findByRole("button", { name: "Close all" }));
    release({ token: "late", expiresAt: 0 });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(sockets).toEqual([]);
    expect(await screen.findByText("Closed from bb with Close all.")).toBeTruthy();
    await waitFor(() => expect(view.rpcCalls.some((call) => call.method === "closeAll")).toBe(true));
    // What the server publishes once every session has ended.
    await view.emitRealtime(SESSIONS_CHANGED, { sessions: [] });
  });

  it("shows a pointer over the screen while macOS sends no cursor of its own", async () => {
    renderPanel();
    const rfb = await connect();
    const canvas = document.createElement("canvas");
    rfb.target.append(canvas);
    canvas.style.cursor = "none";
    expect(getComputedStyle(canvas).cursor).toBe("default");
    // A real remote cursor is left alone.
    canvas.style.cursor = "url(data:image/png;base64,AAAA) 1 1, default";
    expect(getComputedStyle(canvas).cursor).toContain("url(");
  });

  it("ends a session after 30 minutes without keyboard or mouse use, and not before", async () => {
    renderPanel();
    const rfb = await connect();
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    try {
      act(() => rfb.emit("connect"));
      const minutes = (count: number) => act(() => vi.advanceTimersByTime(count * 60_000));
      minutes(29);
      fireEvent.pointerMove(rfb.target);
      minutes(29);
      expect(rfb.disconnects).toBe(0);
      fireEvent.keyDown(rfb.target, { key: "a" });
      minutes(29);
      expect(rfb.disconnects).toBe(0);
      minutes(2);
      expect(rfb.disconnects).toBe(1);
    } finally {
      vi.useRealTimers();
    }
    expect(await screen.findByText("Closed after 30 minutes without keyboard or mouse use.")).toBeTruthy();
  });

  it("ends an unseen session after 30 minutes without input, and says so on return", async () => {
    const view = renderPanel();
    const rfb = await connect();
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    try {
      act(() => rfb.emit("connect"));
      view.unmount();
      act(() => vi.advanceTimersByTime(29 * 60_000));
      expect(rfb.disconnects).toBe(0);
      act(() => vi.advanceTimersByTime(2 * 60_000));
      expect(rfb.disconnects).toBe(1);
    } finally {
      vi.useRealTimers();
    }
    renderPanel();
    expect(await screen.findByText("Closed after 30 minutes without keyboard or mouse use.")).toBeTruthy();
  });

  it("says why the server ended a session", async () => {
    renderPanel();
    const rfb = await connect();
    act(() => rfb.emit("connect"));
    act(() => {
      rfb.socket.closeFromServer(CloseCode.closedByUser, "closed from bb");
      rfb.emit("disconnect", { clean: false });
    });
    expect(await screen.findByText("Closed from bb with Close all.")).toBeTruthy();
  });

  it("says the connection was lost within seconds when the relay goes quiet and its socket stays open", async () => {
    renderPanel();
    const { body } = await connectButtons();
    // The pings start with the socket, before the sign-in. (Testing Library's waitFor polls with
    // setInterval, so this waits for the socket by hand.)
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    try {
      fireEvent.click(body);
      for (let turn = 0; turn < 50 && rfbs.length === 0; turn++) await act(() => Promise.resolve());
      const rfb = rfbs[0] as FakeRfb;
      const socket = sockets[0] as FakeSocket;
      act(() => rfb.emit("connect"));
      // Answered pings keep it going, for as long as it lasts.
      act(() => vi.advanceTimersByTime(10 * LOST_AFTER_MS));
      expect(socket.pings).toBeGreaterThan(0);
      expect(rfb.disconnects).toBe(0);
      // bb restarts behind the tunnel: no close event reaches the page, and nothing more arrives.
      socket.answering = false;
      act(() => vi.advanceTimersByTime(LOST_AFTER_MS));
      expect(rfb.disconnects).toBe(0);
      act(() => vi.advanceTimersByTime(2 * PING_EVERY_MS));
      expect(rfb.disconnects).toBe(1);
    } finally {
      vi.useRealTimers();
    }
    expect(await screen.findByText(LOST_MESSAGE)).toBeTruthy();
    expect(screenSessions.for("host_mini").getSnapshot().stage.kind).toBe("idle");
    expect((await connectButtons()).toolbar.disabled).toBe(false);
  });

  it("scrolls at the speed set in the plugin's settings, 3 when none is set", async () => {
    const view = renderPanel();
    const rfb = await connect();
    act(() => rfb.emit("connect"));
    expect(rfb.scrollSpeed()).toBe(3);
    view.unmount();
    // The setting is read where the screen is shown; the running session picks it up.
    renderPanel({}, { scrollSpeed: "5" });
    await waitFor(() => expect(rfb.scrollSpeed()).toBe(5));
  });

  it("says when macOS refused the sign-in", async () => {
    renderPanel();
    const rfb = await connect();
    act(() => {
      rfb.emit("securityfailure", { status: 1, reason: "Authentication failed" });
      rfb.socket.closeFromServer(CloseCode.normal, "Screen Sharing closed the connection");
      rfb.emit("disconnect", { clean: false });
    });
    expect(await screen.findByText("Sign-in failed: Authentication failed.")).toBeTruthy();
  });

  it("says when no ticket was given", async () => {
    renderPanel({
      openSession: () => {
        throw new Error("MacMini is offline");
      },
    });
    fireEvent.click((await connectButtons()).body);
    expect(await screen.findByText("Could not start a session: MacMini is offline")).toBeTruthy();
    expect(sockets).toEqual([]);
  });
});

describe("the Mac picker, at the left of the toolbar", () => {
  const laptop: HostEntry = { id: "host_laptop", name: "MacBook Pro", connected: true, isServer: false, machine: unknownMachine };
  const desk: HostEntry = { id: "host_desk", name: "DeskMac", connected: true, isServer: false, machine: unknownMachine };
  const linux: HostEntry = { id: "host_linux", name: "buildbox", connected: true, isServer: false, machine: unknownMachine };
  const away: HostEntry = { id: "host_away", name: "Travel MacBook", connected: false, isServer: false, machine: unknownMachine };
  const statuses: Record<string, ScreenStatus> = {
    host_mini: ready,
    host_laptop: { ...ready, hostId: "host_laptop", hostName: "MacBook Pro", isServer: false },
    host_desk: { ...ready, hostId: "host_desk", hostName: "DeskMac", isServer: false, state: "off", rfbVersion: null, securityTypes: [] },
    host_linux: { ...ready, hostId: "host_linux", hostName: "buildbox", isServer: false, state: "unsupported", rfbVersion: null, securityTypes: [] },
    host_away: { ...ready, hostId: "host_away", hostName: "Travel MacBook", isServer: false, state: "offline", rfbVersion: null, securityTypes: [] },
  };

  /** The page as bb shows it: the title bar's right side above the body. */
  function renderWithTitleBar(handlers: Partial<PluginRpcTestHandlers<RpcContract>> = {}) {
    return renderSlot<PluginNavPanelProps, RpcContract>(
      {
        component: (props: PluginNavPanelProps) => (
          <>
            <div data-testid="title-bar">
              <SessionsHeader {...props} />
            </div>
            <ScreenPanel {...props} />
          </>
        ),
      },
      { subPath: "" },
      {
        rpc: stubs({
          hosts: () => ({ hosts: [mini, laptop, desk, linux, away] }),
          status: ({ hostId }) => statuses[hostId] as ScreenStatus,
          openSession: ({ hostId }) => ({ token: `tkt-${hostId}`, expiresAt: Date.now() + 30_000 }),
          ...handlers,
        }),
      },
    );
  }

  const picker = () => screen.getByRole("button", { name: /^Mac: / });

  async function openPicker(): Promise<HTMLElement> {
    fireEvent.pointerDown(picker(), { button: 0, ctrlKey: false, pointerType: "mouse" });
    return screen.findByRole("menu");
  }

  async function pick(name: RegExp): Promise<void> {
    const menu = await openPicker();
    fireEvent.click(within(menu).getByRole("menuitem", { name }));
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  }

  /** The machine icons drawn in `within`, by the name bb gives each. */
  const machineIcons = (within: HTMLElement) =>
    Array.from(within.querySelectorAll('[data-icon^="machine:"]')).map((icon) => icon.getAttribute("data-icon"));

  /** The menu's entries, each as "<name> <state>". */
  async function entries(): Promise<string[]> {
    const menu = await openPicker();
    const listed = within(menu)
      .getAllByRole("menuitem")
      .map((item) => Array.from(item.querySelectorAll("span")).map((part) => part.textContent).filter((text) => text !== "").join(" "));
    fireEvent.keyDown(menu, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    return listed;
  }

  it("leads the toolbar row with the picked Mac and its state, and stays out of the title bar", async () => {
    renderWithTitleBar();
    await waitFor(() => expect(picker().getAttribute("aria-label")).toBe("Mac: MacMini, On"));
    expect(picker().textContent).toContain("MacMini");
    await connectButtons();
    const row = screen.getByRole("button", { name: "View only" }).closest(".border-b") as HTMLElement;
    expect(row.contains(picker())).toBe(true);
    expect(row.firstElementChild?.contains(picker())).toBe(true);
    expect(within(screen.getByTestId("title-bar")).queryByRole("button", { name: /^Mac: / })).toBeNull();
  });

  it("stays in reach whatever the picked Mac says, while its status is checked and when it is not ready", async () => {
    let answer: (status: ScreenStatus) => void = () => {};
    renderWithTitleBar({
      status: ({ hostId }) =>
        hostId === "host_mini" ? new Promise<ScreenStatus>((resolve) => (answer = resolve)) : (statuses[hostId] as ScreenStatus),
    });
    expect(await screen.findByText("Checking Screen Sharing on MacMini…")).toBeTruthy();
    expect(picker().getAttribute("aria-label")).toBe("Mac: MacMini, Checking…");
    expect(screen.queryByRole("button", { name: "View only" })).toBeNull();
    await pick(/DeskMac/);
    expect(await screen.findByText("Screen Sharing is off on DeskMac")).toBeTruthy();
    expect(picker().getAttribute("aria-label")).toBe("Mac: DeskMac, Screen Sharing off");
    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
    await pick(/Travel MacBook/);
    expect(await screen.findByText("Travel MacBook is offline")).toBeTruthy();
    act(() => answer(ready));
  });

  it("lists every machine with whether its Screen Sharing is on", async () => {
    const view = renderWithTitleBar();
    await waitFor(() => expect(view.rpcCalls.filter((call) => call.method === "status")).toHaveLength(5));
    await waitFor(async () =>
      expect(await entries()).toEqual(["MacMini On", "MacBook Pro On", "DeskMac Screen Sharing off", "buildbox Not a Mac", "Travel MacBook Offline"]),
    );
    expect(view.rpcCalls.filter((call) => call.method === "status").map((call) => call.input)).toEqual(
      ["host_mini", "host_laptop", "host_desk", "host_linux", "host_away"].map((hostId) => ({ hostId })),
    );
  });

  it("shows the one machine there is, too", async () => {
    renderPanel();
    await connectButtons();
    await waitFor(() => expect(screen.getByRole("button", { name: "Mac: MacMini, On" })).toBeTruthy());
    expect(screen.getAllByRole("button", { name: /^Mac: / })).toHaveLength(1);
  });

  it("marks a machine known not to be a Mac as soon as it is listed, before any check answers", async () => {
    const known: HostEntry = { ...linux, machine: { kind: "server", os: { family: "linux", id: "ubuntu", idLike: ["debian"] } } };
    renderWithTitleBar({ hosts: () => ({ hosts: [mini, laptop, known] }), status: () => new Promise<ScreenStatus>(() => {}) });
    await waitFor(() => expect(picker()).toBeTruthy());
    expect(await entries()).toEqual(["MacMini Checking…", "MacBook Pro Checking…", "buildbox Not a Mac"]);
  });

  it("draws bb's machine icon beside each name", async () => {
    const macbook: HostEntry = { ...laptop, machine: { kind: "laptop", os: { family: "macos", id: null, idLike: [] } } };
    const ubuntu: HostEntry = { ...linux, machine: { kind: "server", os: { family: "linux", id: "ubuntu", idLike: ["debian"] } } };
    renderWithTitleBar({ hosts: () => ({ hosts: [mini, macbook, ubuntu] }) });
    await waitFor(() => expect(picker()).toBeTruthy());
    expect(machineIcons(picker())).toEqual(["machine:unknown"]);
    expect(machineIcons(await openPicker())).toEqual(["machine:unknown", "machine:laptop:apple", "machine:server:ubuntu"]);
  });

  it("draws no machine icon on a bb that has none", async () => {
    bb.hasMachineIcons = false;
    try {
      renderWithTitleBar();
      await waitFor(() => expect(picker()).toBeTruthy());
      expect(machineIcons(picker())).toEqual([]);
      expect(machineIcons(await openPicker())).toEqual([]);
    } finally {
      bb.hasMachineIcons = true;
    }
  });

  it("shows a list from before the update, which says nothing of what the machines are", async () => {
    const { machine: _machine, ...before } = mini;
    renderWithTitleBar({ hosts: () => ({ hosts: [before as HostEntry] }) });
    await waitFor(() => expect(picker().getAttribute("aria-label")).toBe("Mac: MacMini, On"));
  });

  it("keeps the machine picked when the list comes back in another order", async () => {
    let list = [mini, linux, laptop];
    const first = renderWithTitleBar({ hosts: () => ({ hosts: list }) });
    await waitFor(() => expect(picker()).toBeTruthy());
    await pick(/buildbox/);
    first.unmount();
    list = [mini, laptop, { ...linux, machine: { kind: "server", os: { family: "linux", id: null, idLike: [] } } }];
    renderWithTitleBar({ hosts: () => ({ hosts: list }) });
    await waitFor(() => expect(picker().getAttribute("aria-label")).toBe("Mac: buildbox, Not a Mac"));
  });

  it("trusts a newer check over the list when a Mac comes online", async () => {
    renderWithTitleBar({
      hosts: () => ({ hosts: [mini, away] }),
      status: ({ hostId }) => (hostId === "host_away" ? { ...(statuses.host_laptop as ScreenStatus), hostId, hostName: "Travel MacBook" } : ready),
    });
    await waitFor(async () => expect(await entries()).toContain("Travel MacBook On"));
  });

  it("says where to turn Screen Sharing on, on the Mac picked", async () => {
    renderWithTitleBar();
    await connectButtons();
    await pick(/DeskMac/);
    expect(await screen.findByText("Screen Sharing is off on DeskMac")).toBeTruthy();
    expect(screen.getByText(/On DeskMac, open/)).toBeTruthy();
    expect(picker().getAttribute("aria-label")).toBe("Mac: DeskMac, Screen Sharing off");
    await pick(/Travel MacBook/);
    expect(await screen.findByText("Travel MacBook is offline")).toBeTruthy();
    await pick(/buildbox/);
    expect(await screen.findByText(/buildbox is not a Mac/)).toBeTruthy();
  });

  it("connects to the Mac picked, saying what to expect from one reached through bb", async () => {
    const view = renderWithTitleBar();
    await connectButtons();
    expect(screen.queryByText(/about half a second/)).toBeNull();
    await pick(/MacBook Pro/);
    expect(await screen.findByText(/about half a second between a key or click/)).toBeTruthy();
    const rfb = await connect();
    expect(view.rpcCalls.find((call) => call.method === "openSession")?.input).toEqual({ hostId: "host_laptop" });
    expect(new URL(rfb.socket.url).searchParams.get("host")).toBe("host_laptop");
    expect(new URL(rfb.socket.url).searchParams.get("token")).toBe("tkt-host_laptop");
    expect(screen.getByText("Connecting to MacBook Pro…")).toBeTruthy();
    await waitFor(() => expect(picker().getAttribute("aria-label")).toBe("Mac: MacBook Pro, Live"));
  });

  it("keeps sessions to several Macs at once, showing the one picked, and Close all ends them all", async () => {
    renderWithTitleBar({ closeAll: () => ({ closed: 2 }) });
    const onMini = await connect();
    act(() => onMini.emit("connect"));

    await pick(/MacBook Pro/);
    fireEvent.click((await connectButtons()).body);
    await waitFor(() => expect(rfbs).toHaveLength(2));
    const onLaptop = rfbs[1] as FakeRfb;
    act(() => onLaptop.emit("connect"));
    // The other session runs on, put away with its input suspended.
    expect(onMini.target.isConnected).toBe(false);
    expect(onMini.viewOnly).toBe(true);
    expect(onMini.disconnects).toBe(0);
    expect(onLaptop.target.parentElement).toBe(screen.getByTestId("vnc-screen"));
    expect(await entries()).toEqual(expect.arrayContaining(["MacMini Live", "MacBook Pro Live"]));

    await pick(/MacMini/);
    await waitFor(() => expect(onMini.target.parentElement).toBe(screen.getByTestId("vnc-screen")));
    expect(onMini.viewOnly).toBe(false);
    expect(onLaptop.viewOnly).toBe(true);
    expect(rfbs).toHaveLength(2);

    act(() => screenSessions.disconnectAll("Closed from bb with Close all."));
    expect(onMini.disconnects).toBe(1);
    expect(onLaptop.disconnects).toBe(1);
  });

  it("shows the Mac picked last when the page opens again", async () => {
    const first = renderWithTitleBar();
    await connectButtons();
    await pick(/MacBook Pro/);
    const rfb = await connect();
    act(() => rfb.emit("connect"));
    first.unmount();
    renderWithTitleBar();
    expect(await screen.findByRole("button", { name: "Disconnect" })).toBeTruthy();
    expect(picker().getAttribute("aria-label")).toBe("Mac: MacBook Pro, Live");
    expect(rfb.target.parentElement).toBe(screen.getByTestId("vnc-screen"));
  });

  it("says when bb could not list the machines, and tries again", async () => {
    let calls = 0;
    renderPanel({
      hosts: () => {
        calls++;
        if (calls === 1) throw new Error("server busy");
        return { hosts: [mini] };
      },
    });
    expect(await screen.findByText("server busy")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await connectButtons();
  });
});

describe("the page's title bar", () => {
  it("shows open sessions from any device and closes them all", async () => {
    const view = renderSlot<PluginNavPanelProps, RpcContract>({ component: SessionsHeader }, { subPath: "" }, {
      rpc: stubs({ closeAll: () => ({ closed: 2 }) }),
    });
    expect(screen.queryByRole("button", { name: "Close all" })).toBeNull();
    const session = { id: "s", hostId: "host_mini", openedAt: 1, lastActivityAt: 1 };
    await view.emitRealtime(SESSIONS_CHANGED, { sessions: [session, { ...session, id: "t" }] });
    expect(await screen.findByText("2 sessions open")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Close all" }));
    await waitFor(() => expect(view.rpcCalls.some((call) => call.method === "closeAll")).toBe(true));
  });
});

describe("the page's keyboard controls", () => {
  async function connected(): Promise<FakeRfb> {
    renderPanel();
    const rfb = await connect();
    act(() => rfb.emit("connect"));
    return rfb;
  }

  it("sends a shortcut from the Send keys menu, and says Full screen needs another browser here", async () => {
    const rfb = await connected();
    expect((screen.getByRole("button", { name: "Full screen" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Send keys" }));
    expect(screen.getByText(/can’t hand its own shortcuts/)).toBeTruthy();
    fireEvent.click(screen.getByRole("menuitem", { name: /Spotlight/ }));
    expect(rfb.keys).toEqual([
      [0xffeb, true],
      [0x20, true],
      [0x20, false],
      [0xffeb, false],
    ]);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("holds ⌘ for the app switcher until Release ⌘", async () => {
    const rfb = await connected();
    fireEvent.click(screen.getByRole("button", { name: "Send keys" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /app switcher/ }));
    expect(await screen.findByText(/⌘ is held down on MacMini/)).toBeTruthy();
    rfb.keys.length = 0;
    fireEvent.click(screen.getByRole("button", { name: "Release ⌘" }));
    expect(rfb.keys).toEqual([[0xffeb, false]]);
    expect(screen.queryByText(/⌘ is held down/)).toBeNull();
  });

  it("offers neither while View only", async () => {
    await connected();
    fireEvent.click(screen.getByRole("button", { name: "View only" }));
    expect((screen.getByRole("button", { name: "Send keys" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Full screen" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("puts the whole page in full screen with the keyboard locked, and says how to get out", async () => {
    let fullscreenElement: Element | null = null;
    const requestFullscreen = vi.fn(async function (this: Element) {
      fullscreenElement = this;
      document.dispatchEvent(new Event("fullscreenchange"));
    });
    Object.defineProperty(navigator, "keyboard", { value: { lock: vi.fn(async () => {}), unlock: vi.fn() }, configurable: true });
    Object.defineProperty(document, "fullscreenElement", { get: () => fullscreenElement, configurable: true });
    Object.defineProperty(document, "exitFullscreen", {
      value: async () => {
        fullscreenElement = null;
        document.dispatchEvent(new Event("fullscreenchange"));
      },
      configurable: true,
    });
    const original = Element.prototype.requestFullscreen;
    Element.prototype.requestFullscreen = requestFullscreen as unknown as Element["requestFullscreen"];
    try {
      await connected();
      fireEvent.click(screen.getByRole("button", { name: "Full screen" }));
      expect(await screen.findByText(/Hold Esc to leave full screen/)).toBeTruthy();
      expect(screen.getByText(/⌘Tab, ⌘Space, ⌘` and Mission Control stay on this computer/)).toBeTruthy();
      const page = requestFullscreen.mock.contexts[0] as Element;
      expect(page.contains(screen.getByRole("button", { name: "Send keys" }))).toBe(true);
      expect(page.contains(screen.getByTestId("vnc-screen"))).toBe(true);
      expect(screen.getByRole("button", { name: "Full screen" }).getAttribute("aria-pressed")).toBe("true");
    } finally {
      Element.prototype.requestFullscreen = original;
      Reflect.deleteProperty(navigator, "keyboard");
    }
  });
});

describe("the page's clipboard controls", () => {
  /** This computer's clipboard, as `navigator.clipboard.readText` gives it. */
  let local: string;
  /** The Mac's clipboard, as the server's `clipboardRead` and `clipboardWrite` answer for it. */
  let mac: { text: string; changeCount: number; writes: string[]; error: string | null };
  const account = { userName: "alice", fullName: "Alice Example" };

  beforeEach(() => {
    local = "";
    mac = { text: "", changeCount: 1, writes: [], error: null };
    Object.defineProperty(navigator, "clipboard", { value: { readText: vi.fn(async () => local) }, configurable: true });
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
  });

  afterEach(() => {
    Reflect.deleteProperty(navigator, "clipboard");
    vi.restoreAllMocks();
  });

  function renderWithMac() {
    return renderPanel({
      clipboardRead: ({ since }: { since: number | null }) => {
        if (mac.error !== null) throw new Error(mac.error);
        return {
        account,
        changeCount: mac.changeCount,
        text: since === null || since === mac.changeCount ? null : mac.text,
        tooLarge: false,
        };
      },
      clipboardWrite: ({ text }: { text: string }) => {
        mac.writes.push(text);
        mac.text = text;
        mac.changeCount++;
        return { account, changeCount: mac.changeCount };
      },
    } as Partial<PluginRpcTestHandlers<RpcContract>>);
  }

  async function connected(userName?: string) {
    const view = renderWithMac();
    const rfb = await connect();
    if (userName !== undefined) {
      act(() => rfb.emit("credentialsrequired", { types: ["username", "password"] }));
      fireEvent.change(screen.getByLabelText("User name"), { target: { value: userName } });
      fireEvent.change(screen.getByLabelText("Password"), { target: { value: "pw" } });
      fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    }
    act(() => rfb.emit("connect"));
    await waitFor(() => expect(view.rpcCalls.some((call) => call.method === "clipboardRead")).toBe(true));
    return { view, rfb };
  }

  async function pick(item: RegExp | string): Promise<void> {
    fireEvent.click(screen.getByRole("button", { name: "Clipboard" }));
    const role = item === "Auto sync clipboard" ? "menuitemcheckbox" : "menuitem";
    await act(async () => {
      fireEvent.click(screen.getByRole(role, { name: item }));
    });
  }

  it("sends this computer's clipboard to the Mac, and copies the Mac's here, any characters", async () => {
    const { view } = await connected("alice");
    local = "from here 🙂";
    await pick(/Send clipboard/);
    await waitFor(() => expect(mac.writes).toEqual(["from here 🙂"]));
    expect(view.rpcCalls.find((call) => call.method === "clipboardWrite")?.input).toEqual({ hostId: "host_mini", text: "from here 🙂" });
    expect(screen.getByRole("status").textContent).toContain("Sent this computer’s clipboard to MacMini.");
    expect(screen.queryByRole("menu")).toBeNull();

    mac.text = "from the Mac 日本語";
    mac.changeCount++;
    await pick(/Receive clipboard/);
    await waitFor(() => expect(view.experimental_clipboardWrites).toEqual([{ text: "from the Mac 日本語" }]));
    expect(screen.getByRole("status").textContent).toContain("Copied MacMini’s clipboard to this computer.");
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByRole("status")).toBeNull();
  });

  /** The open menu's items, by role. */
  function menuItems(): string[] {
    return Array.from(screen.getByRole("menu").querySelectorAll('[role="menuitem"], [role="menuitemcheckbox"]'), (item) => item.textContent ?? "");
  }

  it("offers its three items, and says in small print whose clipboard they reach", async () => {
    await connected("alice");
    fireEvent.click(screen.getByRole("button", { name: "Clipboard" }));
    expect(menuItems()).toEqual(["Auto sync clipboard", "Send clipboardto MacMini", "Receive clipboardfrom MacMini"]);
    const note = screen.getByText("Text only. It reaches the clipboard of alice, the account bb runs as on MacMini.");
    expect(note.className).toContain("text-xs");
  });

  it("holds only the reason, one size up, after signing in as another account", async () => {
    await connected("bob");
    fireEvent.click(screen.getByRole("button", { name: "Clipboard" }));
    const reason = await screen.findByText(
      "Clipboard sync reaches only the clipboard of alice, the account bb runs as on MacMini. Sign in as alice to use it.",
    );
    expect(reason.className).toContain("text-sm");
    expect(menuItems()).toEqual([]);
    expect(mac.writes).toEqual([]);
  });

  it("holds only the reason when the Mac's clipboard cannot be reached, and asks again as it opens", async () => {
    mac.error = "old bb on that Mac";
    const { view } = await connected("alice");
    fireEvent.click(screen.getByRole("button", { name: "Clipboard" }));
    expect((await screen.findByText("Could not reach MacMini’s clipboard: old bb on that Mac.")).className).toContain("text-sm");
    expect(menuItems()).toEqual([]);

    mac.error = null;
    fireEvent.click(screen.getByRole("button", { name: "Clipboard" }));
    const reads = view.rpcCalls.filter((call) => call.method === "clipboardRead").length;
    fireEvent.click(screen.getByRole("button", { name: "Clipboard" }));
    await waitFor(() => expect(view.rpcCalls.filter((call) => call.method === "clipboardRead").length).toBe(reads + 1));
    await waitFor(() => expect(menuItems()).toHaveLength(3));
  });

  it("syncs both ways with Auto sync, and keeps it on for the next connection", async () => {
    const { view } = await connected("alice");
    local = "copied here";
    await pick("Auto sync clipboard");
    await waitFor(() => expect(mac.writes).toEqual(["copied here"]));

    // The Mac's clipboard is checked about once a second while the screen is shown.
    mac.text = "copied on the Mac";
    mac.changeCount++;
    await waitFor(() => expect(view.experimental_clipboardWrites).toEqual([{ text: "copied on the Mac" }]), { timeout: 3_000 });

    fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
    local = "copied while away";
    const [, body] = await screen.findAllByRole("button", { name: "Connect" });
    fireEvent.click(body as HTMLElement);
    await waitFor(() => expect(rfbs).toHaveLength(2));
    act(() => (rfbs[1] as FakeRfb).emit("connect"));
    await waitFor(() => expect(mac.writes).toEqual(["copied here", "copied while away"]));
    fireEvent.click(screen.getByRole("button", { name: "Clipboard" }));
    expect(screen.getByRole("menuitemcheckbox", { name: "Auto sync clipboard" }).getAttribute("aria-checked")).toBe("true");
  });

  it("is not offered while View only", async () => {
    await connected();
    fireEvent.click(screen.getByRole("button", { name: "View only" }));
    expect((screen.getByRole("button", { name: "Clipboard" }) as HTMLButtonElement).disabled).toBe(true);
  });
});
