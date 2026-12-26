# Changelog

Notable changes to `dream`. The other plugins in this repository version separately.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the version numbers
follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## 0.4.0

### Changed

- **The Dream page opens on the dry runs waiting for you.** When at least one waits to be applied or discarded,
  the page starts with the *Dry run pending* filter selected; when none waits, it starts with all projects, as
  before. Once you apply or discard the last one, it goes back to all projects. A filter you pick stays while
  the page is open, and a dry run that finishes meanwhile does not change what you are looking at.

## 0.3.0

### Added

- **Tweak a dry run by talking to an agent.** A waiting dry run has a new button, *Tweak in a thread*, on
  its project card and on *View changes*. It opens a bb thread beside the page, where the agent sums up what
  the dream would change and asks what you want different. Ask in your own words, and each change shows on
  the page at once. You still press *Apply* or *Discard*.
- **What the agent may do without asking you is limited.** It reads what the dry run is about, writes drafts
  and changes the dry run; anything else, such as writing in the memory folder or applying, stops and asks
  you, and `bb dream apply`, `discard` and `restore` are refused there. The thread always starts in *Accept
  edits*, even if the project's threads run with full permissions. If you switch it to *Full*, nothing is asked
  any more.
- **The thread always runs on Claude Code**, as dreams do, whatever agent the project uses. The model is the
  project's own when that is Claude Code, and otherwise the one chosen in Dream's settings. If Claude Code is
  not signed in on the dream machine, or its hooks are turned off, no thread opens and you see why.
- **The agent looks into the dry run's warnings first.** When *View changes* shows a warning, such as a link
  to a memory file that would be gone, the thread starts with it: the agent finds out what caused it, and its
  first message explains it and recommends a fix. It changes nothing until you agree, and then says whether
  the warning cleared.
- **The same thread each time.** Pressing the button again while the dry run waits goes back to its thread;
  if you archived or deleted it, a new one starts. It does not count toward the project's next dream.
- **The thread goes when the dry run does.** Applying or discarding a dry run archives the thread you opened
  from it, and closes it beside the page. A thread that other threads hang on stays open.
- **Going back to 0.2.0** closes any open thread of this kind within a minute. Finish and archive them first;
  the dry run and the changes made to it stay.
- **New commands** to look at a waiting dry run and change it from a shell or an agent:
  `bb dream proposal`, `edit-file`, `delete-file` and `revert-file`.

### Changed

- *View changes* updates by itself when the dry run is changed elsewhere, or a session changes a memory file
  it is about, without losing the text you are editing. If the file you are editing changed meanwhile, you see the other version before you replace it.
- Files changed before applying are marked *Edited in review* and *Deleted in review*, and the history words
  it the same way, since the change may be yours or an agent's.
- *View changes* has its own address, so reloading the page or going back returns to it.
- A waiting dry run's text is no longer squeezed beside its buttons in a narrow window.

## 0.2.0

### Added

- **Edit or delete a dry run's files before applying it.** On a waiting dry run's changes, each file
  now has *Edit*, to change the text it will have after you apply, and *Delete*, so it will not exist
  after you apply (a file the dream would add is simply not added). *Use the dream's version* undoes
  either. The diff, the counts and the warning about links left pointing at memory files that are gone
  follow your changes, so a deletion that breaks a link shows before you apply.
- **Your changes are kept until you apply or discard the dry run**, through a page or plugin reload, and
  applying from the page, the project card or `bb dream apply` writes the proposal with them, after the
  same backup and checks as before. They are deleted once the dry run is applied or discarded.
- **Nothing is applied unseen.** If your changes were changed in another window since the page or the
  project card showed them, applying from there asks you to look again. Saving a file someone changed
  in another window since you opened it keeps your text and shows you theirs first; saving again
  replaces it. *Apply* waits until you save or cancel the file you are editing.
- **The history says what you changed**: a dry run you applied is marked *Applied*, with when, what
  applying it changed, which files you edited or deleted first, and the links it left pointing at
  memory files that are gone.

### Fixed

- Applying a dry run checks your memory again right before writing, so a note a session saves while the
  backup is being taken is no longer overwritten.
- On macOS, a dry run that would add a file a session has meanwhile created under another letter case
  (`Build.md` for `build.md`) is refused instead of overwriting it, and a dry run that only changes a
  file name's letter case no longer loses the file.
- A dry run is applied only to the memory folder it was made from: if the project's memory now lives
  elsewhere (a branch changed its setting), applying is refused.
- Applying and restoring keep each memory file's permissions, including a file renamed or brought back
  from a backup, and a new memory file is no more readable than its folder.
- Restoring the backup taken before a dry run that only changed a file name's letter case no longer
  loses that file on macOS.
- A note a session saves while a dry run is copying the memory is no longer taken for one the dry run
  deleted.
- A dry run made before this version is tied to the memory folder it is first viewed, edited or applied
  in, provided that folder still has the files it started from; it is never applied anywhere else, and
  the dry run's page shows which folder it applies to.
- Applying a dry run either changes everything or nothing: if a file cannot be written part-way, or
  the dry run cannot be marked applied, the memory is put back as it was and you can apply again.
- A dry run that renames a folder by letter case only (`work` to `Work`) is refused before anything
  changes, with no false warning that the memory changed; so is restoring files into a folder whose
  letter case changed since the backup. Dream never renames folders.
- On macOS, a dry run with two files whose names the disk takes for one (`strasse.md` and `straße.md`,
  `Notes.md` and `notes.md`) is refused before anything changes, instead of one overwriting the other.
- Restoring a backup that holds two such files is refused before anything changes, instead of deleting
  one of your notes.
- Restoring a private note over a file of its name that others can read puts it back private.
- Discarding from the project card discards the dry run the card shows, never a newer one.
- The warning about links left pointing at memory files that are gone now covers notes a session added
  while the dry run waited, links to a file the dream added that you deleted, links that spell a
  file's name with other letter case or spelling (`strasse.md` for `straße.md`), and links in a file the
  dream renamed only in letter case.
- A dry run applied after the history dropped its entry is listed with when it ran and what the dream
  itself proposed, instead of as a run started by hand that proposed what was applied.

## 0.1.0

### Added

- **Nightly memory consolidation for every Claude Code project**, the way Claude Code's own auto-dream
  does it, which never runs in bb. **The schedule is off until you turn it on** in the plugin's settings.
- **A dream that can only write memory.** Each dream is a hidden thread that may read anything but write
  only `.md` files in that project's memory folder; everything else is refused without asking. The
  thread is stopped and archived when it ends. Before each dream sees anything, a startup check proves those
  limits are in force; if it fails, the dream does not run.
- **A dry run first.** A project's first dream proposes its changes on a copy; you apply or discard them.
  After one is applied, that project's dreams edit its memory in place.
- **See a dry run's changes before applying them**: every memory file it would add, change or delete,
  shown line by line against your memory as it is now, with a warning when your memory has changed
  since the dry run.
- **A dry run you do not apply never counts as a dream**: the next one is given every session since the
  last real dream, whether the dry run was discarded or proposed nothing.
- **Opening the settings never changes your model, and they show the model dreams use.** When your
  Claude Code did not list the saved model, the model picker chose another one on its own and Dream
  saved it. Now the settings show the saved model and reasoning level as they are, and a model you pick
  takes effect only when you press Save.
- **A badge on Dream's sidebar entry** counts the dry runs waiting for you to apply or discard, and
  clears when none waits. While the dream machine is offline it keeps its count, and it catches up when
  the machine is back.
- **Always dry run**, a setting, off by default: when on, every dream, scheduled or by hand, is a dry
  run that waits for your review, not only a project's first. The page and `bb dream status` say
  which.
- **No false warning for a project folder outside git**: a custom memory folder set only in your local
  settings is flagged only in a git repository, whose worktrees do not see that file, and not when the
  repository's `.worktreeinclude` has bb copy that file into each new worktree.
- **A project that has never dreamed counts all its sessions**, even when a session saved a memory
  yesterday, and the Dream page says what its sessions are counted from: the last dream, or "never
  dreamed".
- **Backups and restore.** The memory is backed up before every change, the 20 newest kept per project.
- **The Dream page**: each project's memory folder, last dream, sessions since and whether it is due,
  with a switch per project, *Dream now*, *Dry run*, *Apply* and *Discard*, and filters for projects with
  or without memory, those the schedule would dream and those with a dry run waiting for you (Dry run
  pending, the same count as the sidebar badge); and the history of dreams with their summaries.
- **Settings** for the window (01:00–06:00), the thresholds (72 hours, 5 sessions on 2 days, 30 quiet
  minutes), backups, the push notification, the machine dreams run on and the model.
- **Thorough by default**: each dream runs on Opus 5.5 at high reasoning (a setting), is told it has
  up to 45 minutes and no rush, must look at every session since the last dream and check each memory
  against the code, and says in its summary what it covered.
- **Checks memories against your newest code**, not an old checkout: each dream reads the newest copy of
  the project's main branch your repository already has (a read-only copy, made without fetching or
  touching your checkout), and falls back to the checkout, saying so, when there is none.
- **No links left pointing at nothing**: a dream that deletes, merges or renames a memory fixes the links
  to it, and any it leaves behind are listed with the run, on the dry run's view and in its notification.
- **`bb dream`**: `status`, `run`, `stop`, `apply`, `discard`, `restore`, `backups` and `history`.
- **One push notification** after a dream that changed files, naming the project and the counts.
