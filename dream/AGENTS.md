# AGENTS.md

A bb plugin that runs Claude Code's auto-dream (memory consolidation) for every project bb knows, on
a schedule that ships **off**. New here, not a Paseo port. The repository root `AGENTS.md` covers what
every plugin shares; this file covers what is specific to `dream`.

## Orientation

| File | What it owns |
| --- | --- |
| `server.ts` | Settings, the machine and model choices (kv `choices`), and the ports that bind `server/service.ts` to bb. |
| `server/service.ts` | One dream from start to end, the nightly sweep, recovery after a reload. Reaches bb only through `DreamPorts`. |
| `server/projects.ts` | Projects with a checkout on the dream machine, and which bb worktree transcript folders are theirs. |
| `server/prompt.ts`, `server/dream-skill.ts` | The dream prompt: `skills/dream/SKILL.md`, embedded, with one run's facts filled in. |
| `server/cli.ts`, `server/history.ts` | `bb dream`, and the run log in kv. |
| `host.ts`, `host/dreams.ts` | Everything on the dream machine: status, prepare and finish a run, apply, discard, restore. |
| `host/code.ts` | The code a dream reads: the newest local default-branch commit, exported read-only, or the checkout. |
| `host/links.ts` | The links a dream left pointing at a memory that is gone. |
| `host/memory.ts`, `host/slug.ts` | Claude Code 2.1.326's memory-folder resolution and project-folder naming. |
| `host/transcripts.ts` | Transcript folders and session files; titles from `ai-title` / `custom-title` lines. |
| `host/lock.ts`, `host/snapshot.ts`, `host/proposals.ts`, `host/state.ts` | The `.consolidate-lock`, backups, dry runs (and the owner's edits to them) and `state.json`. |
| `host/workspace.ts`, `guard/guard.mjs` | The dream thread's working directory, and the PreToolUse hook that limits its tools. |
| `server/tweak.ts`, `host/tweak-workspace.ts`, `app/tweak.ts` | The thread an owner opens to tweak a waiting dry run: how it is found again and what it is told, the folder it runs in, and the button. |
| `shared/warnings.ts` | What a proposal warns about: one source for the view, the CLI and the tweak thread. Pure. |
| `shared/gate.ts`, `shared/window.ts` | When a project is due, and the nightly window. Pure. |
| `app/dream-page.tsx`, `app/use-project-filter.ts`, `app/proposal-view.tsx`, `app/settings-section.tsx` | The page, the filter it starts with, a dry run's proposal with its per-file Edit and Delete, and the machine and model choices. |

`npm test` runs everything. Generated files: `host/guard-source.ts` and `server/dream-skill.ts`; run
`npm run embed` after changing `guard/guard.mjs` or `skills/dream/SKILL.md` (a test fails until you do).

## Matching Claude Code 2.1.326

These follow Claude Code 2.1.326's bundle (read with `strings`; the scout report has the lines) and must
be re-checked when Claude Code changes them:

- **Project folders** (`host/slug.ts`): non-alphanumerics become `-`; over 200 characters, cut and add
  the base-36 absolute value of a Java-style string hash.
- **Memory folder** (`host/memory.ts`): `CLAUDE_COWORK_MEMORY_PATH_OVERRIDE` (no `~` expansion), then the
  first `autoMemoryDirectory` in policy, local, project, user settings (the first that sets the key
  decides even when its value is unusable), then `<CLAUDE_CODE_REMOTE_MEMORY_DIR or config>/projects/<slug
  of the canonical git root>/memory`. Flag settings, MDM and server-managed policy are not visible here.
- **The lock** (`host/lock.ts`): PID body, mtime is the last consolidation, held while under an hour old
  and its PID alive, rolled back (mtime restored, or removed) on failure, left in place on success.
  Native takes it by write-and-read-back, which is not exclusive; the plugin adds an O_EXCL
  `.consolidate-lock.claim` around its check-and-write (exclusive between plugin processes) and reads
  the lock again after `SETTLE_MS`, giving up if a racing native dream rewrote it. That narrows the race
  with native to native's own read-back, it does not close it: a native contender that saw the lock free
  and stalls past the settle delay can still write after the plugin proceeded. Native auto-dream never
  runs in bb's SDK sessions and is behind a server flag, so the residual risk is an interactive Claude
  Code session dreaming the same repository at the same moment. **The owner accepted this residual risk
  (review pass 2, option a): do not build anything more for it**, such as requiring
  `autoDreamEnabled: false` or a lock heuristic, without asking. Rollback and marking only touch a lock
  that still holds the PID recorded with the run (`lockPid`), so a replacement host worker can still
  roll back what its predecessor took, and a rollback that finds another holder is reported in the run's
  log, never silently dropped.
- **The prompt** (`skills/dream/SKILL.md`): native's text, changed only where a bb dream differs — the
  transcripts are a manifest over several folders, the checkout is outside the working directory, and
  `CLAUDE.md` is read from the checkout rather than the system prompt. Native's "Reconcile memories
  against CLAUDE.md" section, which 2.1.326 ships but does not put in its prompt, is in, with AGENTS.md
  added beside CLAUDE.md. The team-memory section is not.

## Holding a bb thread to a dream's tool limits

bb's Claude Code provider has no per-thread tool list and no dontAsk mode: its least privileged mode is
accept-edits. But it starts sessions with the user, project and local settings sources, so a thread's
*working directory* decides its project settings. A dream therefore runs in its own workspace
(`<platform cache>/bb-dream/workspaces/<project id>/`, `host/workspace-root.ts`; never inside bb's data
folder, where bb 0.49 refuses a thread workspace with a 409, and `prepare` refuses rather than spawn
there), spawned as an unmanaged workspace of the project, whose
`.claude/settings.json` carries a PreToolUse hook on every tool. The hook, `guard.mjs`, answers allow or
deny and never ask, which is native's dontAsk dream. Do not move the dream into the checkout: writing
`settings.local.json` there would change the user's own sessions.

- **The guard fails closed.** Bad input, a missing policy or a crash answers deny with exit 2. It must
  also *answer*: a hook that prints nothing lets Claude Code fall back to its own permission check,
  which in accept-edits allows workspace writes and asks for the rest. Its main-script check compares
  real paths for that reason (run through macOS's `/var` symlink, a plain URL comparison silently
  skipped `main()`; a test runs it through a symlink).
- **Both hooks are `onFailure: "block"`**, so a guard that cannot start, crashes or times out blocks the
  call. Claude Code before the option ignores it, and `disableAllHooks` (restrictive: any source's
  `true` wins over the workspace's `false`), managed `allowManagedHooksOnly`,
  `CLAUDE_CODE_PERSONAL_HOOKS_OFF` and `CLAUDE_CODE_SIMPLE` switch hooks off. So:
  - `prepare` refuses (`no-guard`) when it can see any of those (`hookBlockers` in `host/memory.ts`);
  - **the session never loads memory at start.** Claude Code puts a session's memory index in its
    context before any hook runs, so `autoMemoryDirectory` points at the workspace's empty
    `startup-memory/` for the whole session, and the guard's policy starts *unarmed* (its memory folder is
    that empty one). The dream reads the real memory with tools, under the guard, once it is armed.
    `CLAUDE_COWORK_MEMORY_PATH_OVERRIDE` and a managed `autoMemoryDirectory` beat the workspace's
    setting, so `prepare` resolves the workspace's *effective* memory folder with the same resolver and
    refuses (`no-guard`) unless it is that empty folder (verified live: with the override set, a session
    quoted the real index despite the empty setting). Flag settings are not visible here;
  - **every dream starts with a canary turn**, before the thread sees any transcript or memory: Write
    `<workspace>/.dream-canary.md`. The guard allows that one path and logs it to `runs/<run id>.log`;
    a companion hook (`guard.mjs --canary-fail`, matcher `Write`) fails on it. The proof has two halves,
    both required: bb's record of that failed Write must carry the companion's own error, naming
    `--canary-fail` and `onFailure is "block"` (`blockedByCompanion`, so another hook's denial, which
    leaves its own error, cannot stand in for it), and the host must find the guard's log entry and no
    file (`checkCanary`). The host's verdict is stored with the run the first time and never changes, and
    the evidence stays until `finish`, so asking again cannot turn a failure into a pass. Only a pass arms
    the policy and sends the dream prompt, as a second turn. A pass is armed before it is stored and
    again on every repeat, so it is never answered unarmed. The send is fenced like a state write: the
    coordinator re-reads the run, records `running` first, and sends only if it still owns the run in
    `checking`, so a copy disposed while its proof was in flight sends nothing. A rewording of Claude
    Code's message fails the check, which fails closed.
- **Behind it**, anything that asks is stopped: the watcher ends a dream whose thread has a pending
  interaction, as a failure, within one poll.
- **Symlinks.** The guard walks a target with `lstat` and refuses a symlink it cannot resolve (a dangling
  link would create its destination, wherever it is). A dry run's copy holds regular files only, never
  links. Apply and restore never pass through the guard, so they check every target with
  `containedPath` (`host/snapshot.ts`): no symlink on the way, nothing outside the folder, before and as
  each file changes. `.git` and `agents` are protected at any depth and without case, in the guard and
  in the file walk alike.
- **The hook runs on the host daemon's own Node** (`process.execPath`); bb.app's is Electron, so the
  command sets `ELECTRON_RUN_AS_NODE=1` when `process.versions.electron` is set.
- `autoMemoryDirectory` in the workspace settings makes the session's auto-memory section name the folder
  the dream writes, which the prompt defers to for the memory format. An `Edit(//<memory>/**)` allow rule
  and the folder as an additional directory let bb's Bash sandbox through for `rm -f`.
- **What was verified live** (bb 0.49.0, Claude Code 2.1.326, isolated dev bb): a thread in a generated
  workspace was denied Write and Edit in the repository and in the workspace itself, `>>`, `touch`, `cp`,
  `find -delete`, `rm -f` outside memory and ToolSearch, with no approval prompt, and allowed reads, a
  memory write and a memory `rm -f`. A guard whose executable is missing, and one that times out, both
  blocked a workspace Write and a `touch` ("blocking because onFailure is block"). With `disableAllHooks`
  in a settings layer, the canary Write went through with nothing logged, which `checkCanary` refuses;
  with hooks on it was blocked and logged. A plugin dream ran its canary turn, then its dream turn.

## The code a dream reads

A checkout can be months behind its project (the owner's was: worktrees fetch and move
`origin/main`, the checkout's `main` stays put), so a dream checking memories against it deletes or
rewrites facts that are still true. `host/code.ts` picks the newest commit among the default branch's
local branch, its upstream and `origin/<branch>` (a descendant beats its ancestor; diverged ones go by
commit time), and the dream reads the checkout when HEAD is that commit, else a copy of the commit's tree in
`<platform cache>/bb-dream/code/<project id>/tree-<commit>/` (`host/tree-copy.ts`). Invariants:

- **No network.** Nothing fetches: no credential prompt, no surprise for a repository with no remote, no
  writes to the repository's refs. The copy is as fresh as the last fetch by anything (bb fetches when it
  makes a worktree). Do not add a fetch without asking: it is a product choice, not a fix.
- **The repository is only read**: `symbolic-ref`, `rev-parse`, `merge-base`, `log`, `ls-tree`,
  `cat-file`, with `GIT_OPTIONAL_LOCKS=0` and `GIT_TERMINAL_PROMPT=0`. No `worktree add` (it writes
  `.git/worktrees`), no checkout, no pull.
- **A faithful copy, not `git archive`** (review pass 1): archive applies the repository's
  `.gitattributes`, so `export-ignore` dropped tracked files (a `docs/`, a `CLAUDE.md`) and
  `export-subst` grew 29 KB in git into 10 MB on disk past a limit counted from blob sizes. The copy
  lists the tree (`ls-tree -r -l -z --full-tree`) and reads raw blobs (`cat-file --batch`), which apply
  no attribute or filter; that also keeps Git LFS's smudge filter from running, which archive ran (a
  134-byte pointer became a 122 MB file, and smudge may download). LFS files stay pointers. Copies are
  named `tree-<commit>`, so a bare-`<commit>` folder an archive made is removed, never reused. Do not go back to archive, and do not add `--worktree-attributes`-style
  filtering.
- **The limit is on bytes written**, `MAX_CODE_BYTES` and `MAX_CODE_FILES`, checked as each chunk is
  written, not only from the listing; past it git is killed and the partial copy deleted, and the dream
  reads the checkout. Paths with an empty, `.`, `..` or `.git` part are refused, folders are made one at
  a time and checked to be real, files are created `wx`, and symlinks are made last, so no write goes
  through a link.
- **It never fails a dream.** Anything unexpected reads the checkout, and the prompt says why.
- The guard is unchanged: reads were never limited, and the copy is outside the memory folder, so the
  dream cannot write it.

## Links left dangling

`finish` scans the result (the memory, or a dry run's copy) for links to memory that is gone and records
them with the run (`danglingLinks`, host history, kv run log, notification, the proposal view). A
`[[name]]` counts only when `name` was a memory's file name or front matter `name:` when the run began
(`namesBefore`, kept with the run, since an in-place dream overwrites the evidence): Claude Code's memory
format allows a `[[name]]` with no memory yet. A Markdown link to a missing `.md` file always counts.
Links in code are examples and are skipped. The check reports; it never edits memory.

## The owner's edits to a dry run

A waiting dry run's files can be edited or deleted on the proposal view before Apply (`host/proposals.ts`):

- **The edits live beside the copy, never in it**: `<proposal>/edits.json` holds a `revision` (one more
  per save) and one edit per file, `edited` with its text or `deleted`. The copy stays exactly as the
  dream left it, so *Use the dream's version* only forgets the edit. Text edited back to the dream's is
  no edit, and so is deleting a file the dream deletes. Only a file the dream changed can be edited
  (editing one the dream deletes keeps it). Edits are capped at `MAX_EDIT_TEXT`, what the view shows. A
  file whose editor would start from a cut text (`editTruncated`, by `shared/edit-start.ts`'s choice,
  which the app makes too) cannot be edited, only deleted.
- **Apply is the dream's changes with the edits over them** (`editedChanges`): a file an edit leaves as
  it was in `base.json` (an added file deleted, a file edited back) is not touched, and so not
  conflict-checked; the view shows such a file (`untouched`) as the memory has it now.
- **Apply and restore change memory all or nothing** (`changeMemory` in `host/snapshot.ts`): every file
  to write is first created exclusively, with its final text and permissions, in a private staging folder
  (`.dream-stage-*`, `rwx------`) inside the memory folder, so on its disk; then the last check runs;
  then each file to delete or replace is moved aside into that folder (never removed) and the staged files
  are moved in, every step undone in reverse if a later one fails (a read-only subfolder, say). Apply's
  `applied` status is written inside that transaction (`finish`): if it cannot be written, the memory
  is put back too, so the dry run still waits and the same revision applies again. A failed Apply leaves
  the memory as it was and can be retried. Only when undoing fails too is the staging folder
  kept, and the error names it. Memory scans, backups and the dry-run copy skip `.dream-stage-*`.
- **Dream never renames a folder.** A file planned into a folder that exists under another spelling
  (`Work/notes.md` over `work/`) would land in the old folder, so Apply (`planApply`, and again in
  `changeMemory`) and Restore refuse it before any change (`FolderCaseError`). Apply's refusal asks for a
  fresh dry run: renaming the live folder by hand does not help, since the plan is measured against the
  old spelling. Spellings are compared
  part by part along the path (`listedExactly`), so such a rename is no false conflict either.
- **`base.json` is the finished copy's manifest**, never the live folder's: a session can save while the
  copy is made, and a file the dream never received would otherwise read as one it deleted.
- **Names are decided by the destination disk, never by lowercasing alone.** The conflict check reads each
  destination by its path (`destinationConflicts`), so on macOS's case- and normalization-insensitive disk
  an addition of `build.md` finds a session's `Build.md`. Deletions run before writes, in Apply and in
  restore (`syncMarkdown`): writing `notes.md` and then deleting `Notes.md` loses both there. An
  addition may land on a file the same plan deletes, unchanged, only when the disk resolves both names to
  one directory entry and the new name is not an entry of its own (`freedBy`: same inode, not listed),
  so a session's separate `Notes.md` on a case-sensitive disk is a conflict. Whether two planned writes
  collide is the staging folder's answer: the second exclusive create of a name the disk takes for the
  first fails (`NameCollisionError`), `strasse.md` and `straße.md` included, which JavaScript's
  lowercasing tells apart and APFS does not. A restore unpacks the backup into a staging folder in the
  memory folder too, and refuses before any change when fewer regular files arrive than `tar -tv` lists
  (a backup taken on a case-sensitive disk holding `Notes.md` and `notes.md`). The dangling-links
  overlay compares names by `nameKeyAt`, which asks the disk (`caseInsensitiveAt`: an entry of the
  folder looked up with its case swapped; a mount point's own name answers for the disk above it), with
  removals laid down first so a rename's new spelling wins its key, and a spelling the comparison misses
  (`strasse.md` for `straße.md`) matched through the entry it reaches on disk (`entryOf`: the entry
  spelled as asked wins over another hard link to the file; between several others, the one `realpath`
  names, which is the one the lookup went through). That
  lookup lists a folder, so it runs only for link targets the overlay does not name, never for the notes
  a scan reads: over 800 notes it would cost about half a second. `applyProposal` runs the conflict
  check again after staging: the lock's settling wait and the backup take long enough for a session to save.
- **A dry run applies only to the folder it copied**: `proposal.json` records it (`target`), and Apply,
  the view and an edit refuse when the project's memory now resolves elsewhere (a branch switch can bring
  an `autoMemoryDirectory`). The view shows that folder. A proposal from before 0.2.0 has none: the
  first time it is shown, edited or applied (`targetOf`, inside `exclusive`, so the view is serialized
  too), it is bound to the folder the memory resolves to then, provided that folder has every file in its
  `base.json` by exact name (`missingBaseFiles`), and from then on held to it like a newer one; otherwise
  it is refused with a request for a fresh dry run. Sessions change memory files far more often than they
  delete them, so a waiting dry run stays appliable in its own folder.
- **Written files keep their permissions** (`fileMode` in `host/snapshot.ts`): a replaced file keeps its
  own; a new one takes those of the file it stands for (the one of another spelling it replaces, the
  dream's copy, the backup's), less the umask, never more than `rw-r--r--` or than its folder lets others
  in. The staged file is `rw-------` until then. A restore gives no more than the backup's file had,
  even over an existing file of its name (`atMost`).
- **Nothing is applied or overwritten unseen.** Apply from the view and from the project card sends the
  `revision` they showed (the card has it from the status's `pendingProposal`), and the host refuses
  another; `bb dream apply` sends none and applies the edits as they are, and `bb dream status` says
  when a dry run has some. A save sends the `version` of the file's edit the editor opened from
  (`editVersion`), and `setEdit` refuses another: the view keeps the draft, shows the other edit, and
  saves over it with the version now shown. Apply is off while an editor is open. The view asks for the
  dry run it opened by stamp after its first load and keys each file by stamp and path, so a draft never
  reaches a dry run that finished since.
- An `edits.json` that cannot be read fails the view and Apply; it never reads as no edits. The status
  line falls back to the dream's own counts for it, so one bad file cannot break the page.
- **Applied or discarded, the edits file is removed** once the new status is written; `sweepEdits`
  (before each apply and discard) finishes a removal that failed then. Neither throws: the failure comes
  back as a warning the server logs, and the apply or discard goes on. `waiting()` stays read-only.
- The dangling-links check of the view runs over the memory as it is now with Apply's writes and removals
  laid over it in memory (`applyOverlay`, `overlayFiles` in `host/links.ts`), with the names of both the
  memory and the dream's copy as the ones that existed, so a note a session added and a link to a file
  only the dream added both count. Apply runs the same check over the memory it left and answers it.
- Apply notes the result on the dry run's entry in the server's run log (`applied`: when, the changes,
  the files edited and deleted, the links it left), found by its proposal stamp; the history and
  `runText` show those, not the dream's own. A dry run can wait past the log's `KEEP_RUNS`: then the
  apply gets an entry of its own, rebuilt from the dry run itself (the host's `dryRun`: when it ran, its
  summary and the dream's own changes), with `trigger: "unknown"`, which the history leaves unsaid. The memory has changed by then, so a log write that fails is logged as
  a warning, never reported as a failed Apply.
- The project card's Apply and Discard name the dry run they show (and Apply its revision), so a card
  out of date never acts on a dry run that finished since.
- The SDK's `renderSlot` rpc stubs refuse an input with a key whose value is `undefined` (strict JSON),
  so the app leaves `revision` and `version` out rather than sending them undefined.

## Tweaking a dry run in a thread

*Tweak in a thread* (the project card and the proposal view) opens a visible thread whose agent changes
the waiting dry run through `bb dream proposal`, `edit-file`, `delete-file` and `revert-file`. They call
the service the page calls (`proposal`, `editProposal`), so everything in the section above holds for the
agent's tweaks too, and there is no second way in.

- **bb is the record of the thread.** Its metadata (`TWEAK_METADATA_KEY`) holds the dry run's stamp, set
  as it is spawned; `findTweakThreads` reads the open threads each time, so an archived or deleted one is
  never reused and nothing is kept in kv. Two presses at once share one spawn (`service.tweak`), which
  takes only a stamp's own spelling: the host accepts others (`./<stamp>`), and each would get a thread.
- **A tweak thread is never an orphan.** Every place that stops "every open thread of this plugin" goes
  through `openDreamThreads`, which leaves tweak threads out; without that the minute's `recover` stops and
  archives the owner's conversation. If the metadata cannot be read the call throws, rather than guess.
- **It runs in `<platform cache>/bb-dream/tweaks/<project id>/<stamp>/`, not in the checkout**
  (`host/tweak-workspace.ts`). A Claude Code session there belongs to no project, so it never counts, whatever
  becomes of the thread; one in the checkout would also load and save auto memory, in the very folder the
  dry run is measured against. One folder per dry run, so a thread's late write never becomes a later one's
  draft.
- **No step below the cache root is ever a link** (`ownFolder`): checked when the folder is readied, a draft is
  read and the drafts are removed. Before that, a link there led the settings file into the memory, and the
  clean-up removed the memory's own `drafts/`. Overlap with the memory is checked before anything is made. A
  folder whose `policy.json` does not name this project, stamp and path is not Dream's: it is neither used nor
  cleaned. An unsafe clean-up is skipped with a warning, never a failed Apply.
- **A finished dry run's thread loses its drafts** (`retireTweaks`): first the policy's `draftsDir` becomes null, so
  a turn still running (bb ends it 30 seconds after the archive) has to ask to write one, then `drafts/` goes.
  Only stamps whose proposal is applied or discarded are looked at, whenever a thread opens or a dry run ends.
- **What it may do without asking** is `decideTweak` in `guard/guard.mjs`, run by the folder's PreToolUse hook:
  Read, Glob and Grep in `tweakSources` and the checkout, by the path once links are resolved; writes of new or
  plain, singly linked files in `drafts/`; the four `bb dream` commands. Everything else answers `ask`. Do not
  judge other shell commands there: what `find -L`, `grep -R` or `cat link/../x` reads is not in their words.
  A command is matched whole against a short form (`TWEAK_COMMAND`): one command, plain or quoted arguments,
  nothing for the shell to expand. Paths are resolved with `realpathSync.native`: Node's own version drops a
  `..` in a link's text too early. A path that does not resolve asks, and so does a
  folder of the policy that leads elsewhere than when the thread started. Opening a thread never creates a
  backups folder. With no backups folder, or one reached through a link or overlapping the memory
  (`backupsFolder`), the brief says there are no backups. Checked live (bb 0.52): `ask` wins over the user's own `Bash(*)` allow rule in accept-edits, and
  is **ignored in full**. Hence `permissionMode: "accept-edits"` in `spawnTweak`, whatever the project's is. The
  look before the first message must stay within that list, or the greeting waits at a prompt; the brief
  names it. Claude Code's REPL tool is not hooked itself, but every command and file call in it is.
- **It always runs on Claude Code**, whatever the project's threads use (the owner's decision), since only it has
  the hook. bb gives an RPC handler no calling thread (`experimental_caller` is `plugin` or `client`), so Dream
  cannot refuse Apply there itself: Codex in accept-edits applied that way without asking, seen live. The model
  and reasoning are the project's defaults when those are Claude Code's, else the ones chosen for dreams. A
  plugin's spawn never changes the project's defaults (bb 0.52, `shouldRememberProjectExecutionDefaults`).
  `openTweak` refuses when bb says Claude Code is missing, signed out or too old on the dream machine
  (`system.providerStates`; `unknown` goes ahead), or when `hookBlockers` sees its hooks off, the thread folder's
  own `settings.local.json` included. An open thread is reused only if this version guards it (`guarded`: Claude
  Code, that folder, and the `TWEAK_GUARD` mark set at spawn); its permission mode is not looked at, since Full is
  the owner's own switch. The README's table
  says what is enforced; keep it true.
- **The CLI holds a tweak thread to its own dry run** (`dryRunOf`): the four commands work for the project and
  stamp in its metadata only, which is also the default, and are refused once that dry run is done; every
  other `bb dream` command is refused. A draft comes from its own drafts folder on the dream machine
  (`readDraft`), never by a path read elsewhere. The thread id is what the caller's environment says, so this
  stops a mistake, not an attack.
- **`--from` outside a tweak thread** is read on the calling thread's machine, or the one `--machine` names; never
  on a guess, since the same path on another machine is another text.
- **Done, its thread is archived** (`archiveTweaks` in `server/service.ts`): after the host has applied or
  discarded, in the service, so the page and the CLI share it, and before `publish`. It never throws: the memory
  changed already, so a failure is only logged. `threads.archive` takes a thread's children, side chats
  and hidden forks along, so a thread with any is left open (`server/dependents.ts`; bb's own cascade list
  leaves the hidden ones out), and so is one bb cannot answer for. The live threads are read in one answer, since
  pages shift when a thread is archived meanwhile, and asked for twice, the second time right before the archive. It waits for a thread still being opened. Nothing else ends
  a waiting dry run: a new dream is refused while one waits.
- **bb closes the thread's pane, not Dream.** bb's split view drops a pane whose thread was archived while it
  showed (`PaneStaleWatcher`, read in bb 0.49 to 0.52, checked live in 0.52), whoever archived it. The SDK has
  no call that closes a pane, and none is needed.
- **`--file-version` is required** for the agent, though the page may leave it out for an older server: a
  save that names no version would write over what the owner did since the agent read the file.
- **The view follows changes made elsewhere**: it reads again on `DREAM_CHANGED`, after a reconnect, on focus and
  every 30 seconds (a session saving memory announces nothing). `show` drops an answer about another dry
  run than the one on screen, one with an older revision, or the same one asked for before the last answer (a
  failure counts), since the memory changes without a revision, and an open editor keeps its text and
  asks before replacing the other version. *Tweak in a thread* is off while an editor is open, since on a
  phone the thread takes the page's place.
- **The dry run shown is in the route** (`/plugins/dream/dream/<project id>`): opening a thread beside the
  page mounts the page anew (bb 0.52), and state would send the owner back to the list.
- **Its warnings are the page's**, from `shared/warnings.ts`: the view, `bb dream proposal`, the answers of the
  commands that change a file and the brief all call `proposalWarnings` on the same proposal. A new warning
  about a proposal goes there, or the thread will not know of it. The project card's notes about the memory
  *folder* (`memory.warnings`) are not about a proposal and are left out. The brief carries them, the summary,
  the project's name and every path as JSON with `<` escaped (`quoted`), since a link, a file name or the
  summary is memory text and must not close the block it is in. With
  none, the brief asks for the greeting it always did; with some, for each one's cause and a recommended
  fix before anything changes.
- **0.2.0 stops and archives open tweak threads** as orphans, on its first sweep. The README says what to do
  before going back; there is no compatibility code.
- The brief asks for the greeting as an ordinary message: an agent told by the user's own instructions to
  use a question tool otherwise opens with a form and no summary.

## Dreams are sessions too

A dream's transcript lands in `~/.claude/projects/<slug of its workspace>/`, which belongs to no project,
so it can never count. Belt and braces: `finish` records the dream thread's id and its session ids in
`state.json`, and status leaves out any worktree folder of a dream thread and any session of a dream.

## A run's life

A run is a state machine kept in kv (`active-run`, an `ActiveState`), saved at every step, so any copy
of the plugin carries it on; `loop` calls `recover` every minute, which drives it one more step:

- **preparing** (host, under one-at-a-time `exclusive`): lock, then backup (a dream) or copy (a dry run),
  workspace, `state.runs[runId]`, and a worker lease (released by `finish`, or after two hours) so the
  host worker outlives the five-minute idle stop. Saved *before* the host call, so a run is never
  invisible to the next copy.
- **spawning**: the thread starts with the canary prompt only. If the plugin was disposed while the spawn
  was in flight, the old copy stops the thread itself.
- **checking**: the first turn's end, then `checkCanary`, then the dream prompt (`threads.send`).
- **running**: the second turn, polled every 10 s until it ends, the thread fails, asks for anything, is
  stopped by hand (`stop-requested`), or 45 minutes from the start pass.
- **stopping**: `stop`, then wait for bb to say the thread is idle, failed or gone. Not confirmed: the run
  stays here, keeping the lock, and the next tick tries again. A writer that may still be alive never
  has its lock released.
- **finishing**: host `finish`, which is idempotent (a repeat answers what it recorded; an unknown run
  answers `found: false`). The marker is cleared only after it answers; then the log, the archive (a
  failed archive goes to `to-archive` and is retried, without holding anything) and the notification.

- **Two copies at once.** bb loads a new copy before it disposes the old one, so both may drive one run.
  Every write of the kv marker is fenced: never from a disposed copy, never over another run's marker,
  and a finalizer clears only its own run's marker and stop request. A late answer to the old copy cannot
  touch a run the new one started since.
- **Orphans.** An open thread of this plugin that cannot be confirmed stopped sets `orphans-unconfirmed`,
  which blocks the host's clean-up of unwatched runs (their locks stay) and every new start until a later
  tick confirms it.
- A run still **preparing or spawning** `START_GRACE_MS` after it began was left by a copy that went
  away: `recover` stops every open thread of this plugin (`threads.list` by `originPluginId`, hidden
  included, tweak threads left out), and only once all are confirmed stopped ends the run as failed. With **no run in kv**, any
  open thread of this plugin is an orphan and is stopped and archived the same way.
- **The lock's PID is the host worker's.** After a successful dream it stays for the lock's hour, as
  native's does, so *other* processes see it held. The plugin itself treats a lock holding its own PID
  with no run of its own in progress as free; otherwise a restore right after a bad dream was refused.
- **A dry run that is not applied never counts as a dream** (the owner's rule): not for the gate's
  baseline, not for the sessions the next prompt lists, not for due-ness. Its lock is always rolled back,
  whether it failed, proposed changes or proposed nothing, and discarding touches neither the memory nor
  the lock. Only applying (which moves the lock to the dry run's start and makes the project edit in
  place) or a real dream moves the baseline. So a project whose dry runs propose nothing, or are
  discarded, is dry-run again when it is next due.
- **The local-settings warning is for git repositories only.** `autoMemoryDirectory` set only in
  `settings.local.json` is reported because a git worktree checks out tracked files only. A folder
  outside git (`canonicalGitRoot` finds no `.git` folder or `.git` file up its parents, read without
  running git) has no worktrees, so every session reads that file and nothing is reported. Nor is it
  when bb copies the file into each new worktree: `worktreesGetLocalSettings` decides that as bb 0.49's
  git-worktree environment does (a `.worktreeinclude` in the checkout, committed or not, with a pattern
  line; `git ls-files --others --ignored --exclude-from=.worktreeinclude` lists the file; not a
  symlink). Use git's own matcher, never a hand-written gitignore one: negation and folder patterns are
  where they differ.
- **That check runs on every status read, so it may run no code and never block.** `.worktreeinclude` is
  opened no-follow and non-blocking, must be a regular file of at most 64 KB, and is read once with a
  bound; git gets a private copy of those bytes, never the checkout's path, which could be swapped for a
  FIFO or device. git runs with `-c core.fsmonitor=false -c core.hooksPath=/dev/null`, since a
  repository's fsmonitor program would otherwise run while it reads the index. Anything else, and the
  warning stays.
- **Always dry run** (a setting, off by default) is applied in the server's `beginOne`: it forces
  `mode: "dry-run"` for every run, scheduled, by hand or from the CLI, before the host is asked. Nothing
  else changes: the host's gate still refuses a project with a dry run waiting (manual runs too), and an
  unapplied dry run still never counts as a dream. The overview carries it, so the page and `bb dream
  status` say it.
- **The model is saved only by its Save button, and the saved one is always shown.** bb's
  `experimental_ProviderModelPicker` changes its own selection, and calls `onChange`, when the saved model
  or reasoning level is not one the machine's Claude Code lists (on mount, on a rerender, on a machine
  change; the screenshot dev bb's stub lists no reasoning levels, so it shows Low), so what it shows is not
  always what is saved and its `onChange` cannot tell the user's pick from its own. `app/settings-section.tsx`
  shows the saved model id and reasoning level as text, keeps a picker selection that differs as a draft
  with a "Not saved" notice and a Save button, and calls `setChoices` from that button only. Saving from
  `onChange` would change the user's model just by opening the settings; hiding the saved value behind the
  picker would leave them unable to tell what dreams use.
- **The sidebar badge** (`app/waiting-badge.ts`, `experimental_useBadge`) counts waiting dry runs from
  the host's `waiting` read: the proposal folders' `proposal.json` files only, no memory or transcript.
  The app asks once, on every `DREAM_CHANGED` (every end of a run, apply and discard goes through the
  server, which publishes it) and after a reconnect; never on a timer, which would keep the dream
  machine's host worker awake for good. Proposals of projects bb no longer has are left out. The server
  also publishes `DREAM_CHANGED` when bb says the dream machine connected or went away (`bb.sdk.subscribe`,
  `host:changed`), since a window whose own link never dropped has no other way to learn that a remote
  machine is back. A machine that cannot be asked answers `reachable: false`, which is not a count of none:
  the badge keeps its count until the machine answers, but only for that same machine. The answer names
  the dream machine (`hostId`), and a count from another one (the user picked a machine that is offline)
  is dropped, since Dream cannot apply that machine's dry runs. The page's *Dry run pending* filter
  reads the same list through `useWaiting` (one module cache), not the overview's `pendingProposal`, so
  its count is always the badge's.
- **The page chooses its starting filter once per visit** (`app/use-project-filter.ts`): *Dry run pending*
  when a listed project has a dry run waiting, else all projects. It chooses when the list can first be shown
  (not while the route shows a dry run) and only once `useWaiting` is `settled`: the module cache can be out
  of date, and starting from it would show the wrong list. Until then the page says "Loading…". After that
  only two things change the filter: the owner, for good, or the last waiting dry run going away while the
  page's own *Dry run pending* is on. Set it while rendering, not in an effect, or the other list flashes.
- **Never dreamed means every session counts.** The last dream is the later of the lock's mtime (this
  plugin's dreams and native's) and `lastDreamAt` in the host state, which only an applied dry run (its
  start) or a real dream that did not fail sets, so a removed lock does not erase it. With neither, the
  project has never dreamed and nothing is left out, as native treats a missing lock. Never take the
  memory's newest `.md` as a baseline: Claude Code sessions write memory themselves, so it is only the
  last session that saved one, and hid nearly every session of real projects. A long backlog is bounded by
  `MAX_LISTED_SESSIONS` in the prompt instead. The newest `.md` (never the folder's mtime, which the
  lock's own coming and going changes) still drives the quiet-period check. Every gate reason says what
  it counts from.
- **The sweep** tries each project once per window, so a failing one cannot loop. It hands `begin` the
  window's end, which is checked again after `prepare` and before the spawn: a scan or a backup that
  runs past the end starts nothing, and a prepared run is ended (lock rolled back). A dream already
  running finishes.

## Off by default, and generic

- `scheduleEnabled` defaults to false. Never turn it on in a test bb or anyone's bb. Per-project switches
  default on, because the first dream of every project is a dry run that changes no memory.
- Nothing names a user, machine, path or project. Projects, checkouts and machines come from bb; the
  home folder, Claude Code's config folder and its environment overrides come from the dream machine.
- Data lives in the host data directory bb gives the plugin, not `~/.claude/dream-sweep/`: bb has a proper
  per-machine data folder, and the only writes in `~/.claude` are the memory itself and Claude Code's
  transcripts of dream threads.

## Testing against reality

Never dream a real project. A live check uses an isolated dev bb (root `AGENTS.md`) with a throwaway
repository whose tracked `.claude/settings.json` sets `autoMemoryDirectory` to a temp folder, so the
default `~/.claude/projects/<repo>/memory` is never created. Dream threads still write their transcripts
under `~/.claude/projects/`; delete the workspace folders you created when done. In the dev bb's first-run
screen, uncheck every project before *Continue*: importing real projects there would let its Dream
plugin see them.
