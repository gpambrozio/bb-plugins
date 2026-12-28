# AGENTS.md — duo-rail

An app overlay (`app.slots.experimental_appOverlay`): a column of buttons standing on the bottom of the
iPhone Duo's side strip, on the folded cover screen and the unfolded display. And a settings section
(`app.slots.settingsSection`, "Buttons"), where the owner picks each display's buttons, saved through the
server's RPCs into the plugin's storage. Read the root
`AGENTS.md` first. Background: get-bb/bb#7507 (the strip, its measurements, and Apple's guidance) and the
scout report that proposed this plugin.

## Invariants

- **The show rule is `shared/placement.ts` and nothing else**: no top inset, an inset of at least 44 pt
  on exactly one side, whatever layout bb chose. It is pure and table-tested; change it there, with a row
  for the device you are adding or excluding. The SDK names no device, so the rule keys on insets, which
  is also how Apple says to tell layouts apart.
- **Which display is bb's layout** (`displayFor` in `shared/layout.ts`): compact (`(max-width: 767px)`,
  the vendored `useIsCompactViewport`) is the folded cover screen, wide is the unfolded display. Each has
  its own buttons and its own camera gap setting (`CLEARANCE_SETTINGS`, `DEFAULT_CLEARANCES`).
- **Insets come from CSS `env(safe-area-inset-*)`**, read through an invisible probe element
  (`app/insets.ts`), as bb's own layout reads them. bb's native bridge also carries insets, but it is bb
  internals. An overlay is not passed `isCompactViewport`.
- **The rail never covers or moves bb's interface.** bb pads its page out of the strip on both layouts, so
  the rail draws only inside the strip's width (`width` = the inset); the shot list checks that no bb
  control reaches into the unfolded strip. The column is `pointer-events: none` and only the buttons take
  taps. A menu trigger passes its own `className`; `RailButton` merges it, otherwise `pointer-events-auto`
  is lost and taps on a menu button fall through (a regression test covers it). On the wide layout a menu
  opens beside its button, into the page (`side` away from the strip); on compact it is bb's sheet.
- **Stacking: z-index 46.** bb's compact page is z 30, the sidebar drawer's transparent tap-to-close
  layer 40, the full-page tool panel 45, toasts 49, and dialogs, sheets and menus 50. The tool panel is
  what a thread's right pane opens as on the folded screen: an opaque layer over the whole page that pads
  itself out of the strip as the page does, so the rail must stand over it. At 39 it was stacked under it
  and hid on every right-pane tab (the owner's report). Over the drawer's layer, the rail must instead step
  aside, since the drawer slides the page sideways into the strip. So `app/covered.ts` asks, at each
  button's centre, whether the topmost thing that is not the rail (`elementsFromPoint`) lies in padding on
  the strip's side at least as wide as the strip, on itself or an ancestor: space bb left empty. The page
  and the tool panel do; the drawer's layer, a menu, a sheet's backdrop and a toast do not. Only the
  document itself under a button counts as empty too: a modal menu (the rail's own More, on the wide
  layout) sets the page's `pointer-events: none`, and the page then drops out of the hit test. The test
  re-runs on DOM mutations, resizes and transition ends, and names no bb element. A hidden rail fades out
  and is `inert`, so taps go through to what is under it (the drawer's layer closes the drawer). The rule
  hides the rail when the drawer puts the page or its layer in the strip, not whenever the drawer is open:
  on a mirrored left strip, the drawer itself is padded out of the strip and the page slides away from
  it, so the rail stays showing in that empty padding over the open drawer (no bb control is there).
- **The scroll lane (`app/scroll-lane.tsx`) is off by default** (`SCROLL_LANE_SETTING`), so an update
  changes nothing for existing owners. It runs from the top of the screen (behind the status icons) to
  `LANE_GAP` above the column (`laneGeometry` in `shared/placement.ts`, pure and tested; none under
  `MIN_LANE_HEIGHT`); the camera gap limits only the buttons. It shares the rail's z-index and its
  `covered` flag, so it steps aside with the buttons and is `pointer-events: none` while covered. A faint
  track line marks it; a thumb shows the position while the thread moves.
  - **Target, and the coupling to bb it rests on** (`scrollTarget`, tested for its order): the largest
    on-screen `[data-page-scroll-viewport]` that scrolls (bb's thread timeline), not what is beside the
    strip, since on the wide layout a thread's right pane (Files) sits between them. The attribute is bb
    markup, not SDK: without it the lane falls back to the nearest scroller beside the strip at the
    finger's height. bb pins a running thread to its newest message and pulls a bare `scrollTop` change
    back (bb 0.51.0: 300 px up was back within 500 ms); a `wheel` event on the viewport first marks the
    change as the owner's, so every step goes through `scrollStep`. An untrusted wheel event scrolls
    nothing by itself.
  - **Gestures are pure and tested.** `releaseSpeed` measures only the last `VELOCITY_WINDOW` ms before
    release and is 0 when the finger last moved more than `STALE_MS` before lifting, so a drag, a hold and
    a lift do not fling. `nextTap` pairs only two lifted, unmoved contacts within `DOUBLE_TAP_MS`; a
    `pointercancel` is handled before any tap bookkeeping, and a cancel, a drag or the lane being covered
    clears the pending tap. Touch input is pointer events with `touch-action: none` and pointer capture;
    momentum is a `requestAnimationFrame` loop with friction that stops at either end.
- **The layout lives in the plugin's key-value store, not in a setting** (`server/layout-store.ts`, key
  `layout`), behind two RPCs (`shared/contract.ts`): `layout.get` (tagged `layout`) and `layout.set`, which
  invalidates the tag, so every open rail and editor on every device reads it again. bb's settings form
  draws every defined setting, and the owner did not want the layout as raw JSON there, so the settings
  are only the two camera gaps (and, for now, the debug switch). `layoutSchema` (zod, no SDK import) is the contract: `layout.set`'s input
  schema refuses a layout the rail could not draw, and `layout.get` answers the default with a `problem`
  for a stored row that no longer parses. The contract is a plain object (`satisfies PluginRpcContract`)
  because the app passes it to `experimental_useRpcQuery` as a value. Adding an action kind means a schema
  entry, `ACTION_CHOICES` (with `needs` when an older bb lacks its route) / `newLeafAction` / `describeAction`
  / `suggestedLabel` in `app/editor-model.ts`, its fields in `app/editor.tsx`, and how it runs
  (`app/actions.ts`, or a component in `app/rail.tsx` when it needs hooks). Bump `version` in the layout only for a change an older app could
  not read.
- **The old `layout` setting is migrated on the first read** of each load: a valid saved layout moves into
  the store unless the store already has one, and the setting is unset either way
  (`bb.sdk.plugins.updateSettings` with `null`). A setting that is no longer defined keeps its stored value
  in `plugins.getSettings().values` (bb 0.50.1), which is how it is read. A failure is retried on the next
  read; a save never waits on it.
- **A button's name follows its pick until the owner types one** (`withAction`, `hasOwnLabel`): the name
  counts as the owner's when it is neither the kind's default nor what the current pick suggests. A new
  entry opens with its name field focused.
- **Only SDK routes and web-platform calls.** New thread, a thread and a project are `useBbNavigate()`
  (`toCompose`, `toThread`, `toProject`), a URL is `openUrl`, bb's Settings are
  `experimental_toSettings({ section })` (with no target, Duo Rail's own settings page), the recent threads
  are `experimental_useSidebarThreads`, Archive thread is bb's own Archive flow
  (`experimental_useThreadRequests().requestArchive([threadId])`: its confirmation, child counts, Undo and
  error toast; Delete is deliberately not offered), a thread-menu action is `experimental_useThreadActions`
  on the open thread (the editor lists `experimental_useThreadActionRegistrations`), and Back, Forward and
  Reload are `history.back()`, `history.forward()` and `location.reload()`. A sidebar page (another
  plugin's, or bb's own: Search, Skills, Automations, …) goes through the sidebar-footer bridge below. bb's
  sidebar drawer itself and its command palette have no SDK route from an overlay (`toPluginPanel` reaches
  only this plugin's own panels, and a plugin cannot run another's commands). Do not add them by clicking
  bb's buttons or sending its keyboard shortcuts.
- **bb 0.51's routes are feature-checked; Duo Rail still runs on bb 0.49** (`app/bb-features.ts`).
  `experimental_toSettings` is a member of `useBbNavigate()`'s object, and `experimental_useThreadRequests` is
  read through the SDK module's namespace, which bb's builder compiles to `undefined` on a bb without it (a
  named import would fail the build there). An action that needs one names it in `needs` on its
  `ACTION_CHOICES` entry: an older bb leaves it out of the picker (but keeps showing an entry's own kind,
  marked "needs bb 0.51"), and the rail draws such a button, or menu item, greyed out. `runAction` refuses
  Settings with a notice rather than throw. The thread-menu target follows the same check
  (`app/open-thread.ts`): bb 0.51 resolves it from the id alone, as its own menus do, so it covers a thread
  bb's sidebar list lacks (a hidden side chat); bb 0.49 and 0.50 evaluate the fields they are handed, so
  there it is still built from the sidebar row, and a thread the list lacks has none. Drop the old branch
  when `engines.bb` reaches 0.51. Tests stand in for an older bb by mocking `./bb-features`
  (`app/rail.test.tsx`, `app/editor.test.tsx`).
- **Settings → Devices is offered only where bb shows it** (`devicesSettings` in `app/bb-features.ts`). bb
  0.52 brought the section, behind its `serverRoutes` experiment ("Multiple server routes and device
  sign-in"); asked for it while that is off, or on bb 0.51, bb silently opens General. bb tells a plugin
  nothing about its sections, and bb 0.51 has the same experiment without the section, so the check is the
  experiment (`experimental_useExperiment`, live, and in bb 0.49 too) plus `useSdk().experimental_access`, the SDK area the
  section is built on, new in the same release. `canRun` greys such a button out in the rail; the editor
  leaves Devices out of the list but keeps a saved one selected, named as not in this bb, with the reason, and
  changes nothing until another page is picked. The next section bb adds fails `app/editor-model.test.ts` at
  the re-pin: add it to `SETTINGS_SECTIONS` and `SETTINGS_SECTION_LABELS`, and to `isSectionAvailable`,
  since the bbs before it lack it.
- **Sidebar pages go through a sidebar-footer disclosure** (`app/sidebar-bridge.ts`,
  `app/sidebar-pages-disclosure.tsx`, registered in `app.tsx`). `experimental_useSidebarNavigation()`
  lists the sidebar's pages and activates one, but only inside bb's sidebar; outside it, it returns no
  items and actions that do nothing. bb draws a disclosure's component inside the sidebar, only while it
  is open, so a request (the rail's `open(pageId)`, the editor's `list()`) opens it through the
  controller `experimental_sidebarFooter.register` returns; the component hands the bridge the navigation
  state, the bridge answers every waiting request and the component dismisses itself, drawing nothing
  meanwhile. Checked live on bb 0.50.1 (and by the owner on the Duo): it works with the phone drawer
  closed, with the wide sidebar collapsed, on the settings page, and with the item hidden from the footer.
  Keep the registration id `sidebar-pages`: bb keys the owner's "Hide from footer" by it. Requests time out
  after `BRIDGE_TIMEOUT_MS` (2 s) with a notice, and the last one to time out closes the disclosure, so a
  footer bb draws later does not open it for nothing. A later `open` supersedes an earlier one; lists are
  never superseded. When bb stops drawing the disclosure (the owner closes it, or it closes itself), the
  opens it was handed and could not answer (a page still loading) are cancelled, silently, so a later
  opening does not navigate on their behalf; the cancel waits a tick and a serve in between calls it off,
  because bb renders under React's `StrictMode`, which unmounts and remounts once in development. The rail's
  unmount (Duo Rail unloading) cancels every waiting request. The sidebar fills its list in steps: bb's own
  pages first, then each plugin's page once that plugin's app has loaded (bb 0.51, the settings page loaded
  cold: Terminals and Automations about 80 ms after bb's own). From bb 0.52 Skills is one of the plugins'
  pages too: it keeps its id, `__bb__/skills`, but comes from the bundled `bb--skills` and is gone while
  that is off. A page bb remembers from an earlier visit is
  listed at once with `isLoading`, but a first visit has nothing remembered. So a `list()`, and an `open`'s
  "missing" verdict, wait until the pages have held still for `SETTLE_MS` (400 ms; badges and the active
  page do not count as a change); an `open` whose page is listed goes at once. A list still changing at the
  timeout answers with the pages seen last. Answering on the first non-empty list was #164: the editor, which
  asks the moment the settings page mounts, listed only bb's own four pages. A page is stored by its sidebar id (`<pluginId>/<panelId>`, `__bb__/<name>`), and a
  button whose id the sidebar no longer lists says so when pressed. The SDK's app harness draws the
  disclosure (`experimentalSidebarFooterItems`, `sidebarNavigation`), so `app/rail.test.tsx` and
  `app/editor.test.tsx` run the whole round trip.
- **A `bb` command runs in an SDK terminal** (`app/bb-command.ts`). bb has no call that runs a
  command-line command for a plugin, so the button creates a terminal on the server's machine
  (`terminals.create`, `host_path` on `system.config().primaryHostId`) running bb's installed launcher
  (`system.experimental_cliCommand().installedPath`) through a `sh` wrapper in argv mode: the words are
  never re-quoted, the exit status is printed inside an OSC sequence, and the wrapper then waits (`sleep
  120`) so the output can be read before bb drops the exited terminal. The app reads the output
  (`terminals.output`, `sinceSeq`), shows its last lines in a toast that replaces the "Running…" one (same
  `id`), and always force-closes the terminal. From bb 0.52.1 terminals are the bundled `bb--terminals`
  plugin's: with it off, `terminals.create` fails and the notice carries bb's own words ("Terminals are off.
  Turn on the Terminals plugin to use them."). In the dev bb,
  `bb settings cli-command install` links the launcher into the fake HOME only.
- **The minute is kept on the server's machine, not by the page** (`wrap`). The terminal outlives the
  page, so a command that never ends (`bb plugin logs … -f`) would otherwise run on after the page
  closed. The wrapper turns on job control (`set -m`, which the terminal's pty allows) to start the
  command, stdin from `/dev/null`, as a process group of its own, and a watchdog in another group; it
  turns job control off again so bash prints no "Terminated" notices into the output, and sends the
  outer `wait`'s stderr to `/dev/null`, where dash (Linux's `/bin/sh`) reports the killed job. At the deadline the
  watchdog prints `TIMEOUT_MARKER` and reaps the command's whole group (`reap`: TERM, then from
  `KILL_AFTER_SECONDS` on KILL every second until `kill -0 -<group>` finds nobody), children included;
  a hang-up or TERM to the wrapper (the terminal closed) reaps it at once, and the watchdog still fires if
  the wrapper was killed outright. When the command ends by itself, whatever it left in its group is
  reaped too, and only then is the exit status printed. Never stop the watchdog because the group's
  leader exited: a child that ignores TERM outlives it (review pass 2 found exactly that). The page bounds each output request
  (`OUTPUT_WAIT_MS`), stops waiting `CLIENT_GRACE_MS` past the deadline, and stops every run it has going
  on `pagehide` or when the overlay unmounts (`cancelBbRuns`). `app/bb-command.test.ts` runs the real
  wrapper under a pseudo-terminal (`app/testing/pty-run.py`, `forkpty`; `pty.spawn` hangs on macOS once
  the child exits) and checks each of those cases by process id, in every shell present (`/bin/sh`, `/bin/dash`,
  `/bin/bash`: macOS ships dash too, so the Linux case runs locally).
- **The command picker's list comes from bb's command-line tool** (`app/command-catalog.ts`), because the
  SDK's plugin list has only each plugin's top-level command: one terminal run of `bb guide commands`
  (bb's own) and `bb <name> --help` for each plugin (its `Commands:` lines). Use the text form of the
  guide: the `--json` form is about 65 KB in one burst, and its start was gone from the terminal's buffer
  before the first read. The listing runs once per page and set of plugins (`command-picker.tsx`); without
  the CLI, the plugins' top-level commands are still offered. Not a `<datalist>`: browsers list only the
  entries matching what is already in the box, so a filled box offered one command.
- **The column stands on the bottom of the strip** (`bottom` = the bottom inset + `BOTTOM_MARGIN`, 8 pt)
  and stacks upward; the camera gap is only its upper limit, and `railPlacement` hides the rail when the
  column would reach above it. The owner chose this after the debug numbers showed that nothing a page
  can read (insets, window, visual viewport, screen) changes when the Dynamic Island grows with a Live
  Activity, so the buttons keep as far from it as they can. Menus open with `align="end"`, level with
  their button's bottom.
- **The camera gaps are settings** (`cameraClearance` folded, default 175; `cameraClearanceUnfolded`,
  default 110; 0–600) because the SDK gives no occlusion rects. `normalizeClearance` keeps a missing or
  broken value usable, falling back to that display's default.
- **The debug numbers are temporary** (`app/debug.tsx`, setting `showDebugNumbers`, default off): a
  readout in the strip just above the rail's top button, positioned out of the column's flow so turning
  it on moves no button (not at the top of the strip: on the device the island and the status icons
  cover it, and only a letter or two showed), of what the page can read (insets from the rail's
  probe, `innerWidth`/`innerHeight`, `visualViewport`, `screen`, `devicePixelRatio`, the gap in use, the
  display), to find out whether any of it follows the Dynamic Island. It reads on resize, orientation,
  `visualViewport` resize and scroll, `visibilitychange`, and every 500 ms, because an inset may change
  with no event. Its lines are at most 15 characters at 8 px and wrap rather than clip. It never takes taps and changes nothing about the rail. To take it out, delete the file,
  its line in `rail.tsx`, `DEBUG_SETTING` and its definition in `server.ts`, and the shot list's debug still.
- **The symbols are bb's own icon names, and only those** (`app/icon-names.ts`). The SDK types a name as
  a string, has no list and no picker, and draws a bolt for a name it does not know, so the list is read
  out of bb's app bundle by `scripts/icon-names.mjs` (`npm run icon-names`; it finds `ICON_NAMES`,
  built there as the eager registry's keys plus a lazily loaded list, by that shape, not by minified
  names). The file names the bb version it came from; rerun it after a bb update. bb 0.49.0 and 0.50.1
  have the same 180 names. `app/icons.test.ts` checks the list has no duplicates and holds every symbol an
  action or a default button starts with; the shot list checks live that every name draws its own glyph,
  not the bolt. The picker (`IconPicker` in `app/editor.tsx`) is a button right of the Name box showing
  the symbol (named "Symbol: <name>"); it opens bb's vendored popover (`components/ui/popover.tsx`, bb's
  bottom sheet on a compact viewport), which closes on a pick, and in it a search box over a scrollable
  radio grid (`SymbolGrid`): New thread first, a saved name outside the list kept right after it (`iconOptions`), cells 36 pt
  and 44 pt on a coarse pointer, and the choice scrolled into the grid's view each time it opens by setting the
  grid's own `scrollTop` (`revealWithin`), never `scrollIntoView`. Playwright's `getByLabel` and role
  names match substrings, so with 180 icon labels in the page a shot list's lookups need `exact: true`
  ("Name" matched `DiffRenamed`, "Pin" `PinOff`). bb's sheet keeps its content mounted after it closes, so `IconPicker` keys
  the grid by an opening counter: each opening starts with an empty search and reveals the choice again
  (the shot list checks it on a phone). The popover is portaled out of the row, so tests and
  the shot list find the grid and its search box from the page, not from the row. The grid scrolls, so it clips whatever its
  cells draw outside themselves: it keeps 4 pt of padding so the chosen cell's ring (1 pt outside the cell)
  shows in the first column too. The popover is 368 pt wide, eight symbols across, capped at the room Radix
  reports (`--radix-popover-content-available-width`, with `collisionPadding` 8) so it stays inside the
  window; the shot list measures all three.
- **A greyed-out rail button still takes the pointer** (`disabled:pointer-events-auto` on `RailButton`).
  The rail is `pointer-events: none` with only its buttons taking taps, and bb's `Button` drops pointer
  events when disabled, so a tap on a disabled Pin (no thread open) would fall through to the page. A
  disabled native button gets no clicks anyway. (When `useCovered` read only the topmost element, the page
  found there hid the whole rail; it now skips the rail and reads what is under it.)
- **A command field follows the command it is given** (`CommandPicker`): it keeps the text as typed
  (quotes and spaces) while its words match the command, and shows the new command when they no longer
  do (Discard, Import, the other display's button with the same id).
- **New thread's Project offers "bb's choice" always** (`PickOne` with `none`): it is a real choice (a
  null `projectId`), not the "Pick one…" a required pick starts from, so a picked project can go back.
- **Every dropdown is `Select`** (`app/editor.tsx`): a native select with the browser's chevron hidden
  (`appearance-none`) and bb's `ChevronDown` drawn over it, its glyph 13 pt from the right border as the
  text is from the left (bb's 16 pt icon leaves 4 pt around the glyph, so the box sits 9 pt in), and 32 pt
  of right padding so long text stops before it. The owner asked for this; the browser's own chevron sat
  a few points from the border. The shot list measures the drawn glyph, not the icon's box.
- **The app never imports the SDK root at run time** (`app/imports.test.ts`). `shared/` imports only zod.

## Testing without a Duo

Chromium's `Emulation.setSafeAreaInsetsOverride` (a CDP command, reached through Playwright's
`newCDPSession`) sets `env(safe-area-inset-*)` on a page with `viewport-fit=cover`, as bb's is. bb then
pads itself as it does on the device. `shots/shots.mjs` uses it at 466 × 678 (folded, right 84) and
951 × 669 (unfolded, right 85, bottom 21) for the screenshots, and to check placement, the 44 pt targets,
taps reaching the buttons, hiding on a desktop and an ordinary iPhone, no bb control in the unfolded strip,
the drawer covering the rail, the rail staying over a thread's right pane (folded, where it is the
full-page tool panel; unfolded, beside the thread and maximized) and beside its own More menu, the
buttons' navigation, and a layout saved in the editor: its Pin button pins
the thread, a command picked from the full list names its button, and its `bb --version` button's result
comes back as a notice. It also checks the settings page shows no layout JSON, and the debug numbers on both displays
(above the top button and under the owner's 235/195 gaps; off for every other still).

The SDK's app harness fakes `useSdk()` (`sdk`), thread actions (`threadActions`,
`threadActionRegistrations`), bb's Archive flow (recorded in `experimental_threadRequestCalls`), navigation
(`navigateCalls`, Settings included), the plugin's RPCs (`rpc` with `experimental_rpcContract`) and settings, so
`app/rail.test.tsx` and `app/editor.test.tsx` render the real slots over a fake server store. `server.test.ts`
runs the server on the SDK's fake host, migration included.

## Machine

The rail and the editor run in the app; the server defines the camera-gap settings and keeps the layout. A `bb` command runs on the bb server's
machine (`primaryHostId`), where bb installs its command-line tool. There is no `bb.host` entry.
