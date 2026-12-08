# Changelog

## 0.1.0

- First release. Tap Talk on the new Voice page, in any thread's header or from the command palette, and
  Voice Pilot says hi and names the running threads (and which one waits on you) in a few seconds, then
  listens.
- Ask what's going on, what a thread said, or what waits on you. It reads bb's questions aloud with their
  options and answers them with the choice you say, once you say yes to it read back, then tells you what it
  sent.
- Approvals (a command, a file change, a plan, a permission) are read out, and you can deny one by voice.
  Approving is done in bb's own approval screen, never by voice. The voice denies only on a plain "deny it";
  anything less clear, a "no" after it, or words it could not make out, and it asks you again. It then checks
  with you by the thread's name before it denies.
- With several questions in one, the voice asks them one at a time and sends all the answers together, so
  each answer in your own words goes to its own question. If part of your answer could not be made out, or its
  start was said too long ago to keep, nothing is sent and the voice asks for the whole answer again.
- Send a message to a thread, start a thread in a project, stop a thread or show one on screen, by voice.
  Every change is read back to you first, naming the thread (or the project, for a new thread) and what it
  will do, with the message or the answer itself, and happens only after you say yes. Say no, ask something
  else, or say nothing for half a minute, and nothing changes. "This thread" is the one on screen as you said
  it: right after you move to another thread, the microphone waits until Voice Pilot has caught up, and if you
  move just as you ask, the voice asks which thread you mean. Nothing is merged, archived, deleted or published
  by voice. Changes go one at a time: one asked for right after another goes a moment later, and past a dozen
  in five minutes the voice says it's too soon and when to try again.
- Reads everything in a thread's reply, tables, cards and lists included, and opens a link you ask for (a
  web page in a new tab, a thread in bb); the session's card says what it opened. A web address that was not
  in anything it read is read back to you first. The voice says a link or a thread opened only once the
  window says it did.
- Hears about threads that start waiting on you, fail, or finish after you messaged them by voice. A finished
  turn is told from the agent's reply: what it did, any pull request, anything it waits on you for. News that
  had not been told yet when the session paused or renewed is told after, and a question you answered in bb
  meanwhile is not announced. An announcement the voice gets wrong, saying something else instead of which
  thread it is and what happened to it, is said again.
- Background noise, a cough or an "um" no longer gets an answer: the voice answers only once it has heard
  real words.
- On a phone, switching away from bb pauses the session instead of ending it. Come back to bb and the voice
  says it is back and carries on where you left off, then tells you what happened meanwhile; the card says
  Paused with Resume and End until then. A pause of half an hour ends the session.
- A Pause button beside Mute and End pauses the session yourself, on any device: it stops listening, keeps
  following your threads, and picks up with Resume, remembering the conversation and telling you what happened
  meanwhile. Half an hour paused ends it.
- A phone call, or anything else that takes the microphone, pauses the session the same way, on any device;
  the voice keeps following your threads and, once you are back, says so and tells you what happened.
- After a pause, and at the hourly renewal, the voice remembers the whole conversation, not only the last few
  lines: what you said, what it said, and what it read and looked up for you. A very long session loses its
  oldest part. Something you say just as the hourly renewal happens is still heard and answered, once;
  if the voice could not make it out, it asks you to say it again. So does something said just before the
  connection to OpenAI drops for a moment and comes back.
- In bb shell, which keeps audio going in the background, switching apps or locking the phone no longer
  pauses the session, and the end of a phone call picks it up by itself. The lock screen and headphones show
  Voice Pilot and the thread on screen: pause mutes, play unmutes or picks a paused session up, and hanging
  up ends it. In bb shell's development builds, pressing an AirPods stem mutes and unmutes the microphone, as
  the Mute button does, without pausing the session; its App Store and TestFlight builds don't pass the press
  on yet.
- A new setting, Headphone mute pauses the session, makes that press (or another headphone or lock-screen
  microphone mute) pause the session instead, as the Pause button does; the next press picks it up, remembering
  the conversation. It is off by default.
- Pausing, with the Pause button or a headphone press, now says "Pausing" in the voice's own voice as the
  microphone goes off, so you know it heard you. Pauses Voice Pilot makes by itself stay silent.
- Ask the voice to change how it behaves from now on ("call me Sam") and it proposes an edit of its own
  instructions instead of changing them: the Voice page shows what would change, and you apply it, tweak it
  first, or reject it. A pencil on the Voice entry in the sidebar says one is waiting. One waits at a time; a
  newer proposal replaces it and the page says so. An applied edit takes effect from the next voice session.
- After ten quiet minutes the voice asks whether to keep listening, at the next pause, instead of stopping.
  Say yes and it carries on for another ten minutes; say to stop, or say nothing for 25 seconds, and it stops
  listening.
- Say "mute" and the voice mutes your microphone, as the Mute button does, without ending the session; it
  tells you to tap Unmute to talk again, and the card says so too.
- Runs on an OpenAI API key or on your ChatGPT subscription through the codex-realtime plugin.
- Voice hooks: a script on each machine, run as listening starts and stops, as the voice speaks and as you
  talk. Name it `hook`, or `hook.sh`, `hook.py` and the like. The settings list which machines have one, and
  Open the script edits it in place on its machine, keeping it executable, with a warning when it changed on
  disk since you opened it. It won't save over a script that has other hard links or an access control list,
  and says why.
- The Voice page shows the session's state and its log: what you said, what the voice said, what it did.
  The log's Settings button opens Voice Pilot's settings.
- The log keeps your last five voice sessions, even after bb restarts or the plugin updates. Pick one from
  the selector at the top of the log, listed by when it started, how long it ran and where; the running one
  keeps filling. Keys, tokens and passwords are removed before anything is kept.
