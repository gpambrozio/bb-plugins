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
  or its topic, and what a thread last said, read to you in full and in parts when it is long. Ids,
  file paths, code and web addresses are not read aloud.
- **A card on every page while you talk.** It says whether the voice is connecting, listening, hearing
  you, speaking or muted, with Mute and End, and it stays until the session is over. Then it says why
  the session ended and offers Talk again.
- **Mute by voice or with the card.** Once muted, nothing you say is heard, and only Unmute on the
  card brings the microphone back.
- **Say goodbye to end,** or tap End.
- **One session at a time.** Talk in another window takes the session over, and the first window says
  so.
- **A session log on the Voice page:** what the voice heard, said, looked up, ignored as noise and got
  wrong, in order and with times, for the last five sessions.
- **Two ways to connect:** an OpenAI API key, or your ChatGPT sign-in through the ChatGPT Realtime
  Connection plugin. When a session cannot start, the card says what is missing and what to do.
- **Settings** for the voice model, how much it thinks, its voice, how soon it answers, and your own
  instructions for how it speaks and greets. What the voice may do is fixed and is not changed there.
- **English only.**
