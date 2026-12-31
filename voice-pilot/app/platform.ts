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
