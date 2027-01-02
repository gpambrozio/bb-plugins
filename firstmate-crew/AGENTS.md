# AGENTS.md

A bb plugin: **FirstMate**. The captain talks to one "first mate" agent, an ordinary pinned bb thread, and it
runs a crew of worker threads, each in its own worktree. The plugin adds a board of the crew, a few
commands, a watch runner, and the charter the first mate follows. It is a port of the Paseo `firstmate`
plugin in `gpambrozio/paseo-plugins`; the design and its decisions are in
`docs/superpowers/specs/2026-09-29-firstmate-port-design.md`.

The repo root `AGENTS.md` covers what every plugin here shares: the per-folder npm layout, the commands,
the SDK surface, the dependency rules. This file covers only what is specific to `firstmate`. Checked
against bb 0.44.0 and `@get-bb/plugin-sdk` 0.5.29; the pinned launch and the interruption notices
(below) against bb 0.45.0 and SDK 0.6.15, which the plugin needs since 0.2.4; the board's one-request
crew metadata read against bb 0.46.0 and SDK 0.6.37, which it needs since 0.5.0; autocompact (0.6.0)
against bb 0.46.1's server and the same SDK; the board's live reads, the `experimental_tab`, compact-first
sends and the host toolchain (0.7.0) against SDK 0.6.94, built with bb 0.47.1 (which it needs since 0.7.0)
and 0.48.0; the Notify parent guard (0.8.0) against bb 0.48.1, with the same SDK; quiet shipshape (0.9.0)
against bb 0.48.1's bundled push-notifications plugin, read from its build (not staged live); a card's
Files (0.12.0) against bb 0.50.1, shot live in the screenshot harness's dev bb; the crew header row, the
settled event and the palette's callback context (0.13.0) against bb 0.51.0 and SDK 0.6.216, which it
needs since 0.13.0 (unit-tested and built, not staged live); restart into a new thread (0.14.0) against bb
0.52.0 and the same SDK, live in the screenshot harness's dev bb with its scripted agent, and what a
cleared thread keeps against bb 0.52.0 with Claude Code 2.1; the tab's count (0.17.0) against bb 0.52.1 and
SDK 0.6.343, live, and on bb 0.51.0, which ignores `usePresentation` and keeps the plain title; the board by
project (0.18.0) against bb 0.52.1, live in the screenshot harness's dev bb: narrow and wide panel, maximized,
phone, light and dark, by keyboard.

## Orientation

| File | What it owns |
| --- | --- |
| `server.ts` | Wiring only: settings, the RPCs, `bb firstmate-crew`, the watch and autocompact services, the thread events that invalidate the `fleet` tag (created, active, idle, a pending interaction, a thread moving to or from the first mate, and `experimental_thread.settled`'s failed, archived and deleted), and the producer that invalidates it every `refreshSeconds` while a board or a crew header row watches. Every decision lives in `server/`. |
| `shared/contract.ts`, `shared/types.ts` | The RPC contract (zod), the card and fleet shapes, the crew metadata keys, `STATE_DIR`. The app imports the contract as a value (`experimental_useRpcQuery` takes it), so it imports nothing from the SDK at run time. |
| `server/mate.ts` | Launch, adopt, release, compact, `askMate`; the `mate` lock; the stored id. |
| `server/restart.ts`, `server/tab-carry.ts`, `server/handover.ts` | Restart: a new first mate in a new thread, the crew moved to it, the previous thread's side-panel tabs copied over and the previous thread archived; `mateAgent` for the picker; direct sends to the previous thread refused while it hands over. |
| `server/crew.ts` | Steer, interrupt, end, relaunch, board note. |
| `server/fleet.ts` | The first mate's children joined to backlog items on `task`; each card's column; `ReportCache`. |
| `server/project-names.ts`, `shared/project-words.ts` | Which bb project a card belongs to and what it is called; bb's project list, kept for a minute. |
| `shared/waiting.ts`, `app/waiting-status.ts`, `server/backlog-watch.ts` | What waits on the captain, one rule for the columns, the cards and the FirstMate tab's count (`loadWaiting` in `server/fleet.ts`); the tab's `usePresentation` hook; the watch on `data/backlog.md` that keeps the count live. |
| `server/catchup.ts` | Catchup, for the board, the palette and the CLI alike: the one fixed request, refused while one is out, and the offer of questions behind its Yes and No. |
| `server/task-threads.ts` | The threads that worked on a task, archived ones included, for an opened landed card (`task.threads`). |
| `server/last-words.ts` | What the captain last said, through the threads of the first mates before a restart; which words are theirs. |
| `server/cli.ts` | `bb firstmate-crew crew spawn`, `tell` (words or `--message-base64`, always under the relay line), `catchup` (the button's words, no relay line; `--ask`), `offer-questions` and `last-words` (first mate only). |
| `server/bb-ports.ts`, `server/ports.ts` | The narrow `ThreadsPort` and `ProjectsPort` over `bb.sdk`, so everything else is tested against fakes. Where the machine rule below lives. |
| `server/store.ts` | `bb.storage.kv`: the first mate's thread id, the last restart's hand-over (`succession`), the open offer of questions, the switched-off watches, autocompact's marks and the first-run guide's state. Nothing else. |
| `server/settings.ts` | `bb.settings.define`: home directory, crew provider/model/reasoning, board refresh, the hold label (what a held card's mark is called; sent with the fleet, `holdLabelText` in `shared/types.ts`, so the board needs no settings read), quiet shipshape, and autocompact's six (on, thousands of tokens, idle minutes, for the first mate and for the crew). The token thresholds are set in thousands (`*KTokens`, ×1,000 in `autoCompactRules`) because bb's number field shows no thousands separators. |
| `server/intro.ts` | The first-run guide's server half: whether this install is offered it (`considerIntro`, decided once), the home folder check, and `startIntro` (writes the home setting, launches with the first-session prompt). |
| `server/quiet-shipshape.ts` | `mateQuietShipshape`: the no-op rule (`isNoOpReply`) and marking the first mate's no-op turn read. |
| `server/autocompact.ts` | One autocompact check: which thread is at rest, idle long enough (bb's cache deadline, else the idle minutes) and over its threshold; the once-per-idle-stretch marks; `dueNow` for one thread. |
| `server/compact-first.ts` | A message to a thread autocompact would compact now goes with bb's `compactFirst`. |
| `server/home.ts`, `charter.ts`, `charter-file.ts` | Preparing the home; rendering `AGENTS.md`; the charter following the plugin until edited. |
| `server/backlog.ts`, `suggestions.ts`, `crew-report.ts` | Parsing `data/backlog.md`, `data/suggestions.md` and `data/suggestions-dismissed.md`, and a worker's closing status line. |
| `server/files.ts` | Confinement to the home (through symlinks) and `replaceTextIfUnchanged`. |
| `server/card-files.ts` | A card's files: its task's `data/<task>/` folder and the paths its words name, confined and filtered, for the board's Files button. |
| `server/watch-schedule.ts`, `watch-files.ts`, `watch-run.ts`, `watches.ts`, `watch-delivery.ts`, `watch-notes.ts` | Crontab parsing, which files are watches, one script run (through bb's host toolchain), the runner and its queue, when the queue reaches the first mate, and the line the captain sees with the saved note behind it. |
| `server/serialize.ts` | One-at-a-time per key. |
| `server/log.ts` | The `Log` every server module logs through, wired to `bb.log` in `server.ts`. |
| `server/templates.ts`, `templates.generated.ts` | Reading the templates; the generated module. See below. |
| `server/testing/` | `createFakeSdk` and the other fakes. |
| `skills/fm/` | The `/fm` skill bb puts in every thread: it pipes the user's request, base64, into `tell --message-base64-stdin`. Its test is `server/fm-skill.test.ts`, because bb copies the skill's folder into threads whole. |
| `templates/` | **Everything the plugin writes into the home**, laid out as it lands there, plus `messages/` (what the plugin says to the first mate) and `parts/` (pieces inside other files). The first mate's behaviour is `templates/data/charter.md`. |
| `app/board.tsx`, `app/pieces.ts`, `app/board-view.ts` | The board: shelves by project, the counts that filter, one open card, two columns from 720 px of its own width. `pieces.ts` holds every rule (a card's state, its shelf, the order, the split) as pure functions; `board-view.ts` what this browser remembers. |
| `app/card.tsx`, `app/worker-controls.tsx`, `app/answer-box.tsx`, `app/landed.tsx`, `app/links.ts` | A card, closed and opened; its worker's "…" menu with the Steer and Relaunch line; the box for the captain's words; landed tasks and their details; the links in a backlog line. `app/testing/` has the cards and boards the app's tests build on. |
| `app/mate-actions.tsx` | The "…" menu beside Bearings and Catchup: both restarts, Compact, the settings. |
| `app/restart.tsx`, `app/succession.ts`, `app/stored-files.ts` | Asking for a restart (`useRestartFlow`, for the board's menu and the settings' split button) with "Restart with another agent" and its picker, and the overlay that takes a window showing the previous first mate to the new one, where it opens the carried files bb may not show. |
| `app/card-files.tsx` | A card's Files button and its list (a popover, a sheet on a phone), opening a file in bb's preview. |
| `app.tsx`, `app/` | The "FirstMate" action tab (`experimental_tab`; `panel.tsx` branches on the thread), the board and cards, the settings section, the command palette entries (`commands.tsx`), the row under a crewmate's thread header (`crew-header.tsx`), and the overlay that expands watch notes in chat. `use-fleet.ts` is the board's one read. |
| `app/intro.tsx`, `app/intro-store.ts`, `app/local-host.ts`, `app/folder-browser.tsx` | The first-run guide: the offer's toast and the setup dialog (an app overlay), the window's own state (open, "Later", which thread gets the board), the composer contribution that opens the FirstMate tab in the new first mate's pane, the desktop app's machine lookup for Browse, and the in-dialog folder browser. |
| `components/ui/`, `lib/`, `hooks/` | Vendored shadcn components and helpers. |
| `scripts/gen-templates.mjs` | Writes `server/templates.generated.ts` from `templates/`. |

## Invariants

Do not break these; each was paid for.

- **The first mate is found only by `Store.mateThreadId()`.** Never by metadata, title or a list. Its
  `pluginMetadata {role: "first-mate"}` is for display, so a released first mate stays released.
- **The tab's count is told, never polled** (0.17.0). bb runs `usePresentation` for every open FirstMate tab all
  the time, panel closed or not. So its read, `fleet.waiting`, has a tag of its own, which the boards'
  `refreshSeconds` timer leaves out (sharing `fleet` re-read it every 10 s with the panel closed, live on bb
  0.52.1), and `holdWaiting` in `server.ts` follows what no plugin event reports, only while a tab is open: a
  write to the backlog, and a prompt answered (`interactions-changed` on `bb.sdk.subscribe`'s
  `thread:changed`). bb 0.52.1's phone pager draws no `status`, so at phone width the number is in the title.
- **Sends never interrupt.** The captain's words go with mode `"auto"` (crew steer: `"steer"`); watch
  output goes with `"queue-if-active"`, so a turn that started meanwhile holds it. The one exception to
  the mode is `"compact-first"` (`server/compact-first.ts`), which only a thread at rest and due for
  autocompact gets: bb queues it as `queue-if-active` after the compaction. Only bb's outright refusal
  (HTTP 400 or 409, which it answers before queuing anything; `CompactFirstRefused` from the port) sends
  the message again with its own mode. Any other failure — a lost answer, a timeout, a 5xx — may have
  come after bb accepted it, so it is passed on and never resent.
- **One message to the first mate in flight at a time** from the app (the board's buttons, suggestions and
  the command palette share `app/send-gate.ts`), so a double press sends once.
- **A catch-up is a summary, then an offer, and one at a time** (0.16.0, checked live on bb 0.52 with Claude
  Code and Codex first mates).
  - The message is as short as Bearings', on the owner's word: everything it means is in the charter's section
    11, and a home whose edited charter lacks it gets the first mate's best guess. Don't put instructions
    back into it.
  - The summary ends its turn, and no question goes in it. In one turn, four of five Claude Code runs lost the
    summary: Claude returned the text written before the `AskUserQuestion` call as a `thinking` block, which
    bb shows as folded reasoning. No wording changed that; only a turn's last message is sure to be shown.
  - Before the summary the first mate runs `bb firstmate-crew offer-questions <count>`, which stores the offer
    (`Store.questionOffer`). An offer belongs to one first mate and to the run that made it (`openOffer`): a
    change of first mate deletes it (`setMateThreadId`), every answer and offer checks the thread under the
    `mate` lock, and one whose run failed or was stopped is gone for good, however later runs end.
    `app/question-offer.tsx` draws it as a composer banner once that run has ended. A banner, not `bb.ui.requestInput`: a form takes the message box's
    place, dies on a plugin reload and blocks Restart. It holds nothing, so crew messages start turns under it.
  - Yes sends `messages/catchup-yes.md`; No sends nothing, so the first mate is not told, and the charter has
    it offer once a catch-up. An offer on screen goes when the captain writes to the first mate: the
    `message.dispatch` hook for what they type, the RPCs for the board's buttons. The plugin's own watch
    output and relayed messages leave it. One whose summary is still being written stays, and one of
    `catchup --ask` turns into the banner. The hook skips a queued message's second pass, which would count
    it twice.
  - `catchup --ask` leaves a mark (`Store.askAfterSummary`) that the offer takes over as `askedAt`: no banner,
    and `askIfDue` sends the Yes itself each time the first mate comes to rest with nothing queued, so crew
    messages go first. Just before, it reads the log for anything the captain said since `askedAt`, as the
    plugin may not have been running or an answer to a question may have come (bb delivers that as its own
    notice, past the dispatch hook). Then, or when that cannot be read, or when bb will not start the turn at
    once (`sendNow`: mode `start`, and a row bb queued is taken back), the banner shows instead. Never let that
    Yes wait in a queue: it would open questions after the captain moved on. It waits for `thread.idle`, so a
    background task that keeps the turn open delays it.
  - Whether a catch-up is out is read from bb by the exact text of the request and of Yes (`queuedTexts`,
    `textsBeingAnswered`), never stored, and must never say so of one that is not: a queued row bb gave up on
    or superseded does not count. A turn that ended with its question still open does, however long ago.
  - `last-words` lists where a catch-up may start, and the first mate picks: a catch-up asked for in the
    captain's own words is theirs to recognise, not a pattern's. It reads bb's log: `bb thread interactions list` shows only open
    questions, and the previous first mate's thread is the one the restart recorded, archived or not.
  - The command must answer before bb shell stops it (about 20 s), so a request gives up on the `mate` lock
    after `LOCK_WAIT_MS` and then sends nothing.
- **An open question holds a Claude Code first mate, and no other.** Its native `AskUserQuestion` is an
  interaction bound to the turn, with no expiry: bb queues every message to the thread, a crewmate's outcome
  included, with `waitingOn: interaction`, and steers them in after the answer. Every other provider asks
  through bb's ask-user-question plugin (off on a fresh bb): the tool returns at once, the turn ends with the
  card open (30 minutes by default), messages go through, and the answer comes later as bb's own message
  "Your earlier AskUserQuestion tool call has finished". A dismissed or expired card tells an idle thread
  nothing. So the charter has the first mate deal with its crew before it asks. A call takes only a few
  questions, so it makes as many as the offer needs, the next one after the last one's answers, and a
  dismissed one ends the asking.
- **Restart and Compact are refused while the first mate is mid-turn** — they go only when the first mate
  is idle or errored (buttons and server). A restart also wants the first mate at rest: no message queued
  for it, no question or approval waiting, no background agent running (`restState`), checked as it starts
  and again just before the new thread is spawned; bb does not send an archived thread's queue.
- **From that last check until the restart is done, direct sends to the previous thread are refused**
  (`server/handover.ts`, bb's `message.dispatch` hook, registered in `server.ts`): what a person or an
  agent sends there gets bb's refusal with a message saying to send it to the new first mate. bb's own
  notices (`initiator: "system"`: a child finished, a crewmate moved) and FirstMate's own messages (the
  stand-down note) pass, and a re-attempt of queued messages is decided by each one's author. bb runs the
  hook for every message in bb and fails closed, so the decision is synchronous and cannot throw. bb lets
  an explicit Send now on a queued message bypass every hook, so this is not an absolute exclusion; the
  checks before the archive catch what gets through.
- **The first mate's messages hold the `mate` lock from choosing the first mate to the send** (`askMate`,
  and the whole of a watch delivery), so a restart cannot retire a thread a message was just accepted for:
  one sent meanwhile waits and reaches the new first mate. They send through
  `sendCompactingIfDueLocked`, never `sendCompactingIfDue`, which takes the lock itself. A crewmate's
  report bb delivers before its move is not the plugin's to hold; a message the captain types into the
  previous thread is refused during the hand-over (above).
- **Release and Restart carry the first mate the captain confirmed for** (`threadId`); the server refuses
  either under the lock once another first mate is aboard (`requireShownMate`). In Settings, Release waits
  while a restart runs.
- **A restart is a new thread, never a cleared one** (0.14.0). `threads.clearContext` keeps a thread's own
  settings, and Code Mode is decided once, on a thread's first message (the code-mode plugin's invariant),
  so a cleared first mate never came back in Code Mode; on bb 0.52 a clear does end the old process, so
  the next turn gets the current Claude Code. A new thread gets everything a new thread gets, and any
  agent. `server/restart.ts` holds the order; what must stay true:
  - It runs under the `mate` lock, and the new thread's id is stored before anything else changes. A
    failed store write stops and archives the new thread again, then reads it back with `presence`, which
    unlike `get` reports an archived thread: bb lets an archived thread's turn run on for its 30-second undo
    window, so archived is not done. Unless it is gone, or archived and between turns, or archived and
    still `pending` (never provisioned: bb 0.52 leaves such a thread as it is on a stop, and never dispatches
    an archived thread's queue, so it cannot start), the error says what is left to do (it could not be archived, or it is archived but still running), and further restarts
    are refused until it is settled (`uncleaned`, per store, in memory).
  - The crew (live children, hidden ones too) are listed *before* the spawn and moved
    (`threads.update({ parentThreadId })`) right after the store write, in parallel, beside the tab copy,
    to keep the gap small. bb tells each parent about each move. A failed move is tried once more.
  - A crewmate that ended a turn between the start of the restart and its own move may have reported to
    the previous thread; the new first mate is sent `messages/restart-missed.md` naming them, and its
    "take the helm" sweep reads every crewmate anyway.
  - The previous thread is retired in this order (`retirePrevious`): new work a person or an agent gave
    it (a queued message that is not bb's own notice, `queuedSubmissions`; a question; a background agent;
    a turn under way that bb's own notices alone did not ask for) keeps it *before* the stop could end that
    work. A turn is traced by the `client/turn/requested` events since the last turn ended
    (`turnRequestsSinceLastTurn`): only when every one is `initiator: "system"` with no retry marker is it
    stopped. bb 0.52 dispatches a retry of a failed turn as `system` too (`dispatch-author.ts`), so only its
    marker tells it from a notice: `retryOfRequestId` on the request, `payload.kind: "retry"` on a queued
    row; `queuedSubmissions` counts such a row and a retry keeps the thread unstopped. An edited
    message's re-send and a Send now bypass the dispatch hook, and the re-send leaves no request, so a turn
    with none, or one that cannot be read, keeps the thread; then the stop; then `dependents`, everything bb 0.52's
    archive would take: children, the threads whose lifecycle it owns (`lifecycleOwnerThreadId`, which a
    re-parent does not change and no update can) and its hidden forks, then the same links from each of
    those at any depth and through archived threads, hidden ones included. It is a scan of every live
    thread, since no list filter names a lifecycle owner and `experimental_listCascade` leaves hidden
    threads out, so it can take a while. Last, quick reads just before the archive, after the scan rather
    than beside it: its rest and queued submissions again (a turn under way now keeps it), its children and
    the visible threads bb would take. bb has no check-and-archive in one step, so these reads and the
    archive are as close as a plugin can put them. Only a hidden thread with no parent that is not at work
    (a side chat, or a side chat of one) may go along, and only once its full rest has been read just
    before the archive: a parent it was given since the scan (bb still archives it through the hidden-fork
    link, and its cascade preview leaves hidden threads out), anything in its queue (bb's own notices and
    retries included: an archived thread's queue is never sent), a question or a background agent of its
    own keeps the previous thread, as does a helper that cannot be read. Anything else, a failed stop, a failed check, or an
    archive that fails with the thread still live afterwards (`presence`) keeps the thread, with a warning,
    and the kept thread is sent `messages/restart-retired.md`: stand down, and pass any report on with
    `bb firstmate-crew tell`, which reaches whoever is first mate then (a stored id would go stale at the
    next restart) and marks it as relayed from the kept thread, naming the crewmate and quoting it. Standing
    down is the agent's to do; nothing enforces it. A crewmate that could not be moved stays under it.
  - The previous thread's persisted side-panel tabs (`threads.tabs`) are copied to the new one, with the
    thread ids inside them moved, and a machine file keyed by the previous thread re-keyed for the new one,
    as is a plugin's file-opener tab, whose `paramsJson.source` names the thread and whose id bb makes
    from `paramsJson` (`pluginPanelId`);
    its own terminals, side chats and storage files belong to it and stay (`tab-carry.ts`: bb 0.52 opens a
    thread's storage files only in that thread). Which tab is selected and whether the panel is open are per window, not in
    `threads.tabs`. bb 0.52's window can miss stored tabs (repo `AGENTS.md`), so the window that follows
    also opens the stored files its panel does not show, through `experimental_openFilePreview`, and then
    selects FirstMate again (`BoardOpener`, `app/stored-files.ts`). A file is missing when no panel tab
    has its stored id (bb 0.52's panel key), not its path. A machine file needs its environment's machine,
    looked up per environment: one lookup that fails leaves only its own files unopened, and names them. Other carried tabs (another plugin's tab, a
    browser page, a machine file stored with its `hostId`) have no SDK call that reopens them as the same
    tab and show only if bb catches up; a file the preview refuses is named in a warning.
  - The hand-over (`succession`: from, to, at) is stored and its tag invalidated, so every window learns
    of it. A window follows (`toThread` and the FirstMate tab) only when it showed the previous thread
    within the last 30 seconds (`app/succession.ts`), and never for a hand-over from before it loaded. The
    store keeps the last few hand-overs (`recentSuccessions`), which the read carries as `recent`, and the
    window goes to the end of the chain from the thread it showed: restarts in quick succession coalesce
    into one read, and a restart's late answer can name a thread already handed on. A hand-over from the
    thread the window is on its way to (its composer not mounted yet) is followed too; any thread coming
    on screen ends that. The window's first read navigates nowhere by itself but keeps its hand-overs, so
    the window's own restart answer, before or after that read, still reaches the end of the chain: an
    answer after it is traced through it, and a read after the answer goes on from the thread the window
    followed to, while that thread is mounting or on screen.
- **Launch and adopt run under the `mate` lock**, and a launch that fails after the project exists stores
  no id. A launch spawns the first mate with `pinned: true` (bb 0.45), so nothing can fail between the
  spawn and storing its id; there is no separate pin call. Adopt does not pin; a restart's new thread is
  spawned pinned too.
- **Only a thread whose workspace is the home can be adopted** (compared by real path, on the bb server's
  machine). The charter is the home's `AGENTS.md`, and the board opens home files through the first
  mate's environment, so a first mate working elsewhere would see neither.
- **Only the first mate spawns crew.** `crew spawn` refuses any other calling thread.
- **Crew are spawned with Notify parent `auto`, and nothing in the plugin changes it afterwards.** The
  first mate learns of a crewmate's finished turns only from bb's parent notices, so `crew spawn`
  (relaunches with `--environment` included) passes `parentNotifications: "auto"` rather than inherit a
  project's or bb's default. bb 0.48.1 puts the setting in every thread menu and the sidebar's
  multi-select; the captain may set `stuck` or `off` on purpose, so the plugin only reports it: the card
  says so (`parentNotificationsWarning` in `app/format.ts`) and the charter (§3, §7) has the first mate
  read `parentNotifications` from `bb thread list --json` and watch such a crewmate itself. bb fires no
  event when the setting changes, so the board shows it on its next refresh. The field is on server
  thread rows since SDK 0.6.75, so it needs no re-pin.
- **A relayed message is a request, never the captain's word.** Work one starts, steers or relaunches
  carries `(hold: captain's word to merge)` until the captain answers in the first mate's chat, which
  overrides `+yolo` and standing merge orders (the charter, §0 and §4); the existing hold field is the
  record, so it survives restarts and relaunches. Every message `tell` delivers opens with
  `Relayed by bb firstmate-crew tell, from …:` (`RELAY_PREFIX` in `server/cli.ts`, named in the charter;
  a test ties the two). The thread it names is `ctx.threadId`, which the caller's `BB_THREAD_ID` sets, so
  the line says "as the sender claims"; project and branch are bb's for that id, on one line. Nothing
  authenticates the person behind a relay, so the charter limits what one can do instead: the first mate
  may start or steer work for it, but merges, anything destructive or irreversible, publishing,
  credentials and settings need the captain in its own chat. Messages from the board and the command
  palette are not relays and go unmarked.
- **`tell` never reads a file.** Text arrives as words or as `--message-base64` (the skill uses bb's
  `--message-base64-stdin`, read on the caller's machine), strict base64 of UTF-8. Exactly one trailing
  "\n" is dropped, because the skill's heredoc always adds one; the 12,000-byte limit applies after
  that; everything else, a leading byte-order mark included, is sent exactly as decoded. A test runs the
  skill's own pipeline through `sh` against a stub `bb`. A server-side file read would let a sandboxed caller relay any file the server can
  read, and would only work on the server's machine.
- **`/fm` is the user's to start.** `tell` speaks for the captain, so the skill is hidden
  from the model (`disable-model-invocation: true` for Claude Code, `agents/openai.yaml`
  `allow_implicit_invocation: false` for Codex) and its description says it is user-triggered. bb keeps
  frontmatter keys it does not know and copies the folder as it is.
- **Templates are data.** The charter follows the plugin until the captain edits it, detected by
  fingerprint; then a changed plugin charter goes beside it as `data/charter.new.md` with a board notice.
  `captain.md` and `opening.md` are the captain's and never overwritten.
- **File access is confined to the home**, including through symlinks. Every read, write and delete the
  plugin makes there goes through `server/files.ts` (`resolveInHome` and the `*InHome` helpers): preparing
  the home, the charter, the built-in watches, `watches.json` and `watch-state/`, and the notes. A folder
  the plugin lists, runs or prunes by name — `watches/` and `.firstmate/watch-notes/` — must also be a
  plain folder at its place (`plainFolderInHome`), so a link cannot send it to any other folder. A link
  that leads out is refused, never followed. Writes are a staged rename (which replaces a link rather
  than writing through it) queued per path as written, before it is resolved; creations are exclusive;
  edits of files the first mate or the captain also write add a content check. The automatic updates
  of `data/charter.md` and the built-in watches go through `updateInHome`: a copy that changes between
  being assessed and replaced is read and assessed again, so an edit saved meanwhile is kept. The runner's saves go in the order
  they are asked for, each taking its snapshot when its turn comes.
- **A card's Files lists only what is in the home and may be shown, and the plugin never serves a file.**
  `server/card-files.ts` lists `data/<task id>/` (a task id of the backlog's id shape; never `.`, `..` or a
  hidden name) and the paths a card's words name (its backlog line, kept whole as `BacklogItem.line`, its
  crewmate's status line, a suggestion's label and prompt). A path set off in backticks, quotes or a
  Markdown link's destination is taken whole, spaces and brackets included, before the prose's tokens; its
  own tokens are tried only when the whole names no file (`"Read notes/report.md"`). Whole or piece, a card
  keeps at most 20 written paths, one budget the summary and the popover's read share, and filling it
  counts as "more" in both, so the paths the board sends back always fit `card.files`. A
  link is followed only when its target is in the home; a hidden name (leading dot) or a key-like one
  (`*.p8`, `*.pem`, `*.key`, `id_rsa`, `id_ed25519_sk`, `*.env`, a name with the word `credentials` or
  `secrets` in it between any non-alphanumeric characters…) is skipped at every depth, file or folder, for the link's name and its target's; a
  folder is walked once; and the walk stops at 200 files, 2,000 entries or six folders down, saying there
  are more. It streams each folder (`opendir`) and reads no entry past that budget, since the board's
  refresh walks every card's folder every ten seconds. Summaries are not cached: a folder's time changes
  only with its own entries, so a cache would miss a file written deeper down. The
  fleet carries each card's count and written paths only, for its button; the list with sizes and times is
  read when the popover opens (`card.files`), which checks every path it is sent again. The plugin reads
  no listed file: the app opens it with `experimental_openFilePreview` in the first mate's workspace, the
  home, so bb serves it with its own preview, which works through bb Connect. bb's sheet keeps the
  popover's content mounted after it closes, so the list is keyed by opening.
- **The board draws whatever a read brings, card by card.** Installing 0.12.0 over 0.11.0 with the FirstMate
  tab open crashed the whole tab: the board the old copy had read, with no `files` anywhere, reached the
  new Files button. So a field added to `Fleet` is read as possibly missing in the app (`CardFilesButton`
  takes `files: CardFiles | undefined`), and each card, landed ones too, each suggestion and each Files button sits in an
  `ErrorBoundary` (`app/error-boundary.tsx`): what cannot be drawn is logged and becomes a note (a card)
  or nothing (a suggestion, a button), and the next read of the board tries it again.
- **One watch runner at a time, drained before the next.** `WatchRunner.stop()` resolves only once its
  ticks, runs, deliveries and saves have settled, and `server.ts` changes runners through `syncRunner`,
  one change at a time, so a delivery still sending cannot overwrite what a new runner saved.
- **Suggestions are removed by label and prompt**, not position. Nothing in code adds one, except Undo on the
  trash (`suggestion.restore`, 0.18.0): it puts the line back in front of the one it stood before, then forgets
  every dismissal with its prompt, in that order, so a failure in between leaves it hidden rather than lost. A sent
  suggestion is removed the same way, and only after `mate.ask` has resolved; a failed send keeps it.
- **The trash dismisses; a send only removes.** The trash calls `suggestion.dismiss`, which appends
  `- <label> :: <prompt> (dismissed YYYY-MM-DD)` to `data/suggestions-dismissed.md` (newest 50 kept,
  through `updateInHome`) before removing the line; a sent suggestion goes through `suggestion.remove` and
  is never recorded. The board hides any suggestion whose whitespace-normalized prompt matches a dismissed
  one, and never edits `data/suggestions.md` to do it. The file name and line shape are shared with the
  Paseo plugin's first mate; keep them as they are.
- **Only the line's main button sends a suggestion.** The chevron that opens the whole text and the trash
  are its siblings, not its children, so neither can press it (`app/suggestions.tsx`).
- **A backlog item's `(actions: …)` are its card's buttons, closed or opened; every card, held, landed or neither, gets an Answer box once opened**,
  named by the backlog id, else the task id, else the crewmate's thread id (`cardSubject`). Both
  send through `useMateSender` like a suggestion, so they share the one send in flight, and nothing in the
  plugin edits the backlog afterwards: the first mate rewrites or drops the actions. The field's syntax
  and escapes are `takeActions` in `server/backlog.ts`; the charter teaches the same ones and quotes the
  Answer box's `<id> — <title>: <words>` (`answerText` in `app/format.ts`), and `server/charter.test.ts`
  parses the charter's examples, so change the three together. The Paseo plugin's port parses the same
  lines by the same rules; keep the two in step. The field is taken out of the line before
  anything else is read, so a prompt's URLs and parentheses never reach the card's title, URL or fields.
- **Every `(key: value)` group runs to its balanced `)`, whatever its key** (`takeGroups` in
  `server/backlog.ts`), so a note or hold holding parentheses never lands in the card's title: a regex
  that stopped at the first `(` inside a value once gave titles of thousands of characters. The board
  still cuts a closed card's title to one line and folds its question, last words and note to three
  (`app/clamped-text.tsx`), so no closed card can fill the board whatever the parser misses. `(actions: …)` is read first, and only the
  first such field gives buttons; it looks for that field only outside other groups, ending them exactly
  as `takeGroups` does (escapes included), so the two passes never disagree on where a note ends. Of the
  other groups, a repeated key keeps its last value as the field, except `(note: …)`: the first mate
  appends notes in time order, so every note that is not empty once trimmed is kept as `notes`, in line
  order, and an opened card, a landed one included, shows the last, without a leading date (`noteText`).
- **Unsent words on a card outlive its unmount** — the Answer box, an open Steer or Relaunch line, a
  worker's Note. Leaving the first mate's thread unmounts the board, so they are kept in `localStorage`
  under the card's `cardSubject` id (`app/drafts.ts`), written on every edit, removed when emptied,
  cancelled or sent (even when the send lands after the card is gone), and dropped after a week or when
  the board shows a fleet without that card. Every storage access is in try/catch. A closed card hides these
  lines, so it says it has some ("Not sent: …"): don't close a card over words without that.
- **A folded shelf is its heading and nothing else** (0.18.0; the captain tried a fold that kept what waits on them
  in sight, and found a chevron that leaves cards standing confusing). The heading counts what waits and what is
  in trouble, and says "unsent words" for a card that holds some. A count at the top shows its cards on folded
  shelves too, with folds of its own (`filterFolds`) that never touch the kept ones. Folding unmounts cards, so
  what is typed must outlive them even where storage is refused (`unsaved` in `app/drafts.ts`), and nothing but
  a press may fold: whether a board has many tasks is decided when it opens. "Waits on the captain" is
  `waitsOnCaptain` in `shared/waiting.ts`, the same rule as the tab's count, so the two never differ; a card the
  rule cannot read counts as in trouble.
- **A shelf is a bb project, never the words for it** (0.18.0). `crew spawn --project` takes an id or a name and the
  tag keeps it as typed, so `server/project-names.ts` goes by the `projectId` bb stamps on the worker's thread,
  matches a backlog line's name to bb's list, and sends each card the project's `projectId` (what shelves and
  folds are keyed by) and its name in bb. Names are not unique in bb (one repository on two machines is two
  projects), a project can be renamed or deleted, and the list can fail to load: then the words of the worker's
  backlog line or tag name it, and "Unknown project" when there are none. Never show an id. The list is kept for
  a minute, and read early only for an id not asked for before.
- **A card that opens moves no shelf.** The two columns are split by the number of cards alone (`inTwoColumns`),
  and CSS columns are not used: Safari balances them by what was shown before.
- **The threads of a landed task are looked up when its card opens, never on a refresh.** `task.threads` lists
  every thread bb stamps with this plugin's id, archived ones included (`threads.list` with `originPluginId` and no
  `archived`), and reads their task tags, so a crewmate of an earlier first mate is found too. The thread the
  line names is asked for by id when it is not among them, and the card says so when bb has deleted it.
- **Watch output reaches the first mate only between turns**, at most 32,000 characters in one message,
  `<` of anything tag-shaped escaped. Failures are queued once until the watch succeeds.
- **Titles never change; status lives in the section, the status line and `(hold: …)`.** A card's column
  (`crewColumn`, `backlogColumn`) follows from those, not from the plugin's guesses, and its place on a shelf
  from the column. The columns themselves are no longer drawn; the crew header row still names a worker's.
- **Autocompact never touches a thread that is not at rest, and compacts each idle stretch once.** At
  rest is `isAtRest` in `server/autocompact.ts`: status and runtime status `idle`, no queued message, no
  pending interaction, no background agent. Idle time runs from the thread's latest `turn/completed`
  event in bb's log, never from when the plugin saw something, so a reload cannot reset it. Every
  attempt leaves a mark naming that event's `seq`, written as accepted *before* the request goes to bb:
  a mark that cannot be saved stops the compaction, and a refusal only relaxes it afterwards, so failed
  bookkeeping errs on waiting. A message to a due thread (`compact-first.ts`) takes the `mate` lock too,
  assesses again under it, reads the last finished turn once more (a turn sent straight to bb takes no
  lock), and leaves the same mark before it asks bb to compact first; the check's
  compaction reads the mark again under the lock. So the check, another message, a launch, an adoption or
  a release that holds the lock first is respected, and one idle stretch is compacted once. Nothing that
  calls `sendCompactingIfDue` may hold the lock (a restart's prompt goes with its spawn); the first mate's
  messages hold it already and call `sendCompactingIfDueLocked`. When `threads.context` carries bb's `compactionOfferAt` (bb 0.47,
  behind its `compactExpiredCache` experiment), that cache deadline replaces the idle minutes; the token
  threshold and every at-rest rule stay. A marked thread is skipped until `turn/started` events after it show a
  turn of its own — two when bb accepted, because the compaction is itself a turn, one when it refused.
  Marks are one kv key per thread (`autoCompaction:<id>`), never one value that a large crew could push
  past 256 KB. Once a request is sent the check ends, whatever its bookkeeping does: one compaction per
  check. Every compaction runs under the `mate` lock, where the stored first mate, the crewmate's parent,
  the rest state and the last turn are read again, so a release or adoption queued first is respected.
  The service's signal goes into the check and its reads, ends a wait for the lock at once (whatever
  holds it), and is checked again inside the lock, so a stopping or reloading instance settles promptly
  and sends nothing more. A failure is logged once until it changes or clears (`FailureLog`); past its
  1,000 threads it admits no new ones and logs one summary, rather than evicting and logging again. Only the first mate and its live children are candidates; marks of anything else are
  dropped.
- **Quiet shipshape changes no notification level** (`server/quiet-shipshape.ts`, opt-in). bb's
  push-notifications plugin caps every thread by each ancestor's own level, even a child set to `all`, so
  quieting the first mate by level would quiet its whole crew too. Instead, when the first mate's turn
  ends with exactly the charter's `Captain, shipshape.` (`isNoOpReply`, kept narrow; a test reads the
  charter's words), the plugin marks the thread read (`threads.markRead`) at once, from the `thread.idle`
  listener, beside the watch flush. It relies on bb 0.48.1's sender, which waits two seconds after a turn
  ends (its coalescing window) and drops a finished turn the captain has read by then — internals, not a
  contract: re-check after a bb upgrade. `markRead` writes the whole thread's `lastReadAt`, so the plugin
  marks only when nothing before the no-op is unread, and only the no-op is the latest turn
  (`safeToMark`): the stored first mate, idle, nothing queued, no pending interaction, its latest text
  still the no-op, its latest turn events this turn's `turn/completed` and `turn/started`, and bb's read
  watermark (`lastReadAt`) at or after the previous `turn/completed`. An unread reply before it, inside
  bb's coalescing window or not, keeps its notification and its unread mark. It looks twice and marks only
  if both looks pass and agree (latest turn `seq`, `latestAttentionAt`, `lastReadAt`). bb has no read mark
  conditioned on a turn, so any new attention (a reply, a question or an approval, or an error as soon as
  a turn starts) arriving while the second look's reads and the mark request are in flight is marked read
  too: an accepted gap, normally short but not bounded, and a reply usually takes seconds. Runtime
  status adds nothing for an idle thread (bb 0.48.1 reports a disconnected host only for an active one),
  and a read mark needs no host, so connectivity is not checked. A compaction is a turn of its own, so the
  first shipshape after autocompact usually notifies (its `previous` is the compaction, which the captain
  has not opened). Every failure is logged and leaves bb's notification to go out; a late mark does the
  same. A shipshape turn leaves no unread mark in the sidebar either; the README says so.
- **An install that was set up never sees the first-run guide.** Whether to offer it is decided once, the
  first time it is considered (at load), and kept in kv (`introState`): `offered` only with nothing else in
  kv, every setting at its default, no home prepared at the default folder, and no sign of an update in
  bb's builds of the plugin (`bb.sdk.plugins.getSource`'s `history`, read last because it is the one check
  that asks bb, and skipped with a warning when bb cannot answer). bb 0.49 lists there the last ten builds
  it keeps, each kept seven days after it stops being used: versions for an npm install, commit SHAs for a
  git one, nothing for a local folder. So more than one build, or a version before 0.11.0 (`GUIDE_SINCE`),
  is an update (read from bb's server, `getSource`). Anything else is `settled` for good, so releasing a
  first mate later does not bring it back. An install from a local folder that was never configured or
  launched cannot be told from a new one and is offered it. Any launch or adoption makes it `done`; "Don't
  ask again" makes it `dismissed`. "Later" is the window's alone (`app/intro-store.ts`) and lasts until the
  app loads again. Starting the guide by hand reads none of this.
- **The guide never writes into a folder that holds anything else.** Preparing a home overwrites its
  `AGENTS.md`, so `checkHomeFolder` takes only a missing or empty folder, or an earlier home (its
  `AGENTS.md` *and* `data/charter.md`): a project with its own `AGENTS.md` is refused, and so is a path
  with a `.` or `..` part (`guideHomePath`: a missing folder followed by `..` names its parent once
  created). The typed path is resolved to its real path once, up front (`canonicalHome`: the real path of
  its nearest existing folder, then the parts still to be created), and the check, the placement, the
  launch, the project and the setting all use that path, so a link in the typed path that is retargeted
  meanwhile leads nowhere the guide writes. A new or empty folder is never written into: the home is
  prepared in a staging folder beside it and renamed into place (`placeFreshHome`). The rename itself
  refuses a folder filled since the check and a link or file swapped in, which no check-then-write could;
  the launch then prepares the home again in place, so the charter names the home rather than the staging
  folder. An earlier home is used in place after a second look (same folder, same names). The check, the
  placement, the launch and the setting all run in one hold of the `mate` lock, and the launch gets the
  checked home rather than reading the setting again, so two guides, or a guide and a launch or adoption,
  cannot mix. The setting is written only once the first mate is aboard.
- **A failed guide deletes nothing.** Once a home is placed, the captain or another window may already be
  writing in it, and bb's project deletion takes the project's threads with it, so a failure leaves the
  placed home and any project it registered (both harmless; the next start finds them) and only the
  setting unwritten. Only a staging folder that was never placed is removed. A first mate that started but
  could not be recorded (`launchInHome`, any launch) is left running and remembered in memory under the
  `mate` lock (`unrecorded`, per store): the next launch or Start in the same home records that thread
  instead of spawning, one in another home is refused while it waits, and a new one is spawned only once
  that thread is gone. Adopting any thread and Release forget it too, so a released thread is never taken
  back. A reload forgets it; the thread can still be adopted from its tab.
- **The first-session prompt is only the guide's.** `templates/messages/first-session.md` follows the
  opening in the guide's launch (`LaunchOptions.firstSession`); a launch from settings sends the opening
  alone, and a restart the opening and `messages/restart-note.md`.
- **Nothing throws into the server's event loop.** Services and listeners catch and log per tick;
  everything is released in `bb.onDispose`.
- **Server code logs only through the injected `Log` (`server/log.ts`), wired to `bb.log`**, never
  `console`, whose output does not reach `bb plugin logs firstmate-crew`.
- Colour only through semantic Tailwind classes.

## Decisions to keep

- **No `bb.host`.** The home and the watch scripts live on the machine running the bb server, and the
  plugin reads and writes them from `server.ts`. That is wrong the day the captain wants the first mate's
  home on another enrolled machine; it was chosen because the first mate's home is a local directory
  registered as a project, and every crew spawn resolves to the server's machine anyway (below). Watches
  run only while bb does, on that machine, in its local time.
- **The machine rule for spawns.** bb 0.44 rejects a spawn into a host workspace without a `hostId`
  (only `personal` is exempt). The home gets the server's primary host (`system.config().primaryHostId`).
  A crew worktree gets the host of the project's source on the server's host if it has one, else the
  project's default source, else the first source. Reusing an environment names no machine. A project
  with no machine fails with a sentence that says so. All in `server/bb-ports.ts`.
- **Why the templates are generated.** `bb plugin build` compiles the server into one script in bb's
  cache, and nothing at run time names the plugin's folder. So `templates/` is the source of truth and
  `npm run gen:templates` writes it into `server/templates.generated.ts`, which is checked in. A test
  fails when the two differ byte for byte; run the script after any change under `templates/`.
- **Changing the charter changes a pinned fingerprint.** Every untouched home follows the plugin's
  charter and every edited one is offered the new one, so a charter change is deliberate:
  `server/charter-file.test.ts` pins the fingerprint of `templates/data/charter.md` with a history
  comment. Change the charter, run `npm run gen:templates`, run the tests, read the new fingerprint from
  the failure, repin it and add a line to the history.
- **Watch state is files, not kv.** The runner's queue and each watch's last run are
  `<home>/.firstmate/watches.json`, and each script's own state is `<home>/.firstmate/watch-state/<name>/`.
  The queue can reach 20 runs of 16,000 characters, past kv's 256 KB per value, and the state belongs with
  the home it describes. Only `disabledWatches` (a short list of names) is in kv.
- **Watches are plugin-owned, not bb automations.** bb's automations run a stored snapshot and do not
  deliver a run's output to a thread.
- **A watch note is a line for the captain and the whole message for the agent.** bb's directives render
  only in assistant messages and a plugin cannot restyle a user message, so the note is sent as two text
  inputs: a visible line ending in a path mention (the "full note" chip) to the message saved in
  `<home>/.firstmate/watch-notes/`, and the whole message with `visibility: "agent-only"`. The first
  mate's workspace is the home, so the mention's workspace-relative path opens there. A note that cannot
  be saved goes whole, as a plain message, with a warning in the log.
- **The chip expands in place through an app overlay** (`app/watch-note-expander.tsx`). It catches clicks
  on chips whose `data-prompt-mention-resource` names a note, stops bb opening the file, and portals the
  note — read back into runs by the `watch.note` RPC — after the chip's block. That attribute is bb's
  markup, not the SDK's contract: if it changes, the chip falls back to opening the file, and the first
  mate is unaffected. Check it after a bb upgrade.
- **While a first mate is aboard, its own workspace is the home** (`activeHome` in `server/mate.ts`). The
  board, End's check, suggestions, the charter, restart, the watches and the notes all use it; the home
  setting names only where the next launch or adoption goes. So changing the setting mid-voyage cannot
  mix another home's backlog, charter or watches with this crew. With no first mate, the setting is
  the home.
- **The board reads through bb's live queries.** `fleet.load` carries the `fleet` tag; the server
  invalidates it on every event that changes the board and, through `experimental_whileWatched`, every
  `refreshSeconds` while any board or crew header row watches it (`server/shared-loop.ts`: both reads
  hold one loop), so one wait serves every window and stops when the last of them goes. bb owns retries and the re-read after a reconnect. The tab passes
  `experimental_useTabVisible()` as the read's `enabled`, because bb keeps a closed panel's tab mounted;
  the settings section is not a tab and is always enabled. `app/built-bundle.test.tsx` loads the
  `dist/app.js` bb built (CI builds it before the tests) and checks a hidden board reads nothing. Up to
  0.12 the hooks of bb 0.48 were looked up at run time for bundles bb 0.47 built; `engines.bb >=0.51`
  (0.13.0) made that moot, so they are plain named imports.
- **The palette commands use bb 0.51's callback context, with no app overlay.** `run` gets `sdk`,
  `navigate` and `panel`; `ctx.panel.openTab` opens the tab, and `ctx.sdk.plugins.callRpc` reaches the
  plugin's own RPCs (`callRpc` in `app/commands.tsx`, with the contract's output schema and the plugin id
  `firstmate-crew` written out, since a command has no hook for it). Up to 0.12 a `command-bridge` overlay
  handed the commands `useRpc` and `useBbNavigate`, and the tab opened through `experimental_panel` or bb
  0.47's `openPanel`.
- **The crew header row reads one crewmate, not the board.** `experimental_threadHeaderRow` mounts on
  every thread pane, so `crew.header` answers null after one kv read and one thread read for anything not
  a live child of the stored first mate, and for a crewmate reads the backlog, its metadata and its status
  line (`loadCrewHeader` in `server/fleet.ts`), never the crew or any card's files. It carries the `fleet`
  tag, so every event that refreshes the board refreshes it, and it holds the board's periodic refresh
  while watched, so a backlog edit or an answered plugin form, which no event reports, reaches it within
  `refreshSeconds` with no board open. The slot is experimental and
  registered only when `app.slots` has it. **Board** goes to the first mate's thread and opens the tab
  through the guide's `BoardOpener` (`introStore.showBoardFor`), for the reason given below.
- **A crewmate that fails, is archived or is deleted is published once, through
  `experimental_thread.settled`** (bb 0.51), whose `completed` outcome is ignored because `thread.idle`
  does that work. The event is experimental: if `bb.events.on` refuses it, the server listens to
  `thread.failed`, `thread.archived` and `thread.deleted` instead. Never listen to both, or the board
  reads twice.
- **Watches run through `@get-bb/plugin-sdk/process`.** `experimental_spawnHostProcess` gives a script the
  PATH bb gives its own tools. It is a server subpath bundled from the plugin's own install, so the SDK is
  a `dependency`, not a devDependency. It still runs each script in its own process group. The toolchain
  reads the login shell only when asked or after a command it starts is not found, and bb 0.47 never
  asks; a script whose own child is missing exits 1, which asks nothing. So `watch-run.ts` has it read
  the login shell once per load, before the first script, and stops waiting if the plugin stops.
- **The tab's icon is the plugin's own SVG** (`icons/ship.svg`, declared in `bb.branding.experimental_icons`
  as `firstmate-crew/ship`): `experimental_tab` requires an icon, and bb's built-in set has no ship.
  `bb.branding.icon` still names `Ship`, which bb draws as its generic bolt. It is also the marketplace
  listing's icon, so changing it changes the listing with the plugin's next release.
- **The board is a thread tab, not a nav panel.** The first mate is a normal thread in bb's own chat; the
  Files view was dropped because its workspace is the home, which bb's file panel already opens.
- **End archives.** Immediate when the task is in the backlog's Done; otherwise a confirmation, because
  bb removes the worktree after its grace period and only committed work can be restored.
- **The board's Settings opens `/settings/plugins/firstmate-crew` by pushing that route.** The panel SDK hands
  `openSettings()` only to sidebar-footer actions; bb 0.44's app routes plugin settings there and uses
  react-router browser history, so `app/open-plugin-settings.ts` pushes the route with the router's
  `{ usr, key, idx }` state and dispatches `popstate`. It is an internal route: if a bb upgrade moves it,
  the menu's Settings lands on a not-found page, and this is the place to fix.
- **Autocompact has its own one-minute service, not the watch runner's tick.** The runner exists only
  for a prepared home and stops with it; autocompact concerns threads, not the home. Its first check is a
  minute after load, so a reload's new instance does not check while the old one is being disposed. Its
  log is the plugin's log only: the board has no activity feed, and adding one was out of scope.
- **A crewmate's compaction wakes the first mate up to bb 0.48.** bb 0.46.1–0.48 report every root turn
  of a child to its parent, the compaction's included (`addParentTurnNotificationFollowUp` has no
  exemption), so the first mate gets a `completed` notice with nothing new in it; bb 0.49 sends none for a
  compaction-only turn (get-bb/bb#7028). The charter does not mention autocompact: the captain chose to
  leave it unchanged, so the first mate reads that notice like any other.
- **A turn that wrote nothing keeps the status line before it.** From bb 0.49 (get-bb/bb#6893),
  `thread.idle`'s `lastAssistantText` and `threads.output` are the latest turn's reply only, so crew
  autocompact's compaction turn — and a turn stopped before its reply — gives null. `ReportCache` keeps
  the report it has on a blank text, and with none cached reads the crewmate's last root `agentMessage`
  (no `parentToolCallId`) from `threads.events.list`, 100 rows a page, five pages at most
  (`lastAgentMessage` in `server/bb-ports.ts`). Otherwise a blocked, needs-decision, failed or paused
  crewmate — the ones idle long enough to be compacted — would drop to Idle. `lastText` stays the latest
  turn's reply: quiet shipshape needs exactly that. The charter's §0 gives the first mate the same
  fallback as a `bb thread log … | jq` query.
- **The guide's board opens from inside the first mate's thread.** The guide opens the thread with a
  plain `useBbNavigate().toThread(id)` (`showFirstMate`), never `split: true`: a split keeps the view the
  guide started from as a pane of its own, which on a new install is an empty New thread screen. Then it
  has to open the FirstMate tab in the thread's pane. An
  app overlay's `experimental_useAppPanel()` opens no pane's panel (bb 0.49, tried live), so a composer
  contribution that draws nothing (`BoardOpener`, scope `thread`) opens it from the thread's own view once
  its composer's scope names the thread, retrying for five seconds while bb mounts the pane.
- **The guide's machine is the bb server's.** The home lives on the server's machine (no `bb.host`,
  above), so the guide lists every machine but only that one can be chosen; the others are marked "for
  crew only" or offline. Letting the first mate live on another machine needs the home moved behind a
  `bb.host` entry first.
- **The guide's Browse does what bb's Add project dialog does.** In the desktop app on the server's
  machine (found through the local host daemon's `/status` as Herald does; bb internals) it opens the
  system's picker (`hosts.pickFolder`); anywhere else, or when that picker fails, it opens a folder
  browser in the dialog (`app/folder-browser.tsx`) over the server's machine. bb 0.49 does not export its
  own browser to plugins, so this one uses the same calls: `hosts.directory` (absolute real paths; it
  leaves out dot entries and `node_modules`, and lists the host's home folder when given no path) and
  `files.mkdir` (non-recursive) for **New folder**. The browser only fills the Home folder field, which
  can still be typed: the path goes to `intro.start` and through every check above, like a typed one. A
  folder it makes is new and empty, which the guide takes as it takes a missing one.
- **Relaunch is a message to the first mate**, which spawns the replacement with `--environment` set to
  the old worker's environment. The old thread stays stopped, not archived, so the shared worktree lives.

## What bb made moot

Dropped from the Paseo plugin, on purpose:

- `daemon-session.ts`, `cli.ts`, `send.ts`, `crew-seen.ts`, `home-name.ts`, `uploads.ts`,
  `shared/attachments.ts`, `data-dir.ts`, `host-imports.test.ts`, `sdk-types.ts`, `host-types.ts`.
- The heartbeat: bb notifies a parent when a child's turn completes, fails or is interrupted, and when
  the child needs attention (blocked on a permission or a question).
- Finding crew by label, the steer relay and its timing rules, clearing attention by raw frame,
  `activeTurnBehavior`, draft persistence on `globalThis`, home and project renaming through the CLI.
- On the client: the chat, transcript, Watch view, permission and question cards, context meter,
  attachments, drafts, keyboard handling, launch picker, Files view and the drag split,
  and their pure helpers (`transcript-rows`, `activity-rows`, `questions`, `keys`, `open-file`,
  `file-links`, `markdown-parse`). Compact asks bb for its own `/compact` turn (`threads.compact`).

## What the first checks found

Run against bb 0.44.0 before the design was settled:

- **A turn the captain starts on a child notifies its parent.** The child's turn request records
  `initiator: "user"`, and the parent still receives `[bb system] @thread:<child> completed: …` after it.
  That is why the steer relay is not ported. Every crew turn wakes the first mate, whoever started it.
- **There is no composer slash-command API.** `app.composer.customize` takes only `actions`, `banners`,
  `plusMenu` and `richText`, and the slash typeahead is host-owned: it lists skills. So `/fm` is a skill
  (`skills/fm/`), which bb imports into every thread; Claude Code receives the typed `/fm …` as is.

- **A crewmate blocked on a permission wakes the first mate.** bb sends the parent a system message
  (`systemMessageKind: "child-needs-attention"`): `@thread:<child> needs help. Blocked on file-change
  approval: …`, and the live run's first mate approved it from there. Questions go through the same
  pending-interaction path but were not staged live.

- **bb 0.45 tells a parent why a child's work was cut short, and says nothing for a stop by hand.** A
  child interrupted by host loss or a daemon restart gets `@thread:<child> was interrupted because its host
  connection was lost` (or `… because its host daemon restarted`); one whose setup failed before its first
  turn, `… failed during workspace setup before a turn began`; one whose queued message ran out of retries,
  `… could not send a queued message after retrying`. A manual stop (`bb thread stop`, the board's
  Interrupt) sends nothing at all, where bb 0.44 sent `was interrupted` with a "do not resume" line. The
  charter (§7) quotes those words and says what to do with each; `server/charter.test.ts` keeps them on
  one line each. Read from bb 0.45.0's server, not staged live.

The live run added two: a spawn needs a `hostId` (fixed, see the machine rule), and a crew spawn without
`--title` gets the brief's first line, which is the same "You are a crewmate" line for every brief, so the
charter tells the first mate to always pass `--title`.

## Known gaps

- **A `/fm` request is capped at 12,000 bytes.** bb 0.44's `--<flag>-stdin` takes one line of at most
  16 KiB; base64 of 12,000 bytes and the heredoc's new line is 16,004 characters. The multi-line `--stdin` that `bb guide plugins` describes is not in
  0.44's CLI; it could lift the cap when it is.
- **`/fm` has not been run in a live thread.** It was built without reloading the plugin, which the
  running first mate depends on. That bb passes Claude Code the typed `/fm …` unchanged was read from bb
  0.44's provider code. `agents/openai.yaml` is Codex's skill policy and is untested here.

- **An interrupted turn keeps the previous status line.** A worker interrupted before writing anything
  stays where its old line put it (say, Parked): up to bb 0.48 because `threads.output` returned an
  earlier turn's text, from bb 0.49 because `ReportCache` keeps it (above). Telling "this turn wrote
  nothing" apart needs the timeline.
- **Changing the crew settings does not re-render the first mate's `AGENTS.md`** until the next launch,
  restart or plugin reload. Settings changes do not reload a plugin.
- **The board of 0.18.0 has not been used on a real iPhone or iPad, nor heard with VoiceOver.** Names, roles and
  expanded states were read from Chromium's accessibility tree.
- **Author and reviewer are two cards**, each with its own "…" menu; the design the captain chose has them on one.
  Its steps, times and merge order need facts the board does not read yet, and are left out.
- **A restart follows only windows that showed the previous thread**, by what bb tells a plugin: the
  composers on screen. A thread that left the screen counts for 30 seconds only while no other thread came
  on screen since (archiving takes a composer away; going to another thread brings one). A window that had it in a split pane is moved as a whole (`toThread` replaces the
  current view; the SDK cannot replace one pane), and a window that never showed it stays put.
  Terminals and side chats on the previous thread cannot move: they run in that thread.
- **A stored first-mate id that no longer resolves** ("first mate gone") and a captain-edited outdated
  charter were not staged live; both are unit-tested.

## Working here

```bash
cd firstmate-crew
npm install --include=dev --cache "$TMPDIR/npm-cache"
npm run gen:templates            # after any change under templates/
npx vitest run
npx tsc --noEmit
bb plugin build
bb plugin reload firstmate-crew       # read the exit code; a failed reload keeps the old instance
```

Test against the running bb from a scratch home (`bb plugin config firstmate-crew set homeDirectory <path>`),
never `~/FirstMate`, and reset the setting afterwards. `bb plugin rpc call firstmate-crew <method>` reaches
every RPC (`list` shows only discoverable ones). Never restart the bb server.
