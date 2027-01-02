# Changelog

Notable changes to `firstmate`. The other plugins in this repository version separately.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the version numbers
follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## 0.18.0

### Added

- **Details of what has landed.** Landed tasks are folded at the foot of the board. Press one for the links to
  its pull request, artifacts and pages, its files, the thread that did the work, also when it is archived, and a
  box to ask the first mate about it. If the thread was deleted, the card says so.
- **Counts that filter.** All, For you, Running and Trouble stand at the top; press one to see only those cards,
  also in folded projects. All brings the board back as you had it folded.
- **Undo for a removed suggestion.** The message that follows the trash has an Undo, which puts the suggestion
  back where it was.
- **Words you didn't send are not forgotten.** A closed card with words you typed but never sent says so, and
  so does a folded project.

### Changed

- **The board has a new look, by project.** Each project has a shelf; those with most waiting on you come first,
  and projects with one task share one, called Other. The seven columns and their arrows are gone.
- **Cards are one or two lines.** A closed card shows its name, where it stands and, when it waits on you, the
  question with its answers. Press the name to open it for the rest. One card is open at a time.
- **A folded project is one line.** Its heading still counts what waits on you, what is in trouble and what runs.
  A board that opens with many tasks starts with all projects folded.
- **The worker's buttons are in a "…" menu** on the opened card: Open thread, Steer, Interrupt, Relaunch, End.
- **Suggestions take one line each.**
- **Restart, Compact and the settings are in a "…" menu** beside Bearings and Catchup.
- **Two columns where there is room**, when you maximize the board.
- **The watches are folded** into one line that says how many are on or failing.
- A worker without a title shows the start of its first message, as bb's sidebar does, not "Untitled crewmate".
- The Hold label setting no longer adds words in front of a question; it names the mark on the card.

## 0.17.0

### Added

- **The FirstMate tab says how many are waiting on you.** Beside the first mate's chat, the tab reads
  "FirstMate (2 waiting)" when two cards need you, so you notice without looking through the board. It counts the cards held
  for you and the workers with a question or an approval nobody has answered, and goes back to plain
  "FirstMate" when nothing waits. It changes as soon as something starts or stops waiting, also while the
  board is closed or another tab is in front. On a phone the tab has less room and reads "FirstMate (2)".
  This needs bb 0.52.1; on an older bb the tab stays as it was.

## 0.16.0

### Added

- **Catchup.** A new button beside Bearings asks the first mate what is new since your last message: what
  landed, what is ready, what failed, what is still under way and what it did for you. If you never saw a
  catch-up, the next one tells it again. Pressing twice doesn't ask twice. It is also in the command palette,
  as FirstMate: catchup.
- **Yes or No before the questions.** When something is waiting on you, two buttons show under the summary:
  "Ready for 3 questions?" Yes has the first mate ask all of them, a few at a time, as questions you
  answer with a tap; dismiss a set and it stops there. No, or leaving them, decides nothing, and the
  questions stay on the board. Your workers' reports still get through meanwhile.
- **Catchup from a terminal, a widget or a shortcut.** `bb firstmate-crew catchup` does what the button does
  and answers at once with one line, so a bb shell widget button or an Apple shortcut can run it. Add
  `--ask` to skip Yes and No: the questions then open by themselves after the summary, unless you write to
  the first mate first.

### Changed

- The first mate's charter now tells Bearings, where everything stands, from Catchup, what is new. If you
  edited your charter, the new one is put beside it to compare: copy its new section, "Catchup", and the
  opening of "Bearings", which used to call Bearings a catch-up, into yours. Without them the first mate only
  knows the word, and won't show the buttons.
- Sending something to a first mate whose thread is archived now says that it is archived.

## 0.15.0

### Added

- **Cards show their latest note.** A Queued or In flight card now shows the newest note the first mate
  left on the task, labelled "Latest", under any question for you, so each card says where things stand.
  A date at the start of the note is left off; dates elsewhere in it stay. A long note folds
  to three lines, with Show more to read it all. Done cards keep showing how the task ended.
- **Choose the label on held cards.** A new setting, **Hold label**, sets the words in front of a card's
  question when it waits on you. It starts as "Captain's call"; write "Held", "Needs you" or anything
  else. Left empty, it goes back to "Captain's call".

## 0.14.0

### Added

- **Restart with another agent.** The arrow beside Restart opens a menu with **Restart with another
  agent**: pick the provider, model and reasoning, confirm, and the new first mate starts on that agent.

### Changed

- **Compact moved into Restart's menu.** The board's Compact button is now an entry in the menu under
  the arrow beside Restart. It works as before.
- **Restart starts a new first mate in a new thread.** It used to clear the first mate's conversation on
  the same thread, which kept parts of the old session: a first mate restarted that way did not come back
  in Code Mode, and could keep running an older Claude Code. Now a restart is a brand-new session on the
  current Claude Code, in Code Mode when your setup turns it on for new threads. Your workers move over to
  the new first mate and keep reporting to it, and the old thread is archived but stays readable (it is
  kept, and you are told why, if archiving it would take anything with it).
- **A restart brings your view along.** Files and other tabs open beside the old first mate open beside
  the new one, and a window that was showing the old first mate moves to the new one with the board open,
  to the newest one after two restarts in quick succession, even in a window that had only just opened.
- **A worker that finished during the move is not missed.** If one ends its turn while the crew is moving
  over, the new first mate is told to look at it.
- **A restart waits for a quiet first mate.** Restart is refused while a message waits in the first mate's
  queue, a question or approval waits on you, or one of its background agents is still running, so nothing
  is lost with the old thread. A message you send while a restart runs goes to the new first mate. While
  the restart hands over, a message typed into the old first mate's thread is turned away with a note to
  send it to the new one, and anything that still reaches the old thread keeps it from being archived.
- **The old thread is kept when archiving it could take work with it.** That includes hidden helpers and
  forks still at work, however deep, a side chat with a message, question or agent of its own, a side
  chat another thread took over during the restart, a turn you started or retried in the old thread during
  the restart, and an archive that fails. A kept old first mate is told to stand down
  and pass any report on to whoever is first mate, even after a later restart.
- **Release and Restart act only on the first mate you saw.** If another first mate came aboard meanwhile
  (another window restarted it), they stop and ask you to look again. In Settings, Release waits for a
  restart that is running.

## 0.13.0

FirstMate now needs bb 0.51 or newer. On bb 0.47 to 0.50 it stays at 0.12.

### Added

- **The task on every worker's thread.** A line under a worker's thread header shows its task, its title
  and column on the board, and its last word on what it is doing. **Board** takes you to the first mate's
  thread with the board open.
- **The first mate hears about more.** It now knows the notice bb sends when a plugin's question card
  (such as a question from a Codex worker) waits on a worker, and passes questions meant for you on to you
  instead of answering them. When a worker's turn fails, it reads bb's reason before trying again, and
  brings you the ones that would only fail again, such as a provider refusing the request.
- **Two settings worth knowing.** The README, and the first mate in your first session, suggest bb's
  *Resume interrupted threads after a restart* and *Warm worktrees*. FirstMate changes neither.

### Changed

- **Gentler handling of stuck workers.** Before stopping a worker whose turn is held up by one command
  that never ends, such as a dev server, the first mate stops just that command and lets the worker go on.
- **No double "carry on" after a restart.** With bb's *Resume interrupted threads after a restart* on, bb
  picks the interrupted workers up itself; the first mate now checks first and leaves a worker that is
  already working again alone.

### Fixed

- **A deleted worker leaves the board at once**, instead of at the next refresh.

## 0.12.0

### Added

- **Files on every card.** A card whose task has produced files — reports, checklists, screenshots,
  review passes, results — shows a **Files** button with their count. It opens a list of them, newest
  first, with each one's folder, size and age; the first mate's own instructions to the worker are
  folded away under them. Pick a file to open it in bb beside the board: Markdown, text, HTML, images and
  video show there, also from a phone through bb Connect, and anything else offers a download. The list
  is read again every time it opens, so new files show up straight away. Files the card's line or the
  worker's last words name count too, and so do those a suggestion names. A card with no files has no
  button. Only files inside the first mate's home are listed, never hidden ones or key files such as
  `.env`.

## 0.11.0

### Added

- **A guided first session.** Right after installing FirstMate, a toast asks *Start using FirstMate?*
  *Start* opens a short setup: where the first mate keeps its home folder, which model it uses and which
  machine it runs on. Then FirstMate starts the first mate, opens its chat with the FirstMate board beside
  it, and the first mate walks you through your first session: what it does, your first
  project and a first small task. *Later* asks again the next time you open bb; *Don't ask again* stops
  asking. If FirstMate was already set up, you are never asked. The home folder can be typed or chosen
  with *Browse…*, which lists the folders on the machine bb runs on and can make a new one, from any
  window, the browser and the phone included.
- **FirstMate: get started** in the command palette, **Guided setup…** in FirstMate's settings and
  **Get started** on the FirstMate tab open the same setup whenever no first mate is aboard.

## 0.10.3

### Fixed

- **A card's title is only its title.** A note or question on a backlog item that itself held parentheses
  ended up in the card's title, which could run to thousands of characters. Such notes are now read whole
  and kept off the card.
- **No card's text fills the board.** A card shows at most three lines of its title and of the captain's
  call; when there is more, *Show more* opens the rest and *Show less* folds it again.

## 0.10.2

### Fixed

- **A card's Answer box shows everything you type.** It was one line high, so a longer answer scrolled
  out of sight. It now wraps and grows with your words, up to about nine lines before it scrolls, and
  shrinks back once you send. Enter still sends; Shift+Enter starts a new line. The Steer and Relaunch
  boxes grow the same way.

## 0.10.1

### Fixed

- **What you type on a card stays there when you switch threads.** Words in a card's Answer box, in an
  open Steer or Relaunch box, or in a worker's note were lost when you went to another thread and came
  back. The board now keeps them in this browser until you send them, cancel, or clear the box. Words
  for a card that has left the board, or left untouched for a week, are dropped.

## 0.10.0

### Changed

- **Every card on the board has the Answer box,** not only the cards waiting on your call. Type anything
  about a task or a worker there and press Send: the first mate gets your words with the card's id and
  title in front, so it knows which card they are about. A worker with no task id is named by its thread.
  The first mate's charter says so; if you have edited your charter, the new one is offered beside it to
  compare.

## 0.9.1

### Fixed

- **A worker keeps its status on the board after it is compacted, with bb 0.49.** bb 0.49 no longer
  repeats a worker's earlier reply after a turn that said nothing, such as the one FirstMate's automatic
  compaction runs on a worker that has sat idle. A worker that was blocked, waiting on a decision, failed
  or paused lost its last status and moved to Idle. FirstMate now keeps the last status it saw, and after
  a restart finds it in the worker's history.
- **The first mate's charter is up to date with bb 0.49.** It reads a worker's last message from its
  history when bb shows nothing for its latest turn, knows that bb 0.49 leaves archived workers out of
  the crew list unless asked, and checks a worker's git state with bb's newer command, keeping the older
  one for bb 0.47. If you have edited your charter, the new one is offered beside it to compare.

## 0.9.0

### Added

- **No notification when the first mate only says "Captain, shipshape."** A new setting, off by default.
  When the first mate's whole reply is "Captain, shipshape.", its way of saying there was nothing to do,
  FirstMate marks the turn read, so bb does not notify you of it and it leaves no unread mark. It does so
  only when you had read everything before it, so a reply you have not seen yet is never marked read with
  it. Every other turn notifies as before, and your workers' notifications are not touched. If FirstMate
  cannot mark the turn read in time, you get the notification as you would have.

## 0.8.0

### Changed

- **Every worker is started with bb's Notify parent on Auto,** relaunches included, so a different
  default in your project or in bb cannot keep a worker's finished turns from the first mate.
- **A worker whose Notify parent you set to When stuck or Off is flagged on its card.** bb now offers
  the setting in every thread's menu, and either choice means the first mate is no longer told when that
  worker finishes. FirstMate does not change it back; the first mate's charter now tells it to check on
  such a worker itself and to tell you when it is waiting on one.

## 0.7.0

### Changed

- **Needs bb 0.47 or newer.** On an older bb this version is not offered as an update, and FirstMate
  stays on the version you have.
- **The board keeps itself up to date through bb.** A worker that moves to or from the first mate now
  appears on or leaves the board at once. The regular refresh runs once for all open boards, in every
  window, and stops when the last one closes, and after a dropped connection the board catches up on its
  own. On bb 0.48 a board you cannot see, because its panel is closed or another tab is showing, does not
  reload until you look at it again.
- **Autocompact waits as long as the provider's cache lasts, when bb knows.** bb can work out when a
  conversation's prompt cache expires (for Claude Code and Pi, above 100,000 tokens, with bb's "compact
  expired cache" experiment on). FirstMate then compacts at that moment instead of after your idle
  minutes, which still apply everywhere else.
- **A message to a thread that is due for autocompact compacts it first.** A watch note, your words from
  the board or the command line, or a steer to a worker, reaching a thread that FirstMate would compact
  right then, now has bb compact it and deliver the message once that is done, so the message does not
  pay for the whole expired conversation. If bb says it will not compact it then, the message goes as
  before; if the request fails in a way that leaves it unclear whether bb took it, you see the error
  rather than the message arriving twice.
- **Watches find their commands where bb finds its own:** your login shell's PATH, Homebrew,
  `~/.local/bin`, mise, asdf and Volta, so the pull request watch finds `gh` however bb was started.
- **Crew reasoning reads plainly in the settings:** "Leave it to the first mate", Low, Medium, High,
  Extra high and Max.
- The FirstMate tab has a ship for its icon.

### Added

- **The first mate links the exact message a worker reported in.** When it tells you what a worker
  found, finished or failed at, its message carries a link that opens the worker's thread at that
  message. It also rereads a single message rather than a worker's whole log. If you have edited your
  charter, the board offers the new one to compare, as for any charter change.
- **The first mate can start a worker with a model's own agent options**, such as a faster mode, the
  ones bb's model picker offers for that model.

## 0.6.0

### Added

- **Autocompact.** FirstMate can compact a conversation on its own once it has sat idle with a large
  context, so its next turn starts from a summary instead of sending everything again after the
  provider's cache has expired. It is off by default and set separately for the first mate and for the
  crew in FirstMate's settings: switch it on, and choose above how many thousand tokens (default 200,
  that is 200,000 tokens) and after how many idle minutes (default 60). A thread is never compacted
  mid-turn, with a message waiting, or while it waits on you, and once compacted it is left alone until
  it has run another turn. FirstMate compacts at most one thread a minute and notes each one in its log.
- **Compacting a worker wakes the first mate briefly.** The compaction is a turn of the worker's own,
  and bb tells the first mate about it like any other, with nothing new in it.

## 0.5.1

### Fixed

- **A crewmate can be started with any reasoning level its model offers.** FirstMate used to accept only
  a fixed set of levels and refused others that a model lists, such as "minimal". Now the first mate can
  pass any level, and bb says so plainly when the chosen model does not offer it. Asking for the level
  with nothing after it is refused rather than quietly falling back to the default.

## 0.5.0

### Changed

- **Needs bb 0.46 or newer.** On an older bb this version is not offered as an update, and FirstMate
  stays on the version you have.
- **The board asks bb less on every refresh.** It now reads what each worker is working on for the whole
  crew at once, instead of asking once per worker, so a large crew costs bb the same as a small one. The
  board shows the same cards as before.

## 0.4.0

### Added

- **Answer a held card from the board.** A card waiting on your call now shows a button for each answer
  the first mate expects, most likely first. Pressing one sends that answer to the first mate as if you
  had typed it, as a suggestion does. For any other answer, type it in the card's Answer box and press
  Send; the first mate gets it with the task's name in front. The first mate can put buttons on other
  cards too.
- The first mate's charter now tells it to write those likely answers for everything it holds for you,
  each one a complete request, to rewrite them as things change and to drop them once you have answered.
  If you have edited your charter, the board offers the new one to compare, as for any charter change.

## 0.3.0

### Changed

- **A suggestion you remove stays removed.** The trash on a suggestion card now also remembers it, and
  the board hides that suggestion if the first mate writes it again word for word. A suggestion whose
  words change, because something about it changed, shows as usual. Sending a suggestion by pressing
  its card is not counted as removing it.
- The first mate's charter now tells it to check what you removed before it rewrites its suggestions,
  never to suggest those again, and to start from its suggestion list as it is, since you may have
  removed or sent some. If you have edited your charter, the board offers the new one to compare, as for
  any charter change.

## 0.2.6

### Removed

- **Ahoy is gone.** The board no longer has an Ahoy button, the command palette no longer has
  FirstMate: ahoy, and the first mate's charter no longer has its ahoy section. Bearings is unchanged.
  If you have edited your charter, the board offers the new one to compare, as for any charter change.

## 0.2.5

### Changed

- **A suggestion you send leaves the list.** Pressing a suggestion card still sends it to the first mate,
  and once the first mate has it, the card goes away as if you had trashed it. If the send fails, the card
  stays and the error shows as before. Only that suggestion is removed, even if the first mate has
  rewritten its list meanwhile.
- On a wide window the first mate's chat is already beside the board. On a phone the board stays open
  after a send, because bb gives plugins no way to close a thread's side panel; close it yourself to see
  the chat.

## 0.2.4

### Changed

- **Needs bb 0.45 or newer.** On an older bb this version is not offered as an update, and FirstMate
  stays on the version you have.
- **The first mate starts already pinned.** Launching one no longer has a separate pinning step, so it can
  no longer end with "started but could not be pinned".
- **The first mate knows what to do when bb cuts a worker short.** bb 0.45 tells it when a worker stops
  because its machine dropped or restarted, its setup failed before it began, or a message to it could not
  be delivered. The first mate now has the worker carry on, starts it again, or resends the message,
  instead of reading the worker's last, out-of-date status. bb says nothing when someone stops a worker by
  hand, so the first mate asks you before resuming one it finds stopped.

## 0.2.3

### Changed

- Built and tested against bb 0.45. Nothing you can see changes, and it still runs on bb 0.44.

## 0.2.2

### Added

- **Read a whole suggestion before sending it.** A suggestion too long for its card now has a chevron
  beside the trash. Press it to open the full request below the card, wrapped and ready to select and
  copy; press it again to fold it. Opening a card never sends it, and pressing the card itself sends it
  as before. It works with the keyboard and on a phone.

## 0.2.0

### Added

- **`/fm` in every thread.** Type `/fm` and a request in any thread, and that thread's agent hands the
  request to the first mate word for word, quotes and all, then says so in one line and leaves the work
  to it. The first mate sees which thread it came from, with the thread's project and branch, so "this"
  and "my work" mean that thread's. `/fm` on its own asks what to send, and agents never use it unless
  you type it. It works in threads on any machine bb reaches, for requests up to 12,000 bytes.

### Changed

- **Messages sent with the command that reaches the first mate from a shell are marked as relayed,**
  with the thread they came from when there is one. The first mate treats them as requests: it may start
  or steer work for them, but merging, anything destructive or irreversible, publishing, credentials and
  settings now wait for you to say so in the first mate's own chat.

## 0.1.0

The first release: FirstMate for bb, ported from the Paseo plugin of the same name.

### Added

- **One first mate, and a crew it runs.** Launch a first mate from FirstMate's settings, or adopt a
  thread you already started in its home folder. It appears pinned in the sidebar, and you talk to it in
  bb's own chat. Give it a task and it sends a worker to do it, each in its own worktree of your project,
  shown under the first mate in the sidebar. It brings back finished branches and pull requests, findings, and the decisions
  that are yours, and never merges without your word unless you have said a project may.
- **A board of the crew** on the first mate's FirstMate tab: Queued, Working, Blocked, Parked, Done,
  Failed and Idle, with each worker's last word, a link to its pull request, and any decision it is
  waiting on you for. Sections fold and stay folded, and arrows move them into the order you want. On a worker's own thread the tab shows that worker's
  card, and on a thread working in the home it offers to adopt the thread as the first mate.
- **Steer, Interrupt, Relaunch and End on each card**, and, on a worker's own thread, a note box that
  tells the first mate something about it. Ending a worker whose task is not done asks first, because
  its worktree is removed after a grace period.
- **Bearings and Ahoy**, as buttons and in the command palette: where everything stands, and what
  happened since you last spoke, with each open decision put to you in turn. A FirstMate: open entry goes
  to the first mate.
- **Suggested next steps**, one press away. The first mate offers what you will probably want next as
  buttons; pressing one sends it as if you had typed it, and the trash removes it.
- **Compact and Restart on the board.** Compact frees room in the first mate's conversation; Restart
  keeps the first mate's thread, its records and its running workers, and starts its conversation afresh.
  A gear beside them opens FirstMate's settings.
- **Watches**: small scripts that run on a schedule while bb is running and tell the first mate when
  they have something to say. A pull request watch is built in and reports merges, closes, reviews,
  comments and checks turning red or green within about five minutes, when `gh` is logged in. In chat a
  watch's message is one line naming the watch, with a chip that expands the whole message in place. A card lists
  the watches and switches them off or on.
- **The first mate's home**, `~/FirstMate` unless you choose another place: its charter, your standing
  orders, its backlog and its records, all plain files you can read and change. When FirstMate's charter
  changes and you have edited yours, the new one is put beside it for you to compare.
- **Settings** for the home, the model workers are started with and how often the board refreshes.
- A command to reach the first mate from a shell.

### Not in this version

- A chat, transcript and files view of its own: the first mate is a normal bb thread, and bb's chat and
  file panel do that work.
- A `/fm` slash command in the composer, which bb does not offer plugins.
- A first mate on another machine: the home and the watches are on the machine running bb.