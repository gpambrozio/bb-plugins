# AGENTS.md

A bb plugin that tells the user, out loud, when one of their agent threads needs them: one sentence
built from the event, and the app speaks it. A **Herald** page lists every waiting thread with its
sentence. It is a port of
[`paseo-plugins/herald`](https://github.com/gpambrozio/paseo-plugins/tree/main/herald) 0.5.1. That
plugin's `AGENTS.md` is the long record of why each behaviour is the way it is; this file carries over
what still holds and says what bb changed. The repo root `AGENTS.md` covers what every plugin here shares.

## Orientation

| File | What it owns |
| --- | --- |
| `server.ts` | Wiring: settings, the store, the event listeners, the RPCs, and unload. |
| `server/hooks.ts` | Events → entries: the turn-end dedupe, event ordering, who is announced, the sentence. |
| `server/reload-signal.ts` | What an old instance tells its replacement: storage closed and flushed, read it again. |
| `server/store.ts` | One entry per thread, mirrored to storage; `load()` merges. |
| `server/kv-backend.ts` | The store's rows in `bb.storage.kv`, one per thread. |
| `server/history.ts` | Each thread's past sentences, one kv row per thread, capped; for the thread panel, and merged across threads for the page. |
| `server/placement.ts` | Which message each past sentence belongs to in the thread's timeline: the one that led to its event, read from bb's timeline and kept once settled. |
| `server/open-at.ts` | Opening a thread at a sentence's message (bb 0.51): each listed entry's link sequence from the history, and the server's own placement runs, one per thread at a time. |
| `server/recent.ts` | The page's history: each merged sentence named by its thread and project, looked up when the page reads. |
| `server/thread-choices.ts` | Each thread's choice from bb's thread menu: its own from Herald's thread metadata, and the nearest ancestor's, in one batched read each. |
| `server/push.ts` | *Send Herald's sentences as push notifications*: taking a thread's bb notification level over, giving it back, and which events Herald then sends. |
| `server/phone-alerts.ts` | The bb shell app's own alerts: Herald's sentence for one, or a quiet turn's skip, through its bridge plugin, fire and forget; and the one log line per call when there is none. |
| `server/liveness.ts` | Asks bb whether each entry's thread still exists before the list goes out; gone ones are removed. |
| `server/timeline.ts` | Pure text: what an interaction asks, the user's last prompt, the spoken sentence. |
| `server/say.ts` | `say` on the bb server's Mac, driven for its voices: text in on stdin, a WAV out, bytes back. |
| `server/carry.ts` | Each thread's finished turns no landed sentence has covered yet, held as they arrive, capped; and the prompt's output that lists them with the latest. |
| `server/writer.ts` | The optional sentence-writing tool, run as a child process through bb's host toolchain: prompt in on stdin, one line out (from the JSON summary for Claude Code and Codex); the timeout, the cap, the empty folder. |
| `server/command-line.ts` | The user's command split into words without a shell, and the prompt template filled in. |
| `server/mute.ts`, `shared/mute.ts`, `app/global-mute.ts` | The global mute: the master switch read the other way round, the repeat that writes nothing, the push to every window, and the window's copy of it. |
| `server/cli.ts` | `bb herald`: `mute`, `unmute`, `status`, and `thread <id> [choice]` over the menu's own code path. |
| `server/speech-hooks.ts` | The speech hooks' commands, one kv row by host id, and the runs of speech forwarded to the machine: the stored commands only, nothing stored reaches no host, a failure logged with the machine. |
| `host.ts`, `host/sessions.ts`, `host/run-hook.ts` | The host entry, on the machine whose desktop app speaks: the runs of speech there and the after hook they owe (one session per machine, leases, dispose); one hook through the shell, from home, with `HERALD_HOOK`, killed with its process group at the timeout. |
| `server/ports.ts`, `server/bb-ports.ts` | The seams the logic is tested through, and their implementations over `bb.sdk`. |
| `shared/herald.ts` | The entry shape and the stored configuration: the voices, the model-written sentence's tool, command and prompt, and the page's history length. No SDK import. |
| `shared/settings.ts` | The host-rendered form (with its select labels), and the speech gate (`blockedMessage`) both halves agree on. |
| `shared/push.ts` | bb's notification levels and the rule that resolves them (a copy of bb 0.48.1's), the notification's title and body, and the page's status shape. No SDK import. |
| `shared/thread-choice.ts` | The per-thread choice: its values and labels, the metadata key, and the rule (`effectiveChoice`, `choiceAllows`) both halves apply. No SDK import. |
| `shared/speech-hooks.ts` | The speech hooks' shapes, timeout and failure text, for all three halves. No SDK import. |
| `shared/contract.ts`, `shared/host-contract.ts` | The app ⇄ server and server ⇄ host contracts. The app imports them as types only. |
| `app/bridge.tsx` | The app-wide overlay: reads the list on every nudge and reconnect, and runs the announcer. |
| `app/announcer.ts` | Speaks each new sentence; the mute on this device; the speech hooks around each run of sentences; reports what it did to the server log. |
| `app/speech-hooks.ts`, `app/speech-hooks-section.tsx` | Which machine this window runs on (the local host daemon), and its runs of speech there (begin, renew, end); and the hooks' settings, per machine. |
| `app/claims.ts` | Which window of the app says an announcement: a claim per event id. |
| `app/icons.ts`, `icons/` | The icon names Herald draws, and the three SVGs it declares because bb has none. |
| `app/open-settings.ts` | The page's Settings button: bb's own route for a plugin's settings. |
| `app/tip-button.tsx` | An icon button with bb's tooltip. |
| `app/speech.ts` | Every browser audio global, and which bb client this is. |
| `app/rows.ts` | What the page lists: bb's unread and waiting-for-input joined with Herald's entries. |
| `app/panel.tsx`, `app/banner.tsx` | The Herald page (its waiting threads, then recent sentences from every thread; and the count on its sidebar entry, `useWaitingBadge`), and the sentence above a thread's composer on a bb before 0.48.1. |
| `app/timeline.tsx`, `app/timeline-store.ts` | Each sentence as a card in the thread's timeline (bb 0.48.1's message metadata), and the window's one read per thread on screen. |
| `app/history-panel.tsx`, `app/header-action.tsx` | The Herald tab in a thread's side panel — the sentences of its past turns — and the header button that opens it: the older header slot's megaphone on every bb. |
| `app/thread-action.ts` | *Herald* in bb's thread menu: reads the rows on screen in one batch, shows each one's choice and where it comes from, saves a pick; and the same list for a sidebar selection (bb 0.48). |
| `app/open-thread.ts` | The page's way into a thread: `toThread` with the sentence's `messageSeq` when it is known, plain otherwise. |
| `app/bb-features.ts` | Whether this bb's app is 0.48's (panel controller, tab visibility), read where a named import would break the build on 0.47. |
| `app/settings-section.tsx`, `app/voice-picker.tsx` | The model-written sentence's tool, custom command (only under custom) and prompt; how many recent sentences the page lists; the voice lists and *Test voice*. |

## Where things run

Everything server-side runs in `server.ts`, inside the bb server's process, except the speech hooks,
which run in a `bb.host` entry on the machine whose desktop app speaks (see *Speech hooks*). The other
two machine-specific things Herald does need *a* machine, not a particular one: `say` renders speech on
the server's Mac and the audio goes back to the app as bytes, played on the device the user is looking
at; and the optional sentence-writing tool runs as a child of the bb server, where the user installed
and logged into it. When bb's server is not a Mac, `speech.render` refuses and the app falls back to the
browser voice.

## Herald starts no threads

Herald announces the plain sentence `fallbackSpeech` builds from the event, and **no code path spawns a
thread** — `server.test.ts` checks `threads.spawn` is never called, with the model switch on too.
Paseo's Herald had a hidden helper agent write each sentence, and bb cannot make such a helper tool-free
(its least privileged mode reads and edits files, `threads.spawn` takes no tool list), nor keep helpers
bounded across a reload without machinery the feature is not worth. bb's own thread titles do not use a
thread either: they go through an internal AI-services registry that bb 0.44 lets plugins register into
but not call. The whole story is in
[issue #11](https://github.com/gpambrozio/bb-plugins/issues/11).

## The model-written sentence is a child process

With *Write each sentence with a model* on, each announced event runs the chosen tool **once, as a plain
child process of the bb server** (`server/writer.ts`): the filled prompt on stdin, the sentence on stdout,
no shell. What that buys, and what must stay true:

- **Tool-free where the tool allows it.** The Claude Code preset runs `claude -p --tools "" --max-turns 1
  --no-session-persistence --setting-sources "" --strict-mcp-config`, which is a model turn with no tools,
  no settings-file hooks and no MCP servers. Codex and Gemini have no "no tools" switch; their presets run
  read-only (`--sandbox read-only`, `--approval-mode plan`), and Codex with `--ignore-user-config`, so the
  MCP servers, hooks and plugins of the user's `config.toml` do not load (`--ignore-rules` alone only
  dropped execution-policy rules, which a review caught; login still comes from `CODEX_HOME`). `--bare` is **not** in the Claude preset: with
  it the CLI reported *Not logged in* on the machine this was built on. Every preset was checked by hand
  against its CLI's `--help`; Claude and Codex have been run end to end here (Codex first in 0.9.0), and
  Gemini is not installed.
- **bb's host toolchain finds the tool.** The child is started with `experimental_spawnHostProcess`
  (`@get-bb/plugin-sdk/process`), which resolves the command and sets the child's PATH the way bb does
  for its own tools — the login shell's PATH, `~/.local/bin`, mise and asdf shims, Volta, Homebrew — and
  looks again after an ENOENT or exit 127. It replaced a hand-kept list of extra folders. The module is a
  server subpath bundled from Herald's own SDK install, so **the SDK is a `dependency`, not a
  devDependency** (a git install omits dev dependencies), and it works on bb 0.47 as well. It takes
  Node's spawn options, so `detached` and the three pipes are as before.
- **An empty working folder per run.** Each run gets its own `mkdtemp` folder under the temp directory,
  removed in a `finally`, so no project instructions, hooks or repository are in reach. The one file in
  it is Codex's `summary-schema.json` (below), when Codex is the tool. One folder for
  the life of the plugin was the first version: macOS purges unused temp entries after a few days and a
  bb server runs for weeks, after which every spawn failed with an ENOENT that named the *tool*.
- **Claude Code's auto memory is off for every run** (`WRITER_ENV`: `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`
  in the child's environment). Claude Code 2.1.327 makes `~/.claude/projects/<cwd slug>/memory` at
  start-up, before login is even checked, and neither `--no-session-persistence` nor
  `--setting-sources ""` stops it; with a fresh folder per run, that left one empty project folder per
  announcement (2,386 on the owner's Mac). `--settings '{"autoMemoryEnabled":false}'` works too, but the
  variable also reaches a custom command that runs `claude`. Both were checked against a scratch
  `CLAUDE_CONFIG_DIR`, and a logged-in run of the preset left nothing in `~/.claude/projects`.
- **A kill takes the tool's helpers with it, on every way out.** The child is spawned `detached`, leading
  its own process group, and the group gets `process.kill(-pid)` at the timeout, on abort, on too much
  output, *and when the tool itself exits* — a tool that answers and leaves a helper behind would otherwise
  leak one process per announcement. `codex` and `claude` start children of their own.
- **A crashed bb server does not kill a run in progress.** The timeout lives in the server; a detached
  tool survives the server's death, and there is no supervisor for it. What that means differs by preset,
  and the README says so. **Claude** is one bounded, tool-free call (`--tools "" --max-turns 1`, stdin
  already closed): what a crash leaves behind finishes by itself in seconds. **Codex and Gemini are not**:
  neither `codex exec` nor `gemini` has a turn cap or a no-tools switch on the command line (Codex only
  bounds *what* its commands may do with `--sandbox read-only`; Gemini's plan mode is read-only and its
  tools are restricted only through policy files), so an instruction smuggled through the agent's output
  can keep a read-only tool loop going after a crash, up to the CLI's own session limit, spending quota.
  Whether to keep those two presets with that limitation written down or drop them is the owner's
  decision, pending at the time of writing. A custom command is the user's responsibility. A supervisor
  process or a durable process registry was judged more machinery than this feature is worth.
- **Fail closed, never queue, never wait long.** At most `MAX_IN_FLIGHT` (2) tools run at once; a third
  request gets the plain sentence at once. A run is killed after `WRITE_TIMEOUT_MS` (45 s; 20 s let a plugin build on the same Mac push two
  runs over), or once it has written `MAX_OUTPUT_BYTES` (256 KB) without finishing. A missing tool, a non-zero exit, a timeout,
  an abort or an unreadable command all mean the plain sentence, with the reason in `bb plugin logs herald`.
  A Claude run measured about 10 s end to end.
- **Claude Code and Codex answer in JSON; the others in plain text.** A model asked to "reply with
  nothing" does not: it writes a note such as *[Empty output: … so nothing is spoken.]*, which Herald then
  spoke. So the claude and codex presets get the CLI's own structured output, `{"summary": string | null,
  "speak": boolean}` (`SUMMARY_SCHEMA`: every field required, no others, as strict mode needs; the fields'
  descriptions tell the model null means silence and `speak: false` means written down, unspoken), and
  always have something to return. A missing `speak` is read as spoken, so an answer to the older schema
  still lands. `commandFor` adds the switches at run
  time — `--output-format json --json-schema '<schema>'` for Claude Code, whose answer is the result's
  `structured_output`; `--output-schema <file>` before the trailing `-` for Codex, whose stdout is then the
  object itself — and `readReply` reads it. They are not in `TOOL_COMMANDS` because the custom command is
  seeded from a preset and read as text: **a custom command and Gemini stay on plain text** (Gemini CLI is
  not installed on the machine this was built on, so no schema switch could be checked by hand). Both presets were run by hand with
  the schema, as `claude` 2.1.314 and `codex-cli` 0.166.0: a sentence, and a null summary for a prompt that
  said "reply with nothing" to "Captain, shipshape.". Claude's turn cap holds: `--max-turns 1` with
  `--tools ""` still returns `structured_output` (the result reports two turns).
- **An empty answer is silence, not a failure.** The writer answers a tri-state (`WrittenSentence` plus the
  hooks' `failed`): a sentence, `silent` (exit 0 and nothing left after cleaning — blank, or only quotes or
  markdown; in JSON, a null, empty or blank summary), or a rejection. Exit 0 with JSON that is missing,
  unreadable, an error result or not the schema's is a rejection, so the plain sentence is spoken. The owner's prompt uses it to skip no-op turns ("Captain,
  shipshape."). Silence never drops what waits on the user: a **finished** turn becomes `quiet` (not
  spoken, no banner, not remembered in history, and `sendOwed(…, null)` sends nothing — its `owes`
  decision is still drained), so with push on and the thread taken over, bb was muted and **no one
  notifies that turn**, which is intended. The `quiet` entry is kept rather than removed because the
  page's other source, bb's unread flag, would list the turn again: `joinRows` skips a thread's
  unread-only row while its entry is `quiet`, unless bb says it waits for input, shows an error, or
  flagged it after the quiet turn: the entry keeps the idle event's own `latestAttentionAt`
  (`attentionAt`), which bb sets as the turn ends and the sidebar carries unchanged, and only a flag at
  or before it is hidden. A grace window over Herald's own clock was tried first; it hid for good a
  later turn Herald missed while it was off. The quiet entry is the thread's last event like any other, replaced by the next. A
  **question, plan, permission or error** becomes `off` with the plain sentence (listed, no banner, not
  spoken, not remembered) and its owed notification goes out plain. A question answered meanwhile is
  still withdrawn first. Only a real failure falls back to the plain
  sentence spoken; a run still going at unload is a failure (the plain notification goes out).
- **`speak: false` writes a finished turn down; it never lowers anything that waits on the user.** A JSON
  summary with `speak: false` is the writer's `unspoken` outcome (a blank summary is still `silent`). A
  **finished** turn lands as `written`: the entry carries the sentence, is listed by `joinRows` exactly as
  a `ready` one is (while bb flags the thread, or while fresh; no `attentionAt` rule, which is `quiet`'s
  alone), shows on the banner, and is remembered, so it gets its history item and its timeline card. It
  is never spoken: `speechText`, which the announcer uses, answers only for `ready`; what is shown and
  read on a button press is `sentenceText`. `pushSentence` gives it null, so `sendOwed` sends nothing and
  only drains the decision — with push on and the thread taken over, bb was muted and **no one notifies
  that turn**, as for `quiet`. A **question, plan, permission or error** with `speak: false` is treated as
  a spoken sentence (`ready`, announced, notified with the tool's words), so the flag can never keep
  something that needs the user from them. The owner wanted the first mate's progress turns ("a worker is
  on it", review-loop passes) on record without hearing them; `quiet` dropped them from everywhere. Text
  replies (gemini, custom) cannot express it.
- **`{{request}}` is the turn's own message** (`turnRequest`, `server/timeline.ts`). bb's prompt history
  leaves out what bb or another thread sent — a child's `[bb system] … completed:` report starts its
  parent's turn — so for such a turn the prompt named an older request and the model judged the report
  against it. The request is picked per event (`turnRequest`'s `failed`), from one page of the newest 20
  `turn/input/accepted`, `client/turn/rejected` and `client/turn/requested` rows, desc. A **finished**
  turn's is the newest `turn/input/accepted` (`clientRequestId`): what the turn worked on. A **failed**
  turn's is that or a newer `client/turn/rejected` (`requestId`), a request refused before it started
  (a rate limit, an auth failure), which ends in `thread.failed` with no acceptance — taking the
  acceptance alone described such a failure with the turn before it (review pass 1). A rejection is not
  always a failed dispatch: bb also rejects a steer the turn ended before confirming
  (`steer_unconfirmed`, written before the turn's completion event), which reached no agent, so it is
  never the request for either event (review pass 2). The picked id names its `client/turn/requested`
  row: its visible text, prefixed when its `initiator` is another thread (`agent`). A request still
  queued has no settling row, so it is skipped. When the log cannot say (no such row, its request off
  the page, a read that fails), the prompt history's last prompt stands in. The
  entry's `lastRequest`, the page's preview of what the user asked, still comes from the prompt history.
- **An overtaken turn is carried, not lost** (`server/carry.ts`). A sentence a newer event overtakes
  can no longer land (`settleSentence`), and with it went what that turn said: the first mate's review
  result went unspoken because two "Captain, shipshape." turns followed before its sentence was ready.
  What must stay true:
  - **Held as it arrives.** Every finished turn is held per thread in `idle`, after the empty and repeat
    checks and *before any lookup* (`CarriedUpdates.arrive`), with a sequence number every event takes
    (questions and errors take one and hold nothing). Lookups can only take a turn back out (`withdraw`:
    not announced, or no tool writes for it); nothing is added later. So a run is given every turn that
    arrived before its event, oldest first, even one whose own lookups are still out, and a late lookup
    can neither reorder turns nor bring one back after an archive or a plain sentence cleared them.
    Holding after the lookups was review pass 1's second and third findings.
  - **Eligible before it is given.** Whether a tool writes for a held turn (model on, and announced by
    the settings and the thread's choice) is decided from its config and choice reads alone, apart from
    its context lookup, which reads the thread's prompts and can be slow. A run waits for every earlier
    turn's decision (`decided`, at most `ELIGIBILITY_WAIT_MS`) and is given only turns decided eligible;
    one still undecided stays held for a later run. Otherwise, with finished turns switched off or a
    Questions-only thread, a turn whose context was still being read reached a question's prompt and
    was spoken through it (review pass 2).
  - **The prompt.** A run reads the held turns before its own sequence number when it starts and puts
    them in `{{output}}`, each under an `[Update n of m: …]` header (`combinedOutput`). The template is
    unchanged, so a user's prompt keeps working, and with nothing carried the output is as before.
  - **An overtaken finished turn's run is stopped** (`runs`, an `AbortController` per run passed to the
    writer), and the new run waits for it to end (`OVERTAKEN_STOP_MS`, abort rejects at once) before it
    starts, so its slot is free. Without that, a review and two no-ops filled `MAX_IN_FLIGHT`, the
    combined run was refused as busy, and its plain sentence was spoken (review pass 1, first finding;
    `hooks-carry.test.ts` checks it against the real `SentenceWriter`). The stopped run's owed
    notification moves to the new run (owed if either was), sent once with the sentence that covers both.
    **A question's run is never stopped**: an earlier question still waits when a later one is answered,
    and its notification is its own (`hooks-push.test.ts`).
  - **What clears them.** The tool's sentence or silence covers what it was given and its own turn
    (`covered`); a failure — busy, missing, timeout — speaks the plain sentence, which covers only
    the event's own turn (`withdraw`), so the earlier ones wait for the next run. A plain sentence (model
    off) covers everything up to it; an archive or delete forgets the thread; an event that is not
    announced (`off`) withdraws only itself. A run that is dropped or withdrawn clears nothing.
  - **Bounds.** A run is given at most `CARRY_MAX_UPDATES` (4) earlier turns and `CARRY_MAX_CHARS` (6,000)
    of their text, each already cut at `PROMPT_OUTPUT_MAX`, applied where the run reads them
    (`earlier`), so a question or an error, which holds no turn of its own, is bounded too (review
    pass 2). The oldest go first; how many were let go is counted on the oldest held turn and said in
    the output ("left out") until a run that was told lands. Memory keeps twice the count per thread,
    for turns still undecided.
  - Only finished turns are held: an overtaken question was answered, and an error was followed by a new
    turn. In memory only: a reload drops them, as it drops a sentence being written. A turn the user
    answers while its sentence is being written is carried too, so the next sentence may mention what
    they already read.
- **The prompt is bounded.** The agent's output is cut at `PROMPT_OUTPUT_MAX` and the headline, detail
  and request at `PROMPT_PART_MAX` before they go into the template — a permission's command and a
  pasted-in request can both run to kilobytes.
- **The reply is data.** `cleanSentence` keeps the last paragraph of stdout as one line (a JSON summary is
  taken whole), strips markdown and wrapping quotes (an empty result is `silent`, above), and cuts at
  `MAX_SENTENCE_CHARS`; it then goes through the same `speakable` and
  `MAX_SPEECH_CHARS` limits as every sentence. The prompt tells the model that the data lines are not
  instructions, which a one-sentence Haiku turn honoured when tried; the real protection is that the tool
  has nothing to act with.
- **No sentence lands on a newer event, or on an answered question.** The entry is stored at once as
  `pending` with the plain sentence as `fallback`, and `settleSentence` replaces it only while the entry
  is still that event and still pending; a thread that moved on, or an entry a newer event replaced,
  drops the late sentence. For a question or approval it first asks bb whether the interaction is still
  pending (`EventsPort.interactionPending`): answering one fires no event, and a question answered while
  its sentence was being written must not be announced — the entry is withdrawn instead. (The plain
  sentence has no such window: it is listed and spoken as the event lands, as it always was.) After
  `hooks.dispose()` nothing lands at all.
- **A reload drops what it did not write; nothing pending is ever recovered.** On unload the hooks close
  first, then the writer kills its children, then the store freezes — so a killed tool cannot write, and
  storage keeps the entry pending. The replacement leaves such entries alone until the old instance's
  drain signal, then reconciles (the old instance's last word — a withdrawal, a sentence that landed —
  wins) and calls `store.dropPending(hooks.inFlightEventIds())`: every pending entry it is not itself
  writing is removed, unspoken, and the thread's next event speaks. A cold start gets no drain, so a
  60 s timer (`ABANDONED_AFTER_MS`) does the same drop; only a post-drain read that *succeeded* clears
  it, so one failed read after the drain still ends in the drop a minute on rather than an entry stuck
  on "Writing the sentence…". Promoting the plain fallback
  instead was tried twice and failed review both times: it announced a question answered during the
  reload, and a promotion persisted before the drain resurrected an entry the old instance had withdrawn.
  What is lost is small and documented: a sentence being written at the moment of a reload is not spoken.
- **A lookup that fails drops the entry.** `settleSentence` asks bb whether a question is still pending
  before landing its sentence; when that lookup throws, the answer is taken as no and the entry is
  withdrawn, with a warning — never left `pending` with nothing coming (`stillPending`).
- **Only the switch is in the host form; the tool, command and prompt are stored config.** The host
  form cannot show, hide or disable a field by the value of another (the descriptor has label,
  description, default, multiline, secret and a validation schema, nothing else, and settings are
  declared once at load). A *Custom command* field under a *claude* select confused the owner, and
  moving the command alone into Herald's section put it far below the select. So `sentenceTool`,
  `sentenceCommand` and `sentencePrompt` are all part of `StoredConfig` (kv, beside the voices, read
  and written through `config.get` / `config.set`), and `app/settings-section.tsx` renders them as one
  block — a native select, the command's text area only under custom, the prompt with a reset button —
  each text with its own Save. Only `writeWithModel` stays in the form, whose description points down
  the page. These values are therefore not in `bb plugin config herald`.
- **Saves are serialised.** `config.set` reads, merges and writes the whole stored configuration, so two
  saves at once — the tool and the prompt, from two fields — are chained; unchained, the second read
  predated the first write and reverted it.
- **The custom command is seeded, not defaulted.** `config.set` fills a blank stored command with the
  previously selected tool's command (`customCommandSeed`) — only on the change *into* custom — and
  returns the whole configuration, so the section shows the seed as soon as the select changes. A
  command the user clears while already on custom stays blank (and means the plain sentence); the
  first version re-filled it with the Claude command, which fought the user. A preset's command is
  never read from the stored one, so a plugin release can improve the presets without touching what
  users wrote. The command runs with the bb server's environment and no shell: no `~` or `$VAR`
  expansion, which the section says.
- **The announcer waits.** A `pending` entry is not counted as spoken when first listed — not even in the
  seeding list a window reads when it opens — so the list that brings it `ready` speaks it, once
  (`app/announcer.ts`). The page's card and, on a bb before 0.48.1, the composer banner say *Writing the sentence…* meanwhile, and the
  card's *Read again* is disabled.
- **"Read-only" is weaker than "no tools".** Only the Claude preset runs with no tools. Codex's read-only
  sandbox also cuts the network; Gemini's plan mode keeps its read and web tools, so an instruction
  smuggled through the agent's output has a read-and-send path there. The README says so.

## The events are announcements

bb's events cannot block anything, and a handler runs inside the bb server. Each handler looks up the
thread's names, records the entry with its sentence, publishes, and returns; a failure is logged through
`guarded`, never thrown into the bb server. The thread can move on while a handler awaits its lookups;
each handler takes the thread's generation first and records nothing if a new turn started meanwhile.

**Each recording takes a sequence number before its first await** (`beginEvent`) and drops out unless it
is still the newest for its thread (`isLatest`). Two events can share a turn — two questions — and so a
generation, and their lookups (config, names) can answer in either order; without it the older one
landed on top of the newer.

| Paseo hook | bb event |
| --- | --- |
| `permission_requested` | `interaction.pending` (`user_question` → question, `approval` of a `plan` → plan, every other approval → permission) |
| `turn_started` | `thread.active` — bumps the generation; removes the entry only while its sentence is still being written |
| `turn_ended` (completed) | `experimental_thread.settled` `completed` (`thread.idle` before bb 0.51), which carries `lastAssistantText` |
| `turn_ended` (failed) | `experimental_thread.settled` `failed` (`thread.failed`), which carries the error |
| `archived` | `experimental_thread.settled` `archived` and `deleted` (`thread.archived` and `thread.deleted`) |
| `permission_resolved` | **nothing** — see *Answering an interaction fires nothing* |

There is no "canceled" reason any more: bb has no event for a turn the user stopped.

**Every end of a thread's work is one listener** (`listenForSettled` in `server.ts`). bb 0.51 fires
`experimental_thread.settled` beside each `thread.idle`, `thread.failed`, `thread.archived` and
`thread.deleted`, so Herald listens to one or the other, never both, or each end would be announced, read
and pushed twice. The event is experimental; bb 0.47 to 0.50 throw "unknown event" from `bb.events.on` for
it (read in bb-app 0.50.1's server), and that throw is the feature check: the four separate events stand
in. Its fifth outcome, `cancelled` (a queued message the user removed before it ran), is heard and does
nothing: no turn ran and nothing waits on the user. The SDK's fake host follows each of the four events with
its `settled` one, as bb does, so `server.test.ts` checks a failure is read once, and the fallback with an
`events.on` that throws as bb 0.50's does.

## Threads another thread started are their parent's to announce

Without a choice of its own (below), a thread with a `parentThreadId` is treated like a switched-off kind
unless *Announce threads started by another thread* is on: listed, with its sentence, nothing spoken. bb
notifies a parent when its child completes, fails or is interrupted, so the parent's turn — and its
sentence — covers it. bb's own push-notifications plugin skips a child's finished turn for the same reason.

## Each thread's choice, from bb's thread menu

*Herald* in every thread menu (`app.slots.experimental_threadAction`, bb 0.46+) offers **Announce**,
**Questions only** and **Silent**, and **Default** to clear the thread's own. The choice is Herald's
plugin metadata on the thread (`{ "announce": "silent" }`, `CHOICE_METADATA_KEY`), not kv: it travels with
the thread, every client sees it, and bb deletes it with the thread. The server reads it **on every
event**, before it records anything (`HookDeps.choiceOf`), so a pick applies to the very next event and
an entry it silences is `off` — listed, never spoken, no tool run to write it.

- **The rule is `effectiveChoice` in `shared/thread-choice.ts`, and both halves run it** — the server to
  decide, the menu to show what applies. In order: the thread's own choice; else, for a child thread with
  the subagent switch off, silent (as before); else the nearest ancestor's own choice (`listAncestors`
  gives the chain, parent first); else announce. Then `choiceAllows` (Questions only lets `question`,
  `plan` and `permission` through) and the per-kind switches, which apply under every choice.
- **This differs from bb's push-notifications plugin on purpose.** There, an ancestor's level *caps* its
  descendants even when they have their own; here a thread's own choice always wins (a worker set to
  Announce is heard under a Silent coordinator), because issue #38 asked for "a worker inherits its
  coordinator's choice unless it has its own". Push-notifications' *input-only* also keeps errors; Herald's
  *Questions only* does not: it is what waits on the user.
- **A failed read announces.** When bb cannot say (`listAncestors` or the metadata read throws), the
  event is announced as the settings say, with a warning — Herald's job is to tell the user, and a
  transient error should not swallow an announcement. This is the opposite of `stillPending`, which
  fails closed because a stale question is worse than a missed sentence.
- **Two bb calls per event** (`experimental_listAncestors`, `experimental_listPluginMetadata`), not
  cached: a cache would need invalidating on every change, including an ancestor's from another window.
  Events are not frequent enough for this to matter.
- **The menu reads through Herald's server** (`choices.list`, `choices.set`, `choices.setMany`), not `useSdk()` directly,
  so the server can publish `CHOICES_CHANNEL` on a change: a thread's choice is also its descendants', so
  every open menu in every window re-reads every row it shows. bb calls `useData` once for the app with
  the thread ids on screen; it reads only ids it has not asked for, merges answers (a full re-read does
  not drop rows read meanwhile), and drops a read that started before the latest change (`epoch`). bb's
  own push-notifications plugin uses `experimental_useRpcKeyedQuery` for this, which needs the RPC
  contract as a value in the app; Herald's app imports the contract as a type only (the SDK-root rule in
  the repo `AGENTS.md`), so it keeps its own small cache instead.
- **Archived threads get no item**; bb's own notification action does the same.

**A selection's menu** (`experimental_bulkItem`, bb 0.48, under the `sidebarMultiSelect` experiment) shows
the same four choices for every selected thread, checked only when all have it as their own, and saves
them with one `choices.setMany` per 200 threads. The server tries every thread, publishes once even when
some failed, and then says how many were not saved. bb 0.47 drops `experimental_bulkItem` silently.

## The global mute and `bb herald`

`bb herald mute` / `unmute` (and the Herald page's Unmute) are **the host form's master switch, `speak`,
read the other way round** (`server/mute.ts`): it already meant "nothing is spoken on any device", so a
second flag would have been two switches for one thing. What must stay true:

- **Every window hears it at once.** `useSettings()` is a query bb re-reads on its own schedule (bb 0.49's
  app caches it 30 s), too late for a voice hook. So `settings.onChange` — which fires for the CLI, the
  page and the form alike — publishes `MUTE_CHANNEL` with the new state, the bridge keeps it in
  `app/global-mute.ts` (also read by `mute.get` on mount and after a reconnect), and the announcer's gate
  takes `speak` from there before the form's copy. Checked live: a window's notice appeared about 0.2 s
  after the command.
- **Muting cuts off what is being said, and what waits** (`Announcer.silence()`): it stops both engines
  and moves `hushes`. Every delivery carries the generation it was *queued* in, so one under way (a render
  still out included) or queued behind it drops out even if Herald is unmuted before its turn, without
  releasing its claim, so no other window picks it up (review pass 1: capturing it when playback started
  let a sentence queued during the mute play after unmute). `silence()` also counts every entry listed at that moment as said, a
  sentence still being written included, since it may land after the unmute with no list read during the
  mute (review pass 2). While muted, `onEntries` counts every new entry as said as it arrives, **a
  sentence still being written included**, so nothing that came up during the mute is said later; the README promises this. Presses (*Read again*, *Test voice*) made
  during or after the mute speak as before.
- **A late read never undoes a push** (`app/bridge.tsx`, `muteEpoch`): every `mute.get` started and every
  push heard moves the epoch, and a read answers only if nothing came after it started. A read sent before
  a hook's mute and answered after its push otherwise unmuted the window until the next change.
- **A repeat writes nothing**, and requests run in order, so a quick mute then unmute ends unmuted. One
  settings read and at most one write: a hook gets five seconds.
- **`thread` goes through `setChoice`, the `choices.set` RPC's own path** (metadata, `CHOICES_CHANNEL`,
  the push level), and refuses a thread bb does not know before writing (`ThreadChoices.lookup`:
  `experimental_listAncestors` leaves unknown ids out, checked live on bb 0.49), and an archived or deleted
  one, which the menu offers no choice for. The push takeover itself also reads the thread's facts before
  it mutes a level, since `forgotten` knows only archives this instance heard: a thread archived before a
  load reached it through the menu's path or an event (review pass 1). The command line spells
  *Questions only* `questions-only`; the stored value stays `questions`.
- **Reaching it from a script outside bb** (a hook, launchd, a Terminal window) is the README's job, in
  [From a script outside bb](README.md#from-a-script-outside-bb). Such a script gets no `BB_` variables
  (a host daemon's hook included: bb's `plugin-host-worker` env filter, bb 0.49), so outside a thread
  `bb` targets `127.0.0.1:38886`, which is the server only on the server's Mac. bb's CLI sends no Connect
  sign-in, so on a machine paired through bb Connect the `getbb.app` address answers 401; the way in is
  the host daemon's signed-in loopback relay, on a port that changes with each daemon start and that bb
  hands only to its own threads and terminals. The README's snippet finds it by probing the daemon's
  loopback ports, which is bb internals (bb 0.50); a direct server URL is the documented alternative.
  Re-run that snippet when bb changes its host daemon.

## Herald's sentences as push notifications

Off by default (`pushSentences`). On, Herald replaces bb's push notifications for the threads it
announces with its own sentence, through bb's bundled push-notifications plugin: `threadNotifications.list`
/ `threadNotifications.set` (not discoverable, but callable through `bb.sdk.plugins.callRpc`, and named in
bb's push-notifications skill) for the per-thread level, and `notifications.send` (bb 0.48.1, bb#6569) to
send. Plugins cannot write each other's thread metadata, so the RPC is the only supported way to change
a level. `server/push.ts` holds the logic; what must stay true:

- **Herald sends exactly what its mutes hold back.** For each event it resolves bb's level twice with
  bb's rule (`resolveLevel`, a copy of bb 0.48.1's `resolveThreadNotifications`: own level, else
  `childLevel` for a child, else `defaultLevel`; every ancestor's own level caps): as bb may have read it
  (see *Never a guess at bb's timing*), and
  with every Herald mute (this thread's and its ancestors') replaced by the level it remembered. It sends
  when the first forbids the event and the second allows it. This was chosen over "send what Herald
  announces" because that drops notifications: a Questions-only thread's errors, any kind whose speech
  switch is off, and — the one that decided it — every question of a worker under a coordinator Herald
  muted, since a level caps a thread's descendants. Which events *notify* therefore follows bb's level;
  Herald's choice decides only which threads are taken over and what is *spoken*. An event Herald does
  not speak goes out with the plain sentence.
- **Which threads.** Effective choice (`effectiveChoice`, the same rule as speech) not Silent, own level
  not already `muted`, and not muted anyway by a level Herald did not set. A thread muted by the user or
  another plugin (firstmate-crew's first mate) is never taken over, so the two plugins do not both send.
- **Lazily.** At `thread.active` (the earliest Herald hears of a thread) and at every recorded event; and
  at once for a thread whose choice is changed from the menu (sequentially, a selection can be 200). No
  sweep: the only sweep is a give-back over Herald's own records.
- **One queue, one lifecycle.** Every decision (its reads and any level change) runs in one queue in
  `PushTakeover`, not per thread: a give-back of everything enumerates the records only after every
  takeover queued before it has finished. A takeover re-checks `epoch` (moved by every switch, failure and
  unload) and `closed` right before it writes its record. Unloading closes admission, drains the queue,
  and gives every level back. The first version had per-thread chains and lost a takeover in flight
  against a switch-off or an unload (review pass 1).
- **Records are claims, kept on doubt.** `push:<threadId>` holds `previous` and `mutedAt` (asked-for
  time, written *before* the mute) and, once given back, `releasedAt`, kept `RELEASE_LOG_MS` for
  decisions made later (another instance's included). bb's level set writes its metadata and then does
  more work, so a call that rejects may have landed: a failed mute keeps its record held (Herald assumes
  muted and sends); a failed give-back keeps it held and retries every `RETRY_MS`. Each read reconciles:
  a held record whose thread bb reports not `muted` is logged as given back now (someone changed it, a
  mute never landed, or a give-back did), and the level is left alone.
- **Never a guess at bb's timing.** bb's sender starts a flush two seconds after an event (it
  coalesces per thread) and then reads the thread and the level, with no bound on how long that takes
  (bb 0.48.1 `plugins/push-notifications/sender.ts`). So Herald cannot tell whether bb has read a level
  yet, and `owes` does not try: a record's mute counts as holding an event back if it was in force at
  *any* moment after the event — held now, however late it was set, or given back after the event
  (`releasedAt`, kept `RELEASE_LOG_MS`, ten minutes, for decisions that run late). A re-take replaces a
  given-back record with a held one, which counts too. A record given back *before* the event says
  nothing about it: the thread's level since is what bb reports now (an explicit All, another writer's
  Muted), never the `previous` Herald once replaced (review pass 3). The cost is a rare second notification — a mute
  set while bb was already sending (the first event of a thread Herald takes over without having seen
  it start a turn), a give-back while bb was still reading — never a lost one. Review pass 2 found the
  earlier 2.5-second cutoff lost a question when bb's reads were slow; do not bring a deadline back.
- **A give-back waits for quiet.** A level goes back only once the thread and every thread below it
  (`experimental_listDescendants`; all threads when that fails) have had no event for
  `RELEASE_QUIET_MS`, checked before reading the level and again just before writing it, since an event
  can arrive while bb answers. This is what keeps the duplicates above rare: switching off or picking
  Silent right after an event otherwise sent it twice. Each give-back request is versioned per thread
  (`giveBackTokens`): a newer request replaces it, and a decision that wants the mute again (Silent,
  then Announce) drops it. Unloading waits at most `CLOSE_QUIET_MAX_MS`, and only when it holds a mute.
- **What is owed is sent, failure or not, across a reload.** A send that fails (anything but
  `thread_not_found`) stops new takeovers and gives every level back, and is itself stored under
  `outbox:` and tried again (`SEND_RETRY_MS`) while still news, then given up with an error.
  Notifications already owed keep going out: bb discarded them under the mute, and a give-back does not
  make bb send an old event. Unloading first lets event handlers still looking things up finish and
  their notifications go out (`hooks.dispose()`, at most `DISPOSE_DRAIN_MS`), waits for sends under way,
  and leaves the outbox in storage; the next instance takes it up when it becomes ready and reads it
  again every `RETRY_MS`, since bb drains a plugin's handlers only after its unload hook and a late one
  can still store a failed send. A lookup can outlast both drains, after which bb has invalidated the
  old instance's storage and calls, and on a disable or a removal there is no next instance at all. So
  every event registers its plain-sentence notification as it arrives (`arrive`, before any lookup), and
  when Herald's drain runs out, the unloading instance decides each one still out itself — from its own
  records, which are current, with no level change — and sends it at once if a Herald mute may have
  held it back; its lookup returning later sends nothing. This works the same for a reload, a disable
  and a removal. An earlier version stored such events undecided for the next instance, which lost
  them on a disable and when the next start came after the records' retention (review pass 5). The
  outbox holds only sends that failed, which need no records to be retried. `push.status` names threads still muted by Herald
  while it retries a give-back.
- **Obligations belong to the event, not the banner.** Every event whose lookups finish gets its
  notification decided, even one a newer event or turn has replaced for the banner (`admit`): an earlier
  question still waits when a later one was answered, and bb was muted for both. Such an event goes
  with the plain sentence, and only settles (`takeOver` false): it changes no level, so it cannot
  re-take a thread given back meanwhile. A thread archived or deleted while loaded is not taken over
  again (`forgotten`) until bb says it was unarchived (`thread.unarchived`). With model-written sentences, the notification goes out with the event's own
  sentence when it lands (or the plain one if the tool fails or Herald unloads), whatever happened to
  the entry meanwhile. `send` judges news itself and notifies when it cannot read whether a question was
  answered.
- **A decision that cannot read bb** sends if Herald holds a record on the thread or on an ancestor it
  read; when even the ancestors are unknown, if Herald holds any record at all.
- **Given back** when the switch goes off (`settings.onChange`), when the choice becomes Silent (at the
  menu change or the next event), on archive (deleted: the record is dropped), on every unload — bb's
  `onDispose` is the only hook for a disable or a removal, so a reload gives everything back and the new
  instance takes threads over again as they run — and after a failed send.
- **No takeover unless bb can send.** `notifications.send` must be discoverable
  (`experimental_discoverRpc`, read loosely so bb 0.47 says "needs 0.48.1" instead of throwing; cached a
  minute).
- **Across a reload,** the new instance changes no level until the old one has drained (the same drain
  signal and 60 s timer as the store), because the old one is giving every level back meanwhile. It
  still sends what the records in kv say Herald's mutes held back, `releasedAt` included, and takes up
  the old one's outbox once ready. On unload, a notification still waiting on a model-written sentence
  goes out with the plain sentence (`hooks.dispose()` resolves once sent). Events the old instance no
  longer hears can be given back while bb reads, so a reload can, rarely, notify one twice.
- **Known limit: bb's levels have no owner.** A Muted someone else sets on a thread Herald already holds
  reads the same as Herald's, and is given back with it; a mute another writer lands between Herald's
  read and its write is remembered as the earlier level. The level RPCs expose no owner or revision, so
  this cannot be fixed from Herald. The supported order, in the README: set the thread to Silent in
  Herald before Herald ever takes it over, or, if it already has, set Silent and wait until bb shows the
  thread's level is no longer Muted (`bb push-notifications thread <id>`; a give-back waits for quiet, or
  a minute per retry when bb is unreachable) before muting it or letting another plugin mute it.
- **Not news is not sent,** as bb judges it at its flush: a thread gone, read since the event, a finished
  turn no longer idle, a failed one no longer in error, a question answered. Herald does not coalesce
  events within two seconds as bb does, and a turn that ends with no text is not notified (Herald drops
  it).
- **The text.** Title: the thread's name, then ` · project` when both fit in 80 characters (bb's cut);
  body: the sentence on one line, cut at a word to 180. `threadId` is always the event's own thread, so a
  tap opens it: bb's web and desktop clients call `navigate.toThread`, and the mobile app opens
  `/threads/<id>` from the push data (checked in bb's source at desktop-v0.48.1).
- **Off costs nothing.** With the switch off and no record on the thread, a decision reads only kv;
  `server.test.ts` checks no `plugins.*` call is made.

## The phone app's alerts

The owner's iPhone app, bb shell, sends its own alerts (with Reply) from its bridge plugin,
`bb-shell-bridge`. From 0.9.6 a plugin may supply a finished or failed turn's text through its
`alerts.text` RPC, and from 0.9.7 have a finished turn's alert dropped through `alerts.skip`; the contract is
that plugin's README, "Supplying an alert's text" (gpambrozio/bb-shell-ios). `pushWhen` in
`server/hooks.ts` supplies the sentence at the one place a notification goes out, and `sendOwed` skips the
alert at the one place a quiet turn's is let go. What must stay true:

- **A text is exactly what Herald notifies.** Same decision (`owes`), same sentence, for `finished` and
  `error` only. Nothing for a thread bb would not have notified. The bridge does
  not know why nothing came: on a thread whose bb level is muted it waits 45 s, then shows the agent's own
  words. It has its own setting for child threads, so a child Herald muted whose finished turns bb would not
  notify is alerted late and unsummarised, unless the tool kept the turn quiet.
- **A skip is only the tool's own choice of silence**: a finished turn that lands `quiet` or `written`, with
  the push switch on as the turn ended. It does not ask `owes`, since the phone app alerts by its own
  settings, not bb's level. A tool that failed or timed
  out, a failed turn, a question and an approval are never skipped: `pushSentence` answers null for none of
  them.
- **Both are decided as the turn ends, not as the sentence lands.** A skip follows the switch as Herald read
  it for that turn; a text follows the notification owed then. So switching off does not recall what is under
  way: a turn whose sentence is still being written gets its text or its skip, even once the levels are given
  back. A turn that ends after the switch-off is never skipped, and gets a text only if bb was still muted for
  it (the give-back waits for three quiet seconds, or longer when it fails).
- **The mute is part of the contract.** The bridge waits for a slow sentence only where bb's own push for
  the event is silenced on the thread or above it, which `server/push.ts` does. Change the muting and
  model-written sentences come too late for the alert, which otherwise goes after two seconds.
- **Only while the event is the thread's newest** (`newestArrival`). The bridge matches a text to an alert by
  thread, kind and time, so an earlier turn's sentence landing after a newer turn ended would show on the
  newer one's alert. A new turn, a newer event or an archive therefore drops it, and a skip likewise; the notification
  still goes to `push.send`, which judges news itself.
- **Neither, once Herald may be missing events** (`tellPhone`). To turn a plugin off or remove it, bb 0.52
  first stops its events, then waits for its host workers (Herald's after-speaking hook may take three
  seconds), and only then runs its dispose hook; its calls work throughout. So before each call Herald calls
  its own `registered` RPC, which bb finds in the list it delivers events from: no answer, no call. From the
  dispose hook on, it makes none. The notifications it owes still go out; the phone's alert falls back to
  the agent's words.
- **A late call needs no cutoff.** The bridge waits its 45 s after gathering events for two, so the plain
  sentence of a writer that ran out its own 45 s can still be in time. Once the alert has gone, bridge 0.9.7
  ignores a text or a skip and does not keep it for the next turn.
- **Never in the way.** The call is not awaited, by the notification or by the unload, is made once per event
  (the outbox's retries are bb's notification only) and is given up after `PHONE_ALERTS_TIMEOUT_MS`. A server
  without the bridge is the normal case: one info line per load for each of the two calls until it works,
  counted apart because bridge 0.9.6 takes a text and refuses a skip. The line has the error's status or
  name only, since its message could quote the sentence.

## Turn ends: repeats, silence, interruptions

- **A repeated turn end is dropped.** `thread.idle` has no turn id, so a repeat is a second idle for the
  same thread inside `TURN_REPEAT_WINDOW_MS` with no `thread.active` between them (the generation).
- **An empty turn is dropped** — a compaction, a bare tool run. This is checked *before* the repeat
  test, so a silent end cannot stand in for the real turn end that follows it.
- **A failure within `INTERRUPT_GRACE_MS` of an interaction that was interrupted** is dropped: the user
  stopped the turn while it waited on them. bb records that as the interaction's `interrupted` status,
  read through `interactions.list` when the failure arrives.
- **Streamed chunks are not re-joined.** bb assembles `lastAssistantText` itself (the same way
  `GET /threads/:id/output` does); Herald uses it as it comes, trimmed, with nothing added between the
  pieces. Paseo's `latestOutputText`, which joined Paseo timeline chunks, is gone with the timeline.

## Answering an interaction fires nothing

bb has no event for a resolved interaction, and the thread stays `active` across it. Two things cover
that: `Liveness` asks before the list goes out and removes an answered entry; and the app hides an
interaction entry the moment bb's sidebar state says the thread no longer waits for input
(`hasPendingInteraction`, live through `experimental_useSidebarThreads`). The announcer checks that an
announcement is still in the latest list before it speaks.

A finish is not always one: a provider can report a turn as finished and carry on. `Liveness` hides a
finish whose thread is running again, on a reading at most `RUNNING_TTL_MS` old, and so does the app's
join. Never apply that to a question or an approval — a thread waiting on one is mid-turn, and the rule
would hide every one of them.

## What the store means

One entry per thread: **its last Herald event**, with the sentence for it. It is replaced by the next
event and removed when the thread is archived or deleted (the events, and `Liveness`, cached 30 s, for a
thread that vanished without one). **Nothing else removes it, on purpose**: not the user reading the
thread, not answering the question, not the next turn. The first version followed bb's unread rule and
dropped an entry once the thread was read or answered — which meant a turn ending on the thread the user
was looking at was marked read at once, so its sentence vanished from the composer and was never spoken.
Now the sentence stays above the composer and is spoken whether or not bb thinks the thread is unread.

The one exception is **a sentence still being written** (`pending`): when the agent works again before
it lands — on a new prompt, or on its own — `hooks.active` takes the entry back and nothing is spoken.
A sentence already written stays through the new turn. bb's unread rule and its pending interactions
still decide what the *panel* lists; that join is `app/rows.ts`, in the app, and the composer banner
reads Herald's entries directly (`app/banner.tsx`) so the two can differ.

Hidden threads are ignored entirely — another plugin's background workers: bb keeps them out of the
user's attention too.

**`load()` merges, it does not overwrite.** `server.ts` awaits it before registering any listener, but
the merge stays: a live upsert or removal during a read wins (`touched`), a conditional removal that
arrives before its entry was read is held and applied as it merges (`deferredRemovals`), and a write
queued during the read waits and mirrors the merged map. A saved entry this version cannot read is
dropped, with a warning.

**A reload reconciles.** Storage is **closed, then flushed** (`store.shutdown()`) before the old instance
signals its replacement to read it again; closing freezes the map, so nothing requested afterwards
reaches storage. bb starts the new instance *before* it disposes of the old one, so the new one
reads storage while the old one may still be writing. When the old one has drained and flushed, it says
so (`server/reload-signal.ts`: an `EventTarget` on `globalThis`, keyed by plugin id — both instances run
in the bb server's one process), and the new one calls `store.reconcile()`: storage wins for every
thread this instance has not itself changed since it last read, including removals.

**A read waits for any write already under way**, and then mirrors the merged map. Mixing them broke the
kv backend's bookkeeping: the read recorded a row the older write's snapshot did not have, and the write
then deleted it.

Rows are one kv value per thread (`entry:<threadId>`) rather than one array, because a value is capped
at 256 KB; a write touches only rows that changed.

## Speech happens in the app

The bb app is web React on every client — Electron on the desktop, a browser tab, and the mobile app,
which is a native shell around the same web app in a WebView. So both engines exist everywhere:

- **`say` (default):** `speech.render` has the server's Mac run `say -o … --file-format=WAVE` with the
  sentence on stdin (16 kHz mono) and returns the WAV as base64; the app plays it through one reused
  `<audio>` element. A render that fails or a playback that is refused falls through to the browser voice,
  reported once.
- **`web`:** the Web Speech API with this device's voices. `speak()` resolves `true` when the utterance
  was heard and `false` when it was refused — a guard timer resolves it too, because a browser that
  refused it fires no event, and then it counts as heard only if it had started.

`speechPlatform()` tells the clients apart the way bb's push-notifications plugin does: `window.bbDesktop`
is the desktop shell, a `window.bb.native` bridge is the mobile app, anything else a browser tab. These
are bb internals, not SDK; if a later bb renames them, every client reads as a browser tab.

- **Desktop** plays unprompted.
- **Browser tab and mobile app** play only after the page has been tapped once, and the mobile app only
  while it is on screen — a locked or backgrounded phone is suspended, and push-notifications reaches it
  instead. Android's WebView has no `speechSynthesis`, so there only `say` speaks. *Speak in the mobile
  app* is off by default (Paseo could not speak on a phone at all).

**A browser grants audio to the task its gesture ran in, so every press handler calls `primeSpeech()`
before its first `await`.** It starts a silent clip on the element every later playback reuses — WebKit
unlocks the element, not the page — and an inaudible utterance. Take it out and browser announcements
never start. **Whether the page is unlocked is tracked explicitly** (`isAudioUnlocked`: a playback or an
utterance was heard, or a prime played), never read off the element's `src` — a refused automatic
playback sets that too, and must not stop the next press from priming.

**The switches mean what they say.** `blockedMessage()` is the single gate — *Mute here*, the master
switch, then the platform switch — and returns the reason. An announcement is gated when it is about to
be said, not when it arrived, and a blocked one is logged and dropped. **An explicit press is forced
through**: *Test voice* and *Read again* (on each card, in the timeline and on the composer banner) pass `{ force: true }`
and speak even with announcements off or this device muted — the owner's choice, and it is also the
press that unlocks audio. Every play control is hidden where `canPlaySpeech()` is false.

**What is spoken is short.** The plain sentence says the start of a name (`SPOKEN_NAME_MAX`), a headline
and a detail (`SPOKEN_PART_MAX`) — a permission can carry a command kilobytes long, which the card keeps
whole; and `speechText` never returns more than `MAX_SPEECH_CHARS`, the server's render limit, whatever
an older entry stored.

**One window speaks each announcement.** Windows of one app share an origin, so each announcement is
claimed by event id (`app/claims.ts`): a `localStorage` marker checked under a Web Lock named for the
event, held only for the check. Three rules keep a window that cannot play from silencing one that can:

- a window claims only if it may play unprompted — the desktop app, or a page already unlocked;
- a window whose playback is refused (the `<audio>` rejects and the voice is not heard) releases its
  claim;
- a window that lost the claim keeps the announcement and **hears the release**: the refused window
  writes the event id to one notification key (`releaseKey`), which fires `storage` in every other window
  of the origin (`onClaimReleased`), and the window tries again then — however long the refused attempt
  took. **Only that write notifies.** A claim key removed for any other reason — the day-old pruning —
  is silent; when every removal counted, a window that had lost an announcement said it again the next
  day. It checks again that the
  announcement is still current and not blocked, and forgets it once the announcement is withdrawn.
  (Timed retries were tried first; a slow render plus a refused voice outlasted any fixed window.)

The first build elected one window with a lock held for its lifetime instead; a window or a replaced
plugin generation that never released it would have kept every other window quiet. Different devices
each speak, by their own switches.

**An announcement withdrawn while it waited is not said.** Deliveries queue; when one's turn comes, its
event id must still be in the latest list (the thread may have resumed, or been answered). *Read again*
and *Test voice* are exempt.

**The announcer reports to the server.** What it spoke, and why it stayed quiet, goes through the `log`
RPC into `bb plugin logs herald` (prefixed `app:`), because the app's console is out of reach on the
desktop and mobile apps. Read that first when the user hears nothing.

The first list a window reads only seeds what has been said: what was waiting when the window opened is
not news. After that the list is re-read on every realtime nudge (`entries`), on every reconnect, and once
a minute as a backstop — so the page has no Refresh button. Its header has *Mute here*, *Test voice* and a
Settings button that goes where bb's own `openSettings()` goes (`/settings/plugins/<pluginId>`); the
panel SDK has no call for it, so `app/open-settings.ts` pushes that route as `firstmate-crew` does.

The **count on the sidebar entry** is the page's own rows, through the nav panel's `experimental_useBadge`
(bb 0.47, SDK 0.6.75): a hook bb calls in the plugin's scope, which returns `{ count, tone: "critical",
label }` or null when nothing waits. It reads the same store the overlay fills, so it costs no read of its
own. bb 0.46 drew nothing for the `experimental_sidebarAccessory` component this replaced, and refuses
the new key (`unknown field`), which is why `engines.bb` is `>=0.47`.

## Speech hooks

A *before speaking* and an *after speaking* command per machine, empty by default
(`server/speech-hooks.ts`, one kv row `speechHooks` by bb host id). The host-rendered form has one value
per setting for every device, so they live in storage and in a section of their own.

- **They run on the speaking window's machine, through a `bb.host` entry.** A bb app window has no way to
  run a command, and `window.bbDesktop` exposes no exec. What it has is its machine's host daemon: bb's
  desktop app runs beside one, which answers `GET http://127.0.0.1:<port>/status` with its `hostId`, on the
  ports `system.config().localHelperPorts` lists, for the server's origin (CORS). bb's own app reads it for
  the native folder picker. The window reads it (`app/speech-hooks.ts`), opens a run with
  `hooks.begin({ hostId, runId })`, and the server calls the host entry on that host. The endpoint is bb internals, not SDK; if it moves,
  the hooks stop and the settings say this machine is not found.
- **Only the desktop app runs them.** A browser tab can be on any machine and needs a Local Network
  Access prompt to reach a local port; the mobile app has no daemon. Both skip without a read.
- **The command never travels from the window.** `hooks.begin` names the machine and a run id; the
  server sends the host the commands it stored for that machine. `hooks.set` stores what the owner typed;
  any bb client could, as any can already run a terminal on any host.
- **The after hook is owed by the machine, not the window** (`host/sessions.ts`). A window's run of
  speech is a run id; the host entry keeps one session per machine: the first open run runs *before*,
  runs that join wait for it, and *after* runs when the last open run ends — so two windows on one
  machine, or a claim handed from one to the other, share one pair. A run ends by its window's
  `hooks.end`, by its lease running out (30 s, renewed every 8 s by the window while it speaks; a
  window that closes, reloads or loses the server stops renewing), or by the worker's dispose (plugin
  reload, disable, removal, daemon shutdown). *After* always waits for *before*, and a new session's
  *before* waits for the last *after*. Each open run holds a worker lease, so the idle stop cannot drop
  an owed *after*. Only a hard kill of the machine or its daemon loses one; say so wherever the pairing
  is promised.
- **Renewal tolerates a bad moment.** Only the machine answering that a run is *not* open stops the
  window's renewals; a failed call, or the server unable to reach the machine (`open: null`), is tried
  again at the next tick. Three renewals fit in a lease, so two failures in a row do not end a run.
- **Dispose fits bb's budget.** bb's worker (`plugin-host-worker`, bb 0.49) gives `dispose` 5 s and then
  calls `process.exit(1)`, and the daemon SIGKILLs the worker 5 s after asking — so a hook still running
  then would lose the timeout that lived in the worker. `HookSessions.dispose` kills a running *before*
  at once, gives *after* `DISPOSE_BUDGET_MS` (3 s), and kills whatever still runs when that is up; the
  report waits at most 500 ms more. `host/run-hook.ts` also kills every running hook's process group
  from a `process.on("exit")` listener, which covers every way the worker leaves except a SIGKILL.
- **What the machine did alone is reported twice.** A run ended by expiry or dispose goes out as the
  host signal `afterWithoutWindow` (logged by the server, with the machine) *and* as a line on the
  worker's stderr, which the daemon logs as "Host plugin stderr" — the path that still works during a
  shutdown, when the link to the server may be gone or the server's instance being replaced. A dispose
  that finds an *after* still running from a window's `end` (or an expiry) does not run it again: it waits
  for it within the budget and reports it with its session's run ids, since the `end` call may never get
  to answer.
- **`host/worker.test.ts` runs the built `dist/host.js` in bb's real worker** over its IPC protocol
  (from the desktop app, the global `bb-app` CI installs, or `BB_HOST_WORKER`), since the SDK's
  in-process harness has no disposal deadline. It is skipped without a worker or a build, and fails on
  a build older than the host sources: run `bb plugin build` before `npm test` when changing them.
- **Order-proof calls.** bb does not deliver concurrent host calls in order, so `end` may reach the host
  before its `begin`: the host remembers ended run ids for ten minutes and opens nothing for them, and
  `end` is safe to repeat. The window binds a run to one machine and run id when it starts; its deadline
  (7 s) only ends the wait for speech — a machine lookup still pending then is never sent on, while a
  `begin` already sent is left to finish and is still ended (`app/speech-hooks.ts`). `Announcer.stop()`
  ends the open run itself, without waiting for a delivery that may be stuck on a render.
- **When, in the announcer:** the run starts just before the first sound of a run of deliveries (beside
  the `say` render, so *before* adds no wait of its own), and ends in the `finally` of the delivery that
  leaves the queue empty — after a refusal or a throw too. A delivery that is skipped (blocked, claimed
  elsewhere, withdrawn) starts none. Presses (*Test voice*, *Read again*) start runs like announcements.
- **Never in the way:** the host kills a hook's process group at `SPEECH_HOOK_TIMEOUT_MS` (5 s) and
  resolves on `exit`, not `close`, so a background child holding stderr cannot hold speech. Nothing on
  the window's side rejects. Failures are logged by the server, with the machine.

## Icons

bb's icon names are its own set (about 170, listed in `app/testing/bb-icon-names.ts`), not Lucide's: there
is no `Volume2`, `RefreshCw`, `Megaphone`, `Shield` or `Loader2`, and a name bb does not know renders as its
generic bolt with no error — the first build shipped three such buttons. The megaphone and the two speakers
are Lucide SVGs (ISC, `icons/LICENSE`) declared in `bb.branding.experimental_icons` and drawn as
`herald/<name>`; the branding icon is the megaphone file. `app/icons.test.ts` checks every name Herald uses
against bb's list and the manifest. Refresh the list from bb's app bundle (`ICON_NAMES`) when the SDK moves.

## The sentence in the thread

A plugin cannot add a row to a thread's timeline, so Paseo's transcript card is gone. On bb 0.48.1 and
newer each sentence is a **card in the timeline** instead (below). On an older bb, which has no slot for
it, the latest sentence sits in a **composer banner** (`app.composer.customize`, thread scope, registered
only there) — where the user is about to answer — with a play button, and stays there, read or not and
through the next turn, until the next event replaces it. It reads Herald's entries, not the panel's rows.
A switched-off kind gets no banner.

The owner wanted the previous sentence in the chat right before the next prompt, to find a turn by its
summary. **bb 0.44 has no way for a plugin to write a passive row into a transcript** — checked
against the SDK and the server bundle: no append or annotate call on threads; `bb.ui.requestInput`
writes a row but it is an interaction (the thread waits for input, bb notifies, the row reads
"Submitted …"); extension rows are written by provider bridges only; system messages are delivered to
the agent and start or steer a turn; prompt parts can be `agent-only` but not user-only; the dispatch
hook can only proceed, wait or reject. So the nearest thing is a **thread panel**
(an action tab, `app.slots.experimental_tab` with `context: { kind: "thread" }`, `app/history-panel.tsx`): the sentences of the thread's past turns,
newest first, from `server/history.ts` — appended by the hooks' `remember` when a sentence *lands*
(plain, off, or the model's; never a pending one taken back), one kv row per thread capped at
`HISTORY_LIMIT` items with the headline cut at `HISTORY_HEADLINE_MAX` and the text at `MAX_SPEECH_CHARS`
(fifty uncut error headlines passed kv's 256 KB row), kept on archive and deleted with the thread. It re-reads on the entries nudge, since a
sentence landing is also an entries change. bb keeps a closed panel's tab mounted, so on bb 0.48 the tab
asks `experimental_useTabVisible` and, while it is not showing, stops its 15 s clock and only notes a
nudge, reading once when it shows again. If bb gains a plugin-written timeline row, write the
sentence there at the end of the turn and this panel becomes a convenience.

**On bb 0.48.1 every sentence is a card in the timeline** (`app/timeline.tsx`), through
`app.slots.experimental_messageMetadata`: a component bb mounts beside every realized message, given its
id, thread, `createdAt`, `turnId` and role. It draws either *above* the message or in its action row,
which bb shows only while the message is hovered or focused (`opacity-0`, a fixed 20 px line, checked in
bb desktop-v0.48.1 and a 0.48.2 nightly); there is nothing below a message, and the timeline-renderer
slot (the guide's "Timeline entry content") is only for rows a provider plugin writes. The owner asked
for each sentence under the message that led to it, and chose, given that, **a card just above that
message**: the turn's final answer for a finished turn, the answer (or the prompt) before a question,
plan, permission or error. It is styled as the composer banner was — bb 0.48.1's banner `card` chrome
(`rounded-lg border border-border bg-surface-raised-solid`, theme tokens for light and dark), then
`Herald · <kind>`, the sentence and *Read again*, with 10 px below it — and the banner is not
registered where the card is, since the newest sentence's card shows
as soon as it is written. What must stay true:

- **The server places, the app only matches ids** (`server/placement.ts`, RPC `history.placed`). It
  reads `bb.sdk.threads.timeline` (content deferred) newest page first — twenty turns a page, paged
  with `timelinePage.olderCursor` — until it has read a message at or before the oldest sentence still
  to place, at most `PLACEMENT_PAGES_MAX` pages; a sentence further back is given up on
  (`messageId: null`), once. A sentence's time is its history `createdAt`, taken as the event is
  recorded; the message at the same millisecond counts as before it. The rows' ids are the ids message
  metadata receives.
- **Each sentence belongs to its own turn.** Every top-level row carries its turn's id (`turnId`): a
  prompt the turn it started or steered, an answer, a work or system row, and a finished turn's "Worked
  for" row (`kind: "turn"`). The event's turn is the turn of the latest row at or before it that is not
  a prompt — a prompt sent meanwhile may already belong to the next turn — and the message is chosen
  among that turn's top-level messages only, so a sentence never lands on another turn. A prompt bb has
  not delivered (`turnRequest.status` other than `accepted`: queued behind the running turn, or
  refused) led to nothing and is never a candidate (review pass 1 of the rework).
- **Only top-level rows count.** bb 0.48.1's projection is **flat while a turn runs** (its prompt,
  answers and work rows, no "Worked for" row) and **folds a finished turn**: its work and the messages
  in it go into one "Worked for" row, whose messages metadata reaches only when expanded — its
  intermediate answers, and a message another thread or bb sent into it while it ran (an accepted steer
  whose initiator is `agent` or `system`, such as a child's report reaching its running parent, is
  groupable). So the message is the turn's last one at or before the event; but when the turn has
  folded and that is a prompt (the answers before the event are in the fold), it is the turn's final
  answer. A turn with no answer at all keeps its sentences on its prompt; a thread's first prompt is
  thread-scoped (no turn id), and then only such a prompt stands in — never a prompt of another turn,
  such as a task queued during the first turn, which keeps its earlier time (review pass 2); with none,
  the sentence stays unplaced.
- **A place is kept** with the sentence (`SentenceHistory.place`, never moved once set) only once its
  turn is over: when the thread was idle or failed both before the page was read and after it
  (`TimelinePort.running`, asked twice: a page read while a turn ran can hold an answer that turn folds
  as it ends, and a turn can start while the page is read), or when a later turn has started (the
  newest row belongs to another turn). Even a prompt is only for now while its turn runs: an early
  question or permission sits on it until the turn's final answer exists. Any other place is drawn but
  looked for again on the next read. A sentence replaced for the same event starts with no place.
- **When a thread reads** (`app/timeline-store.ts`): when its first message shows, when the server
  publishes `SENTENCES_CHANNEL` with its id — once a remembered sentence is saved (which is how the
  newest card appears), and at every completed or failed end of a turn, since a turn that ends folds
  what a place was drawn on for now, even a quiet end that remembers nothing; the bridge hears it once
  per window — and after a reconnect. One read per thread at a time, one more queued; a thread with no
  message on screen is forgotten, so opening it reads afresh.
- **Older bb keeps today's behaviour.** `registerTimelineSentences` registers only when `app.slots` has
  the slot, and the app registers the composer banner only when it did not, so `engines` stays at
  bb 0.47; the SDK is pinned at 0.6.216 (bb 0.51) for its typings.
- **The server places too, so the Herald page opens a sentence at its message** (`server/open-at.ts`,
  bb 0.51). A settled place keeps its message's `messageSeq` (the timeline's conversation rows carry it
  from bb 0.51; bb 0.50.1's server has none) beside `messageId`, and the page passes it to
  `navigate.toThread(threadId, { messageSeq })`. Only a settled place keeps one: a reply still streaming
  reports the sequence of its latest update. For the page to know it without the thread ever on screen,
  the server runs the same placement itself once a remembered sentence is saved and at every completed or
  failed turn end — one run per thread at a time, one more queued, aborted at unload — and nudges
  `ENTRIES_CHANNEL` only when it kept a new sequence. A thread with no sentence to place costs one kv
  read. A run that settles a place whose message has no sequence shows a bb before 0.51, and the server
  stops placing until the next load (`placementRunOf`), so an older bb reads no timeline it did not
  before. The waiting rows are entries, so `list` adds each entry's sequence from its thread's history by
  event id; it is never stored on the entry. A sentence placed before 0.14.0, or on an older bb, has a
  `messageId` and no sequence, is not placed again, and opens the thread as it is. bb 0.47 to 0.50's
  `toThread` reads only `split` from its options (bb-app 0.50.1's app bundle), so a sequence would be
  ignored there anyway. bb 0.51.0's reveal itself sometimes loses to the thread's first scroll to the
  bottom: opened from the Herald page in a fresh dev bb window, it landed on the message five times in
  six, and at the bottom once, with `#msg=<seq>` in the URL each time. That is bb's; the shot list's
  `open-at-message` GIF fails its run rather than record a miss.
- **What it shows is the history**: exactly the sentences the Herald tab lists. A finished turn the
  tool kept quiet, and a waiting event it answered with silence, are not remembered, so they show
  nothing here either; one it wrote down unspoken (`written`) is remembered and has its card. A sentence still being written has no card; the Herald page says *Writing the
  sentence…* meanwhile.
- **Known limits.** A message edited away or hidden by a context clear takes its cards with it. A
  sentence's time is taken as its event is recorded, a moment after the event, so an answer written in
  that moment counts as before it.

**The header button is the older header slot on every bb** (`app/header-action.tsx`, `registerHistoryOpener`):
`experimental_threadHeaderAction`, the megaphone as an icon button of its own, one 28px control as that
slot asks. On bb 0.48 its component calls `experimental_useAppPanel().toggleTab`, so a second click closes
the tab (bb's thread view wraps its header in the panel's provider); on bb 0.47, which has no panel
controller, it opens the tab through `useBbNavigate().openThreadPanel`. **Do not move it to a header thread
action** (`experimental_threadAction` with `placement: "header"`), as 0.5.0 did: bb 0.48 draws every
plugin's header actions as *one* split button — the first as its main action, the others in its dropdown,
whatever their `group`, which only sorts them (bb-app 0.48.0's thread header, and the SDK 0.6.94 doc of
`PluginThreadActionPlacement`) — so Herald's button held Diff Review's Review, or sat behind bb's Commit, and
the owner wants Herald a button of its own. bb 0.48 marks the old slot retired ("existing callers keep
rendering and `bb plugin build` warns"), so **a future bb may drop it**; then the header thread action is
the way back, sharing the split button. Never register both, or the header shows two. The slot and
`openThreadPanel` are gone from the 0.6.94 typings and reached through casts; the build's warnings about them are expected.

**Telling bb 0.48 from 0.47 in the app** (`app/bb-features.ts`). A named import of a member the running
bb lacks fails the build — bb's builder shims `@get-bb/plugin-sdk/app` with its own app's members, and a
git install is built by the bb that runs it. A namespace member it lacks compiles to `undefined`, so
`HAS_PANEL_CONTROLLER` reads `experimental_useTabVisible` and `experimental_useAppPanel` through `import * as`.
Those members came with the panel controller (bb#6356) and header thread actions (bb#6388) in the same release. Use this for any
other 0.48-only app member while `engines.bb` is `>=0.47`.

The **Herald page lists the same rows across threads** below its waiting list: `SentenceHistory.recent`
lists the `history:` keys (`kv.list(prefix)`), reads each row and merges them newest first, so there is
no second index to keep in step — a deleted thread's row going away takes its sentences off the page.
It awaits the history's pending writes first, because the hooks publish the nudge before the write
lands. Every open page hears the same nudge, so callers at once share one scan (unless a write was
issued since it started), and the page keeps one read in flight with at most one queued after it. A
deleted thread publishes once its row is gone: archiving already took its entry, so `gone` has nothing
to publish about. `server/recent.ts` then names each thread and project by asking bb at read time (one lookup per
thread): a renamed thread shows its new title, an archived one stays listed, and a thread bb answers
404 for stays listed with `threadExists: false` and nothing to open. The length is the stored
configuration's `recentHistoryLimit`, 20 by default and at most `HISTORY_LIMIT`: past what one thread's
row keeps, the merge could skip a busy thread's sentences that its row had already let go. Changing it
publishes the entries nudge so an open page re-reads.

## Checking it

`npm test` covers everything without a running bb: the text, the store, the hooks against fakes, the
server end to end against the SDK's fake host (event → entry → realtime → list, and no thread spawned),
the announcer with fake audio, and the app's slots rendered with the SDK's app harness. What it cannot
cover, check by hand after `bb plugin reload herald`:

1. Let a thread finish a turn. The page shows it with its sentence at once, and the desktop app speaks
   it. The `app:` lines in `bb plugin logs herald` say what was spoken, or why not.
2. Ask a thread something that makes it ask you a question; answer it; the row goes from the Herald page
   at once, and the question's card stays in the timeline.
3. With the thread open on screen, let a turn finish: bb marks it read at once, and the sentence is still
   spoken and its card shows on the turn's answer. Send a new prompt while a sentence is being written:
   no card comes and nothing is spoken then; with the model on, the next turn's sentence covers both.
4. In a browser tab, nothing is spoken until **Test voice** has been pressed once.
5. Switch a kind off in Settings → Plugins → Herald and trigger it: the row says "Not announced" and
   nothing is spoken.
6. Switch *Write each sentence with a model* on (the tool defaults to claude) and let a thread finish: the row
   says "Writing the sentence…" for a few seconds, then the model's sentence replaces it, is spoken once
   and its card appears on the turn's answer. Reload the plugin while a sentence is being written: the entry goes, unspoken. Then,
   under *Model-written sentences*, pick the tool *custom*: a *Custom command* field
   appears under the select, filled in with the Claude command. Save a command that does not exist:
   the plain sentence is spoken and the log says why. Pick *claude* again: the field goes. Then add to
   the prompt "say nothing if the output only says Captain, shipshape." and have a thread end its
   turn with exactly that: the row goes, no card comes and nothing is spoken; a question it asks stays
   listed as "Not announced".
7. With a thread waiting, Herald's sidebar entry carries the count, and its tooltip says "1 thread waiting
   for you"; open the thread so nothing waits, and the badge goes. Each waiting row starts with the same
   status glyph as the thread's sidebar row.
8. Open a thread's menu (its sidebar row's ⋯, or right-click): **Herald** shows *Announce*. Pick *Silent*
   and let the thread finish a turn: it is listed as "Not announced" and nothing is spoken; the choice
   shows in a second window too. Set a coordinator to *Questions only* with *Announce threads started by
   another thread* on: a worker's menu says *Questions only*, "Following the thread that started this
   one". Pick *Default* again and the thread announces as before.
9. Settings → Plugins → Herald: *Voice source* and *Speech rate* list words ("Voices of the Mac running
   bb", "Normal"), not `say` and `1`.
10. Switch on *Send Herald's sentences as push notifications* (on a test thread, not a real one) and start
    a turn: `bb push-notifications thread <id>` says `muted`. Let it finish: one notification arrives with
    Herald's sentence, and tapping it opens that thread. Set the thread to *Silent*: the level is back.
    Switch the setting off: every level Herald set is back. Turn bb's Push notifications plugin off: the
    Herald page says why nothing is sent, and no level changes.
11. On bb 0.48.1, let a thread finish two turns: each turn's sentence is a card ("Herald · Finished")
    just above that turn's final answer, the newest as soon as it is spoken, and there is no banner above
    the composer. Ask a thread a question: its card sits above the answer before it; answer it and let the
    turn finish: the card moves to the turn's final answer. *Read again* on one speaks it. Reload the
    plugin and open the thread again: they are in the same places. On bb 0.47 or 0.48.0 the banner is
    back and there are no cards.
12. In the desktop app, Settings → Plugins → Herald → *Speech hooks* marks *this machine*. Give it a
    before command that writes a file and an after one that appends to it, and press *Test voice*: the
    file says before, then after, and the log has "Ran the before-speaking hook" for each. A `sleep 30`
    before is stopped at five seconds and the sentence is still heard. Reload the window while a long
    sentence is being said: the after hook still runs, within half a minute, and the log says the window
    stopped answering. In a browser tab the section says it runs no hooks. A dev bb driven headlessly gets there with `bbDesktop` defined as a getter that
    returns undefined: Herald tests `"bbDesktop" in window`, and bb's own app, reading the value, stays a
    browser page instead of calling desktop methods a stub lacks.
13. With the Herald page open, run `bb herald mute`: within a second the page says Herald is muted on every
    device, and a sentence being said stops; let a thread finish meanwhile: it is listed and never spoken,
    not even after `bb herald unmute`. The page's Unmute button turns *Speak announcements* back on.
    `bb herald thread <id> silent` shows as *Silent* in that thread's menu at once.
