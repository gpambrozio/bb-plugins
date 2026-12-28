// Shot list for duo-rail: bb on the iPhone Duo's folded cover screen (466×678 pt, a right strip of
// 84) and on its unfolded display (951×669 pt, a right strip of 85), with the safe-area insets each
// reports set through Chromium's own override, so bb pads itself exactly as it does on the device and
// the rail fills the strip it leaves. Run with `npm run shots -- duo-rail` in tools/shots; it writes
// into duo-rail/docs/screenshots/.
//
// Besides the stills, it checks what a screenshot cannot show: the rail is absent on a desktop window
// and on an ordinary iPhone, no bb control sits in the unfolded strip, bb's sidebar drawer covers the
// rail, a thread's right pane leaves it showing (folded and unfolded), its buttons navigate, and a
// layout saved in the Buttons editor reaches the rail, with a thread-menu action and a `bb` command
// that run, and buttons that open sidebar pages (Terminals, installed from this repository, and bb's
// Search) through Duo Rail's item in bb's sidebar footer, hidden or not, and bb 0.51's Settings and Archive
// thread buttons (bb's Settings at a section, and bb's own Archive with its Undo), and bb 0.52's Devices
// settings, offered and opened only while bb's device sign-in experiment is on.

/** The folded Duo's cover screen, in CSS px (= pt in bb's web view). */
const COVER = { width: 466, height: 678 };
const DUO_RIGHT = { top: 0, right: 84, bottom: 34, left: 0 };
const DUO_LEFT = { top: 0, right: 0, bottom: 34, left: 84 };
/** An iPhone 16 Pro in portrait: the Dynamic Island's top inset, no side strip. */
const NOTCHED = { top: 62, right: 0, bottom: 34, left: 0 };
/** The unfolded display, landscape, measured from the owner's screenshot (2853×2007 px at 3×). */
const UNFOLDED = { width: 951, height: 669 };
const UNFOLDED_RIGHT = { top: 0, right: 85, bottom: 21, left: 0 };

export const turns = [
  { match: "signup", reply: "The email field now rejects addresses without a domain, and the error says so under the field." },
  { match: "changelog", reply: "I added an entry for 2.4.0." },
  { match: "flaky", reply: "The test waited on a fixed timeout; it now waits for the request to finish." },
];

let threadId;
let projectId;

/** The Terminals plugin from this repository, for a sidebar page of another plugin's. */
const TERMINALS_PLUGIN = new URL("../../terminals", import.meta.url).pathname;
const FOOTER_ITEM = '[data-testid="plugin-sidebar-footer-item-duo-rail-sidebar-pages"]';

export async function seed({ bb, seed }) {
  // bb's command-line tool, for the `bb` command button. The dev bb's HOME is a fake one under its own
  // root, so this links its launcher there and touches nothing of the owner's.
  bb.cli(["settings", "cli-command", "install"]);
  seed.installPlugin(TERMINALS_PLUGIN);
  const project = seed.project("Acme Web", { "README.md": "# Acme Web\n" });
  projectId = project.id;
  await seed.thread({ projectId, title: "Update the changelog", prompt: "Add a changelog entry" });
  await seed.thread({ projectId, title: "Fix the flaky upload test", prompt: "Fix the flaky upload test" });
  const thread = await seed.thread({ projectId, title: "Fix the signup form", prompt: "Fix the signup form validation" });
  threadId = thread.id;
}

async function withInsets(page, insets) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets });
  await page.waitForTimeout(300);
}

async function railCount(page) {
  await page.waitForTimeout(300);
  return page.getByTestId("duo-rail").count();
}

function check(condition, message) {
  if (!condition) throw new Error(`duo-rail check failed: ${message}`);
  console.log(`  ok: ${message}`);
}

const threadPath = () => `/projects/${projectId}/threads/${threadId}`;

/** Whether a tap at the button's centre reaches the button (and not something drawn over it). */
async function tapReaches(page, name) {
  // By label, not role: a covered rail is aria-hidden.
  const button = page.getByTestId("duo-rail").locator(`[aria-label="${name}"]`);
  const box = await button.boundingBox();
  return page.evaluate(
    ({ x, y, label }) => document.elementFromPoint(x, y)?.closest(`[aria-label="${label}"]`) != null,
    { x: box.x + box.width / 2, y: box.y + box.height / 2, label: name },
  );
}

/** bb's controls that reach into the strip, which starts at `left`, by label. */
const intrudersInStrip = (page, left) =>
  page.evaluate((left) => {
    const controls = document.querySelectorAll("button, a[href], input, textarea, select, [role=button], [role=tab]");
    return [...controls]
      .filter((el) => !el.closest('[data-testid="duo-rail"]'))
      .filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && r.right > left + 0.5;
      })
      .map((el) => el.getAttribute("aria-label") ?? el.textContent?.trim().slice(0, 40));
  }, left);

/** The outermost positioned layer under the rail at a button's centre: what bb draws in the strip there. */
async function underRail(page, name) {
  const box = await page.getByTestId("duo-rail").locator(`[aria-label="${name}"]`).boundingBox();
  return page.evaluate(({ x, y }) => {
    const rail = document.querySelector('[data-testid="duo-rail"]');
    const under = document.elementsFromPoint(x, y).find((element) => !rail.contains(element));
    let layer = under;
    for (let node = under; node !== null; node = node.parentElement) if (getComputedStyle(node).position === "fixed") layer = node;
    const style = getComputedStyle(layer);
    return { fixed: style.position === "fixed", width: Math.round(layer.getBoundingClientRect().width), opaque: !/rgba\(.*, 0\)$|transparent/.test(style.backgroundColor) };
  }, { x: box.x + box.width / 2, y: box.y + box.height / 2 });
}

/** Clear space the rail leaves above the bottom inset (BOTTOM_MARGIN in shared/placement.ts). */
const BOTTOM_MARGIN = 8;

/** Labels of the rail's buttons, top to bottom. */
const railLabels = (page) => page.getByTestId("duo-rail").locator("button").evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-label")));

/** The debug readout's switch (off by default). Set off for the stills, on for the debug ones. */
const showDebug = (bb, on) => bb.cli(["plugin", "config", "duo-rail", "set", "showDebugNumbers", String(on)]);

export async function shoot({ bb, seed, shots, VARIANTS }) {
  showDebug(bb, false);
  // Desktop: never.
  {
    const page = await shots.page(VARIANTS.desktopLight, threadPath());
    check((await railCount(page)) === 0, "no rail on a desktop window");
    await shots.closePage(page);
    const narrow = await shots.page({ ...VARIANTS.desktopLight, viewport: COVER }, threadPath());
    check((await railCount(narrow)) === 0, "no rail on a narrow desktop window (bb's phone layout, no insets)");
    await shots.closePage(narrow);
  }

  // The unfolded display: bb's wide layout, the rail standing on the bottom of the strip beside it.
  for (const [variant, file, menuFile] of [
    [VARIANTS.desktopLight, "unfolded-light.png", "unfolded-more-light.png"],
    [VARIANTS.desktopDark, "unfolded-dark.png", "unfolded-more-dark.png"],
  ]) {
    const page = await shots.page({ ...variant, viewport: UNFOLDED }, threadPath());
    await withInsets(page, UNFOLDED_RIGHT);
    await page.getByText("rejects addresses without a domain").waitFor();
    const rail = page.getByTestId("duo-rail");
    await rail.waitFor();
    check((await rail.getAttribute("data-display")) === "unfolded", "bb's wide layout with the Duo's strip shows the unfolded buttons");
    const box = await rail.boundingBox();
    const stripLeft = UNFOLDED.width - UNFOLDED_RIGHT.right;
    check(Math.round(box.x) === stripLeft && Math.round(box.width) === UNFOLDED_RIGHT.right, "the rail fills exactly the 85 pt unfolded strip");
    check(Math.round(box.y + box.height) === UNFOLDED.height - UNFOLDED_RIGHT.bottom - BOTTOM_MARGIN, "the last button ends 8 pt above the unfolded bottom inset");
    check(box.y >= 110, "the column stays under the unfolded camera gap (110 pt)");
    const intruders = await intrudersInStrip(page, stripLeft);
    check(intruders.length === 0, `no bb control reaches into the strip (found: ${intruders.join(", ") || "none"})`);
    for (const name of ["Back", "New thread", "More"]) {
      const b = await rail.getByRole("button", { name }).boundingBox();
      check(b.width >= 44 && b.height >= 44, `unfolded ${name} is at least 44 pt square`);
      check(await tapReaches(page, name), `a tap on unfolded ${name} reaches it`);
    }
    await page.waitForTimeout(500);
    await shots.still(page, file);
    await rail.getByRole("button", { name: "More" }).click();
    const reload = page.getByRole("menuitem", { name: "Reload bb" });
    await reload.waitFor();
    const menu = await page.getByRole("menu").boundingBox();
    const more = await rail.locator(`[aria-label="More"]`).boundingBox(); // aria-hidden while its menu is open
    check(menu.x + menu.width <= more.x && menu.y >= 0 && menu.y + menu.height <= UNFOLDED.height, "More opens as a menu beside its button, into the page and on screen, on the wide layout");
    check((await rail.getAttribute("data-covered")) === null, "the rail stays showing beside its own open More menu on the wide layout");
    await page.waitForTimeout(600);
    await shots.still(page, menuFile);
    await page.keyboard.press("Escape");
    await shots.closePage(page);
  }

  // An ordinary iPhone: never.
  {
    const page = await shots.page({ ...VARIANTS.phoneLight, viewport: { width: 402, height: 874 } }, threadPath());
    await withInsets(page, NOTCHED);
    check((await railCount(page)) === 0, "no rail on an iPhone with a top inset");
    await withInsets(page, { top: 0, right: 59, bottom: 21, left: 59 });
    check((await railCount(page)) === 0, "no rail with a side inset on both sides");
    await shots.closePage(page);
  }

  for (const [variant, file, menuFile] of [
    [VARIANTS.phoneLight, "cover-light.png", "cover-more-light.png"],
    [VARIANTS.phoneDark, "cover-dark.png", "cover-more-dark.png"],
  ]) {
    const page = await shots.page({ ...variant, viewport: COVER }, threadPath());
    await withInsets(page, DUO_RIGHT);
    await page.getByText("rejects addresses without a domain").waitFor();
    const rail = page.getByTestId("duo-rail");
    await rail.waitFor();
    check((await rail.getAttribute("data-side")) === "right", "the rail sits in the right strip");
    const box = await rail.boundingBox();
    check(Math.round(box.x) === COVER.width - 84 && Math.round(box.width) === 84, "the rail fills exactly the 84 pt strip");
    check(Math.round(box.y + box.height) === COVER.height - DUO_RIGHT.bottom - BOTTOM_MARGIN, "the last button ends 8 pt above the home indicator's inset");
    check(box.y >= 175, "the column stays under the folded camera gap (175 pt)");
    for (const name of ["Back", "New thread", "More"]) {
      const button = rail.getByRole("button", { name });
      const b = await button.boundingBox();
      check(b.width >= 44 && b.height >= 44, `${name} is at least 44 pt square`);
      check(await tapReaches(page, name), `a tap on ${name} reaches it`);
    }
    await page.waitForTimeout(500);
    await shots.still(page, file);

    await rail.getByRole("button", { name: "More" }).click();
    await page.getByRole("menuitem", { name: "Reload bb" }).waitFor();
    await page.waitForTimeout(600);
    await shots.still(page, menuFile);
    await page.keyboard.press("Escape");
    await shots.closePage(page);
  }

  // Mirrored: the strip, and the rail, are on the left.
  {
    const page = await shots.page({ ...VARIANTS.phoneDark, viewport: COVER }, threadPath());
    await withInsets(page, DUO_LEFT);
    await page.getByText("rejects addresses without a domain").waitFor();
    const rail = page.getByTestId("duo-rail");
    await rail.waitFor();
    check((await rail.getAttribute("data-side")) === "left", "a mirrored device puts the rail in the left strip");
    check(Math.round((await rail.boundingBox()).x) === 0, "the mirrored rail starts at the left edge");
    await page.waitForTimeout(500);
    await shots.still(page, "cover-mirrored-dark.png");
    await shots.closePage(page);
  }

  // The debug numbers, above the top button on both displays, with what this page reads. With the
  // owner's camera gaps (235 folded, 195 unfolded), so they stay under the gap even then.
  showDebug(bb, true);
  bb.cli(["plugin", "config", "duo-rail", "set", "cameraClearance", "235"]);
  bb.cli(["plugin", "config", "duo-rail", "set", "cameraClearanceUnfolded", "195"]);
  for (const [viewport, insets, display, gap, file] of [
    [COVER, DUO_RIGHT, "folded", 235, "cover-debug-light.png"],
    [UNFOLDED, UNFOLDED_RIGHT, "unfolded", 195, "unfolded-debug-light.png"],
  ]) {
    const page = await shots.page({ ...(display === "folded" ? VARIANTS.phoneLight : VARIANTS.desktopLight), viewport }, threadPath());
    await withInsets(page, insets);
    await page.getByText("rejects addresses without a domain").waitFor();
    const readout = page.getByTestId("duo-rail-debug");
    await readout.waitFor();
    const text = await readout.innerText();
    for (const part of [display, `gap ${gap}`, `inset t0 r${insets.right}`, `inset b${insets.bottom} l0`, `win ${viewport.width}×${viewport.height}`, "vv ", "scr ", "dpr "]) {
      check(text.includes(part), `the ${display} debug numbers show "${part.trim()}"`);
    }
    const box = await readout.boundingBox();
    const rail = await page.getByTestId("duo-rail").boundingBox();
    const back = await page.getByTestId("duo-rail").locator('[aria-label="Back"]').boundingBox();
    const stripLeft = viewport.width - insets.right;
    check(box.y + box.height <= back.y, `the ${display} debug numbers sit above the top button`);
    check(box.y >= gap, `the ${display} debug numbers stay under the ${gap} pt camera gap`);
    check(Math.round(rail.y + rail.height) === viewport.height - insets.bottom - BOTTOM_MARGIN, `with the ${display} debug numbers on, the buttons stay where they were`);
    check(box.x >= stripLeft - 0.5 && box.x + box.width <= viewport.width + 0.5, `the ${display} debug numbers stay inside the strip`);
    const clipped = await readout.evaluate((element) => [...element.children].filter((line) => line.scrollWidth > line.clientWidth + 0.5).map((line) => line.textContent));
    check(clipped.length === 0, `no ${display} debug line is cut off (${clipped.join(", ") || "none"})`);
    check(await tapReaches(page, "Back"), `with the ${display} debug numbers on, a tap on Back still reaches it`);
    await page.waitForTimeout(700);
    await shots.still(page, file);
    await shots.closePage(page);
  }
  bb.cli(["plugin", "config", "duo-rail", "unset", "cameraClearance"]);
  bb.cli(["plugin", "config", "duo-rail", "unset", "cameraClearanceUnfolded"]);
  showDebug(bb, false);

  // Behaviour: bb's drawer covers the rail, and the buttons navigate.
  {
    const page = await shots.page({ ...VARIANTS.phoneLight, viewport: COVER }, threadPath());
    await withInsets(page, DUO_RIGHT);
    await page.getByTestId("duo-rail").waitFor();
    await page.getByRole("button", { name: /sidebar/i }).first().click();
    await page.waitForTimeout(600);
    check(!(await tapReaches(page, "New thread")), "bb's open sidebar drawer takes the taps over the rail");
    await page.locator('[data-testid="duo-rail"][data-covered]').waitFor({ state: "attached" });
    check(true, "the rail fades out while the drawer is open");
    await shots.still(page, "cover-drawer-open.png");
    await page.keyboard.press("Escape");
    await page.locator('[data-testid="duo-rail"]:not([data-covered])').waitFor();
    check(await tapReaches(page, "New thread"), "the rail comes back and takes taps once the drawer closes");

    await page.getByTestId("duo-rail").getByRole("button", { name: "New thread" }).click();
    await page.waitForFunction((path) => location.pathname !== path, threadPath());
    check(!page.url().includes(`/threads/${threadId}`), "New thread leaves the thread for the new thread screen");
    await page.getByTestId("duo-rail").getByRole("button", { name: "Back" }).click();
    await page.waitForFunction((id) => location.pathname.includes(id), threadId);
    check(true, "Back returns to the thread");

    await page.getByTestId("duo-rail").getByRole("button", { name: "More" }).click();
    await page.getByRole("menuitem", { name: "Fix the flaky upload test" }).click();
    await page.getByText("waits for the request to finish").waitFor();
    check(true, "a recent thread in More opens that thread");
    await shots.closePage(page);
  }

  // A thread's right pane. On the folded screen bb opens it as a full-page tool panel over the page, an
  // opaque layer that pads itself out of the strip as the page does; the rail stays over it (it was
  // stacked under it and hid there). On the unfolded display it is a pane beside the thread, and maximized.
  {
    const page = await shots.page({ ...VARIANTS.phoneDark, viewport: COVER }, threadPath());
    await withInsets(page, DUO_RIGHT);
    await page.getByText("rejects addresses without a domain").waitFor();
    const rail = page.getByTestId("duo-rail");
    await rail.waitFor();
    const before = await rail.boundingBox();
    await page.getByRole("button", { name: /^Show right panel/ }).click();
    await page.getByRole("button", { name: "Show thread info panel" }).waitFor();
    await page.waitForTimeout(600);
    const panel = await underRail(page, "Back");
    check(panel.fixed && panel.width === COVER.width && panel.opaque, `the right pane opens as a full-page layer over the strip on the folded screen (${JSON.stringify(panel)})`);
    check((await rail.getAttribute("data-covered")) === null, "the rail still shows over the folded right pane");
    const after = await rail.boundingBox();
    check(JSON.stringify(after) === JSON.stringify(before), "the rail stays where it was");
    for (const name of ["Back", "New thread", "More"]) check(await tapReaches(page, name), `a tap on ${name} reaches it over the folded right pane`);
    await shots.still(page, "cover-right-pane-dark.png");
    await rail.getByRole("button", { name: "New thread" }).click();
    await page.waitForFunction((path) => location.pathname !== path, threadPath());
    check(!page.url().includes(`/threads/${threadId}`), "New thread works from the folded right pane");
    await shots.closePage(page);
  }
  {
    const page = await shots.page({ ...VARIANTS.desktopDark, viewport: UNFOLDED }, threadPath());
    await withInsets(page, UNFOLDED_RIGHT);
    await page.getByText("rejects addresses without a domain").waitFor();
    const rail = page.getByTestId("duo-rail");
    await rail.waitFor();
    await page.getByRole("button", { name: /^Show right panel/ }).click();
    await page.getByRole("button", { name: "Show thread info panel" }).waitFor();
    await page.waitForTimeout(600);
    for (const [view, file] of [["beside the thread", "unfolded-right-pane-dark.png"], ["maximized", null]]) {
      if (file === null) {
        await page.getByRole("button", { name: "Maximize pane" }).click();
        await page.waitForTimeout(600);
      }
      check((await rail.getAttribute("data-covered")) === null, `the rail still shows with the unfolded right pane ${view}`);
      const intruders = await intrudersInStrip(page, UNFOLDED.width - UNFOLDED_RIGHT.right);
      check(intruders.length === 0, `no bb control reaches into the strip with the right pane ${view} (found: ${intruders.join(", ") || "none"})`);
      for (const name of ["Back", "New thread", "More"]) check(await tapReaches(page, name), `a tap on unfolded ${name} reaches it with the right pane ${view}`);
      if (file !== null) await shots.still(page, file);
    }
    await shots.closePage(page);
  }

  // Proof for the pull request: the rail at work on the cover screen.
  await shots.video(
    "duo-rail-demo",
    { ...VARIANTS.phoneLight, viewport: COVER },
    async (page) => {
      await page.goto(new URL(threadPath(), page.url()).href, { waitUntil: "networkidle" });
      await withInsets(page, DUO_RIGHT);
      const rail = page.getByTestId("duo-rail");
      await page.getByText("rejects addresses without a domain").waitFor();
      await page.waitForTimeout(1500);
      await rail.getByRole("button", { name: "New thread" }).click();
      await page.waitForTimeout(1500);
      await rail.getByRole("button", { name: "Back" }).click();
      await page.getByText("rejects addresses without a domain").waitFor();
      await page.waitForTimeout(1500);
      await rail.getByRole("button", { name: "More" }).click();
      await page.waitForTimeout(1500);
      await page.getByRole("menuitem", { name: "Fix the flaky upload test" }).click();
      await page.getByText("waits for the request to finish").waitFor();
      await page.waitForTimeout(1500);
      await page.getByRole("button", { name: /sidebar/i }).first().click();
      await page.waitForTimeout(1800);
      await page.keyboard.press("Escape");
      await page.waitForTimeout(1500);
    },
    { formats: ["gif"], gifWidth: 466, fps: 12 },
  );

  // And on the unfolded display: its own buttons, More beside the rail.
  await shots.video(
    "duo-rail-unfolded",
    { ...VARIANTS.desktopLight, viewport: UNFOLDED },
    async (page) => {
      await page.goto(new URL(threadPath(), page.url()).href, { waitUntil: "networkidle" });
      await withInsets(page, UNFOLDED_RIGHT);
      const rail = page.getByTestId("duo-rail");
      await page.getByText("rejects addresses without a domain").waitFor();
      await page.waitForTimeout(1500);
      await rail.getByRole("button", { name: "More" }).click();
      await page.waitForTimeout(1500);
      await page.getByRole("menuitem", { name: "Fix the flaky upload test" }).click();
      await page.getByText("waits for the request to finish").waitFor();
      await page.waitForTimeout(1500);
      await rail.getByRole("button", { name: "Back" }).click();
      await page.getByText("rejects addresses without a domain").waitFor();
      await page.waitForTimeout(1500);
    },
    { formats: ["gif"], gifWidth: 951, fps: 12 },
  );

  // The Buttons editor: the folded display gets a thread-menu action and a `bb` command, saved to the
  // server; the unfolded display keeps its own list.
  for (const variant of [VARIANTS.desktopDark, VARIANTS.desktopLight]) {
    const page = await shots.page(variant, "/settings/plugins/duo-rail");
    const editor = page.getByTestId("duo-rail-editor");
    await editor.waitFor();
    check((await editor.getByRole("list", { name: "Buttons" }).getByRole("listitem").count()) >= 3, "the editor lists the default buttons");
    check((await page.getByText("Button layout (JSON)").count()) === 0 && (await page.getByText("Space for the camera, folded").count()) === 1 && (await page.getByText("Show debug numbers").count()) === 1, "the settings page shows the camera gaps, the debug switch and the editor, and no layout JSON");
    await editor.getByRole("button", { name: "Edit More" }).click();
    await editor.getByRole("button", { name: "Edit More" }).scrollIntoViewIfNeeded();
    await page.waitForTimeout(400);
    await shots.still(page, `editor-${variant.colorScheme}.png`, { around: [editor.getByRole("tablist"), editor.getByRole("listitem", { name: "More" })] });
    await shots.closePage(page);
  }
  // The symbol picker, on a phone: a button right of the Name box opens bb's sheet with every icon bb
  // draws (none of them its bolt fallback), searchable, with phone-sized targets, the choice brought into
  // the grid's view when it opens, and closing on a pick.
  {
    const page = await shots.page(VARIANTS.phoneLight, "/settings/plugins/duo-rail");
    const editor = page.getByTestId("duo-rail-editor");
    await editor.waitFor();
    await editor.getByRole("button", { name: "Edit Back" }).click();
    const row = editor.getByRole("listitem", { name: "Back" });
    const trigger = row.getByRole("button", { name: "Symbol: ArrowLeft", exact: true });
    const [nameBox, symbolBox] = await Promise.all([row.getByLabel("Name", { exact: true }).boundingBox(), trigger.boundingBox()]);
    check(symbolBox.x >= nameBox.x + nameBox.width && Math.abs(symbolBox.y - nameBox.y) <= 2, "the symbol sits right of the Name box, level with it");
    check((await page.getByRole("radiogroup", { name: "Symbol", exact: true }).count()) === 0, "the grid stays closed until the symbol is pressed");
    await trigger.click();
    const grid = page.getByRole("radiogroup", { name: "Symbol", exact: true });
    await grid.waitFor();
    const all = await grid.getByRole("radio").count();
    check(all > 180, `the picker offers every symbol bb draws (${all} with New thread)`);
    // bb loads most icons on first use; give them a moment, then compare each drawing with the bolt's.
    await page.waitForTimeout(1500);
    const bolts = await grid.evaluate((element) => {
      const svg = (cell) => cell.querySelector("svg")?.innerHTML ?? "";
      const cells = [...element.querySelectorAll('[role="radio"]')];
      const bolt = svg(cells.find((cell) => cell.getAttribute("aria-label") === "Zap"));
      return cells.filter((cell) => cell.getAttribute("aria-label") !== "Zap" && (svg(cell) === "" || svg(cell) === bolt)).map((cell) => cell.getAttribute("aria-label"));
    });
    check(bolts.length === 0, `every symbol draws its own glyph, none bb's bolt or nothing (${bolts.join(", ") || "none"})`);
    const coarse = await page.evaluate(() => matchMedia("(pointer: coarse)").matches);
    const cell = await grid.getByRole("radio", { name: "ArrowLeft", exact: true }).boundingBox();
    check(coarse && cell.width >= 44 && cell.height >= 44, `on a phone each symbol is a 44 pt target (${Math.round(cell.width)} pt)`);
    check((await grid.getByRole("radio", { name: "ArrowLeft", exact: true }).getAttribute("aria-checked")) === "true", "Back's symbol is the one checked");
    const search = page.getByRole("searchbox", { name: "Search symbols" });
    await search.fill("zoom");
    check(JSON.stringify(await grid.getByRole("radio").evaluateAll((cells) => cells.map((c) => c.getAttribute("aria-label")))) === JSON.stringify(["ZoomIn", "ZoomOut"]), "searching narrows the grid by name");
    await grid.getByRole("radio", { name: "ZoomOut", exact: true }).click();
    await grid.waitFor({ state: "detached" });
    const picked = row.getByRole("button", { name: "Symbol: ZoomOut", exact: true });
    check((await picked.count()) === 1, "a pick closes the sheet and shows on the symbol button");
    // Opened again, the grid shows the choice, far down the list, without scrolling the page.
    await picked.click();
    await grid.waitFor();
    await page.waitForTimeout(600);
    const [view, chosen] = await Promise.all([grid.boundingBox(), grid.getByRole("radio", { name: "ZoomOut", exact: true }).boundingBox()]);
    check(chosen.y >= view.y && chosen.y + chosen.height <= view.y + view.height, "the chosen symbol is in the grid's view when it opens");
    check((await grid.evaluate((element) => element.scrollTop)) > 0, "the grid scrolled itself to the choice");
    check((await search.inputValue()) === "", "the search box starts empty each time the picker opens");
    await shots.still(page, "editor-symbols-light.png", { around: [search, grid] });
    await shots.closePage(page);
  }
  // On a desktop, the same picker is a small popover beside the symbol button.
  {
    const page = await shots.page(VARIANTS.desktopLight, "/settings/plugins/duo-rail");
    const editor = page.getByTestId("duo-rail-editor");
    await editor.waitFor();
    await editor.getByRole("button", { name: "Edit Back" }).click();
    const row = editor.getByRole("listitem", { name: "Back" });
    await row.getByRole("button", { name: "Symbol: ArrowLeft", exact: true }).click();
    const grid = page.getByRole("radiogroup", { name: "Symbol", exact: true });
    await grid.waitFor();
    await page.waitForTimeout(1500);
    const search = page.getByRole("searchbox", { name: "Search symbols" });
    check(await search.evaluate((element) => element === document.activeElement), "on a desktop the search box takes the typing when the popover opens");
    // Nothing in the popover is clipped at its left: the search box's border and every cell's highlight ring
    // (1 pt outside the cell) are inside what the grid and the popover show. The popover stays in the window.
    const fit = await grid.evaluate((element) => {
      const content = element.parentElement.parentElement;
      const box = content.getBoundingClientRect();
      const view = element.getBoundingClientRect();
      const inner = { left: view.left + element.clientLeft, right: view.left + element.clientLeft + element.clientWidth };
      const cells = [...element.querySelectorAll('[role="radio"]')].map((cell) => cell.getBoundingClientRect());
      const input = content.querySelector('input[type="search"]').getBoundingClientRect();
      const hit = document.elementFromPoint(input.left + 0.5, input.top + input.height / 2);
      return {
        width: box.width,
        inWindow: box.left >= 0 && box.right <= innerWidth,
        columns: new Set(cells.map((cell) => Math.round(cell.left))).size,
        ringsInside: cells.every((cell) => cell.left - 1 >= inner.left && cell.right + 1 <= inner.right),
        searchEdge: hit?.matches?.('input[type="search"]') === true && input.left >= box.left + 1,
        detail: `content ${Math.round(box.left)}–${Math.round(box.right)}, grid ${Math.round(inner.left)}–${Math.round(inner.right)}, first cell ${Math.round(Math.min(...cells.map((c) => c.left)))}, search ${Math.round(input.left)}`,
      };
    });
    console.log(`  popover: ${fit.detail}`);
    check(fit.searchEdge, "the search box's left border shows");
    check(fit.ringsInside, "every cell's highlight ring shows in full, the first column's too");
    check(fit.inWindow, "the popover stays inside the window");
    check(fit.columns >= 8 && fit.width <= 380, `the popover is compact, ${fit.columns} symbols across (${Math.round(fit.width)} pt wide)`);
    await shots.still(page, "editor-symbol-popover-light.png", { around: [search, row.getByLabel("Name", { exact: true }), grid] });
    await shots.closePage(page);
  }
  {
    const page = await shots.page(VARIANTS.desktopLight, "/settings/plugins/duo-rail");
    const editor = page.getByTestId("duo-rail-editor");
    await editor.waitFor();
    const buttons = editor.getByRole("list", { name: "Buttons" });

    await editor.getByRole("button", { name: "Add button" }).click();
    let row = buttons.locator(":scope > li").last();
    check(await row.getByLabel("Name", { exact: true }).evaluate((input) => input === document.activeElement), "a new button opens for editing, its name ready to type");
    await row.getByLabel("Action").selectOption("threadAction");
    const pinOption = (await row.getByLabel("Action from bb's thread menu").locator("option").allTextContents()).find((text) => /^Pin/.test(text));
    check(pinOption !== undefined, "the editor offers bb's own thread-menu actions (Pin among them)");
    await row.getByLabel("Action from bb's thread menu").selectOption({ label: pinOption });
    check((await row.getByLabel("Name", { exact: true }).inputValue()) === pinOption, "picking a thread-menu action names the button after it");
    // Every dropdown's chevron is bb's, as far from the right border as the text is from the left, and the
    // text stops before it.
    const chevrons = await row.locator("select").evaluateAll((selects) =>
      selects.map((select) => {
        const box = select.getBoundingClientRect();
        const style = getComputedStyle(select);
        // The drawn glyph, not the icon's box: bb's icons leave space around their strokes.
        const marks = [...(select.nextElementSibling?.querySelectorAll("svg path, svg polyline, svg line") ?? [])].map((mark) => mark.getBoundingClientRect());
        if (marks.length === 0) return { ok: false, detail: "no chevron" };
        const chevron = { left: Math.min(...marks.map((m) => m.left)), right: Math.max(...marks.map((m) => m.right)) };
        const textInset = parseFloat(style.paddingLeft) + parseFloat(style.borderLeftWidth);
        const rightGap = box.right - chevron.right;
        const textEnd = box.right - parseFloat(style.paddingRight) - parseFloat(style.borderRightWidth);
        return {
          ok: style.appearance === "none" && Math.abs(rightGap - textInset) <= 1.5 && textEnd <= chevron.left - 4,
          detail: `text ${textInset} pt from the left, chevron ${rightGap.toFixed(1)} pt from the right, text ends ${Math.round(chevron.left - textEnd)} pt before it`,
        };
      }),
    );
    check(chevrons.length >= 2 && chevrons.every((c) => c.ok), `every dropdown's chevron is inset like its text and clear of it (${chevrons.map((c) => c.detail).join("; ")})`);
    await row.getByRole("button", { name: /^Symbol: /, exact: false }).click();
    await page.getByRole("radiogroup", { name: "Symbol", exact: true }).getByRole("radio", { name: "Pin", exact: true }).click();
    check((await row.getByRole("button", { name: "Symbol: Pin", exact: true }).count()) === 1, "the new button takes the Pin symbol");
    await buttons.getByRole("button", { name: `Edit ${pinOption}` }).click();

    // A command picked from the list: every plugin's commands and subcommands, and bb's own.
    await editor.getByRole("button", { name: "Add button" }).click();
    row = buttons.locator(":scope > li").last();
    await row.getByLabel("Action").selectOption("bbCommand");
    const box = row.getByRole("combobox", { name: "Command, after bb" });
    await box.focus();
    const list = row.getByRole("listbox", { name: "bb commands" });
    // The listing runs bb a few dozen times, and Duo Rail itself gives it a minute: a busy Mac needs more than 30 s.
    await list.getByRole("option", { name: /^bb thread list/ }).waitFor({ timeout: 75_000 });
    const all = await list.getByRole("option").count();
    check(all > 100, `the command list holds every command, not one (${all})`);
    check((await list.getByRole("option", { name: /^bb automation list/ }).count()) === 1, "it lists a plugin's subcommands (bb automation list)");
    await page.waitForTimeout(300);
    await shots.still(page, "editor-commands-light.png", { around: [row] });
    await box.fill("keep-awake");
    const narrowed = await list.getByRole("option").count();
    check(narrowed > 0 && narrowed < 10, `typing narrows the list (${narrowed} for "keep-awake")`);
    await list.getByRole("option", { name: /^bb keep-awake status/ }).click();
    check((await row.getByLabel("Name", { exact: true }).inputValue()) === "keep-awake status", "picking a command names the button after it");
    await buttons.getByRole("button", { name: "Edit keep-awake status" }).click();

    await editor.getByRole("button", { name: "Add button" }).click();
    row = buttons.locator(":scope > li").last();
    await row.getByLabel("Action").selectOption("bbCommand");
    await row.getByLabel("Name", { exact: true }).fill("bb version");
    await row.getByRole("combobox", { name: "Command, after bb" }).fill("--version");
    check((await row.getByLabel("Name", { exact: true }).inputValue()) === "bb version", "a name the owner typed stays when the command changes");
    await editor.getByRole("button", { name: "Save" }).click();
    await editor.getByText("Saved.", { exact: false }).waitFor();
    check(true, "the editor saves the folded layout");
    await shots.closePage(page);
  }
  {
    const unfolded = await shots.page({ ...VARIANTS.desktopLight, viewport: UNFOLDED }, threadPath());
    await withInsets(unfolded, UNFOLDED_RIGHT);
    await unfolded.getByTestId("duo-rail").waitFor();
    check(JSON.stringify(await railLabels(unfolded)) === JSON.stringify(["Back", "New thread", "More"]), "the unfolded display keeps its own buttons");
    await shots.closePage(unfolded);

    const page = await shots.page({ ...VARIANTS.phoneLight, viewport: COVER }, threadPath());
    await withInsets(page, DUO_RIGHT);
    await page.getByText("rejects addresses without a domain").waitFor();
    const rail = page.getByTestId("duo-rail");
    await rail.waitFor();
    const labels = await railLabels(page);
    check(labels.length === 6 && labels[0] === "Back" && labels[4] === "keep-awake status" && labels[5] === "bb version", `the folded rail follows the saved layout (${labels.join(", ")})`);
    const [first, second] = await Promise.all([0, 1].map((n) => rail.locator("button").nth(n).boundingBox()));
    check(second.y - (first.y + first.height) < 12 && first.height >= 44, `the column is tighter, its buttons still at least 44 pt (gap ${Math.round(second.y - first.y - first.height)} pt)`);
    await rail.locator("button").nth(3).click();
    await bb.waitFor("the thread to be pinned", () => bb.cliJson(["thread", "show", threadId, "--json"]).thread.pinnedAt != null);
    check(true, "the Pin button pins the open thread");
    await rail.getByRole("button", { name: "bb version" }).click();
    const notice = page.locator("[data-sonner-toast]").filter({ hasText: /^bb --version/ });
    await notice.waitFor({ timeout: 30_000 });
    check(/\d+\.\d+\.\d+/.test(await notice.textContent()), "the bb command runs on the server's machine and its output comes back as a notice");
    check((await page.locator("[data-sonner-toast]").filter({ hasText: "Running" }).count()) === 0, "the result takes the place of the running notice");
    await page.waitForTimeout(500);
    await shots.still(page, "cover-custom-light.png");
    // With no thread open, Pin is greyed out, and the rest of the rail still shows and takes taps: a disabled
    // button must not read as something covering the rail.
    await page.goto(new URL("/", page.url()).href);
    await rail.waitFor();
    await page.waitForTimeout(1000);
    check(await rail.locator("button").nth(3).isDisabled(), "with no thread open, the Pin button is greyed out");
    check((await page.locator('[data-testid="duo-rail"][data-covered]').count()) === 0 && (await tapReaches(page, "Back")), "a greyed-out button leaves the rail showing and taking taps");
    await shots.closePage(page);
  }

  // Sidebar pages: the editor lists them through the footer item and names a button after its page; the
  // rail opens them with bb's sidebar drawer closed, and with the item hidden from the footer; a page whose
  // plugin is gone says so.
  {
    const page = await shots.page(VARIANTS.desktopLight, "/settings/plugins/duo-rail");
    const editor = page.getByTestId("duo-rail-editor");
    await editor.waitFor();
    check((await page.locator(FOOTER_ITEM).getAttribute("aria-label")) === "Duo Rail" || (await page.locator(FOOTER_ITEM).textContent()).includes("Duo Rail"), "the sidebar footer has the Duo Rail item");
    const buttons = editor.getByRole("list", { name: "Buttons" });
    await editor.getByRole("button", { name: "Back to the default buttons" }).click();
    await editor.getByRole("button", { name: "Add button" }).click();
    let row = buttons.locator(":scope > li").last();
    await row.getByLabel("Action").selectOption("openSidebarPage");
    const pick = row.getByLabel("Sidebar page");
    await page.waitForFunction((select) => select.options.length > 1, await pick.elementHandle(), { timeout: 5000 });
    const offered = await pick.locator("option").allTextContents();
    console.log(`  sidebar pages offered: ${offered.join(", ")}`);
    const first = await pick.evaluate((select) => select.selectedOptions[0]?.textContent ?? "");
    check(offered.includes("Terminals") && offered.some((label) => label.endsWith("(bb)")) && !first.endsWith("(bb)"), `the editor lists bb's sidebar pages, bb's own and plugins', and starts with the first plugin page (${first})`);
    check((await row.getByLabel("Name", { exact: true }).inputValue()) === first, "a new sidebar-page button is named after its page");
    await pick.selectOption({ label: "Terminals" });
    check((await row.getByLabel("Name", { exact: true }).inputValue()) === "Terminals", "picking another page renames it after that page");
    const pickSymbol = async (name) => {
      await row.getByRole("button", { name: /^Symbol: / }).click();
      await page.getByRole("radiogroup", { name: "Symbol", exact: true }).getByRole("radio", { name, exact: true }).click();
    };
    await pickSymbol("Terminal");
    await buttons.getByRole("button", { name: "Edit Terminals" }).click();
    const search = offered.find((label) => /^Search/.test(label));
    check(search !== undefined, "bb's thread search is among the pages");
    if (search !== undefined) {
      await editor.getByRole("button", { name: "Add button" }).click();
      row = buttons.locator(":scope > li").last();
      await row.getByLabel("Action").selectOption("openSidebarPage");
      await row.getByLabel("Sidebar page").selectOption({ label: search });
      check((await row.getByLabel("Name", { exact: true }).inputValue()) === search.replace(/ \(bb\)$/, ""), "picking bb's Search names the button after it");
      await row.getByRole("button", { name: /^Symbol: / }).click();
      await page.getByRole("radiogroup", { name: "Symbol", exact: true }).getByRole("radio", { name: "Search", exact: true }).click();
    }
    await editor.getByRole("button", { name: "Save" }).click();
    await editor.getByText("Saved.", { exact: false }).waitFor();
    await shots.closePage(page);
  }
  const pressOnFolded = async (name) => {
    const page = await shots.page({ ...VARIANTS.phoneLight, viewport: COVER }, threadPath());
    await withInsets(page, DUO_RIGHT);
    const rail = page.getByTestId("duo-rail");
    await rail.waitFor();
    await rail.getByRole("button", { name }).click();
    await page.waitForTimeout(2500);
    return page;
  };
  {
    const page = await pressOnFolded("Terminals");
    check(new URL(page.url()).pathname.startsWith("/plugins/terminals"), `with bb's drawer closed, the Terminals button opens the Terminals page (${new URL(page.url()).pathname})`);
    check((await page.locator("[data-sonner-toast]").count()) === 0, "and says nothing when it worked");
    await shots.closePage(page);
  }
  {
    const page = await pressOnFolded("Search threads");
    const searchBox = page.getByRole("dialog").getByRole("combobox").or(page.getByRole("dialog").getByRole("textbox"));
    check((await searchBox.count()) > 0 && (await searchBox.first().isVisible()), "the Search threads button opens bb's thread search, a dialog with a search box");
    await shots.closePage(page);
  }
  // The proof: on the folded screen, with bb's drawer closed, the rail opens Terminals and bb's search.
  await shots.video(
    "duo-rail-sidebar-pages",
    { ...VARIANTS.phoneLight, viewport: COVER },
    async (page) => {
      await page.goto(new URL(threadPath(), page.url()).href, { waitUntil: "networkidle" });
      await withInsets(page, DUO_RIGHT);
      const rail = page.getByTestId("duo-rail");
      await page.getByText("rejects addresses without a domain").waitFor();
      await page.waitForTimeout(1500);
      await rail.getByRole("button", { name: "Terminals" }).click();
      await page.waitForURL(/\/plugins\/terminals/);
      await page.waitForTimeout(2000);
      await rail.getByRole("button", { name: "Back" }).click();
      await page.getByText("rejects addresses without a domain").waitFor();
      await page.waitForTimeout(1500);
      await rail.getByRole("button", { name: "Search threads" }).click();
      await page.waitForTimeout(2000);
      // The first Escape leaves the search for bb's command palette, the second closes it.
      await page.keyboard.press("Escape");
      await page.keyboard.press("Escape");
      await page.waitForTimeout(1200);
    },
    { formats: ["gif"], gifWidth: 466, fps: 12 },
  );

  {
    // Hidden from the footer, it still answers.
    const desktop = await shots.page(VARIANTS.desktopLight, threadPath());
    await desktop.locator(FOOTER_ITEM).click({ button: "right" });
    await desktop.getByRole("menuitem", { name: "Hide from footer" }).click();
    await desktop.waitForTimeout(500);
    check((await desktop.locator(FOOTER_ITEM).count()) === 0, "the owner can hide the Duo Rail item from the footer");
    await shots.closePage(desktop);
    const page = await pressOnFolded("Terminals");
    check(new URL(page.url()).pathname.startsWith("/plugins/terminals"), "with the item hidden, the Terminals button still opens the Terminals page");
    await shots.closePage(page);
  }
  {
    // Its plugin turned off, the page is gone from the sidebar: the button says so.
    bb.cli(["plugin", "disable", "terminals"]);
    const page = await pressOnFolded("Terminals");
    const notice = page.locator("[data-sonner-toast]").filter({ hasText: "no longer in bb's sidebar" });
    await notice.waitFor({ timeout: 5000 });
    check(new URL(page.url()).pathname.startsWith("/projects/"), "a button whose page is gone stays where it is, and says why: " + (await notice.innerText()).replaceAll("\n", " "));
    await shots.closePage(page);
    bb.cli(["plugin", "enable", "terminals"]);
  }

  // bb 0.51: a Settings button (a section of bb's Settings, named after it) and Archive thread, added in the
  // editor; on the folded screen, Settings opens that section and Archive runs bb's own flow, with Undo.
  {
    const page = await shots.page(VARIANTS.desktopLight, "/settings/plugins/duo-rail");
    const editor = page.getByTestId("duo-rail-editor");
    await editor.waitFor();
    const buttons = editor.getByRole("list", { name: "Buttons" });
    await editor.getByRole("button", { name: "Back to the default buttons" }).click();
    await editor.getByRole("button", { name: "Add button" }).click();
    let row = buttons.locator(":scope > li").last();
    await row.getByLabel("Action").selectOption("settings");
    const section = row.getByLabel("Settings page");
    const sections = await section.locator("option").allTextContents();
    check(sections[0] === "Duo Rail's settings" && sections.includes("Appearance") && sections.includes("Machines"), `the editor offers Duo Rail's own settings and bb's sections (${sections.join(", ")})`);
    check((await row.getByLabel("Name", { exact: true }).inputValue()) === "General settings", "a new Settings button opens General and is named after it");
    await section.selectOption({ label: "Appearance" });
    check((await row.getByLabel("Name", { exact: true }).inputValue()) === "Appearance settings", "picking a section renames the button after it");
    await page.waitForTimeout(300);
    await shots.still(page, "editor-settings-light.png", { around: [row] });
    await buttons.getByRole("button", { name: "Edit Appearance settings" }).click();
    await editor.getByRole("button", { name: "Add button" }).click();
    row = buttons.locator(":scope > li").last();
    await row.getByLabel("Action").selectOption("archiveThread");
    check((await row.getByLabel("Name", { exact: true }).inputValue()) === "Archive thread", "an Archive thread button is named so");
    await editor.getByRole("button", { name: "Save" }).click();
    await editor.getByText("Saved.", { exact: false }).waitFor();
    await shots.closePage(page);
  }
  // bb 0.52: Settings → Devices, which bb shows only while its device sign-in experiment is on. The layout
  // saved above is put back afterwards.
  {
    const { layout } = seed.rpc("duo-rail", "layout.get");
    const deviceSignIn = (on) => bb.cli(["settings", "experiment", "serverRoutes", String(on)]);
    deviceSignIn(true);
    const editorPage = await shots.page(VARIANTS.desktopLight, "/settings/plugins/duo-rail");
    const editor = editorPage.getByTestId("duo-rail-editor");
    await editor.waitFor();
    await editor.getByRole("button", { name: "Edit Appearance settings" }).click();
    await editor.getByLabel("Settings page").selectOption({ label: "Devices" });
    await editor.getByRole("button", { name: "Save" }).click();
    await editor.getByText("Saved.", { exact: false }).waitFor();

    const page = await shots.page({ ...VARIANTS.phoneLight, viewport: COVER }, threadPath());
    await withInsets(page, DUO_RIGHT);
    const button = page.getByTestId("duo-rail").getByRole("button", { name: "Devices settings" });
    await button.click();
    await page.waitForURL(/\/settings\/devices/);
    check(true, "a Devices settings button, picked in the editor, opens bb's Devices settings");
    deviceSignIn(false);
    await page.locator('[aria-label="Devices settings"]:disabled').waitFor();
    check(true, "it greys out as soon as bb's device sign-in is turned off");
    const offered = await editor.getByLabel("Settings page").locator("option").allTextContents();
    check(offered.includes("Devices (not in this bb's Settings)") && !offered.includes("Devices"), "the editor then keeps the saved page, named as not in this bb");
    await shots.closePage(page);
    await shots.closePage(editorPage);
    seed.rpc("duo-rail", "layout.set", { layout });
  }
  {
    const page = await shots.page({ ...VARIANTS.phoneLight, viewport: COVER }, threadPath());
    await withInsets(page, DUO_RIGHT);
    const rail = page.getByTestId("duo-rail");
    await page.getByText("rejects addresses without a domain").waitFor();
    await rail.getByRole("button", { name: "Appearance settings" }).click();
    await page.waitForURL(/\/settings\/appearance/);
    check(true, "the Settings button opens bb's Appearance settings");
    await page.waitForTimeout(800);
    await rail.getByRole("button", { name: "Back" }).click();
    await page.getByText("rejects addresses without a domain").waitFor();
    await rail.getByRole("button", { name: "Archive thread" }).click();
    const undo = page.locator("[data-sonner-toast]").getByRole("button", { name: "Undo" });
    await undo.waitFor({ timeout: 10_000 });
    await bb.waitFor("the thread to be archived", () => bb.cliJson(["thread", "show", threadId, "--json"]).thread.archivedAt != null);
    check(true, "the Archive thread button archives the open thread through bb's flow, which offers Undo");
    await page.waitForTimeout(500);
    await shots.still(page, "cover-archive-light.png");
    await undo.click();
    await bb.waitFor("the thread to be restored", () => bb.cliJson(["thread", "show", threadId, "--json"]).thread.archivedAt == null);
    check(true, "Undo restores it");
    await page.goto(new URL("/", page.url()).href);
    await rail.waitFor();
    await page.waitForTimeout(1000);
    check(await rail.getByRole("button", { name: "Archive thread" }).isDisabled(), "with no thread open, Archive thread is greyed out");
    await shots.closePage(page);
  }
  // The proof: Settings opens bb's Appearance settings, Back returns, Archive archives the thread and Undo
  // brings it back.
  await shots.video(
    "duo-rail-settings-archive",
    { ...VARIANTS.phoneLight, viewport: COVER },
    async (page) => {
      await page.goto(new URL(threadPath(), page.url()).href, { waitUntil: "networkidle" });
      await withInsets(page, DUO_RIGHT);
      const rail = page.getByTestId("duo-rail");
      await page.getByText("rejects addresses without a domain").waitFor();
      await page.waitForTimeout(1500);
      await rail.getByRole("button", { name: "Appearance settings" }).click();
      await page.waitForURL(/\/settings\/appearance/);
      await page.waitForTimeout(2000);
      await rail.getByRole("button", { name: "Back" }).click();
      await page.getByText("rejects addresses without a domain").waitFor();
      await page.waitForTimeout(1500);
      await rail.getByRole("button", { name: "Archive thread" }).click();
      const undo = page.locator("[data-sonner-toast]").getByRole("button", { name: "Undo" });
      await undo.waitFor({ timeout: 10_000 });
      await page.waitForTimeout(2000);
      await undo.click();
      await page.getByText("rejects addresses without a domain").waitFor();
      await page.waitForTimeout(1500);
    },
    { formats: ["gif"], gifWidth: 466, fps: 12 },
  );
  await bb.waitFor("the thread to be restored", () => bb.cliJson(["thread", "show", threadId, "--json"]).thread.archivedAt == null);
}

/** The folded rail's labels on a fresh page. */
async function railLabelsOf(shots, VARIANTS) {
  const page = await shots.page({ ...VARIANTS.phoneLight, viewport: COVER }, threadPath());
  await withInsets(page, DUO_RIGHT);
  await page.getByTestId("duo-rail").waitFor();
  const labels = await railLabels(page);
  await shots.closePage(page);
  return labels;
}
