# Voice Pilot (voice-pilot)

Talk to your [bb](https://getbb.app) agents: hear what they are doing, answer their questions aloud
and direct them by voice.

**This plugin is not released, and it cannot be installed from the marketplace yet.** Version 0.1.0 is
being built in seven slices on a branch of its own. This page says what the code in this folder does
today, after the second slice, "Read-back and direct actions", and what is still to come.

**How far it has been tried.** Conversations have run with the voice service, on 31 December 2026:
on a ChatGPT sign-in, from a throwaway bb, in a headless browser with a made-up microphone. The
greeting, questions and their answers, "Stop." over the voice and "Goodbye." worked there. So did
actions, in three runs: a thread was renamed, pinned and unpinned on "Yes." after the read-back, a
message was sent on "Yes, send it.", and nothing was changed after "Um." twice or after "No.". Those
answers were clips of a computer voice: no action has been confirmed by a person speaking into a
real microphone yet, and starting a thread, stopping one, the two marks and undo have not been
carried out live at all. The same day the way the sound travels was tried on real devices, a Mac and
a phone, on speakers and on headphones, with a trial page and not with the plugin itself. The rest
is covered by the plugin's tests, which play conversations as the voice service's events and never
reach the service. With an OpenAI API key nothing has been tried at all.

## What it does today

- **Talk from three places:** the Voice page in bb's sidebar, a Talk button in every thread's
  header, and the command "Voice Pilot: talk or end" in the command palette.
- **A card on every page** while a session is starting or running, in bb's own stack of notices:
  Connecting, Listening, Hearing you, Speaking or Muted, with Mute or Unmute and End. When a session
  is over the card says why ("Voice ended: ended by you.") and offers Talk again.
- **A greeting** when the session starts: the threads waiting on you first, then those at work, five
  at most and a count of the rest.
- **Questions about your threads, answered aloud:** what is going on, what is waiting on you, a
  thread you name by its title or its topic ("the payments one"), and what a thread last said, read
  in full and in parts when it is long.
- **A few things done for you, each read back first and done only on your yes:** send a message to a
  thread; start a new thread in a project you name, with the project's defaults and your request as
  its first message; stop a thread's running turn; rename a thread; pin or unpin it; mark it as read
  or unread. A message to a busy thread is queued, not sent into the running turn: the voice says
  "Queued for …" and, when bb names it, what the message waits for (the running turn to end, or the
  thread's own question to be answered). bb itself can hand a queued message to a turn that is only
  waiting on background work. Sending a message does not mark the thread as read.
- **"Undo that"** puts back the last rename, pin or mark. It is an action like any other, with its
  own read-back and its own yes. A message that was sent, a thread that was started and a stop
  cannot be undone. Nor can a rename whose old title the voice could not read back as it was (one
  with a web address, a file path or a bb id in it, say): the voice then says "That rename cannot
  be undone by voice." While bb has not answered for an action there is nothing to undo.
- **"The selected thread"** is the thread your window showed when you began to speak. If you moved
  to another thread before the voice got round to it, the voice is given both and told to ask you
  which, and the plugin lets that request propose nothing: your answer is a new request. With no
  thread on screen it asks which you mean.
- **"Show me the release thread"** opens that thread in the window you talk in. It needs no
  yes. Opening a thread marks it as read, as when you open it yourself.
- **Talk over the voice.** When you speak while it speaks, it falls silent at once. If what it heard
  was a cough or an "um", it goes on from where it stopped. If it was words, it drops the rest and
  answers you.
- **Mute by voice or with the card.** Once muted, nothing you say is heard; only Unmute on the card
  brings the microphone back.
- **"Goodbye" ends the session,** and so does End. Ending a session ends its voice time at once.
- **One session at a time.** Talk in a second window takes the session over, and the first window's
  card says "Voice ended: a new session took over."
- **A session log** on the Voice page: what the newest session heard, said, looked up, proposed,
  took for a yes, did, ignored as noise and got wrong, in order, with times. The last five sessions
  are kept, as written words: no sound is stored.
- **Settings** for the connection, the voice model, how much it thinks, its voice, how soon it
  answers, and your own instructions for how it speaks and greets. Those instructions change how the
  voice speaks, never what it may do: no text in them takes a read-back away.

### The read-back and the yes

Nothing in bb is changed by the voice alone. When you ask for one of the things above, the voice
proposes it to the plugin, and the plugin, not the voice, does the rest:

1. **It reads the action back** in fixed words that name the thread and its project and read a
   message, a request or a new title whole. What it stored at that moment is what will be done, with
   that text, on that thread.
2. **It waits for your answer,** thirty seconds from the end of the read-back, and says nothing
   meanwhile.
3. **Only a plain yes carries it out:** "yes", "yeah", "yep", "yup", "sure", "okay", "go ahead" or
   "do it", alone or with the action's own word ("yes, send it", "go ahead and stop it"), with or
   without "please", said after the read-back has finished. Leave it a moment: a yes that begins
   less than half a second after the read-back's end is not taken, and the voice asks again (see
   Limits).
4. **An answer it cannot make out is asked for once more.** After an "um", words the voice service
   could not write down, a word in another script's letters, or one very short word that is neither
   a plain yes nor "no", the voice says "I did not catch that. Please answer in a few words." and
   reads the action back again: answer in a few words, such as "yes, send it" or "no, cancel that".
   A second such answer drops the action.
5. **Anything else drops it, and nothing is done:** a no, a question longer than a word, a yes with
   more attached ("yes, and tell it to add tests"), words said while the read-back is still being
   spoken, the voice itself saying something else before your answer, or thirty seconds of silence.
   What you said instead is taken as a new request, so a correction gets a read-back of its own.
6. **Then it says what bb answered,** never before: "Sent to …", "Queued for …", "Renamed: it was …,
   it is now …", or "Not done: …" with the reason. A yes is not reported as success. When bb does
   not answer within twenty seconds, it says that the action may or may not have been done.

What to say, and what it answers. The thread and the message are the voice's reading of what you
asked; the words around them are the plugin's and do not vary:

> **You:** Tell the login thread to add tests.\
> **Voice:** The message is: Add tests. Send it to Fix the login test in web?\
> **You:** Yes, send it.\
> **Voice:** Sent to Fix the login test in web.

> **You:** Rename the login thread to Login error path.\
> **Voice:** Rename Fix the login test in web to Login error path?\
> **You:** Yes.\
> **Voice:** Renamed: it was Fix the login test, it is now Login error path.

> **You:** Stop the selected thread.\
> **Voice:** Stop Fix the login test in web?\
> **You:** Wait, which one is that?\
> Nothing is stopped. The question is a new request, and the voice answers it.

Some requests are refused before any read-back, and the voice is told why, so that it can tell you:

- a thread that another thread is said like (the same title in the same project, or titles that
  differ only where they are cut short or not said aloud): rename one of them in bb first;
- a new thread in a project that shares its name with another: start it in bb;
- an action that would change nothing: pinning a pinned thread, marking a read thread as read,
  stopping a thread that is not running;
- a text that cannot be heard: one with no letter or digit in it, or with characters that are
  written and never said;
- a message or a request that begins with a slash, which is not said aloud and which the thread's
  agent could take for a command.

The voice cannot change anything else yet, and is told to say so when asked.

## What is still to come in 0.1.0

- Answering an agent's question aloud, and denying a request for approval.
- **Anything bigger, by handing it to an agent.** Archiving or deleting a thread, merging a pull
  request, approving a request, shipping or deploying, and anything on files, branches, plugins or
  settings are never done by the voice itself. In 0.1.0 it will offer to send such a request to an
  agent thread as a message, read back to you like any other. Today it says that this cannot be done
  by voice yet.
- Being told, without asking, when a thread finishes, fails or starts waiting on you. The
  **Announce** setting is already shown and does nothing yet.
- Pausing and picking up again, and the headphone button. The **Headphone press pauses** setting is
  already shown and does nothing yet. Until pausing is built, a session held by bb's phone app ends
  when the app leaves the screen (see Limits).
- Ending a session that has gone quiet. Today a session lasts until you end it, its window closes or
  the connection is lost, **and it uses voice time for as long as it lasts.**
- The rest of the phone: sound while the app is in the background, the lock screen, headphones.
- Going back through a thread's earlier turns, a summary of a whole thread, opening the links in a
  reply, and changing the voice's instructions by voice.

## What you need

- bb 0.52 or later.
- A microphone, and your permission for bb to use it.
- One of these two, chosen by the **Connection** setting (Auto takes the key when one is set):
  - an **OpenAI API key**, kept as a bb secret on the machine that runs the bb server; or
  - a **ChatGPT sign-in**, through the
    [ChatGPT Realtime Connection plugin](../codex-realtime/README.md) (codex-realtime), installed
    separately, with `voice-pilot` added to its **Plugins that may use the sign-in** setting. Read
    that plugin's page first: this is a use of the subscription that OpenAI does not document, and it
    can stop working without notice.
- English. This version listens and speaks in English only.

When a Talk cannot start, the card and the Voice page say what failed and what to do: no microphone
or no permission, no key, codex-realtime missing, turned off or not listing voice-pilot, a sign-in
that is missing or has expired, a sign-in or a voice service that does not answer, a voice service
that refuses the session, and sound that cannot connect from the window you are in.

## What leaves your machines

The voice is a service run by OpenAI. **Your voice and the voice's replies pass through the machine
that runs the bb server, and through bb Connect when you use bb remotely, on their way to and from
OpenAI.** The window you talk in sends the microphone's sound to your bb server, the server passes
it on to OpenAI, and the replies come back the same way. bb and bb Connect carry the sound and keep
none of it. The plugin keeps no sound either: its log holds the written words.

While a session lasts, OpenAI receives:

- **your voice**: what the microphone hears from Talk until the session ends. While you are muted,
  silence is sent in its place;
- **what the voice is given to talk about**: the titles of your visible threads, the names of their
  projects, what each thread is doing, and the beginning of the latest reply of the most urgent
  ones;
- **any reply you ask it to read**, in full, with code only as its beginning;
- **what you ask it to do**: the read-back and the outcome are spoken by the same service, so each
  action's thread title and project name, the whole text of a message, a request or a new title, a
  thread's old title after a rename, and bb's reason when it refuses, go to it. When you name a
  project that cannot be found, the names of your projects (ten at most) are given to the voice so
  that it can tell you.

Some things are taken out of those texts first, where the plugin recognises them: bb's own thread,
project and request ids, web addresses that start with http or https, and file paths that start at
the root or at your home folder. Anything else in a title or a reply is sent as it is, a path inside
a project, a bare host name or an email address included, and so is the beginning of each block of
code. The text of a message, a request or a new title is read back whole, whatever it holds. The
voice is told not to read ids, paths, code and addresses aloud; that is an instruction it is given,
not something the plugin can enforce.

Diffs and the contents of your files are not sent, unless a thread's reply quotes them, and nothing
is sent while no session is running.

**What goes to your agents.** A message sent by voice, and the first message of a thread started by
voice, carries a note that only the agent in that thread is given: that the message came by voice
through Voice Pilot, and the words of your request as the voice service wrote them down. That
thread's agent, and so its provider, receives the message and the note like anything you type there.

What stays on the machine that runs the bb server: the API key or the sign-in (neither reaches a
window, the log or the voice), and the session log, which holds the written words of what was heard,
said, proposed and done in the last five sessions, with anything shaped like a credential taken out.

**The sound is not small.** About 175 MB an hour goes from your window to the bb server for as long
as a session lasts, whether or not anyone speaks, and sound comes back at the same rate while the
voice speaks. On a phone away from home, that is mobile data.

## What it costs

Voice time is billed to your OpenAI API key, or counts against your ChatGPT plan, whichever you
connect. A session uses voice time from Talk until it ends, whether or not anyone speaks. A session
is the bb server's own connection to OpenAI, and ending the session closes it: nothing stays open at
OpenAI after an ending. The data the sound takes is yours as well (see above).

## Limits

- Not released, and tried live only as far as the top of this page says.
- English only.
- **A yes that is not written down as a plain English yes does nothing.** The voice service writes
  down what you say, and the plugin decides on those written words alone. A very short word is
  sometimes written in another language's letters: "Stop" was, on a real device. A yes written that
  way, or one the service could not write down at all, carries nothing out. The voice says "I did
  not catch that. Please answer in a few words." and reads the action back once more: answer in a
  few words, such as "yes, send it". A second answer it cannot read drops the action, and the voice
  says "Nothing was done." The same happens after one very short word that is neither a plain yes
  nor "no": in a live run "No." was written down as "Ne.", a yes can come out as shortly, and
  nobody can tell which it was. The accepted words are never widened to other spellings. In the
  three live runs eleven of eleven plain "Yes." were written down as "Yes." and taken at once; that
  was a computer voice, not a person.
- **On loudspeakers the voice can take its own sound for speech.** On a Mac's speakers it did, twice
  in the first ten seconds of the first session, and not in the six rounds after it. What the plugin
  does about it: the microphone is opened with the browser's echo cancelling, and a sound over the
  voice only pauses it until the plugin knows what the sound was. When it was nothing, an "um", or a
  run of the very words the voice is saying, the voice goes on from the same place. When the echo is
  written down as other words, the plugin cannot tell it from you, and the voice stops as if you had
  spoken. Headphones avoid it. The price of that last rule: your own words over the voice, when they
  are the very words it is saying ("Stop!" over "Stop Fix the login test in web?"), are taken for
  its echo, and it goes on. Say something else, or use End.
- **What guards the yes against the voice's own sound.** Four rules, none of them a setting. The yes
  must begin after the read-back has ended, and a plain yes that begins less than half a second
  after that end is not taken: the voice asks once more and reads the action back again. Words heard
  while the voice speaks that are a run of what it is saying, and its last words heard within a
  second after it, are its own sound and never an answer. A sound in that second that is written
  down as nothing, as an "um" or in another script's letters is no answer either. And an action
  whose read-back would itself end in words for yes (a thread renamed to "Okay", say) is refused,
  with the voice told to ask you to word it differently. What they do not catch is a sound that
  begins later than that half second and that the voice service writes down as a plain "yes"
  although the voice said no such word. The half second is a first guess: the session log says for
  every yes how long after the read-back it began. None of these rules has met a real loudspeaker
  and microphone yet: the live runs of the actions had no echo.
- **The yes rests on what the plugin is told.** That you heard the read-back to its end is what your
  window reports it has played. That your yes came after it is judged by when those reports reached
  the bb server. The words are the voice service's writing of what it heard. And any voice the
  microphone hears counts as yours: someone beside you who says "yes" after a read-back confirms it.
- **What a message says is the voice's wording of what you asked.** What you can rely on is the
  read-back: the text it read to you is exactly the text that is sent.
- **After the voice has read you what a thread said, it cannot act in the same breath.** A request
  in which it looked up a briefing or read a reply can propose nothing and show no thread: ask for
  the action in a sentence of its own. This is what keeps a reply that says "archive the docs
  thread" from causing anything.
- **Pace.** Three seconds pass between one action and the next read-back, and after twelve actions
  in five minutes the next is refused, with roughly when to try again.
- **An action is carried out at your yes.** When bb does not answer within twenty seconds the voice
  says that it may or may not have been done, and to look in bb; the log says "Not known". What bb
  answers after that, or after the session has ended, is no longer said: it is written to the
  session's log as "An action bb answered late". A change the plugin has not yet asked bb for by
  then is not asked for any more.
- One session for the whole bb, in one window.
- Tried in a desktop browser and, for the sound alone, in a browser on a phone. bb's desktop app,
  bb's phone app and Safari were not tried.
- **A session held by bb's phone app ends when the app leaves the screen**, as "Voice ended: the app
  stopped answering.", until pausing is built: there the microphone is no longer heard, and the card
  must not say Listening for it. While the phone app holds a session, the plugin asks the phone to
  keep its screen on. None of this has been tried on a phone yet. In a phone's browser, where the
  sound alone was tried, the microphone and the sound stopped while the browser was out of sight and
  came back by themselves on return. The plugin does not end a session at once there; the bb server
  ends one whose window it has not heard from for fifty seconds.
- Used remotely through bb Connect, on the real devices, the first sound of an answer came 1.5 to
  2.0 seconds after the end of a question, and "Stop" silenced the voice 0.4 to 0.6 seconds after
  the word began.
- **Anything that can run bb commands on the machine that runs the bb server could also start a
  voice session of its own and feed it made-up sound, a spoken yes included. It could already do the
  same things with bb's own commands.** An agent with a shell there is such a thing. It can read the
  session log as well. The plugin makes no extra check of the window a session is held in.
- bb's card cuts a long message after four lines, with "Show more"; the Voice page shows all of it.

## Try it from a checkout

There is nothing to install from yet. From a checkout of the branch, `npm run live` runs the plugin
in a throwaway bb of its own, never in yours, with a made-up microphone. **It holds no session, and
costs nothing, unless you give it `--live`:**

```bash
cd voice-pilot
npm install --include=dev
npm run live -- --out <folder>                        # holds no session and costs nothing
npm run live -- --out <folder> --live --short-only    # one short session: a few seconds of voice time
npm run live -- --out <folder> --live                 # two sessions: about two minutes of voice time
npm run live -- --out <folder> --live --echo          # and an echo try: some twenty seconds more
npm run live -- --out <folder> --live --actions       # and the actions session: some four minutes more
npm run live -- --out <folder> --live --actions-only  # the actions session alone
npm run live -- --out <folder> --live --actions-only --yes-rounds 0  # the same, without its yes count
```

`--actions` adds a session in which a thread of the throwaway bb is renamed, sent a message, pinned
and unpinned by voice: each action is read back, answered with a yes, an "um" or a no, and then
checked in that bb. It ends with a count of how many plain "Yes." were written down as that and
taken: six more read-backs unless `--yes-rounds` says another number (0 leaves the count to the
rename's yes). `--actions-only` holds that session and no other. `--echo` adds a short session in
which the made-up microphone hears a little of what the page plays. `--max-session-seconds` is the
longest a session may last before the script ends it (180 unless you say otherwise), and
`--max-actions-seconds` the same for the actions session (300). `--call` is still taken for
`--live`, and `--no-live` says what a run without `--live` does anyway.

- **It needs** a Node that runs TypeScript files as they are (22.18 or later; the script is run as
  `node scripts/live.ts`), macOS, bb's desktop app in the Applications folder, `ffmpeg`, and the
  headless Chromium that playwright-core expects (`npx playwright-core install chromium-headless-shell`).
- **With `--live` it uses voice time on your own ChatGPT sign-in**, the one `codex login` keeps: the
  run links that file into the throwaway bb for the sessions and never copies it (codex-realtime, in
  the throwaway bb, reads it there), and says at the end whether the file is as it was.
  `voice-time.json` in the folder you name adds up what the sessions took.
- It leaves screenshots, the session logs, a report of what it checked and, when a conversation
  runs, a recording with sound in that folder, and removes the throwaway bb whatever happens.

The top of `scripts/live.ts` has the rest.

## Development

```bash
npm install --include=dev
npm run typecheck
npm test
```

[AGENTS.md](./AGENTS.md) holds the design in short, the rules the code must keep and the files that
keep them, and what the live runs and the device test saw. [PLUGIN_OVERVIEW.md](./PLUGIN_OVERVIEW.md)
is the store listing for the finished 0.1.0, not for what is here today.
