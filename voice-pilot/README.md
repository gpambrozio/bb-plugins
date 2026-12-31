# Voice Pilot (voice-pilot)

Talk to your [bb](https://getbb.app) agents: hear what they are doing, answer their questions aloud
and direct them by voice.

**This plugin is not released, and it cannot be installed from the marketplace yet.** Version 0.1.0 is
being built in seven slices on a branch of its own. This page says what the code in this folder does
today, after the first slice, "Talk and listen", and what is still to come.

**No conversation has run live with this code yet.** Its tests play whole conversations as the voice
service's events, and never reach the service. The one live run so far, on 30 December 2026 with a
ChatGPT sign-in, got as far as the start of a call: the voice service made the call and then refused
the second connection the bb server needs to hear it, so every session ended a second after Talk as
"Voice ended: the connection was lost." Since then a Talk waits for that connection, and one that is
refused fails at once with a sentence that says so, before any session begins; that change has not
been run live either. Whether the refusal is the service's doing for good or for a day is not known.
With an OpenAI API key nothing has been tried at all.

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
- **Mute by voice or with the card.** Once muted, nothing you say is heard; only Unmute on the card
  brings the microphone back.
- **"Goodbye" ends the session,** and so does End.
- **One session at a time.** Talk in a second window takes the session over, and the first window's
  card says "Voice ended: a new session took over."
- **A session log** on the Voice page: what the newest session heard, said, looked up, ignored as
  noise and got wrong, in order, with times. The last five sessions are kept.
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
  already shown and does nothing yet.
- Ending a session that has gone quiet. Today a session lasts until you end it, the window closes or
  the connection is lost, **and it uses voice time for as long as it lasts.**
- The phone.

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
that is missing or has expired, a voice service that does not answer or that refuses the bb server's
connection to the call, and a call that cannot connect from the window you are in.

## What leaves your machines

The voice is a service run by OpenAI. While a session lasts, it receives:

- **your voice**, straight from the window you talk in, and it sends the voice's sound back there;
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
window, the log or the voice), and the session log, which holds what was heard and said in the last
five sessions with anything shaped like a credential taken out.

## What it costs

Voice time is billed to your OpenAI API key, or counts against your ChatGPT plan, whichever you
connect. A session is one call that lasts from Talk until it ends, whether or not anyone speaks.
On the ChatGPT sign-in the voice service did not let the bb server end a call (see Limits), so
there a call is only sure to end when the window that holds it ends it or is closed.

## Limits

- Not released, and not yet run live through a whole conversation (see the top of this page).
- English only.
- One session for the whole bb, in one window.
- Tried only in a browser against a throwaway bb. bb's desktop app and the phone are not tested.
- On the ChatGPT sign-in, the one time it was looked at, the voice service answered the bb server's
  request to hang a call up as if there were no such call, while the call was up. The plugin cannot
  tell that answer from a call that is already gone, so on that sign-in it cannot promise that a
  call ends when the bb server ends the session: End, a start that fails and closing the window end
  it from the window, and the session log says when a hang-up was answered that way.
- bb's card cuts a long message after four lines, with "Show more"; the Voice page shows all of it.

## Try it from a checkout

There is nothing to install from yet. From a checkout of the branch, `npm run live` runs the plugin
in a throwaway bb of its own, never in yours, with a made-up microphone. **It places no call, and
costs nothing, unless you give it `--call`:**

```bash
cd voice-pilot
npm install --include=dev
npm run live -- --out <folder>                            # places no call and costs nothing
npm run live -- --out <folder> --call --short-call-only   # one short call: a few seconds of voice time
npm run live -- --out <folder> --call                     # two calls: about a minute and a half of voice time
```

`--no-call` is still taken, and says what a run without `--call` does anyway.

- **It needs** a Node that runs TypeScript files as they are (22.18 or later; the script is run as
  `node scripts/live.ts`), macOS, bb's desktop app in the Applications folder, `ffmpeg`, and the
  headless Chromium that playwright-core expects (`npx playwright-core install chromium-headless-shell`).
- **With `--call` it uses voice time on your own ChatGPT sign-in**, the one `codex login` keeps: the
  run links that file into the throwaway bb for the calls and never copies it (codex-realtime, in
  the throwaway bb, reads it there), and says at the end whether the file is as it was.
  `voice-time.json` in the folder you name adds up what the calls took.
- It leaves screenshots, the session logs and, when a conversation runs, a recording with sound in
  that folder, and removes the throwaway bb whatever happens.

The top of `scripts/live.ts` has the rest.

## Development

```bash
npm install --include=dev
npm run typecheck
npm test
```

[AGENTS.md](./AGENTS.md) holds the design in short, the rules the code must keep and the files that
keep them, and what the live run saw. [PLUGIN_OVERVIEW.md](./PLUGIN_OVERVIEW.md) is the store
listing for the finished 0.1.0, not for what is here today.
