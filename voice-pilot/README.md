# Voice Pilot (voice-pilot)

Talk to your [bb](https://getbb.app) agents: hear what they are doing, answer their questions aloud
and direct them by voice.

**This plugin is not released, and it cannot be installed from the marketplace yet.** Version 0.1.0 is
being built in seven slices on a branch of its own. This page says what the code in this folder does
today, after the first slice, "Talk and listen", and what is still to come.

**How far it has been tried.** One whole conversation has run with the voice service, on 31 December
2026: on a ChatGPT sign-in, from a throwaway bb, in a headless browser with a made-up microphone. The
greeting, questions and their answers, "Stop." over the voice and "Goodbye." worked there. The same
day the way the sound travels was tried on real devices, a Mac and a phone, on speakers and on
headphones, with a trial page and not with the plugin itself. The rest is covered by the plugin's
tests, which play conversations as the voice service's events and never reach the service. With an
OpenAI API key nothing has been tried at all.

## What it does today

- **Talk from three places:** the Voice page in bb's sidebar, a Talk button in every thread's header,
  and the command "Voice Pilot: talk or end" in the command palette.
- **A card on every page** while a session is starting or running, in bb's own stack of notices:
  Connecting, Listening, Hearing you, Speaking or Muted, with Mute or Unmute and End. When a session
  is over the card says why ("Voice ended: ended by you.") and offers Talk again.
- **A greeting** when the session starts: the threads waiting on you first, then those at work, five
  at most and a count of the rest.
- **Questions about your threads, answered aloud:** what is going on, what is waiting on you, a thread
  you name by its title or its topic ("the payments one"), and what a thread last said, read in full
  and in parts when it is long.
- **Talk over the voice.** When you speak while it speaks, it falls silent at once. If what it heard
  was a cough or an "um", it goes on from where it stopped. If it was words, it drops the rest and
  answers you.
- **Mute by voice or with the card.** Once muted, nothing you say is heard; only Unmute on the card
  brings the microphone back.
- **"Goodbye" ends the session,** and so does End. Ending a session ends its voice time at once.
- **One session at a time.** Talk in a second window takes the session over, and the first window's
  card says "Voice ended: a new session took over."
- **A session log** on the Voice page: what the newest session heard, said, looked up, ignored as
  noise and got wrong, in order, with times. The last five sessions are kept, as written words: no
  sound is stored.
- **Settings** for the connection, the voice model, how much it thinks, its voice, how soon it answers,
  and your own instructions for how it speaks and greets.

The voice only reads bb in this slice. It has no way to change anything, and says so when asked.

## What is still to come in 0.1.0

- Answering an agent's question aloud, and denying or handing over a request for approval.
- Sending a message to a thread, and the few changes the voice may make itself, each read back to you
  first and carried out only on a plain yes.
- Being told, without asking, when a thread finishes, fails or starts waiting on you. The **Announce**
  setting is already shown and does nothing yet.
- Pausing and picking up again, and the headphone button. The **Headphone press pauses** setting is
  already shown and does nothing yet. Until pausing is built, a session held by bb's phone app ends
  when the app leaves the screen (see Limits).
- Ending a session that has gone quiet. Today a session lasts until you end it, its window closes or
  the connection is lost, **and it uses voice time for as long as it lasts.**
- The rest of the phone: sound while the app is in the background, the lock screen, headphones.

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
OpenAI.** The window you talk in sends the microphone's sound to your bb server, the server passes it
on to OpenAI, and the replies come back the same way. bb and bb Connect carry the sound and keep none
of it. The plugin keeps no sound either: its log holds the written words.

While a session lasts, OpenAI receives:

- **your voice**: what the microphone hears from Talk until the session ends. While you are muted,
  silence is sent in its place;
- **what the voice is given to talk about**: the titles of your visible threads, the names of their
  projects, what each thread is doing, and the beginning of the latest reply of the most urgent ones;
- **any reply you ask it to read**, in full, with code only as its beginning.

Some things are taken out of those texts first, where the plugin recognises them: bb's own thread,
project and request ids, web addresses that start with http or https, and file paths that start at
the root or at your home folder. Anything else in a title or a reply is sent as it is, a path
inside a project, a bare host name or an email address included, and so is the beginning of each
block of code. The voice is told not to read ids, paths, code and addresses aloud; that is an
instruction it is given, not something the plugin can enforce.

Diffs and the contents of your files are not sent, unless a thread's reply quotes them, and nothing
is sent while no session is running.

What stays on the machine that runs the bb server: the API key or the sign-in (neither reaches a
window, the log or the voice), and the session log, which holds the written words of what was heard
and said in the last five sessions, with anything shaped like a credential taken out.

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
- English only. A very short word can still be written down in another language's letters: "Stop"
  was, on a real device. Talking over the voice worked all the same.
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
- **On loudspeakers the voice can hear itself in the first seconds of a session.** On a Mac's
  speakers it did, twice in the first ten seconds of the first session, and not in the six rounds
  after it. What the plugin does about it: the microphone is opened with the browser's echo
  cancelling, and a sound over the voice only pauses it until the plugin knows what the sound was.
  When it was nothing, or an "um", the voice goes on from the same place. When the echo is written
  down as words, the plugin cannot tell it from you, and the voice stops as if you had spoken.
  Headphones avoid it.
- Used remotely through bb Connect, on the real devices, the first sound of an answer came 1.5 to
  2.0 seconds after the end of a question, and "Stop" silenced the voice 0.4 to 0.6 seconds after
  the word began.
- Anything that can run the `bb` command line against your bb, an agent with a shell included, can
  start a voice session and read the session log, as it can use bb's own thread commands. In this
  slice a session only reads bb.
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
```

`--echo` adds a short session in which the made-up microphone hears a little of what the page
plays. `--max-session-seconds` is the longest a session may last before the script ends it (180
unless you say otherwise). `--call` is still taken for `--live`, and `--no-live` says what a run
without `--live` does anyway.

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
