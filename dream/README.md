# Dream

Consolidates each Claude Code project's memory overnight, the way Claude Code's own auto-dream does,
for every project bb knows. Claude Code's auto-dream never runs in bb: bb runs Claude Code as SDK
sessions, which auto-dream skips. Dream runs the same four-phase pass (orient, gather recent signal,
consolidate, prune and index) from bb, on a schedule you choose, in a hidden thread that can read
anything but write only that project's memory folder.

**The schedule ships off.** Nothing dreams until you turn on *Dream on a schedule* in Settings →
Plugins → Dream. Until then the page and `bb dream status` only read.

## Screenshots

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/page-dark.png">
  <img alt="The Dream page: a badge with 1 on Dream's sidebar entry, the schedule off, filters for all projects, those with or without memory, those due and those with a dry run pending, Acme API due with 7 sessions since its last dream, and Acme Web with a dry run waiting to be applied or discarded" src="docs/screenshots/page-light.png">
</picture>

_The Dream page. The sidebar badge counts the dry runs waiting for you; each project says what its sessions are counted from and whether it is due._

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/proposal-dark.png">
  <img alt="A waiting dry run for Acme Web: would update 3, add 1 and remove 1 memory files, with Apply, Discard and Tweak in a thread, and each file's changes as a line diff with Edit and Delete buttons" src="docs/screenshots/proposal-light.png">
</picture>

_A dry run's proposal, file by file, before you apply or discard it. Each file can be edited or deleted first, by you or by an agent in a thread._

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/history-dark.png">
  <img alt="The history: an Acme Web dry run opened, with the dream's summary of what it changed and why and the files it touched, above two Acme API runs" src="docs/screenshots/history-light.png">
</picture>

_The history of dreams, with each one's summary._

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/project-dark.png">
  <img alt="The Mobile App project: never dreamed, so every session counts, 3 sessions where 5 are needed, and a warning that its memory folder is set only in settings.local.json, which its worktrees do not see" src="docs/screenshots/project-light.png">
</picture>

_A project that is not due yet, and a warning about where its worktrees' sessions keep memory._

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/settings-dark.png">
  <img width="560" alt="Dream's settings: Dream on a schedule off, the window, the thresholds, backups, the notification, Always dry run off, the dream machine, and the model with the saved model and reasoning level written out above bb's model picker" src="docs/screenshots/settings-light.png">
</picture>

_The settings: the schedule is off until you turn it on._

## What a dream does

Each dream is a hidden Claude Code thread, given Claude Code 2.1.326's dream prompt with three
additions: a list of the sessions since the last dream across all the project's folders, where to read
the project's code (see below), and Claude Code's own rules for memories that contradict `CLAUDE.md` (delete or
rewrite what `CLAUDE.md` supersedes, annotate and report what looks newer, never edit `CLAUDE.md` or
`AGENTS.md`). It keeps `MEMORY.md` an index under 200 lines and about 25 KB. It is told there is no rush
(it may run up to 45 minutes), to look at every session listed and check each memory against the code,
and to say in its summary what it covered. When it ends, the thread is stopped and archived, and its
summary goes into the Dream page's history.

- **Checked against the newest code.** A checkout can sit on an old commit while the project moves on
  in worktrees. So the dream reads the newest commit of the default branch (the one `origin/HEAD` names,
  else `main` or `master`) that the repository already has, local or remote-tracking: when the checkout
  is on it, the checkout itself; otherwise a read-only copy of every tracked file of that commit, as git stores
  it (no `.gitattributes` export rule leaves a file out or rewrites one, and Git LFS files stay
  pointers rather than being downloaded), outside the repository. Nothing is fetched and nothing in the repository changes, so the copy is as fresh as its
  last fetch, by anyone; a repository with no remote uses its local branch. Not a git repository, no
  default branch, or a copy that would write over 1 GB or 200,000 files (counted as it writes, and
  removed when it stops): the dream reads the checkout and is told why. The copy has no
  submodules and no untracked files; the dream is pointed at the checkout for work not on the branch yet.
- **No dangling links.** A dream that deletes, merges or renames a memory is told to fix or remove every
  link to it. When it ends, Dream checks: a `[Title](file.md)` link to a missing file, or a `[[name]]`
  link to a memory that was there before the dream and is gone, is listed with the run in the history,
  on the dry run's view and in the notification. (A `[[name]]` to a memory never written is allowed by
  Claude Code's memory format and not flagged.)
- **Held to memory-only writes.** The thread may use Read, Glob and Grep; `ls`, `find`, `grep`, `cat`,
  `stat`, `wc`, `head` and `tail` in the shell; Write and Edit of `.md` files in the memory folder; and
  `rm -f` of `.md` files there. Everything else is denied without asking, as in Claude Code's own dream.
- **The limits are proven before every dream.** Each dream thread's first turn is a startup check that
  shows the guard is running and that a failing guard blocks the call. If it does not pass (hooks
  switched off in your Claude Code settings, say), the dream never sees your memory or transcripts and
  ends as failed. Dream also refuses to start when your settings visibly turn hooks off.
- **The first dream is a dry run.** It works on a copy of the memory and leaves a proposal. Before
  applying it you can edit any file in it, or delete one so it does not exist after Apply, on the page,
  or [ask an agent to](#tweaking-a-dry-run-in-a-thread); the changes are kept with the proposal until
  you apply or discard it, and the history notes them.
  Apply it from the page or with `bb dream apply <project>` (both write the proposal with your
  changes; refused if a session changed one of those files since, or if the project's memory folder is
  no longer the one the dry run copied), or discard it. Once one is applied, the project's dreams edit its memory in place, unless
  **Always dry run** is on: then every dream, scheduled or by hand, is a dry run that waits for you. A
  dry run you do not apply never counts as a dream, so the next one covers the same sessions again, and
  a project with a dry run waiting gets no other dream until you apply or discard it.
- **A backup before every change.** The memory folder is archived before each dream, apply and restore;
  the 20 newest per project are kept. `bb dream restore <project> [time]` puts one back, and backs up
  what it replaces, so it can be undone the same way.
- **The same lock as Claude Code.** `<memory>/.consolidate-lock` holds the dream's process id while it
  runs; its modification time is the last dream, a failed dream sets it back, and it goes stale after an
  hour. Two copies of this plugin cannot take it at once, and it reads the lock back after taking it, so
  it steps aside for a native auto-dream that started at the same moment.
- **A known gap: a native auto-dream can still overlap.** Claude Code's own auto-dream takes the same
  lock without any exclusive step, so if it starts on the same project at almost the same moment as a
  Dream run and stalls briefly, both can edit that memory together. It cannot run in bb's own sessions
  and is turned off for most accounts, so this needs an interactive Claude Code session auto-dreaming
  the same repository at that moment. This was a deliberate choice: Dream does not try to close it. If
  it happens, the backup taken before the dream (`bb dream restore`) puts the memory back.
- **One push notification** after a dream that changed files, naming the project and the counts, or
  after a dry run that proposes changes. Nothing when nothing was due or nothing changed.

## When a project is due

By default, every night from 01:00 to 06:00 on the bb server's clock, Dream takes the most overdue
project, dreams it, then the next, one at a time, until none is due or the window closes. A project is
due when

- at least 72 hours have passed since its last dream,
- at least 5 Claude Code sessions ran in it since then, on at least 2 different days, and
- nobody is working in it: its memory did not change, and no session ran in it, in the last 30 minutes.

A project that has never had a dream counts every session it has, whenever its sessions last saved a
memory: Claude Code's sessions write memory themselves, so a recent memory file is not a dream. Only a
real dream or an applied dry run starts the count again (a dream Claude Code ran itself counts too). The
Dream page and `bb dream status` say what the count is from: the last dream, or "never dreamed". A long
backlog is fine: the dream's prompt lists the newest 300 sessions, and a first dream is a dry run.

A project with no memory files, with a dry run waiting, or switched off on the page is skipped. Every
number is a setting. Sessions are counted in the checkout's own transcript folder, in every bb worktree
of the project (bb tells which project a worktree's thread belongs to; for a thread bb no longer knows,
the folder's repository name decides when only one project has it) and in Claude Code's own
`.claude/worktrees`. Dream's own threads never count, nor do the ones you open to tweak a dry run.

## Memory folders

Each project's memory folder is found the way Claude Code 2.1.326 finds it:
`CLAUDE_COWORK_MEMORY_PATH_OVERRIDE`, then `autoMemoryDirectory` from managed, local, project and user
settings (with `~` expanded), then `~/.claude/projects/<the main checkout>/memory`. The page shows where
the folder came from, and warns, without touching anything, when an old default folder still holds
files beside a custom one, or when a git repository's custom folder is set only in
`settings.local.json`, which its worktrees do not have. A project folder outside git has no worktrees,
and a `.worktreeinclude` (committed or not) that has bb copy `.claude/settings.local.json` into each new
worktree covers them, so neither is flagged; Dream asks git which files that `.worktreeinclude` matches,
as bb does.

## Using it

- **The Dream page** in the sidebar, whose entry shows a badge with the number of dry runs waiting
  for you to apply or discard (none when nothing waits; while the dream machine is offline it keeps the
  last count, and catches up when the machine is back; choosing another dream machine drops the old one's count): the dream machine, the schedule and whether
  every dream is a dry run, each project with its switch,
  memory folder, last dream, sessions since and why it is or is not due, with *Dream now*, *Dry run*,
  and *Apply* / *Discard* for a waiting dry run, filtered to all projects, those with or without memory,
  those the schedule would dream (*Dream eligible*), or those with a dry run waiting to be applied or
  discarded (*Dry run pending*, the same list the badge counts). The page opens on *Dry run pending* when a
  dry run waits, and on all projects otherwise; once the last one is applied or discarded it goes back to all
  projects, unless you picked a filter yourself. *View changes* on a waiting dry run shows each
  memory file it would add, change or delete as a diff against the memory now, with *Apply* and
  *Discard*, *Tweak in a thread*, and *Edit*, *Delete* and *Use the dream's version* on each file: the diff, the counts and the
  list of links left pointing at nothing then show what *Apply* will write; and the history of dreams
  with their summaries, and which files were edited or deleted before applying.
- **Settings → Plugins → Dream**: the schedule, its window, the thresholds, backups, the
  notification and *Always dry run* (off: only a project's first dream is a dry run); and below them the dream machine and the model (bb's own model picker; Opus 5.5 at
  high reasoning to start with). The saved model and reasoning level are always shown as they are, and a
  model picked takes effect only when you press *Save*: when the machine's Claude Code does not list the
  saved one, the picker shows the nearest it has, marked *Not saved*.
- **`bb dream`** for scripts and agents:

  ```text
  bb dream status [--json]
  bb dream run <project> [--dry-run]
  bb dream stop
  bb dream proposal [--file=<file>] <project> [time]
  bb dream edit-file --file-version <version> --from=<path> [--machine <name>] -- <project> <time> <file>
  bb dream delete-file --file-version <version> -- <project> <time> <file>
  bb dream revert-file --file-version <version> -- <project> <time> <file>
  bb dream apply <project> [time]
  bb dream discard <project> [time]
  bb dream restore <project> [time]
  bb dream backups <project>
  bb dream history [project] [--limit n]
  ```

  To change one file of a waiting dry run from a shell, read it first: the output names the version the next
  command needs (`none` until the file is first changed). Outside a bb thread, `--machine` says which
  machine the new text is on. The `--` is for file names that start with a dash.

  ```bash
  bb dream proposal --file='build.md' 'Acme Web'
  bb dream edit-file --file-version none --from="$HOME/build.md" --machine 'Studio Mac' -- 'Acme Web' 20261117T010500000Z 'build.md'
  bb dream delete-file --file-version none -- 'Acme Web' 20261117T010500000Z 'old-notes.md'
  ```

Dreams run on one machine, chosen in the settings (the bb server's machine to start with), for the
projects with a checkout there. The machine needs Claude Code signed in, as for any Claude Code
thread in bb. Each dream costs one model run on your Claude Code account.

## Tweaking a dry run in a thread

*Tweak in a thread*, on a waiting dry run's card and on its *View changes*, opens a bb thread beside the
page. The agent there says what the dry run would change and asks what you want different; it changes
nothing until you ask. Say "drop the deploy note" or "keep the old staging file, but shorter", and each
change shows on the page at once, marked *Edited in review* or *Deleted in review*, with the same *Use
the dream's version* to undo it. A file you are editing yourself keeps your text; if the agent changed
that file meanwhile, you see its version before you replace it.

- **Warnings come first.** When *View changes* shows a warning (a link to a memory file that would be gone,
  or a memory file changed since the dry run), the agent looks into it before its first message, reading the
  proposal, the memory and the project's sessions as needed. It can see which backups there are, but asks you
  before reading what is in one, so a cause that only a backup shows waits for your answer. The message says what is wrong,
  what caused it and which fix it recommends, or that it could not find the cause, and asks before changing
  anything. After a fix it says whether the warning cleared. A thread opened before a warning appeared does
  not start again: ask it to look, or archive it and press the button once more.
- **You still decide.** The memory changes only when you press *Apply*; [what holds the agent to
  that](#what-the-agent-can-do-by-itself) is below.
- **One thread per dry run.** Pressing the button again opens the same thread, until you archive or
  delete it; then it starts a new one.
- **Applying or discarding archives it**, from the page or with `bb dream`, and bb then closes the pane that
  shows it; a pane showing something else stays. If it is still working, bb stops it about half a minute
  later. A refused Apply leaves it open, and so does Dream when other threads hang on it (one started under
  it, a side chat, a hidden helper), since archiving it would archive them too, or when it cannot tell. You can bring it back from bb's archived threads.
- **It always runs on Claude Code**, as dreams do, whatever agent the project's threads use. The model and
  reasoning are the project's own when those threads use Claude Code, and otherwise the ones chosen for
  dreams in Dream's settings. It starts in *Accept edits*, never in the project's *Auto* or *Full*. It runs on
  the dream machine, in a folder of its own rather than the checkout, so its sessions never count toward the
  project's next dream. It can read the checkout, the
  memory and the project's sessions, and see which backups there are.
- **Only files the dream changed** can be tweaked, and only in the dry run the thread was opened for. Brought
  back after that one was applied or discarded, it is refused.

### What the agent can do by itself

| | In the thread |
| --- | --- |
| Its file-reading and search tools on the proposal, the memory, the project's sessions and the checkout; listing the memory's backups; writing new or plain files among its drafts; the commands `bb dream proposal`, `edit-file`, `delete-file` and `revert-file` | Without asking |
| Anything else, such as reading what is in a backup, any other shell command (even `ls`), a write in the memory folder, or Apply by another route | **Asks you**, even if your own settings allow it |
| Every other `bb dream` command, `apply`, `discard` and `restore` included | Refused by Dream |

The asking is Claude Code's, through a hook in the thread's folder, which is why the thread always runs on
Claude Code. It holds as long as you leave the thread in *Accept edits*: **switch it to *Full* and nothing is
asked any more**, so the agent could then apply through bb or write in the memory folder, and only its
instructions tell it not to.

If Claude Code is not installed or not signed in on the dream machine, or your settings turn its hooks off,
no thread opens, and Dream says why. An open thread that was not started with these limits is not gone on
in either: Dream asks you to archive it and press the button again.

## Where its files are

On the dream machine, in the plugin's own data folder (`~/.bb/plugins/dream/host-data/` on a default
install): `state.json` (per project: whether it edits in place yet, its dreams' thread and session
ids, and its last runs), `backups/<project id>/<time>.tar.gz` and `proposals/<project id>/<time>/`.
The folder each dream thread runs in is in your cache folder instead
(`~/Library/Caches/bb-dream/workspaces/` on macOS, `~/.cache/bb-dream/workspaces/` on Linux), because bb
does not let a thread run inside its own data folder, and so is the copy of each project's code a dream
reads (`bb-dream/code/<project id>/tree-<commit>/` beside it, only the newest kept) and the folder a thread
that tweaks a dry run works in (`bb-dream/tweaks/<project id>/<time>/`; when the dry run is
applied or discarded, writing drafts needs your leave and the ones there are deleted, unless the folder is not
as Dream made it, which its log then says). Nothing is written in `~/.claude` except the
memory folders themselves and Claude Code's own transcripts of the dream threads and of the threads that tweak a dry run.

If you tried 0.3.0 before its release, its first builds kept drafts, which are copies of memory text, in
`bb-dream/tweaks/<project id>/drafts/`, with no time in the path. Dream leaves that folder alone. Once no
*Tweak dream:* thread from then is open, look at what is in it, then delete that `drafts` folder and the
`.claude` folder beside it yourself; leave the folders named by a time.

## Going back to 0.2.0

Dream 0.2.0 does not know these threads: within a minute it stops and archives every open one as a leftover
of a dream, and anything started under it goes with it. Before you go back, finish what you want from each
and archive it yourself (their names start with *Tweak dream:*), or apply or discard its dry run. The dry
run and the changes made to it stay, and 0.2.0 shows and applies them.

## Install

```bash
bb plugin install 'git:github.com/gpambrozio/bb-plugins@>=0.1.0' --plugin dream --tag-prefix dream/
```

Needs bb 0.49 or newer, a machine running macOS or Linux, and Claude Code as one of bb's providers.
