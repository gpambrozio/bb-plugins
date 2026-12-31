# AGENTS.md

This file provides guidance to coding agents working in this repository.

Plugins for [bb](https://getbb.app), one self-contained folder per plugin. They are ports of the
six Paseo plugins in [`gpambrozio/paseo-plugins`](https://github.com/gpambrozio/paseo-plugins) —
`skills`, `github-board`, `launchd-jobs`, `herald`, `model-pricing` and `firstmate` — each tracked
by its own issue in this repository. Plugin code is full-trust and unsandboxed: the server half runs
**inside the bb server's own process**, and the app half runs inside the bb app.

Each plugin pins `@get-bb/plugin-sdk` exactly, at the oldest SDK whose API it uses; its
`package.json` (`devDependencies` and `engines`) is the record, not this file. CI builds every plugin
with one bb, the one that ships the newest pin (`BB_VERSION` in `.github/actions/setup-bb/action.yml`):
a newer bb builds a plugin pinned to an older SDK. Re-pin a plugin only when it needs a newer API (see
`engines` below), and move CI's bb when the newest pin moves. This file was written against bb 0.44.0
and SDK 0.5.29 and re-checked at each release since; a point that names a bb version was observed
there and still holds unless it says otherwise. When the two disagree with this file, the installed
SDK wins — its declarations are the contract, and `bb guide plugins` is the prose. Fix this file when
you find the drift.

## Porting, not transliterating

The Paseo source is the specification of *behaviour*, not of shape. Read the plugin's
`AGENTS.md` and `README.md` in `paseo-plugins` before starting — those files record the invariants
that were paid for, and most of them still hold. Then drop anything that only existed to work
around Paseo:

- Hermes eval quirks (`for…of` closures, async arrows) — the bb app is web React, not React Native.
- `server/host-imports.test.ts` and `server/sdk-types.ts` — Paseo packaging guards.
- `server/data-dir.ts` and every legacy-location migration — nothing here has an old location.
- Module-scope and `globalThis` caches that survived Paseo surface unmounts and reconnects — re-check
  whether bb's panel lifecycle needs them before copying them.
- Work-arounds for missing Paseo APIs (hard-deleting helper agents through the CLI, raw daemon
  session frames). bb may have the API; look before porting the hack.

Before porting a feature, check whether bb already ships it. bb has built-in plugins for
automations (scheduled agent and script runs), push notifications, ask-user-question and
parent/child thread supervision, and its own skill management (`bb skill`, `bb.sdk.skills`, Settings →
Skills). Duplicating a built-in is a decision to record in the issue, not a default.

Carry the pure logic across with its tests. Most of each Paseo plugin's `server/` and `shared/` is
plain Node and moves unchanged; the Paseo-coupled part is the entry wiring, the host API calls and
all of the UI.

## Repository layout

There is no workspace root. Each plugin folder is an independent npm package with its own
`package.json`, `node_modules`, lockfile and `tsconfig.json`. Nothing is hoisted, and there is no
root `package.json`. Every command below runs from inside a plugin folder.

Each folder is named after the plugin id. `.bb/plugins.json` at the repo root is the collection
manifest bb reads to install one plugin out of this repository; add an entry for each plugin as it
lands:

```json
{
  "$schema": "https://getbb.app/schemas/plugins.schema.json",
  "schemaVersion": 1,
  "name": "gpambrozio-bb-plugins",
  "plugins": [{ "name": "herald", "source": "./herald" }]
}
```

Sources must start with `./`; unknown fields, duplicates and the repo root are rejected. The file
is an index only — identity and entry points stay in each plugin's own `package.json`. Do not create
it with an empty `plugins` array before the first plugin exists.

CI and the release workflow read their plugin list from the same file, so listing a plugin there is
all it takes to check and release it; the consistency check fails a plugin folder that is not
listed. See *CI and releases*.

## Starting a plugin

```bash
cd ~/repositories/bb-plugins
bb plugin new <id>          # scaffolds ./bb-plugin-<id>; rename the folder to <id>
```

Then set the package name to `@gpambrozio/bb-plugin-<id>`. **The plugin id is the package name's
last segment minus `bb-plugin-`**, so the scope costs nothing, and the id is the Paseo one unless it is
taken. Check both places before you scaffold: `bb plugin list` shows the built-ins (an install over a
reserved id is refused), and `bb plugin publish --check` in the new folder reports an id another
marketplace source holds (`id-claimed`) or bb reserves (`id-reserved`) (see *Listing in the BB Community
marketplace*). The FirstMate port is `firstmate-crew` for that reason.

The scaffold ships a todo-list example (`server.ts`, `app.tsx`, `skills/example-todos/`). Delete the
example before writing anything. If the plugin has no UI, remove `bb.app` from the manifest and the
frontend files with it.

## The manifest is `package.json`

There is no separate manifest file. The `bb` key carries it:

```json
"engines": { "bb": ">=0.45", "bbPluginSdk": ">=0.6.15" },
"bb": {
  "name": "Herald",
  "description": "Store-card text, about 140 characters",
  "branding": { "icon": "Megaphone" },
  "server": "./server.ts",
  "app": "./app.tsx"
}
```

- Required: `name`, `description`, `branding` (an `icon` or `logo.light`), `server`.
- Optional: `app` (frontend entry), `host` (a Node entry run by enrolled host daemons — see below),
  `skills` (default `skills/`; every directory with a `SKILL.md` becomes a skill imported into agent
  threads), `themes`.
- `icon` is a name from bb's own icon set, not Lucide's (see **Icon names are bb's own set** under
  *App*). An unknown name falls back to a default icon rather than failing the load, so a typo is
  silent — check the name against `herald/app/testing/bb-icon-names.ts`.
- Declare only what the plugin implements.
- `engines` is the oldest bb the plugin runs on, not the SDK it is typed against. An older bb builds a
  plugin pinned to a newer SDK and only warns ("This plugin pins @get-bb/plugin-sdk 0.6.15; this bb's
  SDK is 0.5.29"), so a re-pin alone raises nothing. Raise `engines.bb` and `engines.bbPluginSdk` when
  the plugin starts calling an API the older bb lacks (`skills` needs `composer.replace`, so it asks for
  bb 0.45), and make that a minor version: installs on the older bb stop at the previous one.

`PLUGIN_OVERVIEW.md` beside `package.json` is the long store listing (under 4000 characters, no
leading `#` title, no raw HTML, images or tables). Two more top-level keys feed only the marketplace
listing and are ignored when bb loads the plugin: `keywords` (its search tags) and `bbMarketplace`
(`category`, `secondaryCategories`, `screenshots`). See *Listing in the BB Community marketplace*.

## Commands

```bash
npm install --include=dev
npx tsc --noEmit                 # typecheck
bb plugin build                  # dist/ bundles; talks to no server
bb plugin install path:$PWD --yes  # once, into the running bb; --yes when nothing can answer the prompt
bb plugin dev                    # watch, rebuild, reload (plugin must be installed)
bb plugin reload <id>            # by hand
bb plugin logs <id> -f
bb plugin list                   # status, services, schedules, handler timings
bb plugin rpc list <id>          # and `inspect`, `call <id> <method> --input-file`; list and inspect show
                                 # only methods registered with `experimental_discoverable`, `call` reaches all;
                                 # without --input-file `call` sends null, so pass a file holding `{}`
bb plugin types                  # repin the SDK to the running bb; --check in CI
```

`bb plugin types` writes the *running* bb's SDK version, so on a machine whose bb is older than CI's it
moves the pin backwards. Re-pin with `npm install --save-exact -D @get-bb/plugin-sdk@<version>` there.

- **`~/.npm` on this machine has root-owned files**, so a plain `npm install` fails. Pass
  `--cache "$TMPDIR/npm-cache"` rather than fixing permissions from an agent; for `npx shadcn add`,
  set `npm_config_cache="$TMPDIR/npm-cache"` instead.
- **npm 12 blocks install scripts**, so `better-sqlite3` (the fake host's `bb.storage.database()`) installs
  without its native binding and tests that open the database fail with "Could not locate the bindings
  file". Run `npx prebuild-install` inside `node_modules/better-sqlite3` once; npm 11, CI's, runs it.
- **The scaffold has no test runner.** Add vitest per plugin (the Paseo tests are vitest and port
  directly) and a `"test": "vitest run"` script. The SDK ships harnesses:
  `@get-bb/plugin-sdk/testing` (`createFakePluginHost()` → `{ bb, harness }`, event and thread
  fixtures, `experimental_scanPublicSdkOnly` for the import boundary, `experimental_makePanelController`
  for a full panel controller mock — SDK 0.6.104 added required `getTabs`, `selectTab` and `closeTab`;
  `harness.behavior.callRpc(method, input, { signal })` aborts a handler's `experimental_signal`),
  `@get-bb/plugin-sdk/testing/app` (`loadPluginApp`, `renderSlot`; needs jsdom and Testing Library),
  and `@get-bb/plugin-sdk/testing/host`. `loadPluginApp` captures slots and composer customizations
  but not `app.commands` registrations; run the definition's `setup` against a stub builder to test
  those (`skills/app/app.test.tsx`).
- The first `bb plugin build` on a machine downloads a pinned esbuild and Tailwind into
  `<dataDir>/plugins/toolchain-*/`. The `bb` CLI from the npm package `bb-app` builds without a
  running bb; this repository's CI installs it globally at one pinned version
  (`.github/actions/setup-bb`) rather than as a devDependency of every plugin.
- **Inside a bb thread, every `bb` is the live one.** bb sets `BB_CLI` in a thread's environment, and
  any `bb` entrypoint — one installed from npm into a temp folder included — re-execs that binary. To
  build with another version (CI's `bb-app`, say), unset it: `env -u BB_CLI ./node_modules/.bin/bb
  plugin build`. Check with `bb --version`; the SDK warning a build prints names the version that ran.
- **A failed reload keeps the previous instance running** and `bb plugin reload` exits 1 — the
  opposite of Paseo. Read the exit code and the logs; "it still works" does not mean the new code
  loaded. The new instance loads *before* the old one is disposed (the SDK's fake host does the same),
  so a storage write the old one had queued may not have landed when the new one reads. Until the old one's
  dispose ends, bb hands it the thread events and the new one gets none; a plugin being disabled or removed
  stops getting them first, before bb waits for its host workers and then runs its dispose hooks. Either way its
  SDK calls work until dispose ends, then throw (bb 0.52). A plugin can ask whether it still gets events by
  calling an RPC of its own, which fails once bb has let it go (`herald/server/hooks.ts`, `tellPhone`). `herald`
  re-reads storage when the old instance signals it has drained (`herald/server/reload-signal.ts`).
- **Settings changes do not reload the plugin.** Subscribe with `onChange`.
- `bb plugin remove` deletes the plugin's settings, secrets and schedules. To move a local plugin,
  install the new path instead.
- Never restart the bb server; it runs the user's threads.
- **A dev bb for live checks** runs beside the user's, with its own data and ports, from the launcher
  inside the app bundle: `env -u BB_CLI -u BB_SERVER_URL -u BB_THREAD_ID -u BB_PROJECT_ID -u BB_ENVIRONMENT_ID
  -u BB_HOST_DAEMON_PORT -u BB_THREAD_STORAGE node /Applications/bb.app/Contents/Resources/app.asar.unpacked/node_modules/bb-app/dist/bb-app.js
  --data-dir "$TMPDIR/bbdev/data" --server-port 48886 --host-daemon-port 48887 --no-in-app-updates --bundled`
  (keep the data dir short: it holds sockets, and check both ports are free first: with another agent's dev bb
  on them the start fails, and every CLI call after it changes that bb instead). Point a CLI at it with the same `env -u …` plus
  `BB_SERVER_URL=http://127.0.0.1:48886 BB_HOST_DAEMON_PORT=48887 BB_DATA_DIR=…` and
  `node …/bb-app/host-daemon/dist/bb`. Install, reload and spawn threads there, never in the user's bb. Its
  web app is at the server URL (first load shows a setup screen with *Skip setup*); `playwright-core` with
  a cached Chromium drives it headlessly. `learning-exercises/AGENTS.md` and its spike notes used it.

## Architecture

### Server — `server.ts`

```ts
import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";

export const rpcContract = defineRpcContract({ /* method: { input, output } zod */ });

export default async function plugin(bb: BbPluginApi) {
  bb.rpc.register(rpcContract, handlers);
}
```

It runs in-process in the bb server — a busy loop or an unhandled rejection is the server's problem,
not a subprocess's. The surface a port uses most:

| Need | API |
| --- | --- |
| Client ⇄ server calls | `bb.rpc.register(contract, handlers)`; input *and* output are zod-validated, results must be plain JSON. A handler's second argument is its context: `experimental_caller`, and from bb 0.48.1 (SDK 0.6.96) `experimental_signal`, which aborts when the caller's HTTP request disconnects or this copy of the plugin is reloaded, disabled or removed. It is typed as always there but missing on older bb, so read `ctx?.experimental_signal` and pass it down to `gh`, `callRpc` and `fetch` (`github-board/server/service.ts`). A load it cut short must not fill a cache. `callRpc`'s `signal` ends only the caller's wait: bb 0.48.1's Git `patches` and PR Status `pullRequests` handlers ignore theirs and finish (`diff-review/AGENTS.md`). The app's `useRpc().call` takes no signal. A contract's `invalidates` is retired (bb 0.48.1 warns at build): give reads `tags` and call `bb.rpc.experimental_invalidate(tags)` where the data changes (`firstmate-crew/shared/contract.ts`) |
| Push to the app | `bb.realtime.publish(channel, payload)` — broadcast, not persisted; the app re-fetches on reconnect |
| Long-running work | `bb.background.service(name, { start(signal) })` — sleeps must wake on abort or reload reports "degraded" |
| Cron | `bb.background.schedule(name, "m h dom mon dow", fn)` — server-local time, only while loaded |
| React to threads | `bb.events.on("thread.idle" \| "thread.failed" \| "interaction.pending" \| …, handler)` — observe only. bb 0.51's `experimental_thread.settled` is one event for every way a thread's work ends (`completed`, `failed`, `cancelled`, `archived`, `deleted`); don't listen to it beside the events it stands for, or each lands twice (`firstmate-crew/server.ts`). There is no event for an interaction being *answered*: `bb.sdk.subscribe({ event: "thread:changed", callback })` tells of it, with `interactions-changed` among its `changes` (`firstmate-crew/server.ts`, `holdWaiting`), or read `threads.interactions.get`, or `hasPendingInteraction` from `experimental_useSidebarThreads` in the app |
| Gate a send | `bb.experimental_hooks.on("message.dispatch", …)` — fails closed, 10 s limit; runs for every message in bb, bb's own notices included (`initiator: "system"`), and a `reject` shows its `message` to the sender. An explicit Send now on a queued message and an edited message's re-send bypass every hook, and the re-send records no `client/turn/requested` event; that event's `initiator` says who asked for each other turn. A retry of a failed turn (`threads.retry`, bb's own retry policies) is `initiator: "system"` like bb's notices (bb 0.52): its request carries `retryOfRequestId` and `retryAttempt`, and its queued row `payload.kind: "retry"`, which tell it apart (`firstmate-crew/server/handover.ts`, `restart.ts`, `bb-ports.ts`) |
| Settings | `bb.settings.define({...})` → `get()`, `experimental_set()`, `onChange()`; the host renders the form; `secret: true` never reaches the app |
| Storage | `bb.storage.kv` (JSON, 256 KB per value) or `bb.storage.database()` (own SQLite) with append-only `bb.storage.migrate` |
| bb itself | `bb.sdk` — threads (`spawn`, `send`, `list`, `timeline`, `stop`, `archive`, `delete`, plugin metadata), projects, environments, hosts, files, terminals, providers, skills |
| A CLI | `bb.cli.register` / `defineCli` — one registration per plugin; output capped at 32 MiB (1 MiB before bb 0.48); `ctx.signal` aborts when the caller goes and, from bb 0.48.1, when this copy of the plugin is disposed |
| Notify the user | bb's bundled `push-notifications` plugin (bb 0.48.1): `bb.sdk.plugins.callRpc({ pluginId: "push-notifications", method: "notifications.send", input: { title, body?, threadId? } })` answers `{ ok, channels }`; `bb push-notifications send --title … [--thread …]` from a shell. The user can turn the plugin off, so a failed call is expected |
| Agent tools and instructions | `bb.agents.registerTool`, `bb.agents.configure`, `bb.agents.contributeInstructions` — apply from the next provider session start, never mid-session |
| Cleanup | `bb.onDispose(fn)` (LIFO); dispose every service, listener and resource |

Use `bb.sdk` from handlers and services, not the factory body.

What a port only learns by running it:

- **A dependency can build and still fail to load.** esbuild takes a package's `main`; when that is a
  UMD build with lazy `require("./…")` calls (jsonc-parser 3), `bb plugin build` succeeds and the server
  then fails to load with "Cannot find module". `bb plugin list` shows the error; import the package's
  ESM entry instead (`project-actions/shared/actions-file.ts`).
- **The server cannot find its own folder.** `bb plugin build` compiles the entry into bb's cache, so
  nothing at run time names the plugin's directory, and a `templates/` or `data/` folder beside
  `server.ts` is unreachable. Ship such data through a generated module (a script writes the files
  into a checked-in `.ts` file, a test fails when the two differ), as `firstmate-crew` does.
- **A plugin WebSocket has no `bufferedAmount`.** `bb.http.experimental_websocket`'s socket offers
  `send`, `close` and `readyState` only, so the server cannot tell that a client is falling behind; a
  route that streams needs the client to acknowledge what it received (`screen-sharing/app/flow.ts`). A route
  carries sound well enough for a conversation (binary frames both ways; a message and back took 111 to 150 ms
  through bb Connect, 250 ms at times), but a lead counted against the client's reports is short by a whole
  round trip: the report is one way old and the data takes one way back (`voice-pilot/server/session/relay.ts`).
  With `auth: "local"` a page of another origin is refused for its Origin, a bb Connect port share included.
  The fake host closes route sockets with 1012 before running dispose hooks, as bb does.
- **`bb.storage.kv` is 256 KB per value.** A queue or a log that can outgrow that belongs in a file
  beside the data it describes, or in `bb.storage.database()`.
- **A plugin CLI command knows its caller.** `run(input, ctx)` gets the calling thread and project
  (`ctx.threadId`, `ctx.projectId`, from the caller's `BB_THREAD_ID` and `BB_PROJECT_ID`) and its
  `cwd`. The thread id is only what the caller's environment says, so treat it as a claim, not an
  identity. An option declared `stdin: true` is also accepted as `--<name>-stdin`: the caller's `bb`
  reads it from stdin on the caller's machine, but in bb 0.44 only as exactly one non-empty line of at
  most 16 KiB, and the multi-line `--stdin` that `bb guide plugins` describes is not in 0.44's CLI. For
  arbitrary text, send it base64-encoded through `--<name>-stdin` and decode it with a size cap
  (`firstmate-crew`'s `tell --message-base64`), rather than having the server read a file by path.
- **A dispatch hook's refusal fails the spawn.** When a `message.dispatch` hook rejects a spawned thread's
  first message, `bb.sdk.threads.spawn` rejects with "HTTP 409: <the hook's message>" and bb keeps no
  thread (bb 0.50.1), so a plugin command that spawns can pass the hook's reason straight on
  (`code-mode/server/spawn-command.ts`).
- **A thread spawn into a host workspace needs a `hostId`.** The SDK type marks it optional, bb 0.44
  answers `hostId is required unless workspace.type is personal`. Take the server's own machine from
  `bb.sdk.system.config().primaryHostId`, or the host of the project's checkout.
- **`bb.sdk.projects.list()` leaves out the personal project** unless called with
  `{ includePersonal: true }`. Every bb has one (`proj_personal`); it is where a thread that needs no
  checkout can run (`workspace: { type: "personal" }`).
- **A project knows its `origin`.** `bb.sdk.projects.list()` carries `gitRemoteUrl` (any spelling:
  scp, https, with or without `.git`; null when there is none), so matching a repository to a project
  needs no `git` call. The same repository is often a separate project per machine, so expect several.
- **A thread's machine and directory are its environment's.** `threads.get` gives `providerId` and
  `environmentId`; `environments.get` gives `hostId` and `path`. An archived thread's environment is
  `destroyed`, with a null `path`. A thread in a worktree runs somewhere other than the project's
  checkout, so anything keyed on the checkout's path (Claude Code's project-scoped plugins, for one)
  has to map the worktree back to its main checkout (`skills/host/resolve/repo-root.ts`). In a
  worktree `.git` is a file (`gitdir: …`), so `<path>/.git/info/…` fails with ENOTDIR; through
  `files.read` alone, follow the gitfile and its git dir's `commondir`, as `git rev-parse --git-path`
  does (`diff-review/server/diff.ts`, `gitInfoParent`).
- **A shell on any machine is `bb.sdk.terminals`, and drawing it is the plugin's job.** `create` with
  `scope: { kind: "host_path", hostId, cwd: null }` starts a persistent PTY in that machine's home
  folder, run by its host daemon and buffered by bb (it survives the app and the page). The SDK has no
  terminal view: `useBbNavigate().experimental_openTerminal` shows one in bb's own terminal panel — from
  a plugin page, any terminal in the App panel beside it; from a thread surface (its header included,
  bb 0.49), only that thread's terminals (`scope: { kind: "thread" }`), in its side panel — and the stream
  a custom view needs is bb's undocumented `/ws/terminals/<id>` socket (`terminals/app/connection.ts` has
  its bb 0.48.1 protocol). `start: { mode: "command" }` runs `$SHELL -lc <command>` and the terminal ends
  with it; `openTerminal` refuses an exited terminal and `terminals.list` leaves exited ones out, so a
  quick command is gone before it can be shown. `mode: "argv"` with a wrapper that waits keeps it
  (`project-actions/server/command.ts`). From bb 0.52.1 terminals are a bundled plugin (`bb--terminals`, no
  sidebar page) the user can turn off; `create` then fails with "HTTP 501: Terminals are off. Turn on the
  Terminals plugin to use them.", so show that error.
- **A `threads.get` row is not a `threads.list` row.** Only list rows carry `queuedWork`,
  `hasPendingInteraction` and the `activity` counts; a get row has `queuedMessageCount` and
  `activeBackgroundAgentCount` instead, and neither says whether an interaction is pending (read
  `threads.interactions.list`). Both carry `runtime.displayStatus`, which adds "waiting-for-host" to `status`.
- **A message link is a `messageSeq`** (bb 0.51): `navigate.toThread(threadId, { messageSeq })` opens the thread
  at that message, scrolled and highlighted, as a message link does. Timeline conversation rows carry it
  (`threads.timeline`, none before bb 0.51), as does message metadata's `message.messageSeq`; a reply still
  streaming reports its latest update's, so keep only a finished message's. bb 0.47–0.50's `toThread` reads
  only `split`, so the option is ignored there (`herald/server/open-at.ts`, `herald/app/open-thread.ts`).
- **`threads.list` needs a `limit` from SDK 0.6.216** (bb 0.51; the server still answers every row without
  one, so it is a typing change). Page with `offset` until a page comes back shorter than its `limit`
  (`firstmate-crew/server/bb-ports.ts`); `bb thread list` itself stops at 200 rows unless given
  `--limit` or `--offset`.
- **A thread can change parents, and archiving takes its children** (bb 0.52). `threads.update({ threadId,
  parentThreadId })` re-parents a thread: bb tells the new parent "@thread:X is now a child of this
  thread" and the old one that it no longer is, and the child's later notices go to the new parent.
  `threads.archive` archives, hidden ones included, a thread's children, the threads whose lifecycle it owns
  (`lifecycleOwnerThreadId`: bb's side chats set it, for one; a re-parent does not change it and
  `threads.update` cannot) and its hidden forks (`sourceThreadId`), and so on down, through archived
  threads too (a live thread under an archived child goes). `threads.experimental_listCascade({ threadIds,
  action: "archive" })` lists only the visible ones, and no list filter names a lifecycle owner, so read
  every live thread with `includeHidden: true`, follow the three links up from each row, and read a linked
  thread that is not live with `threads.get` for its own links (`firstmate-crew/server/bb-ports.ts`,
  `dependents`). An active thread archived keeps running for bb's 30-second undo window, and `threads.get`
  still answers it (with `archivedAt`), so check its `status` rather than its absence; stop it first. A
  thread spawned while a dispatch hook holds its first message stays `pending` with nothing provisioned: a
  stop leaves it so, and archived, its queue is never sent. A scan over `threads.list` pages can shift when
  a thread is archived meanwhile, so a row it misses may come back only from `threads.get`. bb
  queues its own notices to a thread (a child moved off or finished) beside what people send:
  `threads.queuedMessages.list` rows say which by `initiator` (`"system"` for bb's own).
- **`threads.clearContext` is not a new thread.** It ends the thread's process (bb 0.52: the next turn
  starts a new provider session on the current CLI) but keeps the thread's model, reasoning, environment
  and anything a plugin decided once for it, such as Code Mode, which the code-mode plugin decides on a
  thread's first message only. For a fresh session in every respect, spawn a new thread.
- **A thread's side-panel tabs are stored with it.** `threads.tabs.get({ threadId })` gives `{ revision,
  tabs }` and `threads.tabs.update({ threadId, expectedRevision, tabs })` replaces them (`bb thread tabs
  show|set`); copied to another thread, they show there when its panel opens. Some name a thread
  (`host-file-preview`, a terminal's target), so rewrite those. Whether the panel is open and which tab
  is selected are each window's own, not stored (`firstmate-crew/server/tab-carry.ts`). A window can miss
  them, though (bb 0.52): it reads a thread's stored tabs once when the thread opens, and a read that lands
  while the window is still syncing tabs of its own (the FirstMate tab just opened, say) is dropped. The
  panel keeps only what the window opened until a later change to the stored tabs makes it read again. A
  fresh load showed this with no plugin installed, and a slow link (bb Connect) makes it likely. To be sure
  a window shows stored files, open them in it with `experimental_openFilePreview` (same file, same tab),
  as `firstmate-crew/app/stored-files.ts` does. bb 0.52's panel keys a stored tab by its `id`, which names
  the file's place: `workspace-file-preview:<path>:<env>`, `host-file-preview:<path>:host:<hostId>` or, for a
  machine file opened in a thread with an environment, `…:thread:<thread>:environment:<env>` with no
  `hostId` (each part percent-encoded), and `thread-storage-file-preview:<path>:thread:<thread>`. A plugin's
  tab is `plugin-panel:<pluginId:actionId:paramsJson, encoded as one part>:none`; one a plugin's file opener shows has
  `paramsJson` `{ path, source }`, its `source` naming the thread it was opened in. So a copied machine file
  or file-opener tab needs its id re-keyed, and the preview opens a thread's storage files only in that
  thread (`firstmate-crew/server/tab-carry.ts`).
- **A thread event page is at most 100 rows.** `bb.sdk.threads.events.list` with a `limit` over 100 fails
  with "HTTP 400: Thread event limit cannot exceed 100" (bb 0.48.1, `THREAD_EVENT_LIST_PAGE_SIZE`); the
  typings take any string. Page with `beforeSeq` (newest first) or `afterSeq`, and make a test fake refuse
  more, as `learning-exercises/server/testing/event-log.ts` does: its first build read nothing live.
- **When a turn ended is in the thread's event log.** `bb.sdk.threads.events.list({ threadId, types:
  ["turn/completed"], order: "desc", limit: "1" })` gives the last one, with `createdAt` in epoch
  milliseconds; `threads.context` gives context usage, which may be marked `estimated` (a live Claude Code thread's was in bb 0.46.1). A
  compaction (`threads.compact`) is a turn of its own. Up to bb 0.48 a child's compaction turn notified its
  parent like any other; bb 0.49 no longer does (get-bb/bb#7028). From bb 0.49 (get-bb/bb#6893) `thread.idle`'s
  `lastAssistantText` and `threads.output` are the latest turn's reply only, so a turn that wrote nothing
  (a compaction, a turn stopped first) has none: an earlier reply is the last root `agentMessage` item
  (no `parentToolCallId`) in `threads.events.list` (`firstmate-crew/server/fleet.ts`, `ReportCache`).
- **`bb.status.needsConfiguration(message)` lasts until the next load.** Fixing the cause does not
  clear it; tell the user to `bb plugin reload <id>`.
- **The server's PATH may lack Homebrew.** The server takes the login shell's PATH, but keeps the one
  it was started with when that lookup fails; try `/opt/homebrew/bin` and `/usr/local/bin` by path
  for a tool such as `gh`, as bb's built-in GitHub plugin does. bb 0.48's `@get-bb/plugin-sdk/process`
  (`experimental_execHostFile` and friends) is the resolver bb itself uses (login-shell PATH, mise,
  asdf, Volta, Homebrew); it is a server subpath, so the SDK becomes a real dependency.
- **bb 0.48 moved every git read into its bundled Git plugin.** `bb.sdk.environments.status` / `diff*`
  left the typings and run as adapters over `bb.sdk.plugins.callRpc({ pluginId: "bb--git", … })`
  (`workspaceStatus`, `files`, `patches` keyed by path and revision, `fileSide`, `branches`, `viewed`
  / `markViewed` / `clearViewed`). The plugin is on by default and the user can turn it off; call it
  directly and say so when it is off (`diff-review/server/git.ts`). Its contract is not published:
  keep a copy of the shapes you read.
  `workspaceStatus` with `mergeBaseBranch` set to a commit SHA lists the commits since it, oldest first,
  and the files they touched with `A`/`M` status, without persisting a merge base: noting HEAD at
  `thread.active` gives a turn's own commits (`learning-exercises/server/offers.ts`). Without
  `mergeBaseBranch`, `mergeBase` is null on any branch, and a revision expression such as `HEAD~1` fails
  input validation: for a branch's commits, read `branch.defaultBranch` and pass it.
- **A thread can work in several repositories** (bb 0.51, get-bb/bb#8065, #8062). The Git plugin's
  `files` lists the changes of the workspace's own repository, a project's extra folders and the
  repositories found inside the workspace in one list, with `repos` (`label`, `rootPath`, `source`,
  `error`) beside it, and a `repos` call of its own. A path outside the workspace's repository is
  `<label>/<path>`, the label being the repository's folder relative to the workspace (`../shared`) or
  its absolute path. `patches`, `fileSide` and the Viewed calls take such paths as they are, but
  `files.read` and `write`, and git run on a host, need the repository's top level and the path inside
  it (`diff-review/server/diff.ts`, `repoPlace`). The workspace's own files are relative to its
  repository's top level, which differs from the workspace's folder when a project is a subfolder.
- **A plugin's send no longer marks a thread read** (bb 0.50, get-bb/bb#7456). bb's open thread view
  marks a thread read only when it opens, when a turn ending (or another status change) brings new
  attention, or when the user becomes active, so a send the person made through a plugin leaves an
  already unread thread unread beside them. Call `threads.markRead` after a send that relays the
  person's own words (`diff-review/server/review.ts`).
- **bb 0.52's new registration fields break older bb.** `registerTool` throws "contains unknown field" for an
  `experimental_` key it does not know (`experimental_alwaysListed` before bb 0.52), and the plugin does not
  load: try with the field and fall back on that error (`learning-exercises/server/listed-tools.ts`). Marked
  tools stay in Antigravity's tool list only while all plugins' together fit 16,000 bytes of name,
  description and input schema (4,650 are bb's own), so measure a tool before marking it.
- **Codex forks do not get the plugin tools offered to them** (bb 0.48.1 and 0.52.1): `configure` runs for
  the fork and returns them, but the fork keeps the tools its source thread started with, even after a
  session restart; a *spawned* Codex thread gets them, and so do Claude Code and ACP forks. A fork that
  needs a plugin's capability in Codex reaches it through the plugin's CLI, or from bb 0.52 through an MCP
  server from `bb.agents.experimental_contributeMcpServers`, which does reach the fork
  (`learning-exercises/server/session-mcp.ts`). A running Codex keeps the headers it started with across a
  plugin reload, so a credential in one must be checkable from storage (a hash will do). Codex asks the user
  before an MCP tool that is not read-only unless it declares both `destructiveHint: false` and
  `openWorldHint: false`, and it shows its agent the body of a refused request, so say there what to do instead. `configure` also runs on a fork before
  `threads.fork` returns its id, so a check that the session is bound to that thread id fails on the
  first pass.
- **A `threads.send` with only an agent-only part shows no user message**: the agent's reply appears
  with nothing above it. Send one visible line with the agent-only text.
- **A plugin reload cancels the plugin's open `bb.ui.requestInput` forms** (the new instance loads
  first, then the old one's forms die), like a restart. Keep what a form asked in storage to reopen it.
  A form opened from a tool or the server does not queue messages sent through the SDK or the CLI, but
  in the app it takes the composer's place until it is answered; each one fires `interaction.pending`,
  which push notifications and Herald announce.
- **A form does not hold an agent's turn; Claude Code's own question does** (bb 0.52). A plugin tool that
  opens `bb.ui.requestInput` returns to the agent at once ("A successful result will arrive separately"), the
  turn may end with the card open, and the result comes later as a `system` message ("Your earlier … tool call
  has finished"); a failed one, a dismissed or expired form included, is dropped when the thread is idle. A
  provider's own question is bound to its turn (the interaction has a `turnId`): bb queues every message to the
  thread, its children's outcomes included, with `waitingOn: { kind: "interaction" }` until it is answered.
- **Only a turn's last message is sure to be shown.** Text a Claude Code agent writes before a tool call can
  come back from Claude as thinking, which bb folds away as reasoning, whatever the prompt says. What the
  user must read before a question belongs at the end of a turn, with the question in the next. To let the user
  say when, draw buttons in a composer banner (`app.composer.customize({ banners })`): it holds no turn and
  leaves the message box usable, on a phone too (`firstmate-crew/app/question-offer.tsx`).
- **`fileChange` paths in the event log are absolute**, and on macOS Claude Code reports `/private/var/…`
  for a workspace bb knows as `/var/…` (`learning-exercises/server/signals.ts`, `relativize`).
- **A plugin can set another provider's environment, per thread.**
  `bb.providers.experimental_contributeEnv(providerId, resolve)` runs before every start, resume, fork
  and turn of that provider's threads, with `{ threadId, projectId, hostId }` (`threadId` is null for
  model listing), and what it returns joins the thread's session env. bb's Claude Code bridge reads
  `BB_CLAUDE_CODE_EXECUTABLE` from there, so a plugin can swap the `claude` one thread runs (bb 0.50.1).
  bb keeps the executable a thread attached with until the thread stops, and contributes nothing when the
  resolver throws or takes over five seconds: answer from memory, and never change a thread's answer
  (`code-mode/AGENTS.md`).
- **A plugin RPC does not know which thread called it.** `experimental_caller` is `plugin` or `client`, though a
  CLI call carries `BB_THREAD_ID`: an agent with a shell reaches every RPC with `bb plugin rpc call`, and the
  handler cannot tell it from the page (bb 0.52). For Claude Code, a PreToolUse hook in the thread's folder that
  answers `ask` puts such a call to the user, over their own allow rules, in `accept-edits`; in `full` the
  `ask` is ignored. Codex in `accept-edits` runs it without asking (`dream/AGENTS.md`).
- **Any caller can resolve another thread's pending interaction, and bb records no resolver** (bb 0.52.1). The
  route that resolves an interaction checks that the thread exists and nothing about the caller: a caller
  known to bb as one thread approved a command another thread was waiting on (`bb thread interactions approve
  <interaction> <thread>`), and a thread can approve its own request, so a plugin that has an agent resolve
  one must do any refusing itself. The resolved interaction keeps its status, decision and time, and nothing
  about who decided. A request that changes is a new interaction with a new id: when the asking turn is
  stopped and asks for something else, the old one becomes `interrupted` and resolving it answers "HTTP 409:
  … is already interrupted" while the new one stays pending, so an approval that names an interaction id
  cannot land on a different request. Another decision for a resolved one answers 409 "is already resolved"
  (the same decision again answers the resolved row, with no error), and the right id with another thread's
  answers 404. `interactions list` shows pending ones only: read what became of one by its id
  (`interactions show`). Tried in a throwaway bb with scripted agents, and read in bb's source.
- **`useComposer().setInputLock(true)` does not stop a send.** It makes the editor read-only, which stops
  typing and Enter, but bb's Send button and Send-options menu still submit (bb 0.50.1, checked live). To
  hold a send, also swallow the composer form's pointer, click, key and submit events in the capture phase
  (`code-mode/app/toggle.tsx`, `useComposerHold`).
- **A Send-menu row can tag one send for a dispatch hook.** `composer.submit({ experimental_data })` from
  an `app.composer.customize` `sendMenu` row reaches `message.dispatch` as `experimental_submission`
  (`{ pluginId, data }`), on that send's first dispatch attempt only: a queued re-attempt carries none,
  and "Send now" on a queued message skips every hook (code-mode 0.1.0's Send-menu rows used it).

**Settings are writable from the server** (`experimental_set`), unlike Paseo, where only the
client could write a settings document. That erases the Paseo split between "settings document"
and "the daemon's own file"; decide per value whether the user edits it in the host-rendered form
(settings) or the plugin owns it (storage).

**Hidden threads replace helper agents.** `bb.sdk.threads.spawn({ visibility: "hidden", … })`
keeps a background worker out of the sidebar and out of bb's unread attention. The plugin must `stop`
it in a `finally` and archive it when done. A hidden thread is still a whole thread: `ThreadChat` draws
it and `/threads/<id>` opens it, with no sidebar row, and `threads.update({ visibility })` moves it either
way (bb 0.50.1, `terminals/AGENTS.md`). But bb's push-notifications plugin notifies only visible threads,
and the app leaves hidden ones out of @-mentions, thread lists and the phone's recents. Hidden is not silent: bb delivers a hidden thread's events
to every plugin's `bb.events` handlers, the spawning plugin's included. Recognise your own by
`thread.originPluginId === bb.pluginId`, which bb stamps on every thread spawned with `pluginMetadata`.
Nothing else on a thread says whether a person asked for it: bb stamps `originPluginId` on a GitHub
board card's thread as on an automation's run, and the first `client/turn/requested` event's `initiator`
is `"user"` for both (bb 0.49), so a rule over "threads the user drives" needs a list of plugin ids
(`learning-exercises`' `noOfferPlugins`).
Do not make a helper a child of the thread it works for: a child notifies its parent when it finishes,
which puts a message in that thread. From bb 0.50.1 a `bb.ui.requestInput` form in a child also sends the
parent a needs-attention notice with the interaction's id (get-bb/bb#7729), inviting the parent's agent to
answer it; bb skips both notices for a fork (any thread with an `originKind`), so a form meant for a person
in a child thread belongs in a fork of it (`learning-exercises`' `forkOnly`). **bb cannot make a helper thread tool-free**: its least privileged
`permissionMode` is `accept-edits` (Claude Code reads and edits files in the workspace without asking),
`threads.spawn` takes no tool list, and the only plugin hook is `message.dispatch`. A Claude Code helper
*can* be held to a list from inside: the provider loads project settings from the thread's working
directory, so spawn it into a plugin-owned folder (`environment: { type: "host", workspace: { type:
"unmanaged", path } }`) whose `.claude/settings.json` has a PreToolUse hook that answers allow or deny for
every tool (`dream/host/workspace.ts`, `dream/guard/guard.mjs`). Keep that folder **outside bb's data
folder**: bb 0.49 refuses a thread workspace under `<data dir>/plugins/<plugin>/<kind>/` (the plugin's
`host-data` included) with "HTTP 409: Workspace path is inside bb-managed storage", comparing paths as
spelled, so a dev bb whose data dir is reached through macOS's `/var` symlink does not show it
(`dream/host/workspace-root.ts`). The hook must always print a decision
(one that prints nothing lets Claude Code fall back to its own check) and must be declared
`onFailure: "block"` (one that cannot start or times out is otherwise skipped). Settings can still switch
hooks off (`disableAllHooks` anywhere wins), so prove the hook live before the thread sees anything
untrusted: Dream's first turn is a canary Write the hooks must block (`dream/AGENTS.md`). A helper fed
untrusted text is still a decision to record, not a default. **Bounding helpers across a reload is the hard
part**: the new instance loads before the old one is disposed, so a spawn the old one sent can answer
after the new one has checked for leftovers, and a clean-up that fails or is aborted must keep spawning
shut. `herald` dropped its helpers over this and has a command-line tool (`claude -p --tools ""`, a child
process of the server, see `herald/AGENTS.md`) write its sentences instead; issue #11 lists what a plugin that spawns them must
guarantee.

### Host entry — `bb.host`

`server.ts` runs on the machine running the bb server. Anything that must touch *a specific
machine* — `launchctl`, `say`, a checkout on an enrolled host — belongs in a `bb.host` entry
(`experimental_defineHostEntry`), called from the server with
`bb.hosts.experimental_client({ contract }).call(method, input, { hostId })`. It is bundled as a
self-contained Node 22 ESM file and delivered to the host daemon. Import `experimental_defineHostEntry`
and `defineRpcContract` from the SDK **root**: the host builder stubs those, so the SDK stays an exact
devDependency. Importing an SDK subpath such as `/host` needs the SDK as a real `dependency`. When
everything runs on one Mac, skipping `bb.host` works, but it is the wrong machine the day a remote host
is enrolled — say which one you chose in the plugin's `AGENTS.md`. `launchd-jobs` is the worked example.

- `context.experimental_paths.dataDir` is `<daemon data dir>/plugins/<id>/host-data/` —
  `~/.bb/plugins/<id>/host-data/` on the server's Mac. It survives reloads; the host manager deletes
  only the worker's `tempDir`. It is the place for files a host process outside bb must find by path,
  such as a script launchd runs.
- A native watch (`context.experimental_watch`) and `context.experimental_emitSignal` keep working
  after the call that set them up has returned; the server receives the signal through
  `experimental_onSignal`. An active watch keeps the worker alive, so give it an expiry.
- The worker stops after five idle minutes. A server-side poll more frequent than that keeps it running
  for good; say so where you add one.
- **Host signals are lossy and only ordered in practice.** `experimental_emitSignal` resolves once the
  worker has handed the signal to the daemon, not on delivery. The daemon sends it over its one
  connection to the server, which starts each `experimental_onSignal` handler as it arrives, so
  signals arrive in order but are dropped while the link is down, and nothing guarantees either. A
  stream over signals needs sequence numbers and its own credit (`screen-sharing`'s host link).
- **Concurrent host calls are not delivered in order.** bb's server awaits per call
  (`resolveHostEnvironment`) before sending each one to the daemon, so a call made after another can
  reach the host first. Number calls whose order matters and reorder them on the host, or wait for
  each answer before the next call.
- **The server can't call a host while its plugin loads.** A `bb.hosts.experimental_client(...).call`
  made from the factory, or from a promise the factory left running, fails with "host plugin calls are
  unavailable during factory registration; call from a handler, service, or timer" (bb 0.50.1). Start
  load-time host work from a `bb.background.service`, which runs once loading is done
  (`code-mode/server/machine-checks.ts`). The SDK's fake host does not refuse such calls, so make the
  fake's `experimental_callHostRpc` throw until the factory has finished (`code-mode/server.test.ts`).
- **`context.experimental_retainWorker()` works only while the call that asks is running**; it throws
  afterwards. Take the lease in the handler that starts the background work, and release it on every
  way that work ends.
- **Testing a host entry:** `experimental_createHostEntryHarness` (`@get-bb/plugin-sdk/testing/host`)
  runs it with the daemon's validation and counts leases. Wiring `createFakePluginHost`'s
  `experimental_callHostRpc` and `harness.experimental_emitHostSignal` to the entry's logic tests the
  server and host together (`screen-sharing/testing/fake-daemon.ts`).

### App — `app.tsx`

```tsx
import { definePluginApp } from "@get-bb/plugin-sdk/app";

export default definePluginApp((app) => {
  app.slots.navPanel({ id: "board", title: "GitHub", icon: "Github", path: "board", component: Board });
});
```

Plain web React with the DOM lib — `document` and `window` are fine, on every client: the desktop app is
Electron and the mobile app is a native shell around the same web app in a WebView. Where behaviour must
differ (audio needs a tap first in a browser tab and in the mobile app), bb's own plugins tell them apart
by `window.bbDesktop` (desktop) and a `window.bb.native` bridge (mobile) — internals, not SDK. Work that
must run while no page is open, such as `herald`'s announcer, belongs in `app.slots.experimental_appOverlay`,
mounted once per window. Paseo contribution → bb slot:

| Paseo | bb |
| --- | --- |
| `addSurface` + `addSidebarItem` | `app.slots.navPanel` (own sidebar entry and route `/plugins/<id>/<path>/*`); a live count on the entry is its `experimental_useBadge` hook (bb 0.47, SDK 0.6.75), not a re-registration: bb calls it in the plugin's scope and draws `{ count?, text?, tone?, label }`, or nothing for null. bb 0.46 draws no `experimental_sidebarAccessory`, bb 0.47 ignores it with a warning, and bb 0.46 refuses `experimental_useBadge` as an unknown field, so a badge means `engines.bb >=0.47` (`launchd-jobs/app/health.tsx`). Test the hook by rendering a component that prints what it returns |
| a row in a thread's Info tab | `app.slots.experimental_threadInfoRow` (`github-board/app/thread-card-slots.tsx`). bb 0.48.1 adds a **thread context card** at a thread pane's upper right, with `app.slots.experimental_threadContextCardRow` / `experimental_threadContextCardSection` and the host `experimental_ThreadContextCardRow` (icon, label, trailing count, optional action). bb 0.51 shows the card to everyone, though never on a phone or in a panel, and adds `app.slots.experimental_threadContextItem({ id, title, group, banner?, card? })`: one registration for a card row or section and a segment of the context row above the composer, which bb draws only in the panes that show no card (`github-board/app/thread-card-slots.tsx`) |
| `addWorkspacePanel` (agent context) | `app.slots.experimental_tab({ context: { kind: "thread" }, availability: "action", icon, … })` (gets `threadId`, `params` and, from bb 0.48, `environment`; `icon` is required). Open it through the panel controller (bb 0.48, SDK 0.6.88): `experimental_useAppPanel().openTab({ tab: { id, context: { kind: "thread" }, availability: "action" }, params? })` in a component, `ctx.experimental_panel` in a command or a thread action's `item` (`diff-review/app/tab.ts`; bb 0.51 renames it `ctx.panel` and warns at build about the old name, which it still passes. The warning matches any `.experimental_panel` in the source, so a fallback for bb 0.48–0.50 reads the old name by key, as `contextPanel` there does); `useBbNavigate().openThreadPanel` and `ctx.openPanel` are retired from the typings and only run through adapters. `experimental_useTabVisible()` says whether the tab shows. From bb 0.52.1 (SDK 0.6.343) an action tab's `usePresentation` hook gives the open tab a live `title`, `status` and `icon`; older bb ignore it, bb runs it for every open tab even with the panel closed, and bb 0.52.1's phone tab pager draws the title but not the status (`diff-review/app/tab.ts`). It replaced `app.slots.threadPanelAction` in SDK 0.6.73: bb 0.47 still loads a bundle that uses the old slot, but the 0.6.75 typings have no such slot, and bb 0.46 has no `experimental_tab`; to keep bb 0.45–0.46, call `experimental_tab` only when `app.slots` has it and the old slot otherwise (`skills/app/panel.tsx`) |
| `addSettingsScreen` | host-rendered form from `bb.settings.define`, plus `app.slots.settingsSection` for anything custom |
| `addCommandCenterItem` | `app.commands.register` — from bb 0.51 (SDK 0.6.216) its `run` gets `{ sdk, navigate, panel, composer, threadId, projectId }` for the surface that ran it (`github-board/app.tsx`), and `ctx.sdk.plugins.callRpc({ pluginId, method, input, outputSchema })` reaches the plugin's own RPCs (`firstmate-crew/app/commands.tsx`); before 0.51 it got no navigation, and a plugin handed it `useBbNavigate()` from an `app.slots.experimental_appOverlay` component that renders nothing |
| slash commands, composer pills | `app.composer.customize` (`actions` draws a component in the thread composer's toolbar; a pop-up over the composer is `experimental_popups`, opened with `useComposer().experimental_openPopup` — drawn *inside the composer's `<form>`*, so give every button `type="button"` and stop `mousedown` at its root, see `skills/AGENTS.md`), `app.composer.experimental_registerCommand` for a bindable key, a `{ kind: "command" }` mention through `composer.replace` for the pill bb's `/` menu inserts, `app.slots.pendingInteraction` |
| `addTimelineRenderer` | `app.slots.experimental_timelineRenderer` (kind `<pluginId>/<name>`), or `messageDirective` — but only for rows a provider bridge or `bb.ui.requestInput` writes. **A plugin cannot append a row to a thread's timeline** (no `timeline.append`); put the context in the prompt and `pluginMetadata` instead. What it can do, from bb 0.48.1, is draw beside every message: `app.slots.experimental_messageMetadata({ id, placement: "above" \| "actionRow", component })` gets each message's `id`, `threadId`, `createdAt`, `turnId` and `role` — above it, never below (the `actionRow` is drawn after the message but only while it is hovered or focused, on one 20 px line) — and the ids are the row ids `bb.sdk.threads.timeline` returns (pages of twenty turns, `timelinePage.olderCursor`; a finished turn folds its messages into a `kind: "turn"` row). `herald/server/placement.ts` places a sentence that way. A `bb.ui.requestInput` form's own row is a work row kept where the form opened, so it folds with its turn as well. `turnId` is the event log's `scope.turnId`: a tool or CLI call learns its own turn from the newest `turn/started` row (`learning-exercises/app/feedback.tsx` draws a card above that turn's last message). bb 0.51 adds `messageSeq`, the message's link number: `navigate.toThread(threadId, { messageSeq })` opens the thread there and highlights it (an older bb passes none and ignores the option; a seq that is not a non-negative integer throws `RangeError`) |
| `useRpc(contract)` | `useRpc<typeof rpcContract>().call(method, input)`, the contract imported *as a type* from `./server` |
| `usePaseo()` | `useSdk()` — prefer it over a plugin RPC for anything that only reads or changes bb state |
| `navigation.openAgent`, `openExternalUrl` | `useBbNavigate()` — `toThread`, `toProject`, `toPluginPanel`, `openUrl` (follows the user's in-app/external browser preference; there is no "open a browser tab here"), `experimental_openFilePreview` (a workspace file, at `experimental_ref` `HEAD` or a SHA from bb 0.48), `experimental_toSettings({ section })` (bb 0.51: bb's own Settings at a section; with no target, the plugin's own settings page); a thread's panel tab opens through the panel controller (above) |
| a button in the thread's title bar | `app.slots.experimental_threadAction({ …, placement: "header", item })` (bb 0.48, SDK 0.6.92): an outline button after Open that folds into the thread menu when narrow; `item` gets `experimental_panel`, `run` does not. It replaced `experimental_threadHeaderAction`, which bb 0.48 still mounts but no longer types. bb 0.48 draws *every* plugin's header thread actions as one split button (the first is its label, the others are in its dropdown), so a plugin that wants a button of its own registers the old slot, through a cast, when `app.slots` has it, and the header thread action otherwise (`diff-review/app/header-action.tsx`) |
| `theme.colors` tokens | Tailwind semantic classes (`bg-background`, `text-muted-foreground`, `border-border`, `bg-card`, `text-destructive`, `border-warning`/`text-warning-text`, `text-success`, `bg-state-hover`) |
| host UI kit | shadcn components vendored into `components/ui/` (`npx shadcn add @bb/<name>`), plus host `Markdown`, `ThreadChat`, `ThreadTitle`, `UrlLink` |

**Something that stays on screen whatever page is open is a bb toast, not a pinned pill.** bb leaves an
app overlay's positioning to the plugin, so pills pinned with `fixed bottom-4 right-4` cover each other
and bb's toasts. Instead, an `app.slots.experimental_appOverlay` component that renders nothing calls
`toast(title, { id, duration: Infinity, dismissible: false, description, action, cancel })` from the
`sonner` bb shims: plain options and `{ label, onClick }` buttons route to bb's own card, in bb's stack
(`toast.custom` gets sonner's raw card instead). Calling it again with the same `id` updates
it in place, and `toast.dismiss(id)` removes it. `dismissible: false` takes away the card's X, the
swipe and Escape. An `action` that calls `event.preventDefault()` keeps the toast up; a `cancel` always
dismisses it. Dismiss it in the overlay's unmount clean-up, and give the `id` a per-load suffix, because a
reload mounts the new copy before the old one unmounts. bb's stack shows three toasts (sonner's default,
bb 0.49): three newer ones hide an older persistent one until they expire, and in the collapsed stack
only the front card takes clicks until the stack is hovered. `screen-sharing/app/sessions.tsx` is the
example.

`app.slots.settingsSection` requires an `id` (letters, digits, `-`, `_`), unlike the Paseo settings screen.

**A per-thread setting belongs in bb's thread menu** (`app.slots.experimental_threadAction`, bb 0.46): an
action with `choices` is a submenu in every thread menu, and its `useData({ threadIds })` is one hook for
the whole app with the rows on screen, so read their state in one batch. Store the value as the plugin's
thread metadata (`bb.sdk.threads.updatePluginMetadata`; `experimental_listPluginMetadata` and
`experimental_listAncestors` read up to 200 threads per call). bb's own push-notifications plugin reads
it through `experimental_useRpcKeyedQuery`, which takes the RPC contract as a value — not possible in an
app that imports the contract as a type (see *Dependencies*); `herald/app/thread-action.ts` keeps its own
cache over `useRpc` instead.

**bb's own Archive and Delete run from a plugin's app** (bb 0.51): `experimental_useThreadRequests()`
(`ctx.threadRequests` in a callback) takes thread ids and runs bb's flow, with its confirmation, child
counts, Undo and error toast; its promise never rejects. From bb 0.51 `experimental_useThreadActions` reads
only `thread.id` and resolves the rest as bb's menus do; bb 0.49 and 0.50 evaluate every field of the
target they are handed, so a plugin that still runs there builds it from the sidebar row
(`duo-rail/app/open-thread.ts`, feature-checked in `duo-rail/app/bb-features.ts`).

A hand-built new-thread dialog becomes `experimental_NewThreadComposer`: it resolves a request and the
plugin spawns it. Mount it only once its `default*` seeds are known — changing one re-seeds every
selection — and give it a `draftKey` per subject, since `initialPrompt` seeds only an empty draft.

**The composer is one handle, `useComposer()`** (SDK 0.6, bb 0.45). Inside a composer slot it is that
composer; in a thread's panels, that thread's draft. It carries `scope`, `draft` (text and mention
pills), `replace`, `insert` (at the cursor or the end), `focus` and `submit`. `useComposerView`,
`updateText`, `setText` and the other 0.5 names are gone from the types but still run, so a build typed
against 0.5.29 keeps working on bb 0.45. `replace` takes text and mentions together and does not move
mention ranges for you: shift them by what the edit added before them, as `skills/app/insert.ts`
does. bb 0.44 has no `replace`, `insert` or `draft`.

**The new-thread composer is a composer scope too.** `app.composer.customize({ scopes: ["thread",
"new-thread"], … })` draws a contribution there (bb's own drafts and scheduled-send do). There,
`useComposer().scope` is `{ kind: "new-thread", projectId }` (null only while bb resolves it) and
`useComposer().selection` carries the picked `providerId` and `environment` (a `reuse` environment, or
a `host` with its `hostId`), reactively: both are in SDK 0.6.15. With no environment yet, a project's
directory is its checkout on that host (`projects.get` → `sources`), and `projects.commands` is routed
by `hostId`, as bb's own `/` menu does there (`skills/app/subject.ts`, `skills/server/skills.ts`).
`bb.sdk.skills.list` and `getContent` take no `hostId`: with `environmentId: null` bb 0.48.1 scans the
primary host's checkout, whatever machine was picked (`skills/AGENTS.md`).

**Any sidebar page opens from anywhere through a sidebar-footer disclosure.** `experimental_useSidebarNavigation()`
(every sidebar destination: other plugins' pages, Search, Skills, Automations, …, with `actions.activate`)
works only inside bb's sidebar, and `toPluginPanel` reaches only the plugin's own panels. A disclosure
registered with `app.experimental_sidebarFooter.register({ kind: "disclosure", … })` is drawn inside the
sidebar while open, and the controller it returns opens it from an overlay or a settings section: with
the phone drawer closed, the wide sidebar collapsed, or the item hidden from the footer (bb 0.50.1). Its
component reads the items, activates one and dismisses itself (`duo-rail/app/sidebar-bridge.ts`). The items
fill in steps: bb's own (New thread, Search threads, Plugins) come at once, and a plugin's page only once that
plugin's app has loaded (a page remembered from an earlier visit is listed meanwhile with `isLoading`, but a
first visit has none). Skills (from bb 0.52) and Automations are pages of bb's bundled plugins, so they come
with the plugins' pages, under `__bb__/…` ids, and are gone while their plugin is off. So the first non-empty
list can lack every plugin page: wait for it to hold still (bb 0.51, #164).

**A tab can carry a live status** (bb 0.52.1, SDK 0.6.343): an action tab's `usePresentation` hook returns
`{ title?, status?, icon? }`, and bb draws "Title (status)" in the tab strip. bb 0.51 ignores the field. bb
runs the hook for every open tab, panel closed or not, so give its read a tag no timer invalidates. The phone's
tab pager draws only the title, cut at 144 px with its close button, whatever the SDK docs say, so put a short
form there under `(max-width: 767px)` (`firstmate-crew/app/waiting-status.ts`).

**An app overlay's panel controller opens no pane's side panel.** `experimental_useAppPanel()` belongs to
the surface the component renders in, and an `experimental_appOverlay` renders in none: after
`toThread(id, { split: true })` its `openTab` showed nothing (bb 0.49). To open a tab in the thread just
opened, render a component inside that thread's view, such as a composer contribution that draws nothing,
and open it from there once `useComposer().scope` names the thread (`firstmate-crew/app/intro.tsx`,
`BoardOpener`). Plain `toThread(id)` replaces the current view; `split: true` keeps it as a pane of its
own beside the thread, even when it is only an empty New thread screen.

**A composer that is not on screen cannot be written to.** `useComposers()` lists only the composers
showing, and a nav panel shows none. To put text in a thread's draft from a page, hand it to an
`app.slots.experimental_appOverlay` component, navigate (`toThread`, or `toCompose` with a
`projectId` for a new thread), and write when the overlay's `useComposers()` lists a handle with that
`scope`; check on every render and poll briefly, since a scope can change in place and the SDK
harness keeps the same handle list across `setComposerScope` (`terminals/app/chat-delivery.tsx`).

**A plugin cannot tell one device from another.** The SDK names no client, device or native app (SDK
0.6.104–0.6.132); the only form-factor signal is `isCompactViewport`, which bb passes to several slots
(navigation, thread list, …) and which is its `(max-width: 767px)` test, so a narrow desktop window counts
as a phone. Per-device state therefore lives in `localStorage` (one browser) or in plugin storage keyed by
form factor (every phone). Forking bb's sidebar navigation (`app.slots.experimental_sidebarNavigation`,
selected by `sidebar.navigationProvider`) starts from `plugins/navigation` in `get-bb/bb`; its
`@/components/ui/*` imports are in the `@bb` registry (`sidebar-row-classes`, `shortcut-pill`, and
`sidebar-visibility-customize`, bb's own Customize navigation list) (`phone-rail`).

**Safe-area insets can be simulated in a browser.** bb's page has `viewport-fit=cover` and pads itself
with `env(safe-area-inset-*)`, so Chromium's `Emulation.setSafeAreaInsetsOverride` (a CDP command,
`page.context().newCDPSession(page)` in Playwright) makes bb lay out as on an iPhone, notch, home
indicator or the iPhone Duo's side strip included. An overlay that needs the insets reads them the same
way, through a probe element whose padding is the four `env()` values (`duo-rail/app/insets.ts`). The
insets do not follow the Dynamic Island: on the Duo, with a Live Activity or only the clock, the insets,
the window, the visual viewport and the screen read the same (iOS 27.1, bb 0.50), so nothing on the page
can tell how far down the strip the island reaches. On
compact screens bb's page is z-index 30 and everything it draws over the page (the sidebar drawer's
transparent tap-to-close layer 40, the full-page tool panel 45, toasts 49, dialogs and sheets 50);
the drawer slides the page sideways instead of covering it (bb 0.50). The tool panel is what a thread's
right pane opens as there: opaque, over the whole page, and padded out of the strip like the page, so
something meant to show in the strip on every page stacks above 45 (`duo-rail/app/covered.ts`).

**Keep structured state out of settings.** bb's settings form draws every setting a plugin defines, so a
list kept as a JSON string setting shows up there as raw text, which the owner did not want. Keep it in
`bb.storage.kv` behind a tagged read RPC that the write invalidates (`bb.rpc.experimental_invalidate`): the
app reads it with `experimental_useRpcQuery`, and every device refreshes (`duo-rail/server/layout-store.ts`).
A setting dropped from `bb.settings.define` keeps its stored value: `bb.sdk.plugins.getSettings` still
returns it in `values`, and `updateSettings` with `null` unsets it, which is how a migration moves it out
(bb 0.50.1).

**A plugin's app can run `bb` itself.** No SDK call runs a command-line command, but
`useSdk().system.experimental_cliCommand().installedPath` is bb's launcher on the server's machine, and a
`host_path` terminal on `system.config().primaryHostId` in argv mode runs it with the words unquoted. Have
the command print its exit status in an OSC sequence and then wait, read `terminals.output`, and close the
terminal (`duo-rail/app/bb-command.ts`). Output printed in one large burst can lose its start from the
terminal's buffer before the first read: `bb guide commands --json` (65 KB) did, the text form (21 KB) did not.
`bb guide commands` lists bb's own commands; plugin subcommands are in each `bb <name> --help`. In a dev bb, `bb settings cli-command install` links the launcher
into its fake HOME only.

**A window can learn which machine it runs on.** bb's desktop app runs beside a host daemon that answers
`GET http://127.0.0.1:<port>/status` with `{ hostId, connected, serverUrl }`, on the ports
`useSdk().system.config().localHelperPorts` lists and with CORS for the server's origin; bb's own app reads
it for the native folder picker. It is bb internals, not SDK. With that `hostId` the server can call the
plugin's `bb.host` entry on the window's own machine — the way to run something where the user sits, since
`window.bbDesktop` has no exec (`herald/app/speech-hooks.ts`). A browser tab needs a Local Network Access
prompt for it, so use it from the desktop app only.

**Choosing a folder on a machine.** bb's Add project dialog opens the system's picker
(`useSdk().hosts.pickFolder({ hostId, clientHostId })`) when the desktop app runs on that machine, and its
own folder browser otherwise; the SDK does not export that browser (bb 0.49). A plugin builds one over
the calls it uses: `hosts.directory({ hostId, path? })` (absolute real paths, the host's home folder
without a path, no dot entries or `node_modules`) and `files.mkdir({ hostId, path, recursive })`
(`firstmate-crew/app/folder-browser.tsx`).

**bb's own app settings are readable and observable.** `useSdk().system.config()` returns
`generalSettings` (`terminalCopyOnSelect` and the rest of Settings → General), and
`useSdk().subscribe({ event: "system:config-changed", callback })` fires when bb saves them. The event
carries no values and is lost while the realtime link is down, so read the config again on it and on a
reconnect (`terminals/app/copy-on-select.ts`).

Host `Markdown` takes only `content` and `className`, so it gives no say over how a body's images
load. Where they need gating (tracking pixels, private attachments), render the body yourself, as
`github-board` does, or defuse them in the source by parsing it as bb does (mdast with GFM) and
editing each image and raw-HTML node by its position, as `skills/app/markdown.ts` does — patterns over
the raw text miss reference, nested and multiline images.

**The clipboard.** Write with `experimental_copyToClipboard` (bb 0.46, SDK 0.6.37): bb's desktop app
writes the native clipboard, focused or not; a browser needs focus, and Safari a click. There is no
read API: `navigator.clipboard.readText` needs focus everywhere, Chrome asks once, and Safari, Firefox
and the mobile app's web view allow it only within a click — so call it before awaiting anything in
the click handler. bb's desktop app sets no permission handler on its main window, so reads work there
without a prompt (read from its `app.asar`; `screen-sharing/AGENTS.md`).

**bb's file preview shows most files.** `useBbNavigate().experimental_openFilePreview` opens a file as a
tab of the surface's side panel, beside a plugin's tab: text and code, Markdown, CSV and HTML (each with a
Preview / Raw toggle, HTML in a frame), images (with a full-screen lightbox) and video; anything else shows
its name, type and size with a Download button (bb 0.50.1's `FilePreview` chunk). It is bb's web app, so
it works from a phone through bb Connect, and it needs no plugin route to serve the file
(`firstmate-crew/app/card-files.tsx`).

**`@pierre/diffs` redraws on identity.** A `PatchDiff` whose `lineAnnotations` (or `options`) is a new
object re-renders the whole file's diff, so keep both stable across re-renders (memoize them, share
unchanged data after a refetch, and never pass a fresh `[]`), or every refresh flickers every file
(`diff-review/AGENTS.md`).

**Icon names are bb's own set, not Lucide's.** `experimental_Icon` (and every `icon` field) knows about
170 names — `Settings`, `Play`, `Spinner`, `Lock`, `ListTodo`, `MessageQuestion`, `Github`… but no
`Volume2`, `RefreshCw`, `Megaphone`, `Shield` or `Loader2` — and draws its generic bolt for anything else,
silently. A missing glyph is an SVG declared in `bb.branding.experimental_icons` and named
`"<pluginId>/<name>"`. `herald/app/testing/bb-icon-names.ts` holds bb 0.44's list and
`herald/app/icons.test.ts` the check; `duo-rail/scripts/icon-names.mjs` reads the whole current list (180
names in bb 0.49 and 0.50.1) out of the installed bb's app bundle. bb's vendored `Button` takes no `title`; a tooltip is bb's
`Tooltip` (`npx shadcn add @bb/tooltip`).

**bb's vendored `Popover` is a bottom sheet on a compact viewport, and the sheet keeps its content
mounted after it closes** (`npx shadcn add @bb/popover`, bb 0.49 registry): state inside it (a search
box's text) survives a close, and a mount effect runs only on the first opening. Key the content by an
opening counter to start fresh each time (`duo-rail/app/editor.tsx`, `IconPicker`). On a wide viewport it
is Radix's popover, unmounted on close, so a desktop-only check misses this.

Colour comes from the semantic classes, never a literal — check light and dark. Where a literal is the
point (`model-pricing`'s provider palette), pick it by `experimental_useCodeTheme().mode`, which follows
bb's own light/dark choice: Tailwind's `dark:` variant compiles to `prefers-color-scheme`, the
operating system's. The app also has a compact viewport (`isCompactViewport` on some slots); check a
narrow window too. A throwing slot collapses to a "plugin crashed" chip instead of taking the app down,
so a blank area is a crash to look for in the console, not a layout bug.

**An updated app can be handed the previous version's data.** Installing a new version with the plugin's
tab open, the new app rendered a read shaped by the old version (bb 0.50.1): `firstmate-crew` 0.12.0
crashed whole on cards that had no `files`, a field 0.12.0 added. Read a field a release adds as possibly
missing in the app, and put an error boundary around each item of a list, so one item cannot take the
slot down (`firstmate-crew/app/error-boundary.tsx`).

**A named import of an SDK value an older bb lacks fails the whole build there** ("No matching export in
bb-plugin-runtime-shim"), even when the code that uses it never runs. Read such a value off `import * as`
instead, and build with the oldest bb `engines` allows: `npm install bb-app@<version>` in a temp folder
(`diff-review/app/thread-context.tsx`). Two bbs building one plugin folder at once overwrite each other's
`dist/`.

**A big surface can load from its own chunk** (bb 0.51, SDK 0.6.216): `experimental_lazy(() =>
import("./app/page"))`, called at module scope and passed straight to a slot's `component`, and
`bb plugin build` writes it to `dist/chunks/`; the module needs a default export. There is no fallback
before bb 0.51, where the call throws at load, so it means `engines.bb >=0.51`. Code shared by the
eager entry and the lazy part lands in a chunk every window loads at startup (`entryChunks` in
`dist/app.meta.json`), so one eager import of a module that also holds a zod schema or imports xterm
undoes the split: check the chunk sizes after a build, and keep the entry's imports on small modules.
A module both sides import is one instance. `loadPluginApp` waits for the lazy chunks. `terminals`
took its startup bundle from 706 KB to 19 KB this way, with a test that walks the entry's imports
(`terminals/app/startup-bundle.test.ts`).

**A bb component the SDK does not export can be copied from bb** (MIT; `get-bb/bb`'s
`apps/app/src`), with its source, commit and licence noted — `terminals/app/bb-tab-strip/` holds bb's
tab strip that way (the SDK and the `@bb` registry have only its parts, at bb 0.48.1). A copy meets
what bb's app gives its own code and a plugin does not get: a portal to `document.body` is outside the
plugin root its CSS is scoped to (spread `usePortalScopeProps()` from the vendored `lib/portal-scope`
on it), bb's custom Tailwind variants and global classes (`tab-pill-close-focus-visible:`,
`no-scrollbar`) are not in a plugin's Tailwind and silently do nothing (check `dist/app.css`), and
`@dnd-kit`'s typings need a global `JSX` namespace under React 19 (`terminals/app/jsx-global.d.ts`).

**Scroll your own scroll area, not with `scrollIntoView`.** It scrolls every ancestor that can scroll,
bb's containers around a tab or panel included (an `overflow: hidden` one too), so a tab's toolbar
slides out of sight. Set the scroll container's `scrollTop` from the two boxes instead
(`diff-review/app/scroll-within.ts`), and `focus({ preventScroll: true })`. A programmatic `focus()`
after a mouse click shows no `focus-visible` ring, so mark a place you moved to some other way. Content
that grows above the place afterwards (a lazily loaded file) still pushes it away: Chromium's scroll
anchoring keeps a node in view still, and when the growing element is in view, that node is inside it.
Hold the place yourself until the layout settles or the user takes over (`holdWithin`, same file).

## Dependencies — the opposite of the Paseo repo

- **Anything the bundle includes goes in `dependencies`** — zod, radix primitives, any library.
  Git installs run `npm install --omit=dev --ignore-scripts` and then build, so a bundled import
  that is only a devDependency fails the install.
- **Packages the host shims** — react, the radix portal families, `sonner`, `vaul`, `clsx`,
  `tailwind-merge`, `class-variance-authority`, `@pierre/diffs` — are type-only **devDependencies**
  at the host's version, never `dependencies`.
- **`@get-bb/plugin-sdk` is an exact devDependency** (`bb plugin types` keeps it at the running bb's
  version), unless server or host code imports an SDK *subpath* — then it is a real dependency.
- Import only public `@get-bb/plugin-sdk` entry points, never `@bb/*`.
- **The app must not import the SDK root at run time**, directly or through a shared module. bb
  provides `@get-bb/plugin-sdk` (e.g. `defineRpcContract`) to the server bundle and shims only
  `@get-bb/plugin-sdk/app` in the app bundle, so an app → `shared/contract.ts` value import builds
  from a dev install and fails the production-only build a git install runs. Keep what the app needs
  at run time (channel names, schemas) in a module that does not import the SDK, and import the
  contract as a type.

## CI and releases

Each plugin releases on its own, from per-plugin tags on `main`: `<id>/vX.Y.Z`, the way
`paseo-plugins` already does it. Never cut a bare `vX.Y.Z` tag, and never move a tag — bb refuses a
tag that now names a different commit. **Merging a version bump is the release**:

1. In the pull request, bump `version` in the plugin folder (`npm version <patch|minor|major>
   --no-git-tag-version` keeps the lockfile in step) and add a `## X.Y.Z` section to its
   `CHANGELOG.md`.
2. Merge it. `.github/workflows/release.yml` sees a version with no tag, builds the plugin as a git
   install does, typechecks and tests it, then pushes the annotated tag `<id>/vX.Y.Z` on the commit
   that introduced the version (the bump's merge) and creates the GitHub release `<id> X.Y.Z` with
   that changelog section as its notes.
3. Installs following a compatible range — the README's command and the marketplace listing — pick the
   tag up on their next update check, and the marketplace's crawler moves the listing to the new tag
   within about 30 minutes. Nothing needs a marketplace pull request.

Do not tag by hand. Every run releases whatever version has no tag or no GitHub release, so a failed
or cancelled release is finished by the next push, by "Re-run all jobs", or by `workflow_dispatch` with
the plugin id. A run never moves a tag: it verifies and releases the commit an existing tag names.

`.github/workflows/checks.yml` runs on every pull request, and branch protection requires only its
aggregate job, **Checks passed**:

- **Manifests agree** (`.github/scripts/check-plugin-consistency.mjs`): `.bb/plugins.json` follows
  bb's collection schema with unique names, and lists every plugin folder; the package name gives the folder's id; the version is `X.Y.Z` in
  `package.json`, both lockfile copies and a changelog section; the lockfile's dependency blocks match;
  the `bb` manifest's required fields and named files exist; the SDK is pinned exactly and satisfies
  `engines.bbPluginSdk`; `typecheck` and `test` scripts exist; `PLUGIN_OVERVIEW.md` fits the
  marketplace's 4000 characters with no `#` title.
- **Version bumps release** (`check-changelog-bump.mjs`): a changed `CHANGELOG.md` needs a version
  bump, and a bump must be to an untagged version no lower than the base's.
- **One job per plugin**: production-only `npm ci` and `bb plugin build`, as a git install does, then
  `npm ci`, `npm run typecheck` and `npm test`.

The scripts are plain Node with no dependencies; their shared helpers have tests
(`node --test ".github/scripts/*.test.mjs"`). Every plugin needs `typecheck` and `test` scripts.
The CI's bb version lives in `.github/actions/setup-bb/action.yml`; move it when the plugins' SDK pin
moves.

Installs track a semver range over those tags:

```bash
bb plugin install 'git:github.com/gpambrozio/bb-plugins@^X.Y.Z' --plugin <id> --tag-prefix <id>/
bb plugin install <id>@bb-community        # the Community marketplace lists every released plugin
```

- **A git install builds from source with production dependencies only**
  (`npm install --omit=dev --omit=optional --ignore-scripts`, then `bb plugin build`). A bundled import
  that is only a devDependency fails here and nowhere else. CI repeats that install and build for every
  pull request and release; to reproduce it locally, run `npm ci --omit=dev --omit=optional
  --ignore-scripts && bb plugin build` in a clean clone.
- **npm installs need a prebuilt `dist/`.** The scaffold's `.gitignore` excludes `dist/` and has no
  `files`, so `npm pack` ships no bundle and the install is refused. Add `files` and build before
  publishing; check with `npm pack --dry-run`. Git tags are the release channel here; npm is optional.
- Each plugin keeps its own `version` and `CHANGELOG.md`, as in `paseo-plugins`. The changelog is
  written for non-technical readers: what a user can observe, no RPC or file names.
- Give each plugin's `package.json` `repository` (with `directory`), `homepage`, `bugs` and `author`,
  as `firstmate-crew` does. The author is the GitHub account, not a personal name or an email.

## Listing in the BB Community marketplace

The repository carries the GitHub topic `bb-plugin`, so bb's marketplace crawler
([`get-bb/marketplace`](https://github.com/get-bb/marketplace), `scripts/crawl.mjs`) lists every plugin
that `.bb/plugins.json` names on `main`, from its highest stable `<id>/vX.Y.Z` tag, about 30 minutes
after the tag. **Merging a plugin's first version to `main` publishes it**: the release workflow tags
it and the crawler lists it, with no pull request and no review. Never open a pull request to
get-bb/marketplace. bb's `publish-a-plugin` skill and the marketplace's `README.md` are the contract;
read them fresh when something here disagrees.

- **Every listing field is read from the release tag, never from `main`.** A change reaches the listing
  only with the plugin's next version:

  | Listing | From |
  | --- | --- |
  | name, description | `bb.name`, `bb.description` |
  | icon | `bb.branding.icon`: a bb icon name or a `./icons/*.svg` in the plugin folder |
  | tags | `keywords`: at most ten lowercase kebab-case words, `bb-plugin` and `bb` dropped |
  | category | `bbMarketplace.category` and up to three `secondaryCategories`, ids from the marketplace's `marketplace.base.json` |
  | screenshots | `bbMarketplace.screenshots`: up to six `./` paths inside the plugin folder |
  | overview | `PLUGIN_OVERVIEW.md` |

  An unknown key in `bbMarketplace`, an unknown category, or a bad screenshot or icon keeps the plugin
  out; a bad overview is only left out.
- **Run `bb plugin publish --check`** (bb 0.51 or later) in the plugin folder before merging anything
  that changes those fields, and fix every error. On a branch it also warns `release-behind-head` and
  `version-mismatch`, which a bump PR expects. It never pushes or tags.
- **Choose the id before the first merge.** The id is the package name's last segment minus
  `bb-plugin-`. The check reports `id-claimed` when another source holds it and `id-reserved` for bb's
  own; `firstmate` was taken by another author's port, so ours is `firstmate-crew`. Renaming later
  touches the folder, the package name, `.bb/plugins.json`, the tag prefix, the plugin's `bb <id>` CLI
  (which charters and skills may name), anything that hardcodes `/settings/plugins/<id>`, and every
  user's settings, which are keyed by id.
- **A plugin that must not be public stays off `main`.** There is no per-plugin opt-out: the crawler
  reads every directory `.bb/plugins.json` lists, and the release workflow tags every version on
  `main`. Keep such a plugin on a branch or in another repository.
- **The description is a store listing.** `bb.description` is the hook: the outcome, under about 140
  characters, starting with a verb, not with the plugin's name. `PLUGIN_OVERVIEW.md` says the same at
  length, one capability per sentence. Name every cost: an external service, an account, a separate
  install, a limited OS. No "powerful", "seamless", "easy" and the like.
- **Screenshots are expected:** one to six of the real plugin surface, PNG, JPEG or WebP, at least 1200
  pixels wide, at most 2 MiB, in `<id>/docs/marketplace/` and listed in `bbMarketplace.screenshots`.
  Capture at 2× in a wide enough window; show real content with no home paths, tokens, email addresses or
  unrelated thread text. Lead with the surface a user meets first. Listing any replaces all the old ones.
- **The sixteen plugins listed before self-publishing** still have `entries/<id>.json`, an overview
  and screenshots in get-bb/marketplace. Until a release sets its own, the listing keeps that entry's
  category, icon, screenshots and overview, and its first-listed date; it does not keep the entry's tags
  or range. Do not edit those entries; change the plugin and release it.
- **Range.** A listing installs with `>=<first release>`, so new installs follow every later version
  that their bb's `engines` allow, majors included. Installs made from an older entry keep their saved
  range (`^0.6.0`, say); bb 0.50 and later offer a release outside it as a range upgrade for the user
  to accept.
- **Check the listing** after a release: `"status": "listed"` with the new version under
  `github:gpambrozio/bb-plugins/<id>` in https://getbb.app/marketplace/index/v1/report.json, then
  https://getbb.app/marketplace/<id>.
- **Never move or delete a release tag.** The crawler reads a moved tag as a new release, and bb refuses
  an installed tag that now names another commit.

## Plugin docs

Each plugin gets its own `AGENTS.md` (the invariants a future agent must not break — port the
relevant ones from the Paseo plugin's `AGENTS.md` and delete the ones bb made moot) and `README.md`
(what it does, how to install). Commands, settings and operating constraints that *agents in bb
threads* need go in the plugin's own `skills/` directory, which bb imports into threads.

bb copies each skill folder into threads as it is, so keep a skill's tests out of it. Its frontmatter
keeps keys bb does not know, which makes a skill only the user can start possible: with
`disable-model-invocation: true`, Claude Code hides it from the model and still runs it when the user
types `/<name>` (bb hands Claude Code the typed text unchanged). `firstmate-crew/skills/fm` is the
example.

README screenshots and demo GIFs come from `tools/shots/` (`npm run shots -- <plugin>`, a throwaway dev
bb driven by `<plugin>/shots/shots.mjs`). Read `tools/shots/README.md` before running or writing one.

## Before opening a pull request

`.claude/hooks/pr-checklist.md` is the one list of what a pull request needs beyond green CI:
screenshots and a proof GIF, a regression test for a fix, the changelog's wording, docs, a privacy
check of every image, and whether the release changes the marketplace listing. Claude Code gets it
automatically: a PostToolUse hook (`.claude/hooks/pr-checklist.py`, registered in
`.claude/settings.json`) prints it after `gh pr create`. Codex and other agents get no hook, so read
the file before opening the PR and work through it. Edit the list there, not here. The hook's tests
run in CI's *Manifests agree* job, and locally with `python3 .claude/hooks/test_pr_checklist.py`.

## Git

- Work each port on its own branch and open a pull request that closes its issue.
- Never `--no-verify`.
