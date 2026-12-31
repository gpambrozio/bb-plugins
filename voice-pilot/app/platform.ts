// Which bb client the page runs in. bb's desktop app exposes `window.bbDesktop`, its phone app a
// `window.bb.native` bridge, and a browser tab neither. These are bb's internals, not its SDK: if they change,
// every window reads as a browser tab.
import type { Client } from "../shared/protocol";

export function windowClient(): Client {
  if ("bbDesktop" in window) return "desktop";
  const bridge = (window as unknown as { bb?: { native?: unknown } }).bb;
  if (bridge?.native !== undefined) return "phone";
  return "browser";
}

/**
 * Whether the page's microphone and sound stop when it leaves the screen: bb's phone app, and a browser on a
 * phone or a tablet (seen in a phone's browser on 2026-12-31). A session held there ends then (controller.ts).
 */
export function stopsWhenHidden(client: Client): boolean {
  const agent = navigator.userAgent;
  return client === "phone" || /iPhone|iPad|iPod|Android/u.test(agent) || (/Macintosh/u.test(agent) && navigator.maxTouchPoints > 1);
}
