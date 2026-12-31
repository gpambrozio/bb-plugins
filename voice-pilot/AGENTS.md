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
questions about the threads through four tools that read bb, is paused or cut when the user talks over the
voice, mutes, and ends; it keeps a log. Nothing in it changes bb: there is no proposal, no read-back, no yes
rule, no direct action and no hand-over yet. So everything below that speaks of those describes code that later
slices bring, and nothing that is here today: what P-1, P-3, P-4 and P-7 say of proposals, read-backs and
outcomes, the actions port in P-2's row, the session log marking a reply that claims a change (*Where
enforcement stops*), and the generated-order test of the yes rule in point 6 of *The design in short*. No
session ends for being quiet or paused yet, a session held by bb's phone app ends when its page leaves the
screen because pausing is not built, and the Announce and Headphone press settings are kept in a session's
configuration and used by nothing.

**The plugin is not released. A conversation has run with the voice service** (see *What was seen*): on a
ChatGPT sign-in, from a throwaway bb, in headless Chromium with a made-up microphone. What ran there: Talk from
its three places, the card's Mute, Unmute and End, the greeting, questions heard and answered through the
briefing and a reply read in full, "Stop." over an answer cutting it, and a goodbye ending the session.
**Covered by the unit tests alone**, which play it as events: a sound that pauses the voice and lets it go on
(the service took no made-up noise for speech), words said before an answer was heard, mute by voice, a thread
found by its topic, a long reply in parts, take-over between two windows, a phone's page leaving the screen, and
every lost connection, deadline and error. Nothing has run with an OpenAI key, in bb's desktop app or in bb's
phone app. The sound path alone was tried on the owner's devices, with a trial page and not with this plugin.

**"The earlier version"**, here and in the code (some tests say "the installed version"), is an unreleased build
of this plugin that lives on a branch of its own and has been installed in a bb. This code can load over what
that build stored, so the settings keep its keys, and the first two migrations of the log's database are that
build's own, character for character: they must never be edited or moved, only followed by new ones
(`server/log/store.test.ts` holds their hashes). The last two drop that build's tables.

## Orientation

| File | What it owns |
| --- | --- |
| `server.ts` | Wiring only: the settings, the log's database and its migrations, the one `Sessions`, the RPCs, the plugin's two routes (the sound socket and the script of the window's sound processors, both behind bb's own sign-in), and `sessions.dispose()` when bb unloads the plugin. `createPlugin({ realtime, clock })` lets a test hand in a fake voice service. |
| `app.tsx` | Registrations only: the overlay bb mounts once in every window, the Voice page in the sidebar, and Talk in every thread's header and in the command palette (SE-1). |
| `shared/protocol.ts` | What the server and every window share, importing only zod: phases, the ending reasons (F-1) and how an ending is worded, `SessionView`, `Signal`, the log's kinds, the channel's name, the card's title. |
| `shared/contract.ts` | The RPC contract: `session.start` (carries no sound and no offer; answered, once the voice service took the session, with the session's id and the ticket for its sound socket), `.cancel` (a Talk given up before it was answered, with `reason: "failed"` when the user did not end it), `.intent` (End, Mute, Unmute, or what happened to the window: `lost`, its sound connection failed; `away`, a phone's page left the screen), `.alive` (answers whether the session is live, and whether the server has its microphone muted), `.view`, `log.sessions`, `log.entries`. It imports the SDK's root, so the app imports its type only. No input takes a path. |
| `shared/sound.ts` | The sound socket as both sides know it: where bb mounts the plugin's routes, the two routes (`/sound`, `/worklets.js`), a frame (16-bit samples, one channel, 24 kHz; upward 20 ms of microphone, 960 bytes; downward a reply's number and then that reply's sound), the window's `played` reports (`playing`, `held`, `ended`, `cut`, with the milliseconds played) and the server's words (`ready`, `end`, `hold`, `resume`, `cut`). A close with code 1000 means the side that closed let go itself; any other close is a connection lost. The app loads it at run time, so it imports nothing. |
| `shared/worklets.ts` | The window's two sound processors as one text, which the server hands out at `/worklets.js`: an AudioWorklet module is loaded by address, and bb's build gives a plugin's app none. `vp-capture` brings the microphone to 24 kHz in frames of 20 ms. `vp-player` plays one reply at a time, counts what it played in 24 kHz samples, is silent at once on a hold, goes on from the same sample on a resume, and drops a cut reply's sound, what still arrives of it included. Both work at the sound context's own rate, so a browser that runs no 24 kHz context works too. It is text, so nothing type-checks it: `app/sound.test.ts` runs it, at 24 and at 48 kHz. |
| `server/rpc.ts` | The handlers, each behind the caller gate (PS-3). A Talk that could not start is answered as a refusal that carries its sentence. |
| `server/settings.ts` | The settings as bb draws them, and `SessionConfig`: the plain values one session starts with. |
| `server/instructions.ts` | What the voice is told: the fixed rules, the marked part that holds the user's own text, the greeting's instructions. |
| `server/core/types.ts` | The core's vocabulary: `State`, `Event`, `Effect`. A reply's sound reaches the core only as the event `sound` (`started`, `ended`, `cut`, with the milliseconds played and the reply's audio item), which the relay makes; what the core asks of the sound is `sound.hold`, `sound.resume` and `sound.cut`, and `service.close` ends the voice time. |
| `server/core/step.ts` | `step(state, event)` and `nextWake(state)`: the dispatcher, a session's phases (connecting until the window's sound connection is there), the window's intents and sign of life (fifty seconds without one ends the session as "the app stopped answering"), `away`, and every way a session ends. Every ending closes the service's connection first. |
| `server/core/talk.ts` | Hearing, answering, the greeting and the tools: one request from what the user said, one reply at a time, every reply asked for here. Speech that begins over a reply holds it, and the hold is decided once the speech is known for what it was (N-2): noise or a false start lets it go on; the user's words, or words that could not be written down, cut it, cancel it at the service if it is still being made, and cut the service's copy back to what was played, in whole milliseconds. A reply the service ends itself other than completed (failed, incomplete) is dropped in the window as well, like one given up at a deadline and with no cancel, since the service has none under way: the window would otherwise play on what it was sent, under a card that says Listening. A reply the service ended before any of its sound is asked for again, twice at most, once the relay has answered that drop; what the user's words do to a reply nobody heard yet is point 9 of *The design in short*. A reply the service creates that this session does not hold (it carries no key of the session's, or one the session let go at a deadline) is answered with `response.cancel`: the relay would pass its sound on, and nothing could hold or cut it. A cancel that came after the reply was finished (`response_cancel_not_active`) is normal: it changes nothing and logs nothing. |
| `server/core/deadlines.ts` | What must have moved on by when, so that one lost report of the service or of the window cannot silence a session. A hold has no deadline of its own: the deadlines of the speech that caused it decide it in the end. |
| `server/core/utterances.ts`, `speech.ts` | The two ledgers: what the user said, by audio item, and what the voice said, by reply. A reply is active until the service reported it done and its sound is over; one that completed with written words has a sound, whichever report comes first. Heard to its end is a completed reply whose sound was reported ended, and never one that was cut. |
| `server/core/words.ts` | The fixed rules over the user's written words: so far, what is noise. |
| `server/service/ports.ts` | The outside world as a session sees it: `RealtimePort` (`open`: one session's connection, its events in the order the service sent them), `VoiceSocket` (`send` and `close`; nothing is reported after `close`), and `Clock`. |
| `server/service/wire.ts` | The voice service: one WebSocket for one session, the model in its address and the bearer in a request header, never in the address. Frames are taken as bytes and not as a Blob, so no event overtakes another. Every error's text is redacted and safe to show, and nothing is read from a socket's own error, which can quote the header. `WebSocket` is handed in; `wire.runtime.test.ts` runs this runtime's own against a server on the same machine. |
| `server/service/credentials.ts` | Where a session's bearer comes from (the key, or the ChatGPT sign-in through codex-realtime), and a sentence for each way that fails. The key is a bb secret: a 0600 file on the server, never sent to the app. The sign-in comes over codex-realtime's `realtimeConnection` RPC, and that plugin must list voice-pilot among the plugins that may use it. `auto` takes the key when one is set. |
| `server/service/session-config.ts` | The settings a session is opened with, sent once its socket is open: 16-bit sound at 24 kHz both ways, transcription told to expect English, far-field noise reduction, the voice, the tools, and turn detection with the service's own answering and its own interrupting both off. The server starts every reply and holds or cuts the one talked over, so neither may be turned on. `writtenLanguage` reads from the service's answer the language it writes words down in, which the session's log then says. |
| `server/reading/bb-reads.ts` | The `BbReads` port and its `bb.sdk` implementation: visible threads (fifty pages at most, and whether that was all of them), a thread's latest reply, bb's search. It only reads. |
| `server/reading/handles.ts` | Session-scoped names for what the voice is shown: T1, T2 for threads, numbers for links. |
| `server/reading/briefing.ts`, `find.ts`, `reply.ts` | What the voice is told: the greeting's facts, the briefing, what waits; a thread by its topic; a reply in full, in parts. |
| `server/reading/rich.ts`, `links.ts`, `spoken.ts` | bb's rich reply blocks flattened and links numbered; the form a thread mention is kept in as a link (what a link may open, L-2, comes back with slice 6); the rules for other people's text on its way to the voice. |
| `server/tools/specs.ts`, `run.ts` | The voice model's tools, which is the whole list (P-2), and what each answers. |
| `server/session/runner.ts` | The shell around one session's core: events stepped one at a time in the order they arrived, effects run through a `Shell` (the relay's `hold`, `resume` and `cut` among them), one answer for every tool, one timer at the next deadline. A tool and the greeting's facts are started and not waited for, and each comes back as one more event: a tool that fails or takes too long is answered with a plain sentence, and facts that cannot be read, or come too late, are no facts. `push` never throws. A shell that fails at one thing is noted in the log and the rest is still done. A core that throws, at a step or when asked for that deadline, ends the session, once, since nothing says it would not throw again at every tick. |
| `server/session/relay.ts` | One session's sound, and nothing else. Upward: each 960-byte frame of the window's microphone to the service, and silence of the same length while the session is muted, whatever the window sends (M-1). Downward: each reply's sound in frames of 40 ms behind the reply's number, one reply after the other: the window's player holds one reply at a time, so a later reply's first frame waits until the window reported the one before it `ended` or `cut`, or the core cut it, or two seconds passed since its end was told (or since a hold of it was resumed), so that a window that never answers cannot silence the session. A plugin's socket cannot tell that its client falls behind, so the pacing is the acknowledgement: a reply's sound goes out no further than 500 ms beyond what the window can have played by its own reports, and a window that stops reporting is taken to play on for 300 ms and no longer. The lead is counted against a report that is one way old, and the sound takes one way back, so the window holds the lead less a round trip and a frame; 200 ms ran the player dry from a round trip of about 110 ms, and round trips through bb Connect were measured at 111 to 150 ms, 250 ms at times. `relay.link.test.ts` plays the relay and the real player over such a link. It tells the core `started` at the window's first report that it plays a reply some of which was sent (a report about a reply none of which went out says nothing), `ended` only when the service has no more of the reply's sound to send (it reported the reply done, which alone ends a reply's sound: `response.output_audio.done` is said for each audio part of a reply, and goes on to the core, which ignores it), all of it was sent and the window reported it played out at the figure that was sent, give or take a millisecond, and `cut` with how far the reply got: at once when the window holds it and has said so, or has nothing of it; otherwise when the window answers. It never counts more as played than it sent, ignores an `ended` that comes early or short of what was sent, and notes once a window that says more or less than it was sent. Only the first socket is taken. |
| `server/session/sessions.ts` | The one live session (SE-4): Talks taken one at a time, take-over, the plugin stopping. A Talk has three limits before it is answered: fifteen seconds for the sign-in, fifteen for the voice service to take the connection, and five, from when the session's settings were sent, for the service to accept them. Only then is it answered, with the session's id and its ticket, and only then is the session shown and logged, the log beginning with what the service took; one that fails on the way fails with a sentence and leaves no session, view or log session. A connection that closes before it opened says to check the key or the sign-in, since that close is all this runtime shows of a refused handshake; a service that stays silent (nothing within the fifteen seconds, or the five) says to try again. The window then has ten seconds to open the sound socket, which is the session's only when it names the session and brings its ticket for the first time: any other is closed at once, with 1008. A sound socket that closes, with whatever code, gives the window one second to say why (End, a Talk given up, `away`) before the session ends as "the connection was lost", and the log says which connection it was. The second is less than the second and a half a cut's answer is waited for, so no reply is asked of the service for a window that is gone. The microphone's frames count as the window's sign of life, at most once in ten seconds: a page out of sight may run its timers only once a minute. Ending a session closes the service's connection and the window's socket, and there is nothing else to close. A window's `session.cancel` gives a Talk up by its number, as "ended by you" or, with `reason: "failed"`, as "the connection was lost"; its `session.intent` is a numbered control for the core, except `lost` and `away`, which say what happened to the window and apply whatever number the controls have reached. |
| `server/log/scrub.ts` | Credential shapes taken out of a text (D-3), in time that grows in step with its length. |
| `server/log/store.ts` | The session log in the plugin's database: its migrations, the last five sessions (D-2), each text scrubbed and cut. |
| `server/forbidden-calls.test.ts` | P-2's scan: the product's source read for the calls this plugin never makes. See *Calls this plugin never makes*. |
| `server/testing/` | `fakes.ts`: bb as it is read, a clock a test moves, the voice service, and the holding window's end of the sound socket. `play.ts`: events played into the core. `growth.ts`: how the processor time a piece of work takes grows with the length of what it is given, which a busy machine does not change as it changes the clock's. |
| `app/controller.ts` | The device's side of a session, one per window: the microphone, the sound connection, and Talk, End and Mute. It acts on the device first and tells the server afterwards, numbers everything it asks (P-9), and leaves nothing open when a start fails (SE-3): `session.cancel` goes out for every Talk the server may have taken, with `reason: "failed"` unless it was the user's End. The sound context is made and started inside the tap, before anything is awaited. The window is starting until the server said `ready` on its sound socket (SE-6): sound that cannot connect from the window is a start that failed, with its own sentence. A sound socket that closes with 1000 is the server's own close of a session it ended: the window lets go and tells the server nothing. Any other close ends the session here as "the connection was lost", and the server is told `lost`. In bb's phone app (`client: "phone"`) a page that leaves the screen lets go of the microphone and the sound and tells the server `away`, and the screen is kept on while a session is held; a desktop window and a browser tab do neither. The sign of life (`session.alive`) lets go of a session the server no longer has, and mutes a window the server calls muted unless the user unmuted since it was asked; nothing unmutes from it (M-1). An Unmute whose call to the server fails mutes the window again and shows Muted, unless the user has tapped Mute or Unmute since: the server still has the session muted and sends the service silence for every frame, so the card must not say it listens. `check()` asks at once. `state()` is what the device does; `ended()` is why this window's last session ended: "ended by you" from the moment of the user's End, "the connection was lost" when the window lost its sound connection, "the app stopped answering" when a phone's page left the screen, and the server's reason once it gives one, which has the last word. `release()` is for a window whose copy of the plugin is going: it lets the device go and reports a held session as `lost`, never as End. |
| `app/overlay.tsx` | The window's holder: it makes the one Controller when bb mounts the overlay and releases it when the overlay goes (the session ends as a lost connection, not as the user's End), hears the server's signals, reads the session on mount and on reconnect (an answer that is not about the session the window holds says nothing of that one, so `session.alive` is asked at once, and the window lets go on its answer), and keeps what the window knows at module level, one for each load, for the page and the entry points (`useVoice`, `useCard`, `talk`, `end`, `setMuted`, `talkOrEnd`). Of the server's views it keeps only those about this window's own session. It hands the Controller the browser's own device: the sound connection, the microphone, the page's visibility and the screen's wake lock. It shows the card as a toast in bb's own stack: no time-out, and no way to put it away while a session is starting or held (SE-2). The card is never dismissed between two things it says, because bb's stack drops a card shown again while it is being put away: an ending is shown in place, and for a session the server no longer has (`session.alive` answered not live, or the server closed the window's sound socket) the card reads "Voice ended." while the overlay asks `log.sessions` for the reason, and "Voice ended: <reason>." once it has it. bb draws the toast's row outside the plugin's part of the page, so the row carries the plugin's scope for its styles and reads the holder itself. |
| `app/card.tsx` | The card's words and controls from what the window knows: Connecting until the device holds a session the server calls live, Muted and Unmute by the device's own microphone alone (SE-6), then why the session ended, or what failed, with Talk. What the server says of a session counts only once the device holds it. Whether the microphone is muted is the device's to say, for the title and the button alike: a mute by voice reaches the device as a signal, and an Unmute shows before the server has heard of it. There is no Mute before the session is live. A session the device let go of, or the server no longer has, with no reason given yet, reads "Voice ended.": never the state it was last in, which would claim a session that listens (SE-6, P-7). A window that holds no session and never did has no card. |
| `app/page.tsx` | The Voice page: the card's state and controls, and the newest kept session's log, read again when the server says a session changed. Every field of the log is read as possibly missing. It draws no bb id. |
| `app/entry.tsx` | Talk outside the page: the header's button ("Talk", or "End voice" while this window is starting or holding) and the palette's command. Both call the Controller inside their own handler, which is what lets the sound start. |
| `app/sound.ts` | One sound connection for one Talk: the microphone into the plugin's sound socket and the socket onto the loudspeaker, through the two processors of `shared/worklets.ts`. `prime` makes the sound context and starts it, inside the tap. `open` resolves once the server said `ready`; it rejects when the socket closes or the processors cannot load before that, when the sound was closed, and after eight seconds, which is less than the ten the server gives, so that the window's own sentence comes first. Nothing of the microphone is sent before `ready`. Everything the player reports goes up as `played`, in milliseconds. The player counts what it hands the browser, and the browser's output delay (`context.outputLatency`: none where the browser tells none, half a second at most) lies between that and the loudspeaker: it is taken off the figure of a `held` and a `cut` report, never below nothing, and an `ended` report goes up that much later, so that a session that ends on it does not close the sound over its last words. A `playing` report is the count as it is, since the pacing is about what the player has taken. The relay never takes a figure below one the window gave before, so a cut's figure does not go under the last `playing` report. Not measured on a device. `close` is safe at any moment and closes the socket with 1000. Only a connection that was up can be `onLost`. |
| `app/platform.ts` | Which bb client a window runs in: the desktop app, the phone app or a browser tab, told from bb's internals and not its SDK. `stopsWhenHidden` says where a page's microphone and sound stop when it leaves the screen: bb's phone app, and a browser on a phone or a tablet (told from the user agent). A session held there ends then, and the screen is kept on meanwhile. |
| `app/testing/fake-device.ts` | Stand-ins for what the controller reaches outside through: the sound connection, the microphone, the page's visibility, the screen's wake lock, the server's RPCs, and a whole device made of them. |
| `app/testing/bb-icon-names.ts` | bb 0.52.1's icon names, which `app.test.ts` checks the names used here against: bb draws a generic bolt for a name it does not know, and says nothing. |
| `components/ui/`, `lib/` | bb's own button and its helpers, from the `@bb` registry, unchanged. |
| `scripts/live.ts`, `fake-microphone.ts`, `calls.ts`, `session-log.ts`, `wire-watch.ts` | The live run without a microphone (`npm run live`), by hand: a throwaway bb, headless Chromium, clips from `say` into a Web Audio stream that stands in for the microphone, and a recording with sound. It holds no session unless it is given `--live` (`calls.ts`). `session-log.ts` reads what a session heard and said from its log, since the page sees none of it; `wire-watch.ts` counts the sound socket's words as they pass and keeps no ticket, neither from the socket's address nor from a Talk's answer. Those three have tests. Not part of the plugin: not packaged, not built, and nothing of the plugin imports it. See *The live run*. |

Each of these has its tests beside it. Some files' headers are short and say that this table has the rest: the
detail belongs here. `server.test.ts` loads the whole server in the SDK's fake host with a fake voice service
and a fake window on the sound socket, and `app.test.ts` loads the app's registrations in the SDK's app
harness: no test reaches the voice service, a microphone, a loudspeaker or a bb. Only the live run does, and it
is run by hand. `server/core/step.order.test.ts` plays orders of events generated from a seed into the core,
as this slice's safety net; its header says what it asserts.

## The design in short

**The voice model talks; the plugin's server decides.** The model has no tool that changes anything, so
there is nothing to check after the fact.

1. **Sound passes through the bb server, which holds the one session with the voice service.** That session
   is a plain WebSocket of the server's own, with the credential in a request header, so no credential reaches
   a device. The server relays the sound between the holding window and the service over a socket route of the
   plugin: for the OpenAI key and the ChatGPT sign-in alike, and it is the only transport. Every decision is
   made from what arrives on the server's own connection to the service, in the order it arrives; the window
   adds one thing only, how much of each reply it has played.
2. **The server starts every reply.** The service is told never to answer by itself, so the server knows
   why each reply exists: the user asked something, or the server has a sentence to say.
3. **The model can read, show and propose.** A proposal is a request to the server ("the user wants to
   stop this thread"). The server checks it, writes the read-back sentence itself, and has the voice say
   exactly that sentence in a reply that sees nothing else. It then compares the words the voice spoke
   with the sentence, and waits until that reply was heard to its end (point 7).
4. **The yes is a fixed rule over the user's written words, not the model's judgement:** the next thing
   the user says after the read-back ended, complete, within thirty seconds, and nothing but a plain
   yes. Then the server itself carries out exactly what it stored when it wrote the read-back. Anything
   else drops the proposal.
5. **The server can carry out a fixed list of direct actions and nothing else.** Handing work to an
   agent is, to the server, one more message to a thread, with its own read-back and a record that
   follows it to its outcome in bb.
6. **The whole session is one state machine with no I/O in it:** events in (the service's connection, the
   relay, the window, bb, the clock), effects out. Each acceptance scenario is a test that plays events into
   it, and a generated-order test asserts the one rule that must never break: no change without a heard
   read-back and a plain yes for exactly that change.
7. **What was heard comes from the window's reports, bounded by what the server sent.** The server sends a
   reply's sound itself, never more than a fraction of a second ahead of what the window says it has played,
   and the window reports what it played about ten times a second and at a reply's end, hold or cut. So "heard
   to its end" is: the service completed the reply, the server sent all of it, and the window reported all of
   it played. The server never counts more as heard than it sent. That the sound left the loudspeaker rests on
   the window's word.
8. **Hold first, decide after.** The service only tells that it hears speech begin, and is told never to stop
   a reply by itself: stopping the sound is the plugin's job. Speech over a reply makes the window silent at
   once, and it keeps what it has. When that speech turns out to be noise by the fixed rule (nothing, or filler
   sounds), or the service never commits it, the window goes on from where it held. Otherwise the speech is
   the user's, words that could not be written down included: the window drops the rest, the reply is
   cancelled if the service is still making it, and the service's copy is cut back to what was played, so that
   the model knows what the user did not hear. There is no time window and no loudness threshold in it, so
   nothing is tuned to one room. It is also the guard against the voice hearing itself: echo that is written
   down as nothing or as a filler only pauses the voice. Echo that is written down as words cannot be told from
   the user by any rule over the words, and cuts the reply.
9. **Words said before an answer was heard join it** (decided 2026-12-31; its tests are in
   `server/core/step.talk.test.ts` under "words said before an answer was heard"). The user's words are never
   lost and never answered twice, nothing out of date is said over them, and a tool's result may be used in the
   answer to the newer words. So:
   - While a request's tools run, or their follow-up has not been asked for yet, anything the user says joins
     that request. The follow-up waits until the user has stopped and every committed stretch has its words,
     or the words' deadline passed, and is then asked for once.
   - A reply that the user's words cut before any of its sound is not asked for again by itself: its request
     is open again with the newer words, and one reply answers all of it.
   - The greeting, cut before its sound by the user's words, is said after the reply to those words, once.
   - A goodbye that the user's words cut, before or during its sound, no longer ends the session: the words
     are answered, and the session ends when the user says goodbye again.
   - After a cut, no reply is asked for until the relay has said how much was played, a second and a half at
     most, so that the service knows what the user did not hear before it answers.
10. **End is certain.** The session is the server's own socket: closing it ends the voice time. Nothing is
    hung up elsewhere, and nothing can stay open at the service after an ending.
11. **An agent with a shell can speak to a session of its own. This is open, and must be decided before
    slice 2.** Anything that can run `bb` against this bb can start a session and open its sound socket, and
    so could send made-up sound as the user. Slice 1 has no tool that changes anything, so nothing follows from
    it yet. Before slice 2 gives a spoken yes its power, the owner decides: accept it as equal to what a shell
    can already do with bb's own thread commands, or have the yes also need the window that holds the session
    to be in front.

One shape was considered and rejected; do not drift back into it:

- **The model speaks the read-back and calls the changing tool, and the server checks afterwards.** The
  model may call any tool with any id at any moment, so every guard becomes a reconstruction of intent
  from the timing of events, and each review finds another order of events that slips through.

**The relay was once the rejected transport, and is now the only one.** Slice 1 was first built on a WebRTC
call from the window straight to the voice service, with a control connection from the server to the same call.
Four things were held against relaying the sound then: it adds delay over a remote link, a plugin socket cannot
tell that a client is falling behind, the truth about what was played would come from the page instead of the
service, and a phone in the background needs its audio element fed by a media stream. Then the service refused
the control connection on the ChatGPT sign-in (*What was seen*, 2026-12-30), and the device test of the relay on
2026-12-31 showed the delay to be small: through bb Connect the first sound came 1.5 to 2.0 s after the end of
speech and "Stop" silenced the voice in 0.4 to 0.6 s. The slow client is answered by pacing on the window's own
reports, and the page's word about what was played is bounded by what the server sent. The phone in the
background is still open, and is slice 4's to test. The WebRTC call and its control connection are gone from
the code and stay in the branch's history: a second transport beside the relay would mean two sources for what
was heard, and every device test twice.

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
| P-9 | The latest intent wins | `server/session/`, `server/core/step.ts`, `app/controller.ts` | Every control from a window is numbered and the server applies only the newest. A Talk is named by its window and its number until it is answered, and `session.cancel` gives it up wherever it has got to. There are no call attempts any more: a session is one connection of the server's own, and a Talk elsewhere ends the session before it, before its own begins. A Talk's answer carries a ticket, good once: the sound socket is the session's only for the first connection that brings it. End and Mute act on the device before the network. |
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
- **No credential reaches the app, the log or the voice.** The server holds the session's socket and puts the
  credential into that one connection's header, never into its address. The window gets a ticket for the sound
  socket and nothing else: the ticket is random, good once, and opens only its own session's sound. The live
  run keeps no ticket either.
- **The user's voice and the replies pass through the bb server, and through bb Connect when the window is
  remote, and nothing of the sound is kept (PS-1).** The relay passes the microphone's frames on as they come
  and holds a reply's sound only until it has gone to the window; the log keeps the written words and no sound.
  The README, the store overview and the Connection setting's description say that the sound takes this way,
  and must keep saying it.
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
can reach the voice service, and it does so only when it is given `--live` (`--call` is the same flag under
its older name): without it a run stops before its first session, and costs nothing. With it, the run spends
voice time on the ChatGPT sign-in of whoever runs it. The flags:

- `--live`: hold the sessions. `--no-live` says aloud what a run without `--live` does anyway.
- `--short-only`, with `--live`: stop after the short session, before the recorded one.
- `--echo`, with `--live`: one more short session at the end, in which the microphone hears a tenth of what
  the page plays.
- `--max-session-seconds` (180 unless given): the longest a session may last before the script ends it.

`calls.ts` refuses flags that say two things, before anything is started. What a run does, and why:

- **It runs in a throwaway bb**, started and removed by `tools/shots/lib/devbb.mjs`, and refuses to install
  anything unless that bb's `status` names its own data folder. Never point it at a bb somebody uses.
- **The sign-in file is linked, never copied**, into the throwaway's home, right before the first session and
  not earlier, and the link is removed when the run ends. The script itself does not read the file;
  codex-realtime in the throwaway bb does, which is what the link is for. It is linked only once every agent
  provider is off but the two `tools/shots` keeps, the scripted one and Claude Code, whose `claude` there is a
  stub: a real agent's own command line would find the same file, and one that refreshed the sign-in would
  write through the link. The run ends by saying whether it linked the file and whether the file is as it was.
- **What costs nothing comes first, and cannot cost anything.** The run sets codex-realtime's list itself,
  without voice-pilot, and reads it back before the first tap: it must not lean on that plugin's default, and
  with no sign-in linked yet a tap could not become a session anyway. Then Talk from its three places: each
  must reach the server, be refused, show the server's sentence on the card, and start the sound inside the
  tap. Then the recording is rehearsed with clips and no session: its sound must be in step with its picture,
  the tape must hear what a page plays through Web Audio, and the made-up echo must reach the microphone. A
  run without `--live` stops there.
- **A short session for the card's buttons** (Mute, Unmute, End), which must work before the recorded one is
  held.
- **The session that is recorded**: the greeting, "What's going on?", a filler ("Um.") over the answer to a
  second question, which should pause the voice and let it go on, "What did the first one say?" with "Stop."
  over its answer, which must cut it, and "Goodbye.". A step the service took another way than expected is a
  failed check and not the end of the conversation.
- **With `--echo`, the echo try**: the greeting, eight seconds, End, with the made-up echo on. It is a
  measurement: the run says what the log made of it, and asserts only that the session ended and nothing was
  left open.
- **Every session is ended in a `finally`**, and after each the run checks that the server holds no session
  and that every logged session has its end. The sessions' times are added to `voice-time.json`, a session
  the run was stopped in included.
- **What the voice heard and said is read from the session's log.** The sound is relayed by the server, so the
  page sees nothing of what the voice service sends. The run reads the log through the throwaway bb's command
  line while the session lasts (`session-log.ts`), and counts what was held, resumed and cut from the sound
  socket's own words as they pass (`wire-watch.ts`). It looks at the socket's address and never keeps it: the
  address carries the session's ticket.
- **The tape hears Web Audio through a hook on `connect`.** The plugin plays replies into its own sound
  context's loudspeaker, and a headless page's video has no sound. So the page script of
  `fake-microphone.ts` makes every connection a page makes to a sound context's `destination` a second time,
  to a stream of that context, and brings that stream into the tape. Nothing the page does is changed by it.
- **The page's video does not say when it began**, and it begins some tenths of a second after the page was asked
  for. Every take opens with a clap without sound (the page goes black for half a second), and where the black
  shows in the video is what places the video against the tape; the file begins after it. The rehearsal claps
  once more with a cough and fails unless the sound begins within 150 ms of where the picture puts it.
- **The microphone needs a hiss between clips, and the tape needs silence fed to it.** With digital silence the
  service's turn detection held back or joined short words; and a `MediaRecorder` on a Web Audio stream does
  not start until the stream carries sound frames.

## What was seen

### 2026-12-30: the WebRTC call (bb 0.52.1, a ChatGPT sign-in through codex-realtime)

Slice 1 was first built on a WebRTC call from the window, with a control connection from the server to the same
call. On the ChatGPT sign-in the voice service made every call and refused the server's control connection to
it (`call_id_not_found`, while the window's own connection to that call was up), and where it was looked at it
answered the hang-up 404 as well. No conversation ran. OpenAI documents the control connection only for an API key. That is why the
relay was built.

### 2026-12-31: the relay

**The sound path on the owner's devices**, with a trial page and not with this plugin: seven rounds and 224 s
of voice time, in a Chrome-engine browser on a Mac and in a phone browser on the system's web view, through bb
Connect, on speakers and on headphones.

- **Delay.** The first sound came 1.5 to 2.0 s after the end of a spoken question (1.8 to 2.9 s for a longer
  request). A message to the server and back took 111 to 150 ms, and no microphone frame arrived out of step.
- **Talking over the voice.** "Stop" ended the sound 0.4 to 0.6 s after the word began, in all four rounds that
  had it. The owner called the sound clear, in all four rounds with speakers or headphones.
- **Out of sight.** On the Mac, with the page out of sight for 23 s, microphone and sound went on without a gap.
  On the phone, locked or with another app in front, microphone and sound stopped within the first seconds, the
  socket stayed open for the 6 to 13 s tried, and both went on by themselves on return.
- **Echo.** None in the six rounds after the first. In the first ten seconds of the first session on the Mac's
  speakers the voice leaked into the microphone twice. Its first answer was heard as speech and written down as
  nothing; the trial page answers every committed stretch, so it got a reply. That reply's own sound was then
  heard as speech 0.1 s after it began, written down as "スタッ", and cut it at 0.5 s. In the plugin the first
  leak gets no reply, since an empty transcript is noise; the harm left was the voice cutting itself, which is
  why the core holds first and decides after. Echo that is written down as words still cuts a reply, and how
  often that happens is for the owner's devices to show: the log marks every hold and how it ended.
- **The language hint does not keep a very short word in English.** The hint was sent, and "Stop" was still
  written down in Japanese or Korean letters in two of four rounds (止まっ, 가). The interruption worked all the
  same. What to do about short words is open for slice 2, where a yes written in another script is no yes:
  nothing is done, and the voice asks again.
- **A cancel can lose the race with a reply that just finished** (`response_cancel_not_active`): harmless, and
  the core takes it as normal.
- **Not measured:** Safari itself, bb's phone app, a phone app that keeps sound going in the background, and
  anything out of sight for longer than 13 s.

**The first live runs through the relay, from a throwaway bb** (bb 0.52.1, headless Chromium, a made-up
microphone):

The first whole conversation ran on the ChatGPT sign-in: the service took the session as built (with its own interrupting off), the greeting named the waiting thread, two briefings and a reply were looked up and told, 'Stop.' over the voice silenced it 0.42 s after the word began and was written down as 'Stop.', and 'Goodbye.' ended the session as 'ended by voice' with nothing left open. The service did not take a made-up cough for speech at all. The voice took a bare 'Stop.' for a goodbye once; its rules now say it is not.

The run after the fixes (36 checks, none failed; 102.7 s for the recorded session): the session's log began with
what the service took ("Model gpt-realtime-2.1. Words are written down in en."); a spoken "Um." over an answer
paused the voice, was written down as "Um..." and the answer went on to its end ("Paused for a sound that was not
speech"); "Stop." over the next answer silenced the voice 0.44 s after the word began, the reply was cut back to
what was played, and the voice said "Okay, I'll stop and listen."; "Goodbye." ended the session as "ended by
voice". Every word heard was written in English.

Asked for English, the service still spells a short sound as another language would. A run later the same
"Um." was written down as "ähm", counted as words and cut the answer; the fixed filler rule (`server/core/words.ts`)
now knows a filler in such spellings, and the run after that passed whole. On the owner's devices a short
"Stop" was written in Japanese and in Korean letters in two of four rounds, with the same hint. So the hint
does not keep a short word in English, which matters once a spoken yes is decided on written words.

**An echo with no echo cancelling at all is taken for the user.** In a try of its own the microphone was made to
hear a tenth of what the page played, which no browser's echo cancelling had touched. The service wrote the
greeting's own "Hello." down as words, so the voice was cut and answered itself ("Hi there.", "Hey.", "Hey."):
five holds, four cuts, none resumed, until End. Holding first only helps where the echo is written down as
nothing or as a filler, which is what the owner's devices showed once their echo cancelling had a few seconds.

- **Talk reached the server from all three places**: the Voice page, a thread's header and the command palette,
  each starting the sound inside the tap.
- **A refused Talk showed the server's sentence** on the Voice page in full and on the card, with Talk. bb's
  toast cuts a long sentence after four lines, with "Show more".
- **The card's Mute, Unmute and End** were tapped against a live session, and nothing was left open after it.
- **Not learned:** The throwaway bb's
  server ran under the Node of the shell that started it, not under the runtime inside bb's own app. Nothing
  was tried with an OpenAI key, in bb's desktop app or in bb's phone app.
