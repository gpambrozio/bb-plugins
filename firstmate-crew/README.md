# FirstMate

A [bb](https://getbb.app) plugin: talk to one agent, ship with a crew.

You talk to a single agent, the **first mate**, and it runs the crew for you. Every task goes to a
**worker**: its own bb thread, in its own git worktree, so parallel work on one repository never
collides. The first mate writes each worker's instructions, supervises it to the end, and brings you
finished branches and pull requests, investigation findings, and only the decisions that are really
yours. You are the captain.

The first mate is an ordinary pinned thread, in bb's own chat, so you talk to it there and open its
tool calls like any other thread's. Its workers are its child threads in bb's sidebar. A **FirstMate**
tab on the first mate's thread puts a board of the crew beside it, a shelf for each project: what waits on
you, what is in trouble and what is running, each worker's last word on what it is doing, and what has landed.

This is a bb port of the Paseo `firstmate` plugin in
[`gpambrozio/paseo-plugins`](https://github.com/gpambrozio/paseo-plugins), itself a take on
[firstmate](https://github.com/kunchenguid/firstmate) by Kun Chen. bb already supervises child threads
(it tells the first mate when a worker finishes, fails, is interrupted or needs attention, and why when
its machine dropped or its setup failed) and already has a chat, so the plugin is the charter, the
board, the dispatch command and the watch runner, and nothing else.

## Screenshots

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/board-dark.png">
  <img alt="The FirstMate board beside the first mate's chat: three suggestions on one line each, the counts All, For you, Running and Trouble, then the shelf Acme Web with a card that asks whether to merge, with Merge and Hold buttons, a failed card, one at work and two waiting, and the shelf Acme API" src="docs/screenshots/board-light.png">
</picture>

_The board beside the first mate's chat: suggestions to send with one press, then a shelf for each project.
What waits on you comes first, with a button for every answer the first mate expects._

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/catchup-dark.png">
  <img width="560" alt="The end of the first mate's chat after a catch-up: what landed and what is under way, then Ready for 2 questions? with Yes and No above the message box" src="docs/screenshots/catchup-light.png">
</picture>

_Catchup: what is new since your last message, then Yes when you are ready for what is waiting on you._

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/crew-dark.png">
  <img width="560" alt="An opened card, Upgrade the date library to version 4: paused, the warning that Notify parent is Off, a box to tell the first mate something, its file, and a menu with Open thread, Steer, Interrupt, Relaunch and End" src="docs/screenshots/crew-light.png">
</picture>

_An opened card: Steer, Interrupt, Relaunch and End for its worker in the "…" menu, and a warning when a
worker's Notify parent is set so that the first mate isn't told when it finishes._

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/landed-dark.png">
  <img width="560" alt="The Landed part of the board with Add a captcha to sign-up opened: when it merged, a note, a box to ask the first mate about it, links to its pull request and an artifact, its archived thread and its files; two more landed tasks below" src="docs/screenshots/landed-light.png">
</picture>

_What has landed: press a task for its links, its files, its archived thread and a box to ask about it._

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/files-dark.png">
  <img width="560" alt="A card's Files list open beside it: report.md, checklist-phone.md, signed-in.png and results.json, each with its folder, size and age, and the first mate's instructions folded" src="docs/screenshots/files-light.png">
</picture>

_A card's Files: what the work on its task left in the first mate's home, newest first. Pick one to open
it in bb, beside the board._

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/crew-header-dark.png">
  <img alt="A worker's thread with a line under its header: the task login-redirect, the title Fix the login redirect, the Blocked column, its last words asking whether to merge, and a Board button" src="docs/screenshots/crew-header-light.png">
</picture>

_A worker's own thread: its task, column and last word under the header, and Board to go back._

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/board-phone-dark.png">
  <img width="240" alt="The FirstMate board on a phone-width screen, with suggestions, the counts, and a card's Merge and Hold buttons" src="docs/screenshots/board-phone-light.png">
</picture>

_The board on a phone, where it takes the screen over the chat._

![The first-run guide: the "Start using FirstMate?" toast, Start, a new FirstMate folder made for the home with Browse, the model and machine, Start the first mate, and the first mate's chat opening with the FirstMate board beside it, where it welcomes the captain and asks which project to work on first](docs/screenshots/first-run-demo.gif)

_The first-run guide, right after installing: three short steps, then the first mate's chat opens with
its board beside it and the first mate shows you around._

## What you need

- bb 0.51 or newer. On bb 0.47 to 0.50, FirstMate stays at 0.12, the last release for them; on bb 0.46,
  install with `@^0.6.0` instead of `@>=0.7.0`; on bb 0.45, with `@^0.4.0`.
- A capable model for the first mate. It spends its day reading records and deciding who does what, and a
  small model gets the commands wrong. Claude Sonnet or better, or a comparable Codex model, works.
- `git` for the projects it works on, and, for the pull request watch, the `gh` command, logged in.

## Install

From the BB Community marketplace: find **FirstMate Crew** under Plugins in bb, or run

```bash
bb plugin install firstmate-crew@bb-community
```

Straight from this repository, following every new release:

```bash
bb plugin install 'git:github.com/gpambrozio/bb-plugins@>=0.7.0' --plugin firstmate-crew --tag-prefix firstmate-crew/
```

The range has a floor and no ceiling, so the install picks up each new release, minor ones included,
and bb skips any release that needs a newer bb than yours.

Add `--yes` to skip the confirmation prompt, which a script needs. To hack on it, clone the repository,
run `npm install --include=dev` in `firstmate-crew/`, then `bb plugin install path:$PWD --yes` from
there, and `bb plugin dev` to rebuild on save. See [`AGENTS.md`](AGENTS.md).

## Getting started

1. Right after you install FirstMate, a toast asks **Start using FirstMate?** Press **Start** for a short
   guided setup:
   - **Home folder**: where the first mate keeps its charter, backlog and notes, `~/FirstMate` unless you
     choose another. Use a new or empty folder: type its path, or **Browse…** the folders on bb's machine,
     where **New folder** makes one. In the desktop app on that machine, Browse opens the system's picker.
   - **Model and machine**: the agent that will be your first mate. It runs on the machine bb runs on,
     next to its home folder; your crew can still work in projects on your other machines.
   - **Start the first mate**: FirstMate starts it, opens its chat with the **FirstMate** board beside
     it, and the first mate walks you through your first session: what it does, your
     first project, and a first small task.

   **Later** asks again the next time you open bb; **Don't ask again** stops asking. Either way, the guide
   is always in the command palette (**FirstMate: get started**), in FirstMate's settings (**Guided
   setup…**) and on the FirstMate tab of any thread while no first mate is aboard. If FirstMate was already
   set up when you updated to this version, you are never asked.

   To set it up by hand instead, open bb's settings, find **FirstMate**, pick the first mate's provider and
   model, and press **Launch**. If you already started a thread in the first mate's home (the **Home
   directory** setting), open its **FirstMate** tab and press **Adopt this thread** instead. Only a thread
   working in the home can be adopted, because the charter the first mate follows is the home's
   `AGENTS.md`.
2. The first mate is now pinned in the sidebar, in a project called **FirstMate** (its home). Tell it about
   a project, if the guide has not already: "the web app is in bb as `web` and ships through pull
   requests". It keeps a registry, so you say this once.
3. Ask for work: "fix the flaky login test and add dark mode". Two workers appear under it in the sidebar
   and on the board, each in its own worktree. Minutes later:

   > PR ready for review, captain: https://github.com/you/web/pull/42 (fix the flaky login test - risk: low - CI green)

4. "Merge it." The first mate never merges without your word, unless you have told it a project may.

Two bb settings are worth a look once you are under way. FirstMate changes neither; they are yours to set:

- **Resume interrupted threads after a restart** (Settings → General, off by default, or
  `bb settings general resumeThreadsAfterRestart true`). With it on, bb picks up the workers a restart of
  bb or of a machine cut off, and tells each what was interrupted, instead of leaving them for the first
  mate to nudge. The first mate checks whether bb already did before it steers one.
- **Warm worktrees** (Settings → Warm worktrees, or `bb worktree pool set <project-id> <1-4>`). For a
  project the first mate sends a lot of work to, bb keeps a few worktrees set up in advance, so each new
  worker starts in seconds rather than waiting for a fetch, a checkout and the setup script.

## Talking to the first mate

- Type in the first mate's chat, or send from anywhere: `bb firstmate-crew tell "…"` reaches it from a shell
  or another thread. A message sent that way opens with a line saying it was relayed, and from which
  thread, so the first mate treats it as a request rather than as your word in its own chat: it may start
  or steer work for it, but merges, anything destructive or irreversible, publishing, credentials and
  settings still wait for you to say so in the first mate's chat.
- **`/fm` in any thread** hands a request to the first mate about that thread's work. In a thread where you
  have been fixing a bug, type `/fm run a review loop on this and fix what it finds`. The thread's agent
  sends your words, unchanged, through `tell`, and replies in one line that the first mate has them; it
  does not do the work itself. The first mate receives them under the relayed line, which names the
  thread with its project and branch, so it knows which work you mean. `/fm` on its own asks what to
  send, and requests up to 12,000 bytes fit. Only you can start it: agents do not use it on their own.
- **Bearings** is where everything stands in four sections: what needs your call, what landed, what is
  under way, what is next. It is a button on the board and an entry in the command palette
  (FirstMate: bearings), next to FirstMate: open and FirstMate: get started.
- **Catchup** is what is new: the first mate sums up what happened since your last message. When something
  is waiting on you, two buttons then show above its message box: "Ready for 3 questions?", **Yes** and
  **No**. Yes has it ask you all of them, a few at a time, as questions to answer with a tap; dismiss a set
  and it stops there. No puts the buttons away and decides nothing, and so does leaving them: the questions
  stay on the board. The buttons hold nothing up, and they go when you write something else or press Catchup again. Press Catchup beside Bearings on the board, run
  FirstMate: catchup from the command palette, or run `bb firstmate-crew catchup` in any terminal or thread.
  Catchup requests don't count as your last message, so an answer you never saw comes again with the next
  press. A press while one is under way, or while its questions are open, sends nothing and says so. Your
  answers count as your word; dismissing a question decides nothing. The questions use Claude Code's own
  question tool, or bb's Ask User Question plugin with other providers (turn it on in Settings → Plugins);
  without one the first mate asks in its chat. On Claude Code, an open question holds the first mate:
  messages from you and its workers wait until you answer or dismiss it. If you edited your charter, copy
  two things from the new one into yours: section 11, which tells the first mate how to do all this, and the
  opening of section 10, which used to call Bearings a catch-up.
- **`bb firstmate-crew catchup --ask`** skips Yes and No: the questions, if there are any, open by themselves
  after the summary. Your workers' messages are dealt with first. If you write to the first mate before they
  open, you get Yes and No instead, as you do when a limit on running threads would keep the questions
  waiting. Used while a catch-up is already under
  way, it applies to that one.
- **Catchup from your phone, with bb shell.** In bb shell, open This device → Edit widget buttons and add a
  bb command button that runs `bb firstmate-crew catchup`, or `bb firstmate-crew catchup --ask` to go straight
  to the questions, with **Run without opening bb shell** on. Put it in bb shell's widget or Control Center control. A press runs it in the background, and a notification says
  that the first mate was asked, or why not. For Apple's Shortcuts, Siri or an automation, use the same button
  through the shortcut action **Run a bb shell button quietly**.
- **Suggestions.** When the first mate has an idea of what you will want next ("Land web#42"), it shows
  as a button at the top of the board, one line each. Pressing one sends that request to the first mate as if
  you had typed it; it joins a turn under way, or starts one, and never interrupts. Once the first mate has it,
  the line leaves the list; a send that fails keeps it. On a phone the board stays open over the chat after
  a send, as bb gives plugins no way to close it. A line too long to show whole
  gets a chevron that opens the full request below it, to read or copy, without sending it. The trash
  takes a suggestion off the list without sending it, and remembers it: the first mate is told not to
  suggest it again, and the board hides it if the first mate does, word for word. **Undo**, in the message that
  follows, puts it back where it was. A suggestion whose words change shows as usual.
- **Restart** is in the "…" menu at the top of the board, with **Restart with another agent**, **Compact** and
  FirstMate's settings. Restart, after asking you, starts a new first mate in a new thread, on the
  same agent: a brand-new session, so it runs the current Claude Code and comes up in Code Mode when your
  setup turns Code Mode on for new threads. Its records carry over, the workers keep going and move over to
  it as its crew, and the old thread is archived but stays readable. Files and other tabs open beside the
  old thread open beside the new one, and a window that was showing the old thread moves to the new one
  with the board open. **Restart with another agent** picks the provider, model and reasoning first.
  **Compact** has bb summarise the first mate's conversation to free room, as bb's own `/compact` does. All
  three wait until the first mate is between turns.

## The board

Press **FirstMate** on the first mate's thread. Each card is a worker, a backlog item, or both, and stands on
its project's shelf; projects with a single task share the last one, **Other**. The projects with most waiting on you come
first, and on a shelf what waits on you, then what is in trouble, then what is running.

- **Counts.** All, For you, Running and Trouble count the cards; press one to see only those, also on folded
  shelves. What you fold there lasts until you press a count again; All brings back your own folds. A card is **for
  you** when the first mate holds it for your word or its worker has a question nobody has answered, and **in
  trouble** when its worker failed or is blocked.
- **Shelves fold.** The small marks beside a project's name are its tasks, one each. A folded shelf
  is its heading alone: the marks, how many wait on you, are in trouble and run, and "unsent words" when a card
  in it holds words you typed but never sent. Landed and Watches fold the same way. A board that opens with 16
  tasks or more starts with every shelf folded. This browser remembers the folds and which card is open.
- **A closed card** says where its task stands in one line: what its worker last said, or what you are asked.
  Its mark tells the state as well: waiting on you, failed or blocked, at work, stopped, or not started.
- **Press a card's name to open it**, one at a time. It shows the whole title, the newest note the first mate
  left on the backlog line, a box for your words, what it comes after, its pull request, its files, and a
  "…" menu for its worker:
  - **Open thread** goes to the worker's own thread.
  - **Steer** sends a word straight to the worker. The first mate hears about it when the worker's turn
    ends, as with any turn.
  - **Interrupt** stops the worker's current turn. bb does not tell the first mate about a stop, and the
    first mate asks you before resuming a worker it finds stopped this way.
  - **Relaunch** asks the first mate for a fresh worker in the same worktree, with your note. The work on
    disk carries over; the conversation does not.
  - **End** archives the worker. If its task is not in Done, it asks first: bb removes the worktree after
    its grace period, and only committed work can be restored.
- **What waits on you** shows the first mate's question, and under it a button for
  each answer it expects ("Merge", "Hold"), the likeliest first. Pressing one sends that answer to the first
  mate as if you had typed it, as a suggestion does, and brings its chat into view. For anything else, open the
  card, type in its box and press Send or Enter: the first mate gets your words with the task's id and title in
  front, so it knows what they answer. Buttons the first mate adds to a card that is not waiting on you work the
  same way, and every card has the box, so you can tell the first mate something about any task or
  worker; a worker with no task id is named by its thread id. A worker with a question of its own gets **Open
  its thread**, where you answer it.
- **Files** lists, newest first, what the work on a card's task has left in the first mate's home (its
  report, checklists, screenshots, review passes, results), and any file the card's line or the worker's
  last words name, with the first mate's own instructions to the worker folded away below. The list is
  read again each time it opens. Pick a file to open it in bb, beside the board: Markdown, text, HTML,
  images and video show there, from a phone through bb Connect too, and anything else offers a download.
  A card with no files has no button; a closed card has it only while it waits on you. Hidden files and key
  files (`.env`, `*.p8`, `*.pem` and the like) are never listed, nor anything outside the home. Suggestions
  that name a file get the button too.
- **Landed**, folded at the foot, lists the backlog's Done items with how each ended. Press one for its newest
  note, the links in its line (pull requests, artifacts, pages), its files, the threads that worked on it, and a
  box to ask the first mate about it. Archived threads are found too, by the task they were started for; they
  open as bb shows an archived thread. When a thread has been deleted, the card says so.
- **How many wait on you, on the tab.** On the first mate's thread the FirstMate tab says how many cards are
  waiting on you: "FirstMate (2 waiting)", or "FirstMate (2)" at phone width, where bb leaves less room. With
  none waiting it is plain "FirstMate". It is the board's **For you** count. A worker that only ended on
  "Blocked" or "Needs a decision" is not counted: that goes to the first mate first, which holds the card if
  it needs you. The number follows each change as it happens, also with the board closed. It needs bb
  0.52.1; on an older bb the tab keeps its plain title.
- **Notify parent.** FirstMate starts every worker with bb's Notify parent on Auto, so the first mate
  hears about each turn it finishes. bb lets you change that from any thread's menu; a card whose worker
  is set to When stuck or Off says so, because the first mate then isn't told when that worker finishes
  (or anything at all). FirstMate leaves your choice alone: the first mate checks on such a worker itself
  whenever it is awake, and tells you when it is waiting on one. A relaunched worker starts on Auto again.

This browser keeps anything you have typed on a card but not sent yet, and a closed card with such words says
so. On a worker's own thread the
FirstMate tab shows just its card, opened, with a note box that tells the first mate something about that worker
without touching the worker; on any other thread it offers to adopt it (when it works in the home), or a
way to the first mate.

A worker's own thread also gets a line under its header: its task, its title and state (Queued, Working,
Blocked, Parked, Failed or Idle), and its last word on what it is doing, with a **Board** button that goes to the
first mate's thread with the board open.

At its top the board shows a notice when FirstMate's own charter has moved on since you edited
yours, and at its foot, under Landed, the watches.

## The first mate's home

The first mate keeps its charter and records in a directory of its own, by default `~/FirstMate`, set in
the plugin's settings, and registered in bb as the **FirstMate** project. It writes there and nowhere
else: your projects are read-only to it, and every change is a worker's job. Open the home in bb's file
panel to read or edit any of it.

| File | What it is |
| --- | --- |
| `AGENTS.md` | The charter as the first mate reads it, filled in and rewritten by the plugin. Do not edit it. |
| `data/charter.md` | What that is written from. The plugin's charter until you edit it; then yours, and a changed plugin charter is put beside it as `data/charter.new.md` for you to compare. |
| `data/captain.md` | Your standing orders. They outrank the charter, except its hard rules. |
| `data/opening.md` | The first message a new first mate gets. Yours to change. |
| `data/projects.md` | How each project ships: direct pull request, local only, reviewed pull request, and whether it may merge green work itself. |
| `data/backlog.md` | Every work item; the board draws from it. |
| `data/suggestions.md` | The suggestion buttons. |
| `data/suggestions-dismissed.md` | The suggestions you trashed, the newest 50; the board writes it. Delete a line to let that suggestion back. |
| `data/learnings.md` | Facts worth keeping across sessions. |
| `data/<task>/` | Each task's brief, and what the work leaves: reports, checklists, screenshots. A card's **Files** lists them. |
| `watches/` | The scripts the plugin runs on a schedule. |

The plugin never overwrites `captain.md`, `opening.md`, or the records once written.

## Watches

A watch is an executable in the home's `watches/` folder with a `# schedule: <crontab>` line near the top.
The plugin runs each on its schedule, in the server's local time, and whatever it prints reaches the first
mate as one note once the first mate is between turns. In chat the note is one line naming the watches;
its **full note** chip expands the whole message in place, each run under its watch's name and time, with
the plugin's tags left out. The home keeps the last 50 in `.firstmate/watch-notes/`. Printing nothing costs nothing. `pr-watch` comes
built in: every five minutes it checks the pull requests on the backlog and tells the first mate when one
is merged or closed, gets a review or comment, or has its checks go red or green. Watches find their
commands, `gh` included, on the same PATH bb gives its own tools: your login shell's, plus Homebrew,
`~/.local/bin`, mise, asdf and Volta. **Watches**, folded at the foot of the board, says
how many are on or failing; opened, it lists each watch with its last run and output, and switches any of them off or on. `watches/README.md` in the home explains
how to write one; the first mate adds none without your approval.

## Settings

- **Home directory**: where the first mate's records live. Default `~/FirstMate`. With a first mate aboard,
  the board and the watches stay with its own home; a new setting applies to the next launch or adoption.
- **Crew provider**, **crew model** and **crew reasoning**: what workers are started with. Left empty, or
  reasoning on **Leave it to the first mate**, the first mate chooses; a model is used only with a
  provider. For one worker the first mate can also pick a model's own agent options (such as a faster
  mode), as `bb thread spawn --option` does.
- **Board refresh**: how often an open board reloads, in seconds. Default 10. Anything bb reports (a
  worker starting, finishing, failing, waiting on you, moving to or from the first mate) shows at once;
  the refresh catches the rest, such as edits to the backlog. It runs once for every open board, in any
  window, and stops when the last one closes. On bb 0.48 a board whose tab is hidden, or whose panel is
  closed, does not reload until it is shown again.
- **Hold label**: what the mark on a card held for you is called, in its tooltip and by a screen reader. Default
  "Captain's call"; "Held" or "Needs you" work as well. Left empty, it is "Captain's call".
- **First mate: no notification for "Captain, shipshape."** (default off): the first mate's no-op replies
  stop notifying you. See below.
- **Autocompact**, once for the first mate and once for the crew: whether to compact the conversation on
  its own (default off), above how many thousand tokens of context (default 200, meaning 200,000
  tokens), and after how many idle minutes (default 60). See below.

**Settings** in the board's "…" menu opens this page. The settings also hold the first mate's status, **Launch**, **Restart**
(with Restart with another agent) and **Release**. Release lets go
of the thread, leaving it and its crew as they are.

## Autocompact

A provider keeps a conversation's start in a prompt cache for a while, and a turn after the cache has
expired pays to send all of it again. Autocompact compacts a thread that has sat idle long enough with a
large context, so the next turn starts from a summary instead, as bb's own `/compact` does. Switch it on
separately for the first mate and for the crew, each with its own token threshold and idle time.

- A thread is compacted when its context holds more than the token threshold and it has been idle long
  enough. When bb knows when the provider's cache for that conversation expires, that is long enough: bb
  works it out for Claude Code and Pi once a context passes 100,000 tokens, with its "compact expired
  cache" experiment on. Otherwise it is the idle time you set, counted from the end of the last turn. It must be truly at rest: no turn running, no message queued, nothing waiting
  on you (a permission, a question or a plan), no background agent still running, and its machine
  connected. Ended (archived) workers are left alone.
- Once compacted, a thread is not compacted again until it has run another turn and sat idle again, so a
  usage figure bb has not measured since cannot set off a second compaction. If bb refuses a compaction,
  it is not retried until after the thread's next turn.
- FirstMate checks once a minute and compacts at most one thread per check, so after bb has been off for
  a while the idle threads are compacted one a minute rather than all at once. Idle time comes from bb's
  own record of when each turn ended, so a restart neither resets nor shortens it.
- Each compaction is written to the plugin's log (`bb plugin logs firstmate-crew`), with the thread, its
  tokens beforehand and how long it had been idle. A problem that lasts, such as bb not answering, is
  logged once, not every minute.
- A message that reaches a thread when it is due — a watch note, your words from the board or `tell`, a
  steer to a worker — has bb compact the thread first and deliver the message once it is done, in one
  request, so the message does not pay for the whole expired context. If bb says it will not compact it
  then, the message goes as it would have; if the request fails in a way that leaves it unclear whether bb
  took it, FirstMate reports the failure rather than sending the message twice.
- A compaction is a turn of its own. For a worker, bb reports it to the first mate like any of the
  worker's turns, so the first mate wakes briefly to a turn with nothing new in it.

## Quiet shipshape

When there was nothing to do, the first mate replies exactly "Captain, shipshape.", and bb notifies you of
that turn like any other. Switch on **First mate: no notification for "Captain, shipshape."** and
FirstMate marks such a turn read as soon as it ends, so bb sends no notification for it.

- Only a reply that is "Captain, shipshape." and nothing else counts, in any case, with or without the
  comma and the full stop. Anything more notifies as usual.
- Only the first mate's own thread, and only while that reply is still its latest turn: not when another
  turn has started or a message is waiting for it, and never while it waits on your answer to a question
  or an approval.
- Only when you had read everything before it. bb marks a whole thread read at once, so a shipshape that
  follows a reply you have not read yet notifies as usual, and that reply keeps its unread mark.
- No notification level changes, so your workers and every other turn of the first mate notify as bb's
  settings say.
- A shipshape turn no longer leaves an unread mark on the first mate in the sidebar.
- It relies on how bb's Push Notifications sends: it waits about two seconds after a turn ends and skips a
  turn you have read by then. That is not something bb promises. If bb changes it, or FirstMate cannot mark
  the turn read in time, you get the notification as before; a failure is written to the plugin's log.
- FirstMate looks at the first mate twice before marking it read, and leaves it if anything changed in
  between. bb cannot mark only one turn read, so anything new that calls for your attention while that
  last look and the mark are still on their way — a reply, a question or an approval, or an error the
  moment a turn starts — would be marked read too, and not notify. That interval is normally short and
  a new turn usually takes seconds, so this is unlikely, not impossible.
- After autocompact compacts the first mate, the next shipshape may still notify: the compaction is a turn
  of its own, and it counts as read only once you have opened the thread since.

## Limitations

- **Watches run only while bb does, on the machine running the bb server**, and so does the home. The
  first mate's workers can be on any machine bb reaches, but a home on another machine is not supported.
- **End removes a worker's worktree after bb's grace period**; only committed work can be restored.
- Changing the crew settings changes what the charter says only on the next launch, restart or plugin
  reload.
- The Files view and the chat of the Paseo plugin are bb's own here.

## License

[MIT](../LICENSE)