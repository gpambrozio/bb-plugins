Voice Pilot lets you talk with bb instead of typing. A voice tells you what your agents are doing,
reads you their replies and questions, and carries your spoken answers and directions to them.

## What you get

- Hear what your threads are doing and which of them are waiting for you.
- Have an agent's reply or question read to you.
- Answer an agent's question aloud.
- Direct your agents by voice.
- Nothing changes without your yes. Before anything is sent or changed, the voice reads back what it
  is about to do, and only a plain yes from you carries it out.
- Talk from the Voice page, from any thread's header or from the command palette. A card on every
  page shows what the voice is doing, with Mute and End.
- A log of what was heard, said and done in your last five sessions, on the Voice page.

## What leaves your machines

The voice is a service run by OpenAI. While you talk, it receives:

- your voice;
- what the voice needs to talk about bb: thread titles, project names, the state of each thread,
  shortened recent messages, and the questions and requests waiting for you;
- any reply or earlier turn that is read, summarised or announced to you, in full.

Diffs and the contents of your files are not sent. Your API key or sign-in stays on the machine that
runs bb, and so does the session log.

## What it costs

Voice time is billed to your OpenAI API key, or counts against your ChatGPT subscription, whichever
you connect.

## What you need

- bb 0.52 or later.
- A microphone, and your permission for bb to use it.
- An OpenAI API key, or a ChatGPT sign-in through the ChatGPT Realtime Connection plugin, which is
  installed separately. Using the ChatGPT sign-in this way is not documented by OpenAI and can stop
  working without notice.
- English. This version listens and speaks in English only.
