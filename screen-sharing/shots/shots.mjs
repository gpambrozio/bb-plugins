// Shot list for Screen Sharing: the Mac picker, open, over the page of the Mac picked, on a desktop
// window and at phone width. Run with `npm run shots -- screen-sharing` in tools/shots; it
// writes into screen-sharing/docs/screenshots/. The images of a live session are not made here.
//
// No session is opened and no Screen Sharing is reached. The machines are rows written into the dev bb's
// own database, so the plugin lists, sorts and marks them as it does real ones. None of them exists: what
// a check of a Mac would find is answered in the browser, the real machine's included, so its port is
// never tried. A machine known not to be a Mac is the plugin's own answer.
import { execFileSync } from "node:child_process";
import { join } from "node:path";

const PLUGIN = "screen-sharing";
const mac = { family: "macos", id: null, idLike: [], name: "macOS", version: "27.2" };
const MACHINES = [
  { id: "host_shotsarcade", name: "Arcade PC", kind: "desktop", os: { family: "windows", id: null, idLike: [], name: "Windows", version: "11" } },
  { id: "host_shotsbuild", name: "Build server", kind: "server", os: { family: "linux", id: "ubuntu", idLike: ["debian"], name: "Ubuntu", version: "26.04" } },
  { id: "host_shotskitchen", name: "Kitchen iMac", kind: "desktop", os: mac, state: "off" },
  { id: "host_shotsair", name: "MacBook Air", kind: "laptop", os: mac, state: "ready" },
  { id: "host_shotstravel", name: "Travel MacBook", kind: "laptop", os: mac, state: "offline" },
];

const quoted = (value) => `'${String(value).replaceAll("'", "''")}'`;

export async function seed({ bb }) {
  const now = Date.now();
  const rows = MACHINES.map(
    ({ id, name, kind, os }) => `(${[id, name, "persistent", now, now, kind, JSON.stringify(os)].map(quoted).join(", ")})`,
  );
  execFileSync("/usr/bin/sqlite3", [
    join(bb.cfg.data, "bb.db"),
    `INSERT INTO hosts (id, name, type, created_at, updated_at, machine_kind, os) VALUES ${rows.join(", ")};`,
  ]);
}

/** Answers the page's checks of Macs in the browser; every other call reaches the plugin. */
async function answerChecks(page) {
  await page.route(`**/api/v1/plugins/${PLUGIN}/rpc/status`, async (route) => {
    const hostId = JSON.stringify(route.request().postDataJSON()).match(/host_[a-z0-9]+/)?.[0];
    const machine = MACHINES.find(({ id }) => id === hostId);
    if (machine !== undefined && machine.state === undefined) return route.continue();
    const state = machine?.state ?? "ready";
    const ready = state === "ready";
    const result = {
      hostId,
      hostName: machine?.name ?? "Studio Mac",
      isServer: machine === undefined,
      state,
      rfbVersion: ready ? "RFB 003.889" : null,
      securityTypes: ready ? [30] : [],
      signInSupported: ready,
      refusedReason: null,
      unreachableReason: null,
    };
    return route.fulfill({ json: { ok: true, result } });
  });
}

export async function shoot({ shots, VARIANTS }) {
  for (const [file, variant] of [
    ["mac-picker.png", VARIANTS.desktopLight],
    ["mac-picker-phone.png", VARIANTS.phoneLight],
  ]) {
    const page = await shots.page(variant);
    await answerChecks(page);
    await page.goto(new URL(`/plugins/${PLUGIN}/screen`, page.url()).href, { waitUntil: "networkidle" });
    const picker = page.getByRole("button", { name: "Mac: Studio Mac, On" });
    await picker.click();
    await page.getByRole("menuitem", { name: /Build server.*Not a Mac/ }).waitFor();
    await page.getByRole("menuitem", { name: /MacBook Air.*On/ }).waitFor();
    await page.waitForTimeout(400); // the menu's own animation, and the icons' marks, which load on first use
    await shots.still(page, file);
    await shots.closePage(page);
  }
}
