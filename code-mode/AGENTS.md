# code-mode — notes for agents

A per-thread choice to run a bb Claude Code thread in Claude Code's experimental Code Mode. New here,
not a Paseo port. The design came from a scout of the options (a plugin provider, a provider setting,
a global wrapper, get-bb); this is the one that works today with no bb change, no `bb-app env set` and
no restart. Read the repository's `AGENTS.md` first.

## How it works

- Claude Code takes the Code Mode opt-in for an Agent SDK session only from the `env` block of
  `--settings` (`CLAUDE_CODE_EXPERIMENTAL_CODE_MODE="1"`); a process variable is ignored, and bb's
  provider settings have no `env`. So a wrapper is needed.
- `bb.providers.experimental_contributeEnv("claude-code", resolve)` adds variables to bb's built-in
  Claude Code provider per command (start, resume, fork, turn), with `{ threadId, projectId, hostId }`.
  The bridge reads `BB_CLAUDE_CODE_EXECUTABLE` from that per-thread env, so returning the wrapper's
  path routes one thread through it (`server/policy.ts`, `resolveEnv`).
- The `message.dispatch` hook records the choice on a thread's first message (`server/policy.ts`,
  `dispatchHook`; the rules are `server/decide.ts`), from `bb code-mode spawn` (the thread's
  `originPluginId` is this plugin), the toolbar toggle for a thread the owner starts from the app, the
  project default for another thread a person starts, the spawned-threads setting, or the fork source.
  The record is this plugin's thread metadata (`shared/record.ts`).
- The app shows a record three ways from one keyed query (`app/thread-states.ts`, tag `thread:<id>`):
  the pill above a thread's composer (a bare composer `banners` entry, `app/thread-pill.tsx`), the row
  badge and the thread-menu line (`app/thread-ui.tsx`). Nothing polls: the record is written before the
  first launch and the server invalidates the tag.
- The New thread toolbar's `</>` toggle (`app/toggle.tsx`, `app/toggle-view.ts`) is the owner's own
  choice per project name, kept on the server (`server/toggle-store.ts`, tag `toggle`) because a plain
  Enter send carries no plugin data: the hook reads it. Until the owner clicks it in a project it shows
  and applies that project's default (`shared/choices.ts`, `toggleState`). It replaced 0.1.0's
  Send-menu rows, which are gone. Parts of the toggle, the pill, `bb code-mode spawn` (`server/spawn-command.ts`), the skill
  and the wrapper's extra `claude` paths are adapted from bb-plugin-claude-code-mode (MIT, © 2026
  JonniK); keep the credit in those files and the README.
- The host entry writes the wrapper into `<daemon data dir>/plugins/code-mode/host-data/` on each machine
  (`host/install.ts`): `bb-claude-code-mode`, a `/bin/sh` launcher, and `code-mode-wrapper.mjs`, run with
  the daemon's own Node (`process.execPath`; bb.app's is Electron's binary, hence
  `ELECTRON_RUN_AS_NODE=1` on that one command). The script prints a plan and the launcher `exec`s the
  real claude, so bb's signals and exit status reach claude unchanged. No Python.
- `wrapper/code-mode-wrapper.mjs` is the source; `host/wrapper.generated.ts` carries it into the host
  bundle (the plugin's folder is not reachable at run time). Run `npm run gen:wrapper` after editing it;
  a test fails while they differ.

## Invariants

- **A thread's answer never changes.** A session started in Code Mode can resume only in Code Mode, and
  bb keeps the executable it picked until the thread stops. The record is written once
  (`records.decideOnce`, serialized per thread) and never updated; the cache needs no invalidation.
  Never add a way to switch an existing thread.
- **Only the dispatch hook decides a new thread.** The resolver records only a fork (by its source); any
  other thread without a record gets nothing and nothing is written on it (`decideAtStart`). It can't
  tell whether that session already started (a thread begun while the plugin was off, steered after it
  came back: only `turn/completed` is easy to see) nor its model, so a fallback by the defaults could
  record an ordinary session as Code Mode (review pass 1, findings 2 and 3).
- **A fork inherits only if it can't have run without the plugin** (`inheritsFromSource`, review pass 2):
  made while this copy of the plugin was loaded (`loadedAt`; every launch then came through the
  resolver, which recorded it), or still `pending`. A fork made while the plugin was off may have run
  with the ordinary tools, and its event log can't tell (it is a copy of its source's), so it gets
  nothing, now and later. A fork made just before a reload and launched after it is treated the same.
- **The resolver must be fast and must not throw.** bb gives it five seconds and contributes nothing on an
  error or timeout, which breaks a Code Mode thread's resume. It answers from memory after the first
  read; a machine's wrapper path is kept in memory and kv and re-checked in the background
  (`server/wrappers.ts`); only a never-checked machine waits, for at most three seconds.
- **Routing and readiness differ** (`server/wrappers.ts`). `pathFor` routes a thread already in Code Mode
  and accepts a path saved by an earlier load, even after a failed check. `readiness`, which a new "on"
  record needs, requires a successful check on this load with no later failure; a failed check takes the
  confirmation back.
- **"Send now" on a queued message skips every dispatch hook.** A thread whose choice was already
  recorded keeps it: a first message queued behind another plugin's wait was decided on its first
  dispatch pass, and Send now still routes it by that record. Only a first launch with no recorded choice
  (a first message that never passed the hook, such as a scheduled one sent now) starts without Code Mode
  and stays so.
- **Project switches are keyed by project name, not id** (`shared/config.ts`, the owner's choice): bb
  often has one project per machine, or two checkouts, under one name, and they share one switch, which
  a project added later with that name follows. The hook reads the name from its context
  (`ctx.project.name`); the resolver's fallback looks it up (`projects.get`). A pre-release build stored
  switches by id; `server/config-store.ts` turns those into names on the first read. Renaming a project
  moves it to the other name's switch.
- **Select all on Machines turns on only machines whose wrapper check passes** (`app/select-all.ts`), so
  it never quietly turns on one where Code Mode can't start; the rest stay off with their reason shown.
- **A thread is recorded as Code Mode only where the wrapper is ready** (`requireWrapper` in
  `server/decide.ts`): `bb code-mode spawn` is refused with the machine's name and the reason, any
  other thread is left off. A record without the wrapper would start with the ordinary tools.
- **The toggle reads the composer's pickers.** `selection.projectId` (or the new-thread scope's) names
  the project, `selection.environment` the machine (`host` or `provider` environments; checked live,
  "Project checkout" included); the switches, the choices and the machines' wrapper statuses
  (`hosts.status`, tag `hosts`) come from tagged queries.
- **No host call from the factory.** bb refuses host calls while a plugin loads ("host plugin calls are
  unavailable during factory registration"). The load-time wrapper check once ran from the factory, failed
  on every machine, and was kept as each machine's status, so after any reload Code Mode looked unavailable
  on a machine that was on. The checks run in the `machine-checks` background service
  (`server/machine-checks.ts`), which also re-checks machines that are on but not ready every five
  minutes. `server.test.ts`'s fake refuses host calls while loading.
- **The machine switch gates new decisions only.** A Code Mode thread keeps getting the wrapper after its
  machine is turned off; the wrapper is written on demand.
- **The dispatch hook runs under bb's server-wide dispatch lock**: no slow work there. Config is cached in
  memory (`server/config-store.ts`), settings through `onChange`.
- **The model guard** refuses, on every message to a Code Mode thread, a model `shared/model.ts` knows
  can't run Code Mode; an id it can't parse (an alias) goes through, for Claude Code to decide.
- **The wrapper never logs arguments or environment values**; prompts and tokens live there. The one
  exception is the model id, parsed out of `--model` and logged only when it is a plain id.
- **The toolbar toggle shows what the next thread will do** (owner feedback on #138). Its state is the
  owner's choice for the selected project, else (a pre-release build's one switch for every project was
  on) on, else that project's default; the tooltip says which, and what a click does. A click flips and
  stores the choice for that project name only; it never changes the project's default switch, so agent
  and plugin threads keep following the default and the spawned-threads setting. It applies only to a
  thread a person starts from the app (`origin: "app"`, not spawned). Where it can't apply (another
  agent, a model without Code Mode, a machine that is off or not ready) it shows **off, faded and
  disabled** (`aria-disabled`, so the tooltip with the reason still shows), and the thread starts
  without Code Mode; the send is not refused.
- **A toggle click and a send can't cross** (review pass 1). While a click is being saved the button
  shows the choice being saved and holds the composer (`useComposerHold`): `setInputLock` stops typing and
  Enter, but not bb's Send button or Send-options menu (checked live, bb 0.50.1), so the hold also swallows
  pointer, click, key and submit events aimed at the composer's form, in the capture phase, until the
  save and the refresh end, fail, or the button unmounts. On the server `toggle.get` waits for pending
  writes, so the dispatch hook never reads a choice older than a click that reached it first. The
  choices a successful `toggle.set` answers with are shown at once and stand until the query brings
  different data, so a refresh that fails after a confirmed save never puts the old choice back; only a
  failed `toggle.set` does (review pass 2).
- **The toggle follows a renamed project**: it re-reads project names on `project:changed`, so display,
  click and dispatch use the same, current name. `toggle.set` refuses plugin callers
  (`experimental_caller.kind === "plugin"`): the choice is the owner's own. The tooltip is bb's own (`components/ui/tooltip.tsx`, the
  `@bb` registry copy project-actions vendors), on hover and keyboard focus: a native `title` did not
  show in the owner's bb app at all (#138), so don't go back to it. It is always shown, with no setting to hide it.
- **`bb code-mode spawn` is an explicit choice.** Before spawning it checks the model and, where it can
  name the machine (`--environment`, `--new-environment`), the machine switch and the wrapper's
  readiness. With the project's default environment the dispatch hook refuses instead: bb 0.50.1 then
  fails `threads.spawn` with "HTTP 409: <the hook's message>" and keeps no thread (checked live). It
  never forces a thread onto the bb server's machine.

## What the live run showed (bb 0.50.1, Claude Code 2.1.332)

- 0.2.0 (28 Nov 2026): **Haiku 5.5 runs Code Mode.** A thread started with `bb code-mode spawn --model
  claude-haiku-5-5` had `repl-mode: true` and `REPL` calls; stopped and sent a follow-up, it resumed in a
  new process in Code Mode with `REPL` calls again. The toggle started a thread from a plain Enter send,
  and the pill showed on both. The composer toolbar, toggle included, was drawn at a 420 px-wide window
  too (the other plugin's docs say compact layouts hide it), which is why the toggle could replace the
  Send-menu rows.
- A thread started on a machine that was not turned on failed with "fetch failed" in the owner's bb (log:
  the server's `thread.start` live host command came back `ok: false` from that machine's daemon, which
  bb reports as a 502). The plugin had recorded the thread off and handed bb nothing for it, and makes no
  host call for a machine that is off, so it played no part; `server.test.ts` checks both.

- 0.1.0: a thread sent with "Send in Code Mode": `repl-mode: true` in its transcript and `REPL` calls; an ordinary
  thread in the same project never touched the wrapper. Stop and a follow-up resumed in Code Mode; the
  model guard refused `claude-opus-5` with its message.
- **A fork's transcript has no Code Mode marker.** bb forks through the Agent SDK, which copies the
  conversation (REPL calls included) and later adds a `derived-from` entry, but no `repl-mode` entry, and
  the first launch sees neither. With the flag set, Claude Code turns Code Mode on for such a session. So
  the wrapper adds the flag to every resumed session except one whose last marker says `replMode: false`.
  An earlier rule ("no marker means it started without Code Mode") left forks on ordinary tools.
- Context-breakdown probes (`--resume … --fork-session --no-session-persistence`) also launch through the
  wrapper; expect one or two extra log lines per turn.

## Testing

- `npm test`: the rules (`server/decide.test.ts`, `shared/model.test.ts`), the sticky record, the wrapper
  paths, the server through the SDK's fake host (`server.test.ts`: hook and resolver together, forks,
  host opt-in, the fallback, reloads), the wrapper's decisions and the launcher run for real through
  `/bin/sh` with a fake claude (`host/wrapper.test.ts`), and the app's pieces.
- `shots/shots.mjs` (run from `tools/shots`) takes the toolbar toggle and the settings page. The screenshot
  dev bb's Claude Code is a stub, so `docs/screenshots/thread-menu.png`, the pill images and
  `toggle-to-pill.gif` came from a
  dev bb running the real Claude Code instead (its own data dir and ports, started under `env -i`: a
  Claude Code session's own `CLAUDE_CODE_*` variables make Code Mode refuse). Such a run writes
  transcripts into `~/.claude/projects/<scratch folder>` and `~/.claude/session-env/<session id>`; delete
  them afterwards.
