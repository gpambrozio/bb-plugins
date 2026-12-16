Voice Pilot lets you run bb by voice. Tap Talk and it greets you with the threads that are running and the
one waiting on you, in a few seconds, then listens.

## What you can do

- Ask "what's going on?" for a briefing of every thread, or what one thread's agent last said, tables and
  lists included.
- Ask it to open a link from a reply: a web page in a new tab, or a thread in bb.
- Ask "what's waiting on me?": it reads each question with its numbered options, and answers with the choice
  you say, in bb, then tells you what it sent.
- Hear what an approval asks (a command, a file change, a plan, a permission) and deny it by voice. Approving is
  done in bb's own approval screen, never by voice.
- Send a message to a thread's agent, start a thread in a project, stop a thread, or show one on screen. Every
  change is read back to you first by the thread's name (or the project's) and happens only after you say yes.
- Hear when a thread starts waiting on you, fails, or finishes after you messaged it, with what its agent did.
- Tell it how to behave from now on ("call me Sam"): it proposes an edit of its own instructions, and the
  Voice page shows the change for you to apply, tweak or reject. It takes effect from the next session.

Nothing is merged, archived, deleted or published by voice, and no setting changes: there is no tool for it.
Its instructions change only through an edit you apply.

## Where

A Voice page in the sidebar with Talk, Mute and End, the session's state and its log; Talk in every thread's
header; palette commands; a card in bb's notifications while you talk. It works on the desktop and on a
phone. In bb's mobile app, switching away from bb pauses the session, and it picks up when you come back. In
bb shell, which keeps audio going in the background, switching apps or locking the phone does not pause it:
the microphone stays on and the voice keeps listening. A phone call pauses it either way. Say "mute" to mute
your microphone without ending the session.

## Voice hooks

A script you write on each machine, run as listening starts and stops, as the voice speaks and as you talk:
pause your music, mute Herald, dim a light. No setting holds it; the settings say which machines have one,
and edit it on its machine in Voice Pilot's own editor. Hooks run only for a session held in bb's desktop app
on macOS or Linux; bb's phone app and a browser tab run none.

## What it needs

An OpenAI API key, or your ChatGPT subscription through the codex-realtime plugin (an undocumented use of the
subscription that OpenAI can stop at any time). Voice time is billed to the key or counts against your plan.
Your voice goes from your device to OpenAI; thread titles, recent messages and questions go to OpenAI too.
