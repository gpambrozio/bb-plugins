# Changelog

Notable changes to `herald`. The other plugins in this repository version separately.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the version numbers
follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## 0.15.0

### Added

- **The bb shell iPhone app's alerts can carry Herald's sentence.** With *Send Herald's sentences as push
  notifications* on, the alert the app shows for a finished or failed turn, the one with Reply, says
  Herald's sentence instead of the agent's raw words when the sentence is ready before the alert goes out.
  It needs the app's own bridge plugin, 0.9.6 or newer, on your bb, and follows that plugin's settings;
  without it nothing changes, and there is nothing to set up in Herald. Questions and permission requests
  keep the app's own words.
- **A turn you had the model keep quiet can stay off the bb shell app too.** With the same switch on and
  bridge 0.9.7 or newer, a finished turn the model answered with nothing, or asked not to speak, sends the
  phone no alert if the model decides before the alert goes out. Herald never holds back a failed turn, a
  question, a permission request, or a turn whose sentence failed or took too long.

### Fixed

- **Two turns of a thread that end at the same instant no longer share a sentence.** The newer one could
  be notified with the older one's.

## 0.14.0

### Added

- **Open a sentence at its message.** On bb 0.51 and newer, tapping a waiting thread or a recent sentence
  on the Herald page opens the thread at the message the sentence is about, scrolled to and highlighted,
  instead of at the bottom. Herald finds that message as soon as it says the sentence, whether or not you
  ever opened the thread. Sentences Herald said before this version, and every sentence on an older bb,
  still open the thread as before.

### Changed

- **Herald hears every way a thread's work ends through one bb 0.51 event**, so each end is still
  announced once. On an older bb it listens as before.

## 0.13.1

### Fixed

- **Model-written sentences no longer leave empty folders behind.** With Claude Code writing the
  sentences, every announcement left an empty folder named `…-herald-writer-…` in `~/.claude/projects`.
  Herald now turns Claude Code's memory off for those runs, so nothing is left there. Folders left by
  earlier versions stay until you delete them; they hold nothing.

## 0.13.0

### Added

- **Mute Herald everywhere from the command line.** `bb herald mute` stops Herald speaking on every
  device, and `bb herald unmute` lets it speak again; `bb herald status` says which. Use them from a voice
  hook, to keep Herald quiet while you talk to another voice. Muting turns *Speak announcements* off in
  Herald's settings, and whatever Herald is saying at that moment stops. What comes up while Herald is
  muted, or was waiting to be said when it was muted, is still listed but is never spoken later. Both
  commands are safe to repeat. The README explains
  how to call them from a hook on another of your machines, and why a machine connected only through bb
  Connect cannot.
- **The Herald page shows when Herald is muted everywhere**, with an Unmute button.
- **Set a thread's Herald choice from the command line.** `bb herald thread <thread> <choice>` sets it to
  default, announce, questions-only or silent, exactly as the thread's menu does, and without a choice it
  shows the thread's own choice and the one that applies. Like the menu, it leaves archived threads
  alone. Add `--json` to any Herald command for JSON.

### Fixed

- **An archived thread is never taken over for push notifications**, archived before Herald was last
  reloaded included.

## 0.12.0

### Added

- **Speech hooks: run a command before Herald speaks and after it finishes.** Under Settings → Plugins →
  Herald, each of bb's machines has a *Before speaking* and an *After speaking* command, to pause your
  music or lower the volume while a sentence is read, say. They run on the machine whose bb desktop app
  is speaking, not on the one running bb. Sentences read back to back, and windows speaking on the same
  machine at once, share one before and one after. The after command follows its before command when
  the speech ends, fails or is cut short, within about half a minute if the window speaking closes or
  loses bb, and at once when Herald is reloaded (a before command still running is then stopped, and the
  after command gets three seconds). A command gets five seconds; a slower one is stopped, a failing one
  is noted in Herald's log, and Herald speaks either way. Both are empty by default, and an
  empty one runs nothing. bb's mobile app and a browser tab run no hooks.

## 0.11.0

### Added

- **A sentence can be written down without being spoken.** With Claude Code or Codex writing the
  sentences, your prompt can now ask for a finished turn to be recorded but not read aloud — the first
  mate's "a worker is on it" and review-loop progress, say. Such a turn keeps its card in the
  conversation, its line in the thread's Herald tab and the recent sentences, and its row on the Herald
  page, but nothing is spoken and Herald sends no push notification for it. Before, the only way to keep
  a turn from being spoken was to drop it from everywhere. A question, plan, permission or error whose
  sentence is written with "don't speak" is still spoken and notified; one the model says nothing about
  is listed and notified with the plain sentence, as before. Gemini and custom commands cannot do this.

### Changed

- **The model sees the message that started the turn.** When another thread's report started a turn —
  a worker finishing and telling the first mate — the model writing the sentence was shown the last
  thing you typed instead, often long before. It now sees that report, and a message from another
  thread is marked as such. A message bb refused before it started (a rate limit, say) is described as
  the one that failed, not the turn before it. When bb cannot say, it falls back to your last message, as before.

## 0.10.0

### Changed

- **A turn followed quickly by another is no longer lost.** With *Write each sentence with a model* on,
  when a thread finished a turn and then another before Herald had its sentence ready, only the last
  turn was summarised — so a review result followed at once by two "Captain, shipshape." replies was
  never read aloud. Herald now gives the model every turn it has not spoken for yet, oldest first, so
  the sentence covers them all, and a prompt that skips acknowledgements still speaks the review. Turns
  from different threads are never mixed, and only the last few are kept, with the model told when
  older ones were left out.
- **A quick burst of turns no longer falls back to the plain sentence.** Herald stops writing a
  sentence as soon as a newer turn of the same thread makes it out of date, so the model is free for
  the sentence that covers them all instead of being too busy and reading the last turn's plain
  sentence — which also kept a burst of acknowledgements quiet. A sentence about a question is never
  stopped this way.

## 0.9.0

### Changed

- **Asking for silence works with Claude Code and Codex.** Asked to reply with nothing, a model would
  often write a note instead — "[Empty output: … so nothing is spoken.]" — and Herald read that note
  aloud. Claude Code and Codex now answer in a fixed format with a place for the sentence that may be
  left empty, so a prompt that asks them to say nothing about an event, such as a turn that only says
  "Captain, shipshape.", keeps it quiet. If either answers without that format, Herald says its plain
  sentence. Gemini and a custom command work as before.

## 0.8.0

### Added

- **Every sentence stays in the thread's conversation.** On bb 0.48.1 and newer, each sentence Herald
  says about a thread now appears in that thread's conversation as a card — what kind of event it was,
  the sentence and a Read again button — just above the message it is about: the turn's final answer
  for a finished turn, the answer before a question, plan, permission or error. The newest appears as
  soon as Herald says it.

### Changed

- **No more banner above the composer** on bb 0.48.1 and newer: the card in the conversation takes its
  place. The thread's Herald tab and the Herald page stay as they were, and on an older bb nothing
  changes.

## 0.7.0

### Changed

- **A model-written sentence can be silence.** When the tool that writes Herald's sentences runs fine
  but replies with nothing, Herald now says nothing for that event instead of reading the plain
  sentence. Your prompt can use this, for example to skip a turn that only says "Captain, shipshape.".
  A finished turn the tool keeps quiet is not spoken, not listed or counted on the Herald page (even
  while bb shows it unread), not added to the recent sentences and sends no notification of Herald's — so with *Send Herald's sentences as push notifications* on, no
  one notifies you of it. A question, a plan or a permission waiting for you, or a failed turn, is not
  spoken either, but stays listed (as *Not announced*) and still gets its notification, with the plain
  sentence. A tool that fails, is missing or is too slow still means the plain sentence, as before.

## 0.6.0

### Added

- **Herald's sentences as your push notifications.** A new setting, off by default: *Send Herald's
  sentences as push notifications instead of bb's*. On, every thread Herald announces gets its
  notifications from Herald instead of bb — the same ones bb would have sent, with Herald's sentence in
  place of the agent's last words, and the thread's name and project as the title. Tapping one opens that
  thread. bb's own notifications come back when you switch it off, set a thread to Silent, archive it,
  or disable Herald, and Herald never undoes a notification level you changed to something other than
  Muted. If bb cannot take a level back or a notification fails to send, Herald keeps notifying and
  tries again — across a reload too — and the Herald page says so. When Herald cannot be sure bb held
  a notification back, it sends it anyway: rarely one twice, never none. It needs bb 0.48.1 with its Push notifications plugin on;
  otherwise nothing changes, and the Herald page says why.

## 0.5.1

### Changed

- On bb 0.48, the megaphone is back in the thread header as a button of its own. 0.5.0 made it a
  *Herald* button that bb merged with other plugins' header buttons (such as Diff Review's *Review*)
  into one button with a menu. A second click still closes the Herald tab.

## 0.5.0

### Added

- **Set what Herald announces for several threads at once.** On bb 0.48, select threads in the sidebar
  and pick *Herald* in the selection's menu: Default, Announce, Questions only or Silent applies to every
  selected thread. A choice is checked there only when all of them have it; archived threads are left
  out. (bb's sidebar selection is an early-adopter feature.)

### Changed

- On bb 0.48, the thread header shows a **Herald** button instead of the megaphone icon. A second click
  closes the Herald tab again, and on a narrow window the button moves into the header's menu with bb's
  own. bb 0.47 keeps the megaphone.
- On bb 0.48, the Herald tab stops updating while it is not showing, and catches up when you open it.
- When a model writes the sentences, Herald now finds the tool wherever bb finds its own — including
  tools installed with mise, asdf or Volta — and finds one you install after a failed attempt on the
  next announcement.

## 0.4.0

### Added

- **Choose per thread what Herald announces**, from bb's own thread menu (the sidebar row's menu,
  right-click, or the thread's header): *Announce*, *Questions only* (questions, plans and permissions,
  but not finished or failed turns), or *Silent*. *Default* follows the thread that started it, if that
  one has a choice, and otherwise Herald's settings, as before. A thread set to Silent or Questions only
  is still listed on the Herald page; it is only not spoken.
- The Herald page's waiting threads show **bb's own status icon** for each thread, the same one the
  sidebar draws.

### Changed

- The *Voice source* and *Speech rate* settings say what each choice means — "Voices of the Mac running
  bb" or "This device's browser voice"; "0.8×", "Normal", "1.2×", "1.5×" — instead of `say`, `web` and
  bare numbers.

## 0.3.0

### Added

- Herald's entry in the sidebar shows **how many threads are waiting for you** again, with that number
  in its tooltip. bb 0.46 had stopped drawing it.

### Changed

- **Needs bb 0.47 or newer.** On an older bb this version is not offered as an update, and Herald
  0.2.2 keeps working there.

## 0.2.2

### Added

- The Herald page lists **Recent sentences** below the threads waiting on you: what Herald last said
  about any thread, in every project, newest first, with the thread, its project and how long ago. Tap
  one to open its thread, or Read again to hear it. It keeps itself up to date.
- A **Herald page** setting chooses how many it lists: 20 by default, from 1 to 50.

## 0.2.1

### Changed

- Built and tested against bb 0.45. Nothing you can see changes, and it still runs on bb 0.44.

## 0.2.0

### Added

- **Write each sentence with a model**, off by default. Switched on, a command-line tool on the Mac
  running bb — Claude Code, OpenAI Codex, Gemini CLI, or a command of your own — writes each sentence
  from the event, your request and the agent's reply, so you hear what was done rather than the start of
  the reply. The tool runs with no tools or read-only, in an empty folder, and the plain sentence is spoken
  instead whenever it fails or takes longer than 45 seconds.
- **A Model-written sentences section** on Herald's settings page with the tool, the prompt it is
  given (with placeholders you can move around, and a button to get the default back) and, only while
  the tool is *custom*, the custom command, filled in from the tool you had selected.
- The Herald page and the banner above the composer say **Writing the sentence…** while the tool runs.
- **A Herald tab in each thread's side panel** listing what Herald said about the thread's past turns,
  newest first, with when and a Read again button: a way to find a turn by its sentence. The last 50
  are kept per thread. A megaphone in the thread's header opens it.

### Changed

- **The sentence stays.** A turn that ends on the thread you are looking at is spoken, and its sentence
  stays above the composer — through your next prompt — until the next event replaces it. Before, bb
  marking the thread read at once made it vanish unspoken. The one exception: a sentence still being
  written when the agent starts working again is withdrawn and never spoken.

## 0.1.0

The first release: Herald for bb, ported from the Paseo plugin of the same name (0.5.1).

### Added

- **A spoken sentence when an agent needs you** — a question, a plan or a permission to approve, a
  finished turn, or an error — spoken by the bb app, in the voice of the Mac running bb or in the
  browser's own voice.
- **A Herald page** listing every thread waiting on you, with the reason, the sentence and how long ago
  it happened, and a count beside its sidebar entry. It keeps itself up to date. Tap a row to open the
  thread.
- **The sentence above a waiting thread's composer**, with a Read again button, until you answer.
- **Mute here**, **Test voice** and a **settings** button on the page, and **Read again** on every card.
  Read again and Test voice speak even when this device is muted.
- **Speaks from any page**, whether or not the Herald page is open, and in one window at a time.
- **Settings** for where to speak, the voice, the speech rate, which events are announced, and threads
  started by another thread; and a section for the voices.

### Changed from the Paseo plugin

- The sentence is always the plain one built from the event. Having a model write it, as the Paseo
  plugin could, is not part of this release (it arrived in 0.2.0, as a command-line tool rather than a
  helper agent).
- The sentence sits above the composer instead of in the conversation; bb has no way for a plugin to add
  a row there.
- The mobile app can speak, while it is open on screen and once *Test voice* has been pressed. It is off
  by default. Phones no longer vibrate.
- Only one window of the app speaks, so two open windows no longer say everything twice.
- A question you answer before it is announced is not announced.
- Interrupted turns are no longer announced as their own kind of event.
