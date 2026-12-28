# Changelog

Notable changes to `duo-rail`. The other plugins in this repository version separately.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the version numbers
follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## 0.5.0

### Added

- **A button for bb's Devices settings**, where you sign in other browsers, phones and computers. Pick
  **Devices** as a Settings button's page. bb has that page from version 0.52 on, while "Multiple server
  routes and device sign-in" is on in its Settings → Experiments. Where bb does not show it, the editor does
  not offer it, and a button you already have for it stays, greyed out, until bb shows the page again. The
  editor says why.

## 0.4.0

### Added

- **Scroll from the strip** (off unless you turn it on in the settings): drag a finger anywhere in the
  strip above the buttons, from the top of the screen down, to scroll the thread, with momentum when you
  let go, so your thumb can rest on the strip rather than on the messages. A faint line marks the lane,
  and a marker on it shows where you are while the thread moves. A double tap there jumps to the newest
  message. It scrolls the thread even when a side pane sits between the thread and the strip, and steps
  aside with the buttons.

## 0.3.1

### Fixed

- On bb 0.51, the Buttons editor lists other plugins' pages again, such as Terminals, when it picks a sidebar
  page for a button. Opened straight on Duo Rail's settings, it listed only bb's own pages (New thread, Search
  threads, Plugins and Skills), because it asked before the other plugins' pages had loaded. It now waits for
  the sidebar's list to finish loading. For the same reason, a button pressed right after bb opens no longer
  says its page is gone while that page is still loading.

## 0.3.0

### Added

- **A button that opens bb's Settings**: at the section you pick, such as General, Appearance, Machines or
  Plugins, or at Duo Rail's own settings, where the buttons are set. It is named after the page until you
  name it yourself.
- **A button that archives the thread you are looking at**, the way bb's thread menu does: bb asks first
  when its settings say to, and offers Undo. It is greyed out where no thread is open.

Both need bb 0.51. On an older bb the editor does not offer them, and a button that already has one shows
greyed out.

### Changed

- On bb 0.51, a button running an action from bb's thread menu also works on a thread bb's sidebar does
  not list, such as a side chat.

## 0.2.0

### Added

- **A button that opens a sidebar page**: another plugin's page, such as Terminals, or one of bb's own,
  such as Search threads, Skills or Automations. Pick the page from the ones your sidebar has; the button is named after
  it until you name it yourself. It works as a button or as a menu item. If the page is gone when you
  press the button, because its plugin was removed or turned off, a notice says so.
- **A Duo Rail item in bb's sidebar footer**, which these buttons go through to reach bb's sidebar. It
  opens and closes by itself when needed. You can hide it from the footer, and the buttons keep working.

## 0.1.0

### Added

- **Buttons at the bottom of the empty strip beside the screen on the iPhone Duo**, on the folded cover
  screen and on the unfolded display, stacked upward from just above the home indicator, clear of the
  camera, the clock and the Dynamic Island. Out of the box: Back, New thread, and More, which lists your recent threads and
  offers Forward and Reload bb. They show only on the Duo, on whichever side its strip is, and nowhere
  else.
- **Your own buttons**, chosen separately for the folded and the unfolded display, in the plugin's
  settings: add, remove and reorder them, and give each a symbol and an action. The symbol shows beside
  the button's name; press it to pick from every one bb draws (181), in a small popover you can search
  by name. A button can go back or
  forward, open a new thread (in a project you pick), a thread, a project, your recent threads or a web
  address, run an action from bb's thread menu (Pin, Archive, …) on the thread you are looking at, run a
  `bb` command and show its result, reload bb, or open a menu of its own. The command list holds every
  installed plugin's commands and subcommands and bb's own, and narrows as you type. A button is named
  after what you pick until you name it yourself. Export and Import copy the buttons between bbs. The
  layout is kept on your bb server, so every device follows it.
- **Space for the camera**, one setting for each display: how high the buttons may reach, so they stay
  clear of the camera, the clock and the Dynamic Island.
- The buttons stay showing over a thread's side pane, which on the folded cover screen fills the screen,
  and step aside when bb's sidebar drawer, a sheet or a menu opens over them.
- **Debug numbers** above the top button, off until you turn on *Show debug numbers*: what the screen
  reports about its edges and sizes, updated live. A temporary aid.
