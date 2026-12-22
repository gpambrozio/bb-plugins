# Herald

Tells you, out loud, when one of your agent threads needs you. Ported from
[`paseo-plugins/herald`](https://github.com/gpambrozio/paseo-plugins/tree/main/herald).

When an agent asks a question, waits for a plan or a permission to be approved, finishes its turn, or
fails, Herald says one sentence about it — what is being asked and the choices, the command, or the start
of what was done — and the bb app speaks it.

- A **Herald** page in the sidebar lists every thread waiting on you, each with that sentence and how
  long ago it happened; the sidebar entry shows how many. The list keeps itself up to date. Tap a row to
  open the thread, or **Read again** on it to hear the sentence again. Below them, **Recent sentences**
  lists what Herald last said about any thread, in every project — the last 20 by default — with the
  thread, its project and how long ago; tap one to open its thread. On bb 0.51 and newer, a row or a
  recent sentence opens the thread at the message the sentence is about — the same message its card sits
  above — scrolled to and highlighted; a sentence Herald placed before version 0.14.0, or on an older
  bb, opens the thread as it is.
- On bb 0.48.1 and newer, **every sentence stays in the thread's conversation** as a card — "Herald ·
  Finished" (or Question, Plan to approve, Permission, Error), the sentence and a Read again button —
  just above the message it is about: the turn's final answer for a finished turn, the answer before a
  question, plan, permission or error. The newest one appears as soon as Herald says it. bb only lets a
  plugin draw above a message, not below it, which is why the card sits on top. Sentences from up to
  about sixty turns back are placed; older ones stay in the Herald tab only.
- On older bb the latest sentence sits above the thread's composer instead, with a Read again button,
  and stays there — whether or not you have read the thread, and through your next turn — until the next
  event replaces it.
- A **Herald** tab in each thread's side panel lists what Herald said about that thread's past turns,
  newest first, with when and a Read again button — a way to find a turn by its sentence. The last 50
  are kept per thread. The megaphone button in the thread's header opens it, and closes it again (on bb
  0.47 it only opens it).
- **Herald** in a thread's menu (the sidebar row's menu, right-click, or the thread's header) chooses what
  Herald announces for that thread: *Announce*, *Questions only* (a question, a plan or a permission to
  approve, but not a finished or failed turn), or *Silent*. *Default* follows the thread that started it
  — so silencing a coordinator silences its workers — and otherwise Herald's settings. On bb 0.48, select
  several threads in the sidebar to set them all at once. See [Per-thread choice](#per-thread-choice).
- *Mute here* silences announcements on the device you are on until the app reloads; *Test voice* says a
  sample sentence; the gear opens Herald's settings. Read again and Test voice speak even when muted —
  you pressed them.
- `bb herald mute` and `bb herald unmute` silence Herald on every device and bring it back, from a
  script such as a voice hook; while it is muted the page says so, with an Unmute button. `bb herald
  thread` sets a thread's choice from the command line. See [The command line](#the-command-line).
- Herald speaks whatever page you are on, with the Herald page open or not.

## Screenshots

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/page-dark.png">
  <img alt="The Herald page listing four threads waiting on you — a permission, an error and two finished turns — each with its sentence, above Recent sentences" src="docs/screenshots/page-light.png">
</picture>

_The Herald page: every thread waiting on you — a permission to approve, an error, finished turns — with
what happened and the sentence Herald said about it, and below them the recent sentences from every
project._

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/page-phone-dark.png">
  <img width="240" alt="The Herald page on a phone-width screen, with the same waiting threads and sentences" src="docs/screenshots/page-phone-light.png">
</picture>

_The same page on a phone._

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/thread-dark.png">
  <img alt="A thread with a Herald card above each turn's answer, and the Herald tab open beside it listing the thread's sentences, newest first" src="docs/screenshots/thread-light.png">
</picture>

_In the thread, each sentence is a card above the answer it is about. The megaphone in the thread's
header opens the Herald tab, the thread's sentences newest first._

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/thread-phone-dark.png">
  <img width="240" alt="A thread on a phone-width screen with a Herald card above each turn's answer" src="docs/screenshots/thread-phone-light.png">
</picture>

_The cards on a phone._

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/thread-menu-dark.png">
  <img width="360" alt="A thread's menu with Herald open on Default, Announce, Questions only and Silent" src="docs/screenshots/thread-menu-light.png">
</picture>

_**Herald** in a thread's menu chooses what Herald announces for that thread._

![From the Herald page to a thread: its cards, then the Herald tab opened from the header](docs/screenshots/demo.gif)

![An older sentence under Recent sentences opens its thread at the answer it was about, highlighted, rather than at the bottom](docs/screenshots/open-at-message.gif)

_On bb 0.51 and newer, a recent sentence opens its thread at the message it is about._

_The sentences in these images are model-written (*Write each sentence with a model* on); without it,
Herald says the start of the agent's reply instead._

## What Herald adds to bb's push notifications

bb's built-in Push notifications plugin already tells you when a thread finishes, fails or waits for
input, with the thread's own last words as the text. By default Herald runs beside it and changes
nothing there. What it adds:

- **A sentence written for the ear** — which piece of work it is about, what kind of event, and the
  question, the command or the start of the reply, kept short — instead of the first characters of the
  agent's reply.
- **Speech**, on the desktop app, in a browser tab, and in the mobile app while it is open.
- **One list of everything waiting on you**, with the reason and the sentence for each, which stays until
  you have read or answered the thread.

### Herald's sentences as your push notifications

Switch on **Send Herald's sentences as push notifications instead of bb's** (off by default) and the
notifications on your phone, desktop and browser carry Herald's sentence instead of the agent's last
words, for every thread Herald announces:

- **Which threads.** Every thread whose Herald choice is *Announce* or *Questions only* — the thread's
  own, or with *Default* the one it follows through the thread that started it and Herald's settings. A
  *Silent* thread keeps bb's own notifications.
- **How.** The first time Herald handles such a thread (a turn starting, or an event), it sets bb's
  notification level for the thread to *Muted* and remembers the level it had. From then on Herald sends
  the notifications that mute holds back — the same events bb would have notified at the level it
  remembered, each once — through bb's own Push notifications plugin. The title is the thread's name and
  its project (when both fit in bb's 80 characters); the text is Herald's sentence, cut at a word to bb's
  180. Tapping or clicking it opens that thread, on the phone, the desktop app and in a browser.
- **Questions only, and the per-kind switches.** These decide what Herald *speaks*; which events
  *notify* still follows bb's level. A Questions-only thread still notifies a failed turn, and a
  finished turn when bb's level for it is *All activity*; an event Herald does not speak goes out with
  the plain sentence. That way turning this on never loses a notification bb would have sent. A worker
  thread that Herald does not announce, under a coordinator it muted, still gets its questions and
  errors notified by Herald, because bb's mute on a thread also mutes the threads it started.
- **bb's Notifications menu shows such a thread as Muted.** Pick another level there and Herald leaves it
  alone; at the thread's next event it takes the thread over again and notifies at the level you
  picked. A thread you muted yourself, or that another plugin muted, before Herald took it over is never
  taken over. bb does not record who set a level, though: if you or another plugin set *Muted* on a
  thread Herald already holds, Herald cannot tell that mute from its own and gives the thread its old
  level back with it. To keep a thread muted in bb, set it to *Silent* in Herald, wait until bb's
  Notifications menu (or `bb push-notifications thread <thread>`) no longer shows it as Muted — a few
  seconds, longer if bb is busy or unreachable — and then mute it.
- **Giving the level back.** Herald puts the remembered level back when you switch this off, when the
  thread's choice becomes *Silent*, when the thread is archived, when Herald is disabled, removed or
  reloaded (bb has one hook for all of them; a reload takes the threads over again as they next run),
  and when a notification fails to send. It waits until the thread and the threads it started have been
  quiet for three seconds, so an event that just happened is notified once, by Herald. It never
  overwrites a level that is no longer Muted. If bb cannot take a level back, Herald keeps notifying
  for that thread, tries again every minute, and the Herald page says how many threads are waiting.
- **When it cannot.** It needs bb 0.48.1 or newer with bb's Push notifications plugin on. Otherwise
  Herald changes no level, bb sends its own notifications, and the Herald page says why. After a failed
  send, Herald gives every level back, says so on the page, and takes no thread over until you switch
  the setting off and on again or Herald reloads. The notification that failed is tried again for a few
  minutes, and the ones Herald already owed still go out: bb had held them back.
- **With the bb shell iPhone app.** The app's bridge plugin sends the phone its own alerts, with a Reply
  button. With bridge 0.9.6 or newer, Herald hands it each sentence it notifies with for a finished or a
  failed turn, and an alert still waiting shows that instead of the agent's words. With bridge 0.9.7 or
  newer, Herald also has it drop the waiting alert of a finished turn you had the model keep quiet or write
  down unspoken; an older bridge shows the agent's words for it. An alert already sent cannot be changed or
  taken back. The bridge waits about two seconds, and up to 45 more on a thread bb shows as Muted, then
  alerts with the agent's words: that is what you get when a sentence, or the choice to stay quiet, takes
  longer, when Herald reloads meanwhile, and for a turn Herald does not notify for any other reason, such
  as a worker thread's. The bridge's own settings decide which alerts it sends and whether they show any
  text. Questions and permission requests keep the app's own words. There is nothing to set up in Herald;
  without the bridge nothing changes, and Herald's log says so once for a sentence and once for a quiet turn.
- **With FirstMate Crew.** FirstMate Crew can send the first mate's own notifications for its thread
  too. If you use both, set the first mate's thread to *Silent* in Herald's thread menu, and wait until
  bb no longer shows it as Muted, *before* turning on FirstMate Crew's notifications, so only one of them
  notifies for it. Setting it to Silent afterwards can undo FirstMate Crew's mute, for the reason above.

What differs from bb's own: a turn that ends without any text (a compaction, say) is not notified, as
Herald does not announce it; bb's notifications arrive about two seconds after an event, Herald's as
soon as its sentence is ready — up to 45 seconds later with *Write each sentence with a model* on. When
Herald cannot be sure bb held a notification back — the first event of a thread Herald takes over, an
event just as a thread is given back, a reload — it sends it anyway, so you may rarely get one twice,
but never none. A notification that fails to send is kept across a reload of Herald and tried again.

## What you need

- bb 0.47 or later. On bb 0.44 to 0.46, install with `@^0.2.0` instead of `@>=0.5.0`.
- For the default voice, **bb running on a Mac**: its `say` voices render each sentence and the app plays
  the audio, so you hear the Mac's voices on every device. Otherwise each device's own browser voice is
  used.
- Sound needs a tap first everywhere but the desktop app: in a **browser tab**, press *Test voice* once.
  The **mobile app** speaks only while it is open on screen, after one press of *Test voice*, and only
  with *Speak in the mobile app* on (it is off by default); a locked phone hears nothing, and bb's push
  notifications reach it instead.

## Install

```bash
bb plugin install 'git:github.com/gpambrozio/bb-plugins@>=0.5.0' --plugin herald --tag-prefix herald/
```

The page is **Herald** in the sidebar.

## Settings

On the plugin's settings page (Settings → Plugins → Herald):

- **Speech** — the master switch (off is muted everywhere, as `bb herald mute` does); whether the desktop
  app, browser tabs and the mobile app speak; the voice source (the voices of the Mac running bb, or this
  device's browser voice); the speech rate.
- **Which events are announced** — questions, plans, permissions, finished turns, errors. A kind that is
  switched off is still listed on the page, without being spoken.
- **Threads started by another thread** — off by default. A child thread reports to the thread that
  started it, and you hear the parent's announcement rather than two. It is still listed. A choice made
  on the child thread itself, from its menu, overrides this.
- **Voices** — the Mac voice and the browser voice, and *Test voice*.
- **Herald page** — how many recent sentences the page lists below the waiting threads: 20 by default,
  from 1 to 50.
- **Write each sentence with a model** — off by default. On, a command-line tool on the Mac running bb
  writes each sentence from the event, the request and the agent's reply, so you hear "Login fix is
  done; nothing is left for you" rather than the start of the reply. Which tool, and the prompt, are
  under **Model-written sentences** further down the same page. See below.
- **Send Herald's sentences as push notifications instead of bb's** — off by default. See
  [Herald's sentences as your push notifications](#heralds-sentences-as-your-push-notifications).
- **Speech hooks** — a command per machine to run before Herald speaks and after it finishes. Empty by
  default. See [Speech hooks](#speech-hooks).

## Speech hooks

Under **Speech hooks** on the same settings page, each of bb's machines has two commands: *Before
speaking* and *After speaking*. Use them to pause your music, lower the volume, or turn on a light while a
sentence is read, then undo it:

```sh
# Before speaking, on a Mac
osascript -e 'tell application "Music" to pause'
# After speaking
osascript -e 'tell application "Music" to play'
```

- **Where they run:** on the machine whose **bb desktop app** is speaking, not on the machine running bb's
  server — a laptop connected to a bb on another Mac runs the laptop's hooks. The window finds its machine
  through the bb host daemon running beside the desktop app, so the machine must be one of bb's machines
  for that server; the settings mark the one you are on as *this machine*. bb's **mobile app** and a
  **browser tab** run no hooks.
- **How they run:** through the machine's shell (`/bin/sh -c`, `cmd.exe` on Windows), from your home
  folder, with `HERALD_HOOK` set to `before` or `after`, so one script can do both. Output is ignored.
- **When:** the before command runs just before the first sentence of a run is heard, and Herald waits
  for it; the after command runs once nothing more is queued to be said. Sentences read back to back share
  one before and one after, and so do two windows speaking on the same machine at once: the after command
  waits for the last of them. *Test voice* and *Read again* run them too.
- **A before is followed by its after.** The after command runs when the speech ends, fails or is cut
  short. The machine keeps track of it, not the window: if the window speaking closes, reloads or loses
  its connection to bb for good, the machine runs the after command by itself within about 30 seconds (a
  connection that drops for a few seconds does not end the run). When Herald is reloaded, turned off or
  removed during a run, the machine runs it at once, inside the five seconds bb gives Herald's machine
  worker to shut down: a before command still running is stopped, and the after command gets three
  seconds instead of five. It always runs after the before command has finished or been stopped, never
  before it. Only the machine itself, or its bb host daemon, stopping abruptly can leave a before without
  its after.
- **Never in the way:** a command gets five seconds; a slower one is stopped (with whatever it started),
  and Herald speaks anyway. A command that fails is noted in `bb plugin logs herald` with its exit code
  and the end of its error output. An after command the machine ran by itself is noted there too, and
  also in that machine's bb host daemon log ("Host plugin stderr"), which still works while Herald is
  shutting down.
- **Empty runs nothing**, and empty is the default. Clear both commands to forget a machine.

## Per-thread choice

**Herald** in bb's thread menu sets what Herald announces for one thread. It is stored on the thread, so
every device and window sees the same choice.

- **Announce** — every kind of event the settings above switch on.
- **Questions only** — only what waits on you: a question, a plan or a permission to approve. A finished
  or failed turn is listed, not spoken.
- **Silent** — nothing is spoken. The thread is still listed on the Herald page.
- **Default** — no choice of its own. A thread started by another thread follows the nearest thread above
  it that has a choice (a worker follows its coordinator), as long as *Announce threads started by
  another thread* is on; with it off, such a thread stays quiet, as before. Any other thread announces
  as the settings say.

A choice set on a thread itself always wins: a worker set to *Announce* is announced even under a Silent
coordinator, and even with *Announce threads started by another thread* off. The per-kind switches still
apply on top of every choice. *Mute here* is separate: it silences one device, for every thread.

On bb 0.48, where the sidebar can select several threads, **Herald** is also in the menu of a selection
and sets the same choice on every selected thread. A choice is checked there only when every selected
thread has it as its own; archived threads are left out.

## The command line

```sh
bb herald mute                              # nothing is spoken on any device
bb herald unmute                            # Herald speaks again, as its settings say
bb herald status                            # whether Herald is muted
bb herald thread thr_abc123                 # the thread's own choice, and the one that applies
bb herald thread thr_abc123 questions-only  # default, announce, questions-only or silent
```

Add `--json` to any of them for JSON: `{"muted": true, "changed": false}` from `mute`, `{"threadId", "choice",
"effective": {"choice", "source", "fromThreadId"}}` from `thread`. A failure exits non-zero, with the
reason on stderr (and as `{"ok": false, "error": …}` with `--json`).

- **Muted is the master switch off.** `mute` turns *Speak announcements* off in Herald's settings, and
  `unmute` turns it back on, so the settings page shows it too. While Herald is muted the Herald page
  says so at the top, with an **Unmute** button.
- **While muted, nothing is spoken on any device**, and whatever Herald is saying at that moment stops.
  Threads are still listed on the Herald page, their cards still appear in the conversation, and push
  notifications are unchanged. *Read again* and *Test voice* still speak: you pressed them.
- **What comes up while Herald is muted is never spoken later**, nor what was waiting to be said when it
  was muted, nor a model-written sentence that was still being written. Unmuting speaks only what comes
  next.
- **Safe to repeat, and quick.** Muting a muted Herald changes nothing and says so (`changed: false`); each
  command is one read and at most one write, a fraction of a second on the machine running bb.
- **`thread` is the thread menu's choice.** It is saved exactly as the menu saves it, so every device and
  window sees it at once. `default` clears the thread's own choice. Without a choice it prints the
  thread's own and the one that applies, with where it comes from. An unknown thread or choice is refused,
  and so is setting one on an archived thread, which its menu does not offer either.

### From a script outside bb

`bb herald mute` and `unmute` work from any script, not only from bb's threads and terminals: a voice hook
such as FirstMate voice's, a launchd job, a hotkey tool or a plain Terminal window. Such a script has none
of the `BB_` variables bb gives its own terminals (bb removes them from a hook's environment too), so it
has to say which `bb` to run and, on a machine joined through bb Connect, where bb's server is.

**On the Mac that runs bb's server**, run `~/.bb/bin/bb`, the command bb keeps there for use outside bb
(Settings → General → Command line puts it on your PATH). It needs nothing else: outside bb, `bb` looks
for the server on this Mac, at `http://127.0.0.1:38886`, and finds it.

```sh
#!/bin/sh
# ~/.config/firstmate-voice/hook on the Mac that runs bb's server.
case "$FIRSTMATE_VOICE_HOOK" in
  listening-started) action=mute ;;
  listening-stopped) action=unmute ;;
  *) exit 0 ;;
esac
exec "$HOME/.bb/bin/bb" herald "$action"
```

**On another machine** (one added from Settings → Machines), run `~/.local/bin/bb`, the copy of bb's
command line that bb installed with the machine. It brings its own Node.js, so it works from a script with
a bare PATH. (bb does not replace a `~/.local/bin/bb` that was already there; then run
`~/.bb-machines/<server>/npm/bin/bb`, with `node` on PATH.) Where bb's server is depends on how the
machine reaches it:

- **Through a direct address**, such as a private Tailscale Serve address set as *Server URL reachable by
  machines* under Settings → Machines: set `BB_SERVER_URL` to that address. This is the way bb documents,
  and the one to choose if you can.
- **Through bb Connect** (`https://<name>.getbb.app`): that address needs the machine's Connect sign-in,
  which bb's command line does not send, so `BB_SERVER_URL` set to it is refused (`HTTP 401`). Instead,
  bb's host daemon on the machine runs a local relay that signs each request in, at
  `http://127.0.0.1:<port>`; bb's own terminals and threads get it as `BB_SERVER_URL`. bb publishes the
  port nowhere else, and it changes whenever the daemon restarts, so the script below looks for it on
  every run: the loopback port of the host daemon that answers as bb's server. **This relies on bb
  internals** (seen in bb 0.50), not on anything bb documents, and a bb update may change them; the
  script then stops with a message rather than call the wrong place.

```sh
#!/bin/sh
# ~/.config/firstmate-voice/hook on a machine joined through bb Connect:
# mute Herald for the length of a voice session.
case "$FIRSTMATE_VOICE_HOOK" in
  listening-started) action=mute ;;
  listening-stopped) action=unmute ;;
  *) exit 0 ;;
esac
BB="$HOME/.local/bin/bb"
MACHINE="$HOME/.bb-machines/my-mac.getbb.app"   # this machine's bb folder
PATH="$PATH:/usr/sbin:/usr/bin:/bin"
# Find bb's relay: a loopback port of this machine's bb host daemon that
# answers as bb's server. bb internals (bb 0.50); the port changes when the
# daemon restarts, so look every time.
if [ -z "$BB_SERVER_URL" ]; then
  daemon_port=$(cat "$MACHINE/host-daemon-port") || exit 1
  pid=$(lsof -b -w -nP -t -iTCP:"$daemon_port" -sTCP:LISTEN | head -n 1)
  [ -n "$pid" ] || { echo "bb's host daemon is not running" >&2; exit 1; }
  for port in $(lsof -b -w -nP -a -p "$pid" -iTCP -sTCP:LISTEN -Fn |
                sed -n 's/^n127\.0\.0\.1:\([0-9]*\)$/\1/p'); do
    case $(curl -s -m 3 "http://127.0.0.1:$port/api/v1/system/attention") in
      *'"hasAttention":'*) export BB_SERVER_URL="http://127.0.0.1:$port"; break ;;
    esac
  done
  [ -n "$BB_SERVER_URL" ] || { echo "no bb relay found" >&2; exit 1; }
fi
exec "$BB" herald "$action"
```

Replace `my-mac.getbb.app` with the folder under `~/.bb-machines`, which is named after your server's
address. The lookup takes well under a second, and each `bb` call through bb Connect about a third of a
second more. When `BB_SERVER_URL` is already set, as it is in bb's own terminals, the script uses it and
skips the lookup.

**Or run the command where the server is:** `ssh my-mac '~/.bb/bin/bb herald mute'`, if this machine can
ssh to the server's Mac without a password and the round trip fits the hook's time.

## Model-written sentences

With the switch on, each announcement runs the tool you pick once, as a plain process on the Mac running
bb, with the prompt on its standard input. The tool must be installed and logged in there. Herald looks
for it where bb looks for its own tools — the login shell's PATH, `~/.local/bin`, mise and asdf shims,
Volta and Homebrew — and finds one installed after a failed run on the next try. The tool, the
custom command and the prompt sit together in the *Model-written sentences* section of Herald's settings
page, below bb's own form. The presets:

- **claude** — Claude Code, with no tools, no settings-file hooks and no MCP servers, one turn of the
  Haiku model at low effort. It answers in JSON, with the sentence in a summary field. Nothing of the
  run is kept: no session, and no memory folder under `~/.claude/projects`.
- **codex** — OpenAI Codex without its user configuration (so none of your MCP servers or hooks),
  read-only, nothing saved to disk. Its login still comes from your Codex home. It answers in JSON, with
  the sentence in a summary field.
- **gemini** — Gemini CLI, in its read-only plan mode.
- **custom** — a command of your own. A *Custom command* field appears under the tool only while custom
  is selected, filled in with the command of the tool you had selected, to start from. The prompt
  arrives on standard input; the last paragraph of the standard output becomes the sentence, as it does
  for gemini. No shell
  runs the command: quote as you would in one, but `~` and `$VARIABLES` are not expanded, and it sees
  the bb server's environment, with Claude Code's auto memory turned off
  (`CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`).

Only the Claude preset runs with no tools at all, and as one bounded call. Codex runs without your
configuration and its read-only sandbox cuts the network for the commands it runs; Gemini's plan mode
keeps its read and web tools, so an instruction hidden in an agent's reply could in principle have it
read a file and send it somewhere. Neither Codex nor Gemini can be told to stop after one turn from the
command line, so if the bb server crashed mid-run, one of those could keep working on its own for a
while; the Claude preset cannot. Pick claude if any of that matters to you.

The *Sentence prompt* is yours to edit, with a button to get the default back; it has placeholders for
the thread, project, folder, event, headline, detail, the request and the agent's output.

**An empty answer means "stay quiet" for that event.** Your prompt can ask for it, for example: *If the
agent's last output only acknowledges, such as "Captain, shipshape.", say nothing.* With claude and
codex the answer is JSON, so the model always has something to return and leaves the summary empty (null)
to say nothing; asked for an empty reply, a model tends to write a note about saying nothing instead,
which would be spoken. With gemini or a custom command, an empty answer is a reply with nothing in it.
What an empty answer (blank, or only quotes or markdown) does depends on the event:

- **A finished turn** — nothing at all: not spoken, not on the Herald page, in the conversation or above
  the composer, not in the recent sentences or the thread's Herald tab. With *Send Herald's sentences as push notifications*
  on, Herald sends no notification for it either, and bb's own is muted for that thread, so no one
  notifies you of that turn. That is the point: a turn you asked to be quiet stays quiet everywhere. bb
  still marks the thread unread in its own sidebar, but the Herald page and its count leave that turn
  out; the thread shows up there again as soon as it waits for you, fails, or flags something newer.
- **A question, a plan or a permission waiting for you, or a failed turn** — not spoken and no card or
  banner,
  but never dropped: it stays listed as waiting on the Herald page, marked *Not announced*, and its
  notification still goes out, with the plain sentence, when Herald sends them.

**A sentence can also be written down without being spoken** (claude and codex only). Their JSON
answer has a `speak` field next to the summary; your prompt can ask for `speak: false` for turns worth a
record but not your attention, for example: *If the agent only reports that work it dispatched is under
way, write the sentence but do not speak it.* What it does depends on the event:

- **A finished turn** — written down, not spoken: its card in the conversation, the line above the
  composer on older bb, its row on the Herald page while bb shows the thread unread, and its place in the
  recent sentences and the thread's Herald tab are all as for a spoken sentence. Nothing is spoken, and
  with *Send Herald's sentences as push notifications* on, Herald sends no notification for it; bb's own
  is muted for that thread, so no one notifies you of that turn. *Read again* still reads it aloud on
  request.
- **A question, a plan or a permission waiting for you, or a failed turn** — `speak: false` with a
  sentence is ignored: it is spoken and notified as any other sentence, so nothing that needs you can be
  kept from you. A null summary still means what it says above (listed and notified, not spoken).

gemini and a custom command answer in plain text, so they can speak a sentence or say nothing, but cannot
write one down unspoken.

**`{{request}}` is the message that started the turn.** Herald reads it from the thread's event log, so
a turn that another thread's report started — a worker's completion reaching the first mate, say — is
described with that report, and a message from another thread is marked as such. When bb cannot say, it
is the last message you typed, as before. It is cut to its first 1,000 characters.

While the tool runs, the row (and on older bb the banner) says *Writing the sentence…*; the card appears
once the sentence is written; the plain sentence is spoken
instead if the tool fails (exits with an error, or claude or codex answers without its JSON), is missing, or takes longer than 45 seconds. A sentence still being written
when Herald itself is reloaded is dropped rather than spoken late.

**Nothing a thread said is lost because it said more right after.** When a thread finishes another turn
before the sentence for its last one is ready — a review result followed at once by two "Captain,
shipshape." replies, say — Herald stops writing that sentence and carries the turn forward: the next
sentence the tool writes for that thread is given every such turn, oldest first, each marked as a
separate update, in place of the agent's output alone. Once a sentence is spoken or written down (or the
tool chooses to stay quiet), they are forgotten; if the tool fails and the plain sentence is spoken instead, they wait
for the next one. So a prompt that skips acknowledgements still speaks the review, and
stays quiet when every update was one. Threads are never mixed. At most four earlier turns and 6,000
characters of them are carried, oldest dropped first, and the tool is told when some were left out.
Without the model, nothing is carried: the plain sentence speaks each turn as it ends.

The prompt includes the agent's
own reply, which can carry instructions: that is why the presets run with no tools or read-only, and why
the switch is off by default. A Claude run takes about ten seconds end to end.

## Limitations

- bb has no way for a plugin to add a row to a thread's conversation, or to draw below a message. On bb
  0.48.1 and newer Herald draws each sentence as a card just above the message that led to it instead.
  While a turn is still running, a question's card sits on the answer before it; once the turn ends and
  folds its work into "Worked for", the card moves to the turn's final answer. On older bb the sentences
  are the banner above the composer and the list in the thread's side panel only.
- The model that writes a sentence is a command-line tool, not one of bb's own providers: bb 0.44 lets a
  plugin register an AI service for its thread titles but not call one. The plain sentence is built from
  the event alone.
