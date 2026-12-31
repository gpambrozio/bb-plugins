# Changelog

Notable changes to `voice-pilot`. The other plugins in this repository version separately.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the version numbers
follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## 0.1.0

### Added

- **Talk to bb.** Tap Talk on the Voice page in the sidebar, in any thread's header, or run "Voice
  Pilot: talk or end" from the command palette, and speak. A voice answers.
- **A greeting that tells you where things stand:** the threads waiting on you first, then those at
  work, five at most and a count of the rest.
- **Ask about your threads.** What is going on, what is waiting on you, a thread you name by its title
  or its topic, and what a thread last said, read to you in full and in parts when it is long. Before
  the voice is given a thread's words, bb's own ids, web addresses and file paths that start at the
  root or at your home folder are taken out where the plugin recognises them, and code is given only
  as its beginning. The voice is told not to read ids, paths, code and addresses aloud; nothing
  enforces that.
- **Talk over the voice.** Speak while it speaks and it falls silent at once. A cough or an "um" only
  pauses it, and it goes on from where it stopped; words stop it, and it answers them.
- **A card on every page while you talk.** It says whether the voice is connecting, listening, hearing
  you, speaking or muted, with Mute and End, and it stays until the session is over. Then it says why
  the session ended and offers Talk again.
- **Mute by voice or with the card.** Once muted, nothing you say is heard, and only Unmute on the
  card brings the microphone back.
- **Say goodbye to end,** or tap End. When a session ends, its voice time ends with it.
- **One session at a time.** Talk in another window takes the session over, and the first window says
  so.
- **A session log on the Voice page:** what the voice heard, said, looked up, ignored as noise and got
  wrong in the newest session, in order and with times. The last five sessions are kept, as written
  words: no sound is stored.
- **Two ways to connect:** an OpenAI API key, or your ChatGPT sign-in through the ChatGPT Realtime
  Connection plugin. When a session cannot start, the card says what failed and what to do.
- **Your voice travels through your bb server.** The sound of a session goes from the window you talk
  in to the machine that runs bb, and from there to OpenAI; the replies come back the same way, and
  through bb Connect when you use bb remotely. None of the sound is kept. It is about 175 MB an hour
  from your window for as long as a session lasts, and as much back while the voice speaks.
- **On bb's phone app a session ends when the app leaves the screen,** and the card says so. Pausing
  and picking up again come later.
- **Settings** for the voice model, how much it thinks, its voice, how soon it answers, and your own
  instructions for how it speaks and greets. What the voice may do is fixed and is not changed there.
- **English only.**
