# AGENTS.md

A bb plugin that lets the user talk with bb: a voice says what the agents are doing, reads their
replies and questions, and carries the user's spoken answers and directions to them. It is new here,
not a Paseo port.

The repository root `AGENTS.md` covers what every plugin here shares. This file covers only what is
specific to `voice-pilot`.

**The plugin is being built in slices.** The design below is the whole plugin's; the code holds only
what the *Orientation* table lists. A folder this file names that is not in the table arrives with a
later slice. Keep the table, and this file, in step with each slice.

**Slice 1 of 7, "Talk and listen", is what the code holds.** A session starts from Talk, greets, answers
questions about the threads through four tools that read bb, mutes, and ends; it keeps a log. Nothing in it
changes bb: there is no proposal, no read-back, no yes rule, no direct action and no hand-over yet. So
everything below that speaks of those describes code that later slices bring, and nothing that is here today:
what P-1, P-3, P-4 and P-7 say of proposals, read-backs and outcomes, the actions port in P-2's row, the session
log marking a reply that claims a change (*Where enforcement stops*), and the generated-order test in point 6 of
*The design in short*. No session ends for being quiet or paused yet, and the Announce and Headphone press
settings are kept in a session's configuration and used by nothing. The plugin is not released, and it has not
yet held a conversation with the voice service (see *What it saw on 2026-12-30*).

**"The earlier version"**, here and in the code (some tests say "the installed version"), is an unreleased build
of this plugin that lives on a branch of its own and has been installed in a bb. This code can load over what
that build stored, so the settings keep its keys, a staged edit it left is cleared, and the first two migrations
of the log's database are that build's own, character for character: they must never be edited or moved, only
followed by new ones (`server/log/store.test.ts` holds their hashes).

## Orientation

| File | What it owns |
| --- | --- |
| `server.ts` | Wiring only: the settings, the log's database and its migrations, the one `Sessions`, the RPCs, and `sessions.dispose()` when bb unloads the plugin. `createPlugin({ realtime, clock })` lets a test hand in a fake voice service. |
| `app.tsx` | Registrations only: the overlay bb mounts once in every window, the Voice page in the sidebar, and Talk in every thread's header and in the command palette (SE-1). |
| `shared/protocol.ts` | What the server and every window share, importing only zod: phases, the ending reasons (F-1) and how an ending is worded, `SessionView`, `Signal`, the log's kinds, the channel's name, the card's title. |
| `shared/contract.ts` | The RPC contract: `session.start`, `.cancel` (a Talk given up before it was answered, with `reason: "failed"` when the user did not end it), `.intent` (End, Mute, Unmute, or `lost`: the window lost the call), `.alive` (answers whether the session is live, and whether the server has its microphone muted), `.view`, `log.sessions`, `log.entries`. It imports the SDK's root, so the app imports its type only. No input takes a path. |
| `server/rpc.ts` | The handlers, each behind the caller gate (PS-3). A Talk that could not start is answered as a refusal that carries its sentence. |
| `server/settings.ts` | The settings as bb draws them, and `SessionConfig`: the plain values one session starts with. |
| `server/instructions.ts` | What the voice is told: the fixed rules, the marked part that holds the user's own text, the greeting's instructions. |
| `server/style-edits.ts` | The name and shape of the staged-edit row a later slice will use; clears the row the earlier version left. |
| `server/core/types.ts` | The core's vocabulary: `State`, `Event`, `Effect`. |
| `server/core/step.ts` | `step(state, event)` and `nextWake(state)`: the dispatcher, a session's phases, the window's intents, every way a session ends. |
| `server/core/talk.ts` | Hearing, answering, the greeting and the tools: one request from what the user said, one reply at a time. A reply the service ended before any of its sound is asked for again, twice at most, and its request is opened again with it. |
| `server/core/deadlines.ts` | What must have moved on by when, so that one lost event of the service cannot silence a session. |
| `server/core/utterances.ts`, `speech.ts` | The two ledgers: what the user said, by audio item, and what the voice said, by reply. A reply is active until the service reported it done and its sound is over; one that completed with written words has a sound, whichever report comes first. |
| `server/core/words.ts` | The fixed rules over the user's written words: so far, what is noise. |
| `server/service/ports.ts` | The outside world as a session sees it: `RealtimePort`, `Sideband`, `Clock`, and `CallAborted`. |
| `server/service/wire.ts` | The voice service over HTTP and WebSocket: a call from a window's offer, its hang-up (a 404 is told apart from a call that was hung up), its control connection. Every error's text is redacted and safe to show. |
| `server/service/credentials.ts` | Where a call's bearer comes from (the key, or the ChatGPT sign-in through codex-realtime), and a sentence for each way that fails. |
| `server/service/session-config.ts` | The session object a call is made with. |
| `server/reading/bb-reads.ts` | The `BbReads` port and its `bb.sdk` implementation: visible threads (fifty pages at most, and whether that was all of them), a thread's latest reply, bb's search. It only reads. |
| `server/reading/handles.ts` | Session-scoped names for what the voice is shown: T1, T2 for threads, numbers for links. |
| `server/reading/briefing.ts`, `find.ts`, `reply.ts` | What the voice is told: the greeting's facts, the briefing, what waits; a thread by its topic; a reply in full, in parts. |
| `server/reading/rich.ts`, `links.ts`, `spoken.ts` | bb's rich reply blocks flattened and links numbered; what a link may open; the rules for other people's text on its way to the voice. |
| `server/tools/specs.ts`, `run.ts` | The voice model's tools, which is the whole list (P-2), and what each answers. |
| `server/session/runner.ts` | The shell around one session's core: events stepped one at a time in the order they arrived, effects run through a `Shell`, one answer for every tool, one timer at the next deadline. A core that throws, at a step or when asked for that deadline, ends the session. |
| `server/session/sessions.ts` | The one live session (SE-4): Talks taken one at a time, take-over, the call and its hang-up, the plugin stopping. A Talk has three limits: fifteen seconds for the sign-in, fifteen for the voice service to answer the offer, and five, from the call's acceptance, for the server's control connection to open. It is answered only once that connection is open, and only then is the session shown and logged; one that fails on the way fails with a sentence, its call is hung up, and no session, view or log session is left. A hang-up answered 404 for a call whose control connection had opened is said in the log (see *What it saw on 2026-12-30*). A window's `session.cancel` gives a Talk up by its number, as "ended by you" or, with `reason: "failed"`, as "the connection was lost"; its `session.intent` is a numbered control for the core, except `lost`, which ends the session as "the connection was lost" like the server's own connection dropping. |
| `server/log/scrub.ts` | Credential shapes taken out of a text (D-3), in time that grows in step with its length. |
| `server/log/store.ts` | The session log in the plugin's database: its migrations, the last five sessions (D-2), each text scrubbed and cut. |
| `server/forbidden-calls.test.ts` | P-2's scan: the product's source read for the calls this plugin never makes. See *Calls this plugin never makes*. |
| `server/testing/` | `fakes.ts`: bb as it is read, a clock a test moves, the voice service. `play.ts`: events played into the core. `growth.ts`: how the processor time a piece of work takes grows with the length of what it is given, which a busy machine does not change as it changes the clock's. |
| `app/controller.ts` | The device's side of a session, one per window: the microphone, the leg, the audio element, and Talk, End and Mute. It acts on the device first and tells the server afterwards, numbers everything it asks (P-9), and leaves nothing open when a start fails (SE-3): `session.cancel` goes out for every Talk the server may have taken, with `reason: "failed"` unless it was the user's End. The window is starting until its leg's connection is up (SE-6): a call that cannot connect from the window is a start that failed, with its own sentence. The sign of life (`session.alive`) lets go of a session the server no longer has, and mutes a window the server calls muted unless the user unmuted since it was asked; nothing unmutes from it (M-1). `check()` asks at once. `state()` is what the device does; `ended()` is why this window's last session ended: "ended by you" from the moment of the user's End, "the connection was lost" when the window lost the call, and the server's reason once it gives one, which has the last word. `release()` is for a window whose copy of the plugin is going: it lets the device go and reports a held session as `lost`, never as End. |
| `app/overlay.tsx` | The window's holder: it makes the one Controller when bb mounts the overlay and releases it when the overlay goes (the session ends as a lost connection, not as the user's End), hears the server's signals, reads the session on mount and on reconnect (an answer that is not about the session the window holds says nothing of that one, so `session.alive` is asked at once, and the window lets go on its answer), and keeps what the window knows at module level, one for each load, for the page and the entry points (`useVoice`, `useCard`, `talk`, `end`, `setMuted`, `talkOrEnd`). Of the server's views it keeps only those about this window's own session. It shows the card as a toast in bb's own stack: no time-out, and no way to put it away while a session is starting or held (SE-2). The card is never dismissed between two things it says, because bb's stack drops a card shown again while it is being put away: an ending is shown in place, and for a session the server no longer has (`session.alive` answered not live) the card reads "Voice ended." while the overlay asks `log.sessions` for the reason, and "Voice ended: <reason>." once it has it. bb draws the toast's row outside the plugin's part of the page, so the row carries the plugin's scope for its styles and reads the holder itself. |
| `app/card.tsx` | The card's words and controls from what the window knows: Connecting until the device holds a session the server calls live, Muted and Unmute by the device's own microphone alone (SE-6), then why the session ended, or what failed, with Talk. A session the server no longer has, with no reason given yet, reads "Voice ended.": never the state it was last in, which would claim a session that listens (SE-6, P-7). A window that holds no session and never did has no card. |
| `app/page.tsx` | The Voice page: the card's state and controls, and the newest kept session's log, read again when the server says a session changed. Every field of the log is read as possibly missing. It draws no bb id. |
| `app/entry.tsx` | Talk outside the page: the header's button ("Talk", or "End voice" while this window is starting or holding) and the palette's command. Both call the Controller inside their own handler, which is what lets the sound start. |
| `app/webrtc.ts` | One leg of a call: the window's own connection to the voice service, the microphone out and the voice onto an audio element. `accept` takes the service's answer and resolves once the connection is up; it rejects when that fails, is closed, or has not come up in fifteen seconds. Only a connection that was up can be `onLost`. |
| `app/platform.ts` | Which bb client a window runs in: the desktop app, the phone app or a browser tab. |
| `app/testing/fake-leg.ts` | Stand-ins for what the controller reaches outside through: the leg, the microphone, the audio element, the server's RPCs, and a whole device made of them. |
| `app/testing/bb-icon-names.ts` | bb 0.52.1's icon names, which `app.test.ts` checks the names used here against: bb draws a generic bolt for a name it does not know, and says nothing. |
| `components/ui/`, `lib/` | bb's own button and its helpers, from the `@bb` registry, unchanged. |
| `scripts/live.ts`, `scripts/fake-microphone.ts`, `scripts/calls.ts` | The live run without a microphone (`npm run live`), by hand: a throwaway bb, headless Chromium, clips from `say` into a Web Audio stream that stands in for the microphone, and a recording with sound. It places no call unless it is given `--call` (`calls.ts`, the one part with a test). Not part of the plugin: not packaged, not built, and nothing of the plugin imports it. See *The live run*. |

Each of these has its tests beside it. `server.test.ts` loads the whole server in the SDK's fake host with a fake
voice service, and `app.test.ts` loads the app's registrations in the SDK's app harness: no test reaches the voice
service, a microphone or a bb. Only the live run does, and it is run by hand.

## The design in short

**The voice model talks; the plugin's server decides.** The model has no tool that changes anything, so
there is nothing to check after the fact.

1. **Audio goes from the window straight to the voice service** (WebRTC). The bb server places the call
   for the window, so no credential reaches a device, and it holds a second, control connection to the
   same call. Every decision is made from what arrives on that control connection, in the order it
   arrives.
2. **The server starts every reply.** The service is told never to answer by itself, so the server knows
   why each reply exists: the user asked something, or the server has a sentence to say.
3. **The model can read, show and propose.** A proposal is a request to the server ("the user wants to
   stop this thread"). The server checks it, writes the read-back sentence itself, and has the voice say
   exactly that sentence in a reply that sees nothing else. It then compares the words the voice spoke
   with the sentence, and waits for the service to report that the audio played to its end.
4. **The yes is a fixed rule over the user's written words, not the model's judgement:** the next thing
   the user says after the read-back ended, complete, within thirty seconds, and nothing but a plain
   yes. Then the server itself carries out exactly what it stored when it wrote the read-back. Anything
   else drops the proposal.
5. **The server can carry out a fixed list of direct actions and nothing else.** Handing work to an
   agent is, to the server, one more message to a thread, with its own read-back and a record that
   follows it to its outcome in bb.
6. **The whole session is one state machine with no I/O in it:** events in (the control connection, the
   window, bb, the clock), effects out. Each acceptance scenario is a test that plays events into it,
   and a generated-order test asserts the one rule that must never break: no change without a heard
   read-back and a plain yes for exactly that change.

Two shapes were considered and rejected; do not drift back into them:

- **The model speaks the read-back and calls the changing tool, and the server checks afterwards.** The
  model may call any tool with any id at any moment, so every guard becomes a reconstruction of intent
  from the timing of events, and each review finds another order of events that slips through.
- **The server relays all audio**, which would allow a separate, exact text-to-speech for read-backs.
  It adds delay over a remote link, a plugin socket cannot tell that a client is falling behind, the
  truth about what was played would come from the page instead of the service, and a phone in the
  background needs its audio element fed by a media stream. It stays the fallback if WebRTC is blocked
  or the voice stops saying server-written sentences exactly.

## Invariants

The tests name these principles by their ids. None of them may rest on the model behaving: each is kept
by code that never reads the prompt.

| | Principle | Kept by | How |
| --- | --- | --- | --- |
| P-1 | The user's words are the only authority | `server/core/` | A proposal is accepted only inside a reply the server started for a written user utterance that is not noise. A change happens only by the yes rule on a later utterance. No tool and no control in a window carries anything out. |
| P-2 | The voice has no dangerous tools | `server/tools/specs.ts`, the actions port, `server/forbidden-calls.test.ts` | The model's tools are the whole list, and none changes bb. The port holds only the direct actions. Handing work over is a message. The test scans this folder's source for the bb calls listed under *Calls this plugin never makes*. |
| P-3 | Unknown words are not consent | `server/core/`, the utterance ledger | Every stretch of speech between the read-back's end and the decision must have its written form. One failed or late transcript means nothing is done and the voice asks again. The same holds for answers. |
| P-4 | Words are used once | `server/core/` | A request's words are marked used when they produce a proposal. The yes must be a later utterance and is spent when used. An answer belongs to the one item read last. |
| P-5 | What is read is information | `server/core/` | A request that read content cannot propose. Replies nobody asked for have tools off. |
| P-6 | Unprompted speech does nothing | `server/core/` | Greetings, announcements, outcomes and the check-in are replies with tools off. A proposal needs a user request. |
| P-7 | The voice says only what happened | `server/core/`, the follow-ups | "Sent", "Done" and "Not done" are sentences the server writes, spoken after bb answered or bb's state was read. |
| P-8 | Brief, never raw | `server/reading/`, handles | The model names threads by session-scoped handles. From a text on its way to the voice, `spoken.ts` takes out what it recognises: bb's thread, project and request ids (`thr_`, `proj_`, `pint_`), web addresses that start with http or https, and file paths from the root or the home folder. A relative path, a bare host name or an id of another kind passes. Code is given only as its beginning. What the voice then says aloud is steered by its instructions, not enforced. A sentence the server writes holds no bb id, path, code or address. |
| P-9 | The latest intent wins | `server/session/`, `app/controller.ts` | Every control from a window is numbered and the server applies only the newest. Every call belongs to a numbered attempt; an answer for an older attempt is thrown away and its call hung up. End and Mute act on the device before the network. |
| P-10 | Rules the user cannot edit away | the fixed prompt core, and all of the above | The user's editable text goes into a marked "how to speak" part of the prompt. No check above reads the prompt. |

**Where enforcement stops.** P-7 and P-8 hold for everything the server writes, which is every sentence
that reports a change. The model's own sentences (a summary, small talk) cannot be forced: the prompt
tells it, and the session log marks a reply that claims a change the server did not make. The same goes
for what is taken out of other people's text before the voice is given it: only the shapes P-8's row
names, and what the voice reads aloud of the rest is the prompt's to steer. Do not describe any of this as
stronger than that, in this file, the README or the changelog.

### Rules that follow for the code

- **Every RPC handler refuses a caller that is not `{ kind: "client" }`** (PS-3 in the tests). Only bb's own app and
  command line start a session or read its log; another plugin is refused.
- **No credential reaches the app, the log or the voice.** The server places the call; the window gets
  only what it needs to carry audio.
- **Words the user hears that the product's wording fixes are copied exactly,** never rephrased: the
  read-backs, the outcome sentences, the announcements, the reasons a session ended.
- **The app never imports the SDK root at run time.** What the app needs at run time lives in a module
  that imports only zod; the RPC contract is imported as a type.
- **`server.ts` and `app.tsx` stay wiring and registrations.** Logic belongs in the folders above,
  where it is tested without bb.

### Calls this plugin never makes

No file of the plugin (everything in this folder but `scripts/`) calls `threads.archive`, `threads.delete`, `archiveAll`,
`interactions.resolve` with an allow decision, the pull request plugin's `merge`, `bb.sdk.terminals`,
`files.write`, `files.mkdir`, automations, or `plugins.updateSettings` of another plugin, and none
starts a `bb` process. A capability missing from the direct actions is reached by asking an agent in
a message, which the user confirms like any other change, never by adding one of these.

`scripts/` is outside that rule and outside the plugin: the live run drives a throwaway bb of its own through
`tools/shots`, its command line included, and sets codex-realtime's list there. Nothing in the plugin imports it,
and the scan fails a product file that does.

**`server/forbidden-calls.test.ts` scans for them.** It reads every `.ts` and `.tsx` file in this folder but the
tests, the `testing/` folders, `node_modules`, `dist` and `scripts/`, comments included, and fails on: `.archive(`,
`.archiveAll(` and `.unarchive(` on anything, `.delete(` on something named `threads`, `allow_once` and
`allow_for_session`, the string `"merge"`, `terminals` and `automations` as a member's name (`sdk.terminals`, with
or without anything after it) or with a member of their own, a `pluginId` that names automations, `files.write` and
`files.mkdir`, `.updateSettings(`, `child_process` or the SDK's `process` subpath outside a `host/` folder at the
top, and an import that leads into `scripts/`. Because it reads only `.ts` and `.tsx`, it also fails when the
product holds a `.js`, `.mjs`, `.cjs` or `.jsx` file. It leaves alone what the plugin does do: the voice service's `conversation.item.delete`
event, a Map's or a Set's `delete`, the plugin's own key in its own storage, `toast.dismiss`. It is a tripwire for a
call written the plain way, not a proof: a call reached through another name gets past it. When it fires on
something harmless, change the wording in the source before you think of loosening a rule, and never add a file to
what it skips.

## The live run

`npm run live -- --out <folder>` (`scripts/live.ts`; its header says what it needs) is the only thing here that
can reach the voice service, and it does so only when it is given `--call`: without the flag a run stops before
its first call, and costs nothing. With it, the run spends voice time on the ChatGPT sign-in of whoever runs it,
so:

- **It runs in a throwaway bb**, started and removed by `tools/shots/lib/devbb.mjs`, and refuses to install
  anything unless that bb's `status` names its own data folder. Never point it at a bb somebody uses.
- **The sign-in file is linked, never copied**, into the throwaway's home, right before the first call and not
  earlier. The script itself does not read it; codex-realtime in the throwaway bb does, which is what the link is
  for. It is linked only once every agent provider is off but the two `tools/shots` keeps, the scripted one and
  Claude Code, whose `claude` there is a stub: a real agent's own command line would find the same file, and one
  that refreshed the sign-in would write through the link. The run ends by saying whether it linked the file and
  whether the file is as it was.
- **What costs nothing comes first, and cannot cost anything**: Talk from its three places while the sign-in is
  refused, and a rehearsal of the recording with clips and no call. A run without `--call` stops there
  (`--no-call` says the same aloud); `--call --short-call-only` stops after the short call. The run sets
  codex-realtime's list itself, without voice-pilot, and reads it back before the first tap: it must not lean on
  that plugin's default, and with no sign-in linked yet a tap could not become a call anyway. Then a short call
  for the card's buttons, which must work before the long, recorded one is placed. A call that ends by itself is
  not waited on, every call is ended in a `finally`, and the calls' times are added to `voice-time.json`, a call
  the run was stopped in included.
- **The page's video does not say when it began**, and it begins some tenths of a second after the page was asked
  for. Every take opens with a clap without sound (the page goes black for half a second), and where the black
  shows in the video is what places the video against the tape; the file begins after it. The rehearsal claps
  once more with a cough and fails unless the sound begins within 150 ms of where the picture puts it.
- **The microphone needs a hiss between clips, and the tape needs silence fed to it.** With digital silence the
  service's turn detection held back or joined short words; and a `MediaRecorder` on a Web Audio stream does
  not start until the stream carries sound frames.

### What it saw on 2026-12-30 (bb 0.52.1, a ChatGPT sign-in through codex-realtime)

Six calls over 22 minutes, all with the same ending. **No conversation has run against the voice service with
this code yet**: everything past a call's start (the greeting, hearing, noise, the tools, replies and their
order of events, errors, mute by voice, the goodbye, the log's Heard and Said entries) is covered by the unit
tests alone, which play it as events. The live run is still owed, and what it finds may change this code.

- **The voice service made the calls on the ChatGPT sign-in and accepted the session as built.** The session it
  reported back had the six tools, `reasoning`, transcription in `en`, `tool_choice: "auto"` and the turn
  detection as sent. Whether a tool's schema works when the model calls it was not reached.
- **The service refused the server's control connection on every one of those calls, and the hang-up where it
  was looked at.** `wss://…/v1/realtime?call_id=…` closed with 1006 before it opened, each time. Made by hand on
  three of the calls, the same request was answered `404 call_id_not_found` ("No session found for the provided
  call_id"), on one of them again and again for eighteen seconds while the window's own connection to that call
  was up, and that call's hang-up was answered 404 too. The call's session made no difference (the earlier
  version's, without tools, got the same answer), and the sign-in was accepted: the answer is about the call's
  id, not a 401 or a 403. The same connection worked on the subscription for the earlier version of this plugin
  in late November and early December 2026. OpenAI documents the control connection only for the API key of the
  project that made the call.
- **So a session on the subscription ended a second after Talk** as "the connection was lost", with the log
  saying which connection it was. With the hang-up answered 404 as well, such a call ended only because the
  window closed its side.
- **What the code does about it since** (by unit tests only: no call was placed again). A Talk now waits for
  the control connection to open, five seconds at most, and one that is refused fails with a sentence ("The
  voice service made the call but refused the server's connection to it. Try again; if it keeps happening on a
  ChatGPT sign-in, an OpenAI key may be needed."): no session begins, and no window shows one. The server still
  takes a 404 for a hang-up as no error, since a call whose window closed first answers the same, but it says so
  in the log when that call's control connection had opened. **Nothing here can promise that no call is left
  open on a sign-in whose hang-up is answered 404**: there the server cannot end a call, which ends when its
  window closes its side (End, a failed start, the window closing) or when the service ends it. A window that
  is frozen but still connected would keep such a call open.
- **Talk reached the server from all three places** in the throwaway bb: the Voice page, a thread's header and
  the command palette (⌘⇧P), each starting the sound inside the tap.
- **A refused Talk showed the server's sentence** on the Voice page in full and on the card, with Talk. bb's
  toast cuts a long sentence after four lines, with "Show more".
- **Not learned:** the throwaway bb's server ran under the Node of the shell that started it, not under the
  runtime inside bb's own app. The card was never live there, so its Mute, Unmute and End were not tapped
  against a real call, and nothing was tried in bb's desktop app or on a phone.
