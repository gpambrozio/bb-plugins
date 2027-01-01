Voice Pilot lets you talk with bb instead of typing. A voice tells you what your agents are doing,
reads you their replies and questions, and carries your spoken answers and directions to them.

## What you get

- Hear what your threads are doing and which of them are waiting for you.
- Have an agent's reply or question read to you.
- Answer an agent's question aloud.
- Direct your agents by voice. The voice itself sends a message, starts or stops a thread, renames,
  pins or marks one. Anything bigger, such as merging, archiving or approving, it hands to an agent
  as a message and tells you how it went.
- Nothing in bb is sent or changed without a yes. The voice first reads back what it is about to do,
  naming the thread and reading any message whole. Only a plain yes, spoken after it has finished,
  carries it out. An answer it cannot make out is asked for once more; anything else drops it. The
  one exception: a thread you ask to see is opened in the window you talk in, which marks it as read
  like any thread you open.
- Talk over the voice and it stops to listen.
- Talk from the Voice page, from any thread's header or from the command palette. A card on every
  page shows what the voice is doing, with Mute and End.
- A log of what was heard, said and done in your last five sessions, on the Voice page.

The yes is judged on the written words of what the microphone heard, so any voice the microphone
hears counts as yours.

## What leaves your machines

The voice is a service run by OpenAI. Your voice and the voice's replies travel through the machine
that runs your bb server, and through bb Connect when you use bb remotely, on their way to and from
OpenAI. bb and bb Connect carry the sound and keep none of it. The plugin keeps the written words in
its session log, and no sound.

While you talk, OpenAI receives:

- your voice;
- what the voice needs to talk about bb: thread titles, project names, the state of each thread,
  shortened recent messages, and the questions and requests waiting for you;
- any reply or earlier turn that is read, summarised or announced to you, in full;
- the words of what you ask it to send or change, which it reads back to you.

Diffs and the contents of your files are not sent, unless a reply that is read to you quotes them.
Your API key or sign-in is kept on the machine that runs bb and used only from there, to connect to
OpenAI: it never reaches the device you talk on. The session log stays on that machine too.

A message sent by voice also tells the agent that receives it that it came by voice, and quotes the
words of your request.

A session sends about 175 MB of sound an hour from the device you talk on to your bb server, and as
much comes back while the voice speaks.

## What it costs

Voice time is billed to your OpenAI API key, or counts against your ChatGPT subscription, whichever
you connect. The sound also uses your network: on a phone away from home, that is mobile data.

## What you need

- bb 0.52 or later.
- A microphone, and your permission for bb to use it.
- An OpenAI API key, or a ChatGPT sign-in through the ChatGPT Realtime Connection plugin, which is
  installed separately. Using the ChatGPT sign-in this way is not documented by OpenAI and can stop
  working without notice.
- English. This version listens and speaks in English only.
