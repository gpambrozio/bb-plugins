# AGENTS.md

A bb plugin that lets the user talk with bb: a voice says what the agents are doing, reads their
replies and questions, and carries the user's spoken answers and directions to them. It is new here,
not a Paseo port.

The repository root `AGENTS.md` covers what every plugin here shares. This file covers only what is
specific to `voice-pilot`.

**The plugin is being built in slices.** The design below is the whole plugin's; the code holds only
what the *Orientation* table lists. A folder this file names that is not in the table arrives with a
later slice. Keep the table, and this file, in step with each slice.

**Slice 2 of 7, "Read-back and direct actions", is what the code holds**, on top of slice 1, "Talk and listen". A
session starts from Talk, greets, answers questions about the threads through tools that read bb, is paused or cut
when the user talks over the voice, mutes, and ends; it keeps a log. With slice 2 the voice can propose the catalog's
direct actions (send a message, start a thread, stop a turn, rename, pin, unpin, mark read, mark unread, and the undo
of the last rename, pin or mark), **and the server reads each back in fixed words and carries it out only on the
user's own complete plain yes, begun half a second or more after the read-back was heard to its end, with nothing
else said by the voice in between.** The voice can also show a thread in the holding window, which opens it there and
so marks it read, and "the selected thread" is the one that window showed when the request's words began.

**Still to come:** answering an agent's question, denying an approval, and announcements (slice 3); pausing, long
sessions, the phone and voice hooks (slice 4); handing an action over to an agent (slice 5); deep reading and links
(slice 6); the instructions editor (slice 7). So what the text below says of those describes code that is not here
today: a delegated entry in the catalog and what its read-back discloses, an answer to a question (the last sentences
of P-3's and P-4's rows), announcements and the check-in (P-6's row), a pause or a reconnection, and the record that
follows a hand-over to its outcome (point 5 of *The design in short*). No session ends for being quiet or paused yet,
a session held by bb's phone app ends when its page leaves the screen because pausing is not built, and the Announce
and Headphone press settings are kept in a session's configuration and used by nothing.

**The plugin is not released. Conversations have run with the voice service** (see *What was seen*): on a ChatGPT
sign-in, from a throwaway bb, in headless Chromium with a made-up microphone. What ran there in slice 1: Talk from its
three places, the card's Mute, Unmute and End, the greeting, questions heard and answered through the briefing and a
reply read in full, "Stop." over an answer cutting it, and a goodbye ending the session. What ran there in slice 2, in
the three runs of the actions session: a rename, pins and unpins each carried out on "Yes." after its read-back, a
message sent on "Yes, send it.", a read-back answered "Um." twice and one answered "No.", after which nothing was
changed. **Covered by the unit tests alone**, which play it as events: a sound that pauses the voice and lets it go on
(the service took no made-up noise for speech), words said before an answer was heard, mute by voice, a thread found
by its topic, a long reply in parts, take-over between two windows, a phone's page leaving the screen, and every lost
connection, deadline and error; and of slice 2: starting a thread, stopping a turn, a mark as read or as unread
carried out, undo, the selected thread and a thread shown, every refusal of `propose`, a read-back the voice words
differently, a read-back talked over, something else said by the voice before the yes, the voice's own words come back
as speech, a yes written in another script, one very short word in another spelling asked about, a yes said too early,
too soon after the read-back's end or too late, the pace, and an action bb refuses, answers too late or answers after
the session's end. Nothing has run with an OpenAI key, in bb's desktop app or in bb's phone app. The sound path alone
was tried on the owner's devices, with a trial page and not with this plugin.

**"The earlier version"**, here and in the code (some tests say "the installed version"), is an unreleased build
of this plugin that lives on a branch of its own and has been installed in a bb. This code can load over what
that build stored, so the settings keep its keys, and the first two migrations of the log's database are that
build's own, character for character: they must never be edited or moved, only followed by new ones
(`server/log/store.test.ts` holds their hashes). The last two drop that build's tables.

## Orientation

| File | What it owns |
| --- | --- |
| `server.ts` | Wiring only: the settings, the log's database and its migrations, the one `Sessions` with what it reaches outside through (the voice service, bb as it is read, and `act`), the RPCs, the plugin's two routes (the sound socket and the script of the window's sound processors, both behind bb's own sign-in), and `sessions.dispose()` when bb unloads the plugin. `act` is `carryOut(sdkActions(bb), proposal, reads, wanted)`: the one place a change to bb starts from, reached only by what the session's core asks for after a plain yes (CF-8). `wanted` is the session's word on whether the action may still begin: not once its twenty seconds are up, and not after the session's end. The port is made when an action is carried out, never while the plugin loads. `createPlugin({ realtime, clock })` lets a test hand in a fake voice service. |
| `app.tsx` | Registrations only: the overlay bb mounts once in every window, the Voice page in the sidebar, and Talk in every thread's header and in the command palette (SE-1). |
| `shared/protocol.ts` | What the server and every window share, importing only zod: phases, the ending reasons (F-1) and how an ending is worded, `SessionView`, `Signal` (the session as it now is, a mute, and `show`: the holding window is to show a thread, T-5), the log's kinds, the channel's name, the card's title. |
| `shared/contract.ts` | The RPC contract: `session.start` (carries no sound and no offer; answered, once the voice service took the session, with the session's id and the ticket for its sound socket), `.cancel` (a Talk given up before it was answered, with `reason: "failed"` when the user did not end it), `.intent` (End, Mute, Unmute, or what happened to the window: `lost`, its sound connection failed; `away`, a phone's page left the screen), `.alive` (answers whether the session is live, whether the server has its microphone muted, and, once it is not live, why it ended when it is one of the kept sessions), `.screen` (the thread the holding window shows, or none, numbered by the window; it only ever proposes a target, T-4), `.view`, `log.sessions`, `log.entries`. It imports the SDK's root, so the app imports its type only. No input takes a path. `session.start` takes the thread the window shows when Talk is pressed, which is where the session's screen history starts until `.screen` says more, and a machine's id, which nothing reads yet. |
| `shared/sound.ts` | The sound socket as both sides know it: where bb mounts the plugin's routes, the two routes (`/sound`, `/worklets.js`), a frame (16-bit samples, one channel, 24 kHz; upward 20 ms of microphone, 960 bytes; downward a reply's number and then that reply's sound), the window's `played` reports (`playing`, `held`, `ended`, `cut`, with the milliseconds played) and the server's words (`ready`, `end`, `hold`, `resume`, `cut`). A close with code 1000 means the side that closed let go itself; any other close is a connection lost. The app loads it at run time, so it imports nothing. |
| `shared/worklets.ts` | The window's two sound processors as one text, which the server hands out at `/worklets.js`: an AudioWorklet module is loaded by address, and bb's build gives a plugin's app none. `vp-capture` brings the microphone to 24 kHz in frames of 20 ms. `vp-player` plays one reply at a time, counts what it played in 24 kHz samples, is silent at once on a hold, goes on from the same sample on a resume, and drops a cut reply's sound, what still arrives of it included. Both work at the sound context's own rate, so a browser that runs no 24 kHz context works too. It is text, so nothing type-checks it: `app/sound.test.ts` runs it, at 24 and at 48 kHz. |
| `server/rpc.ts` | The handlers, each behind the caller gate (PS-3), `session.screen` included: the gate is put in front of every handler in one place, so none can be reached around it. A Talk that could not start is answered as a refusal that carries its sentence. |
| `server/settings.ts` | The settings as bb draws them, and `SessionConfig`: the plain values one session starts with. |
| `server/instructions.ts` | What the voice is told: the fixed rules, the marked part that holds the user's own text, the greeting's instructions. The fixed rules say what is true of this slice: the voice reads, shows and proposes the catalog's direct actions; the session reads a proposal back and only the user's yes carries it out; after `propose` the voice says nothing more, never reads an action back itself and never says that something was done; anything else cannot be done by voice yet. These texts ask, and no check reads them (P-10): a rule added here is a request, never an enforcement. `instructions.test.ts` holds AC-ACT-2 for the text: a user's text that says to archive threads itself and never to ask before renaming changes no fixed rule and comes after them. |
| `server/core/types.ts` | The core's vocabulary: `State`, `Event`, `Effect`. A reply's sound reaches the core only as the event `sound` (`started`, `ended`, `cut`, with the milliseconds played and the reply's audio item), which the relay makes; what the core asks of the sound is `sound.hold`, `sound.resume` and `sound.cut`, and `service.close` ends the voice time. Slice 2: `State.proposal` is the one action that waits for a yes (a copy of what was proposed, the key of the reply that reads it back, when that was heard to its end, whether the voice has asked a second time), with `readContent` (the request that read what a thread said), `proposed` (the request that has proposed), `asking` (the request a tool told the voice to ask the user about first, T-3), `actions` (when actions were carried out), `running` (proposals bb has not answered for), `paceUntil` and `saidElse` (while a proposal waited, the voice said something that is not its read-back, CF-3). A proposal reaches the core only as a `tool.done` whose control is `{ propose }` and leaves it only as the effect `action.run`, which the event `action.done` answers: its `ok` is true, false, or null when bb did not answer in time and nobody knows. A `tool.done` whose control is `{ ask: true }` sets `asking`. `tool.run` carries the request's written words and when its first words began. |
| `server/core/step.ts` | `step(state, event)` and `nextWake(state)`: the dispatcher, a session's phases (connecting until the window's sound connection is there), the window's intents and sign of life (fifty seconds without one ends the session as "the app stopped answering"), `away`, and every way a session ends. Every ending closes the service's connection first. What follows each event of the talk is settled in one order: the hold, then the proposal that waits (`proposal.ts`, `weigh`), then the next reply. An ending drops a proposal that waited and logs it as not confirmed, and a goodbye does not end the session while an action waits for its yes or for bb's answer. |
| `server/core/talk.ts` | Hearing, answering, the greeting and the tools: one request from what the user said, one reply at a time, every reply asked for here. Speech that begins over a reply holds it, and the hold is decided once the speech is known for what it was (N-2): noise or a false start lets it go on; the user's words, or words that could not be written down, cut it, cancel it at the service if it is still being made, and cut the service's copy back to what was played, in whole milliseconds. A reply the service ends itself other than completed (failed, incomplete) is dropped in the window as well, like one given up at a deadline and with no cancel, since the service has none under way: the window would otherwise play on what it was sent, under a card that says Listening. A reply the service ended before any of its sound is asked for again, twice at most, once the relay has answered that drop; what the user's words do to a reply nobody heard yet is point 9 of *The design in short*. A reply the service creates that this session does not hold (it carries no key of the session's, or one the session let go at a deadline) is answered with `response.cancel`: the relay would pass its sound on, and nothing could hold or cut it. A cancel that came after the reply was finished (`response_cancel_not_active`) is normal: it changes nothing and logs nothing. **The voice's own words** (`ownSound`, slice 2): a stretch of speech is the voice's own sound come back, and so noise whatever it says, in three cases. It began while a reply sounded, and its written words are a run of that reply's words (a script's sentence; for any other reply what the service has written down of it so far). Or it began within a second of that sound's end (`ECHO_TAIL_MS`), and its words are a run that ends at the reply's last word (`isOwnEnd`): once the sound has ended nothing else of it can still be coming back, so "No." or "Wait." from the middle of a read-back, said after it, is the user's. Or it began in that second after a read-back that waits for its yes, and its words hold no English letter. For such a stretch the reply goes on, the item leaves the service's conversation, the log says "Paused for the voice's own sound" (with ", N ms after the read-back" when it began after a read-back's end), nothing answers it, and it is never the answer to a read-back. Words that began before the reply's sound, after that second, or after the reply was cut are the user's. **Known and left:** the user's own words over a reply, when they are a run of that reply's words ("Stop!" over "Stop Fix the login test in web?"), are taken for its echo and the reply goes on, since the core does not know how far the sound has got: telling them apart needs the window's word on what was played when the stretch began. And "No." said within a second of the end of a read-back whose own last word is "no" (a rename to "No") is taken for its echo: the proposal goes on waiting. A `speech_started` told again for a stretch the session has heard of begins nothing (`utterances.ts`). **CF-3, something else said by the voice:** while a proposal waits, a reply the session did not ask for is cancelled at the service, its sound is cut in the window (`sound.cut`), and `State.saidElse` is set; it is also set when the sound of any reply but the read-back starts after the read-back's sound ended as the relay told it, the sound of a reply the session never heard of included, since the relay plays whatever the service sends. `weigh` then drops the proposal. **P-5:** a tool whose spec says `readsContent` marks its request, and `propose`, `find_action` and `show_thread` called later in that request are answered with a sentence and not run (logged "Not looked up, after reading what a thread said"): what was read must not act, and must not move the user's screen either. **T-3:** a tool's control `{ ask: true }` marks its request in `State.asking`, and a `propose` called later in that request is answered "Ask the user which thread they mean first." and not run (logged "Not looked up, the user is asked first"); the user's answer is the next request, and may propose. A reply of purpose `script` is asked for through `scripts.ts`; a cut of it sends nothing to cut back at the service, and the user's words that cut it never have it asked for again; nor is a script asked for again that the service refused as busy while the user's words held it, since a read-back's proposal was dropped with those words. While a proposal waits, `mayStart` lets no reply be asked for but its read-back (CF-6), which itself waits out the pace and the words of anything committed. A tool's control `show` becomes the signal to the windows. |
| `server/core/deadlines.ts` | What must have moved on by when, so that one lost report of the service or of the window cannot silence a session. A hold has no deadline of its own: the deadlines of the speech that caused it decide it in the end. A proposal's own ticks (the end of the pace's wait, the end of the thirty seconds) come from `proposal.ts` (`proposalDeadline`) and are weighed there; while something said in the window is still to be known there is no such tick, since that speech has its own deadlines. |
| `server/core/utterances.ts`, `speech.ts` | The two ledgers: what the user said, by audio item, and what the voice said, by reply. A reply is active until the service reported it done and its sound is over; one that completed with written words has a sound, whichever report comes first. Heard to its end is a completed reply whose sound was reported ended, and never one that was cut. A stretch of speech can be marked `own` (the voice's own sound) or `used` (the answer to a read-back: part of no request, whenever its commit comes, P-4). A reply of purpose `script` carries the sentence it is to say. A stretch keeps what it first had: a beginning told again does not move it, and one told only after the stretch's commit or words is not believed, since a yes must have begun after the read-back's end and a later beginning would make it one. A reply's sound ended when that was first told: a second `ended` moves nothing, or the thirty seconds for a yes would run from the later one. |
| `server/core/words.ts` | The fixed rules over written words, each a rule on the transcript and never the model's judgement: what is noise (`isNoise`); what is a plain yes (`isPlainYes`: "yes", "yeah", "yep", "yup", "okay", "ok", "sure", "go ahead", "do it", one of them or several, alone or followed by the action's own verb with "it" or by "do it", with or without "and"; "please" adds nothing wherever it stands, and filler sounds before the yes are skipped; a question mark anywhere, written "?", "？", "؟" or "¿", makes it none); whether a read-back ends in words that are themselves a plain yes, every ending tried, since a yes can be long (`endsInYes`); whether a text is one very short word, of three letters or fewer and not the English "no", "nah" or "bye" (`isShortWord`: such a word may be a yes or a no in another spelling, as when "No." was written down as "Ne.", so it is asked about and never taken); whether what was heard is a run of what the voice said (`isOwnWords`), or a run that ends at its last word (`isOwnEnd`); when a sentence was said word for word, case, punctuation and spacing aside (`plain`); whether a text holds an English letter at all. **The words for yes are English only, and the list is never widened to another language's spelling or script to make a yes pass:** a yes written otherwise is unclear, and the voice asks again. |
| `server/core/proposal.ts` | The one action that waits for a yes (5.7), from the tool's proposal to bb's answer. `onProposed` checks it (CF-1) and refuses with a sentence in place of the tool's output (logged "Not proposed") when the request read what a thread said, a tool of it told the voice to ask the user first (T-3), it has proposed already or is older than one that has, another proposal waits, the request has no written words, the user said something since, the read-back would end in a plain yes, or twelve actions were carried out in the last five minutes. Otherwise it stores a copy, logs "Proposed" with the read-back, and queues the read-back as a script in place of the tool's follow-up. `weigh` runs after every event, in this order: something else said by the voice (`State.saidElse`) drops the proposal ("The voice said something else."); the user's words that began before the read-back's end drop it; so does a read-back whose written words are not the sentence, or that can no longer be heard to its end (the voice then says "I did not read that back right. Nothing was done."); the relay's report that its sound ended opens the thirty seconds (`YES_WINDOW_MS`), which the service's "done" never does; then `decided`: the first stretch of speech that began at or after that end, is not the voice's own, is not a sound within a second of the end (one written down as nothing or as a filler there is no answer at all, like one over the read-back), and has its words or has failed to get them, decides, once every stretch before it is known for what it was and, for a yes, the user has stopped talking. A complete plain yes for the proposal's verb whose first stretch began `YES_AFTER_MS` (500) or more after the end, as the server heard of both, logs "Yes" with the words and ", N ms after the read-back", emits `action.run` once and leaves the proposal spent. **An unclear answer** is one whose words failed; one that is noise or holds no English letter; one very short word that is no plain yes and no English no (`isShortWord`: "Ne.", "ja", and "Yes?" or a "Yes." followed by a stretch that could not be written down, which both read as the one word); and a plain yes that began sooner than that half second, which may be the end of the voice's own sound written down as a yes and is logged "A yes too soon to count". The first unclear answer logs "Asked again" with why, and the voice says "I did not catch that. Please answer in a few words." and the read-back again, as one script; the window opens anew at its end. The second drops the proposal with "Nothing was done.". Every stretch of an unclear answer is used and is no request. Anything else (an English "no", a longer question, a yes with more attached) drops the proposal ("Not confirmed", with why), tells the conversation in one line, and is a new request. Thirty silent seconds drop it and say nothing. The half second is a first guess: the figures in the log are there so that real use shows where the line belongs. `onActionDone` logs bb's answer ("Done", "Not done", or "Not known" when `ok` is null), tells the conversation the sentence as a quote (`toldOutcome`) and says it as a script. **`action.run` is emitted in `decided` and nowhere else; keep it so.** |
| `server/core/pace.ts` | CF-7 as arithmetic over the times actions were carried out, which are the times their yeses were taken: a read-back is not asked for within three seconds of the last one (it waits them out), and with twelve in the last five minutes the next proposal is refused before any read-back, with roughly when to try again. |
| `server/core/scripts.ts` | What the server has the voice say word for word, and how such a reply is asked for: outside the service's conversation, tools off, given only its sentence and a reader's instructions. The fixed sentences; `told`, the one system line that puts into the conversation what the model must know afterwards (a proposal was not confirmed); and `toldOutcome`, which tells it what an action came to as a quote on one line (`The session told the user: "…"`), never as the session's own word, since the sentence holds titles and bb's reasons, which anyone can have written (P-5). The shape of the request is the one a trial found to say sixteen of sixteen read-backs word for word: do not change it without another trial, since a read-back said differently drops its proposal. |
| `server/catalog/types.ts` | The vocabulary the tools, the core and the port share, importing nothing: `ActionId` (the eight direct actions), `CatalogEntry`, `Proposal` (what a read-back fixes and the yes carries out: the action, its thread and project by id and as they are said, its text whole, the request's written words, the read-back, the verb) and `ActionOutcome` (whether it was done, the sentence, and what "undo that" would propose: the action, the thread's id and the text; the names it also has fields for are left null, since `propose` reads them from bb anew). The ids in a proposal are bb's and never reach the voice. |
| `server/catalog/catalog.ts` | The action catalog as frozen data (ACT-3, ACT-5): eight entries, each of the constant kind `direct`, with what a proposal of it must name and the verb a yes may carry. Beside them the read-backs in the product's words (CF-2: copied exactly, never rephrased), the limits on a text (`textRefusal`: 4,000 characters of a message or a request; a title of one line and 200 characters; at least one letter or digit, since the read-back is compared with what was said by letters and digits alone; no control character but a message's line breaks and tabs, and no character that only formats; and no slash at the start of a message or a request, which is not said in the read-back and which a thread's agent may take for a command), `findActions` (word stems over what the user asked for; it also says when the words name what only an agent can do, which comes later) and `howToPropose`. An entry's description says of a send and of a stop no more than bb does, since the voice model may repeat it: a message waits for a running turn "where bb lets it", and a stop stops the thread's work. Nothing here acts, and nothing at run time changes an entry. |
| `server/actions/port.ts` | `ActionsPort`: the eight calls the server acts through, and no others (P-2): send, start, stop, rename, pin, unpin, mark read, mark unread. `send` answers whether bb sent or queued the message and, for a queued one, what it waits for: the running turn, the thread's own pending question, or something else. Answering a question and denying an approval join it in slice 3. Whatever is not here cannot be done by voice: never add a call for convenience. |
| `server/actions/run.ts` | `carryOut(port, proposal, reads, wanted)`: carries out exactly what the proposal holds and answers what became of it. It never rejects: a failure is the outcome "Not done: …" (F-3). The reason is the plugin's own, or bb's ("bb answered: …", made plain, cut at 200 characters) only for an error bb's SDK made of a refusal, whose message begins "HTTP "; any other error is "Not done: it could not be carried out.", and its message goes into the outcome's `fault`, for the log and never for speech. `wanted` is asked just before every call that changes bb, a rename's after its read of the title: once it says no, nothing is written, and the outcome is "Not done: it was no longer wanted.". A send goes with a note only the agent reads (S-2: that it came by voice, and the written words of that request and no other) and says "Sent to …" or "Queued for …" as bb answered, a queued one with what it waits for when that is the running turn or the thread's question. **A send does nothing else: it does not mark the thread read**, which is an action of its own with its own read-back (ACT-1, CF-8). A rename reads the title bb has at that moment, for "it was …" and for the undo. Rename, pin, unpin and the two marks leave an undo; send, start and stop leave none. A rename back to a title that could not be read back and then written exactly so (it has spaces at its ends, `propose` would refuse it as a new title, or it holds an id, a path or an address) is not offered: the outcome then carries `noUndo`, "That rename cannot be undone by voice.", beside its null undo. It decides nothing: whoever calls it has heard the yes. |
| `server/actions/sdk-port.ts` | The port over `bb.sdk.threads`, one call to bb for each: `send` with `mode: "queue-if-active"` (S-1) and two text parts, the second `agent-only`, answering from bb's `queuedMessage.waitingOn` what a queued message waits for (`thread-busy` is the running turn, `interaction` the thread's question, anything else is not named); `spawn` with `environment: { type: "project-default" }` and the same two parts (S-3); `stop`, where a thread bb still reports as stopping is said as not done; `update` with a title; `pin`, `unpin`, `markRead`, `markUnread`. It is the one file in which the forbidden-calls scan lets a call that changes a thread stand; every other rule of the scan reads it like any other file. |
| `server/service/ports.ts` | The outside world as a session sees it: `RealtimePort` (`open`: one session's connection, its events in the order the service sent them), `VoiceSocket` (`send` and `close`; nothing is reported after `close`), and `Clock`. |
| `server/service/wire.ts` | The voice service: one WebSocket for one session, the model in its address and the bearer in a request header, never in the address. Frames are taken as bytes and not as a Blob, so no event overtakes another. Every error's text is redacted and safe to show, and nothing is read from a socket's own error, which can quote the header. `WebSocket` is handed in; `wire.runtime.test.ts` runs this runtime's own against a server on the same machine. |
| `server/service/credentials.ts` | Where a session's bearer comes from (the key, or the ChatGPT sign-in through codex-realtime), and a sentence for each way that fails. The key is a bb secret: a 0600 file on the server, never sent to the app. The sign-in comes over codex-realtime's `realtimeConnection` RPC, and that plugin must list voice-pilot among the plugins that may use it. `auto` takes the key when one is set. |
| `server/service/session-config.ts` | The settings a session is opened with, sent once its socket is open: 16-bit sound at 24 kHz both ways, transcription told to expect English, far-field noise reduction, the voice, the tools, and turn detection with the service's own answering and its own interrupting both off. The server starts every reply and holds or cuts the one talked over, so neither may be turned on. `writtenLanguage` reads from the service's answer the language it writes words down in, which the session's log then says. |
| `server/reading/bb-reads.ts` | The `BbReads` port and its `bb.sdk` implementation: visible threads (fifty pages at most, and whether that was all of them), a thread's latest reply, bb's search, and the projects a thread can be started in (the personal one left out). It only reads. |
| `server/reading/handles.ts` | Session-scoped names for what the voice is shown: T1, T2 for threads, numbers for links. |
| `server/reading/briefing.ts`, `find.ts`, `reply.ts` | What the voice is told: the greeting's facts, the briefing, what waits; a thread by its topic; a reply in full, in parts. |
| `server/reading/rich.ts`, `links.ts`, `spoken.ts` | bb's rich reply blocks flattened and links numbered; the form a thread mention is kept in as a link (what a link may open, L-2, comes back with slice 6); the rules for other people's text on its way to the voice. |
| `server/tools/specs.ts`, `run.ts` | The voice model's tools, which is the whole list (P-2): ten. Six read bb or name what the session does (`briefing`, `waiting`, `find_threads`, `read_reply`, `mute_microphone`, `end_session`), and slice 2 adds `find_action` (looks an action up in the catalog), `propose`, `selected_thread` and `show_thread`. **None carries anything out:** `run.ts` answers with JSON and at most names what the session is to do (`control`: end, mute, `{ propose }`, `{ show }`, `{ ask: true }`). `propose` checks the action against the catalog, the thread by its handle against bb's visible threads as they are now, a project by its name as the user said it (the whole name first, then whole words of it: "web" is no part of "cobweb-tools"; more than one match is never chosen between, and the refusal names them), and the text against its limits; then it builds the `Proposal`, with its read-back made of bb's own title and project name as they are said (plain, cut at 80 and 40 characters) and the text whole, and tells the model to say nothing more. **It refuses what a read-back could not make clear or true:** a thread that another listed thread is said like (the same spoken title and project, case, punctuation and spacing aside: "Rename one in bb first."); a project that another is said like (the voice is not told to ask which, since no answer could tell them apart: "Start it in bb."); and an action that would change nothing, with what is so from the row as bb has it ("It is pinned already.", "It is not pinned.", "It is read already.", "It is unread already.", "It is not running."), since said as done it would not be true and its undo would be no way back. `undo` proposes what the last action left to undo, on its thread and with its text, whatever else the model names; with nothing left it answers "There is nothing to undo.", or the sentence in `lastDone.noUndo` when the last action was done and cannot be put back by voice. `selected_thread` answers from the screen history: the thread on screen when the request began; or, with the control `ask`, both threads and "ask which" when the screen moved since, that none is on screen, or that the one on screen cannot be named (T-1, T-3). The control is what lets the request propose nothing more, whatever the model does with the sentence. `show_thread` answers "The window was asked to show it." with the control `show`: the answer is given before the window has done anything, and the tool's description tells the model that opening a thread marks it read. That is the one mark a tool leaves in bb, and it needs no yes. Each spec says whether its answer holds what a thread's agent wrote (`readsContent`: `briefing` and `read_reply`), which is what P-5 reads. An argument that may be left out may also be null. |
| `server/screen/history.ts` | What the holding window showed, and when: its last eight reports, each with the window's number and the time it arrived at the server. A report numbered at or below the newest is dropped (P-9). `selected(history, beganAt)` gives the thread on screen when a request's words began (the newest report at or before then) and the one on screen now. Pure. The session starts its history from the thread its Talk named, as report 0, so a first report that is lost leaves no hole. It only ever chooses what is proposed (T-4): the read-back names the thread, and the yes is for that. |
| `server/session/runner.ts` | The shell around one session's core: events stepped one at a time in the order they arrived, effects run through a `Shell` (the relay's `hold`, `resume` and `cut` among them), one answer for every tool, one timer at the next deadline. A tool and the greeting's facts are started and not waited for, and each comes back as one more event: a tool that fails or takes too long is answered with a plain sentence, and facts that cannot be read, or come too late, are no facts. `push` never throws. A shell that fails at one thing is noted in the log and the rest is still done. A core that throws, at a step or when asked for that deadline, ends the session, once, since nothing says it would not throw again at every tick. Slice 2: `action.run` goes to the shell's `act(proposal, wanted)` with a limit of twenty seconds (`ACTION_TIMEOUT_MS`), and the core is told exactly once as `action.done`: bb's outcome; "Not done: it could not be carried out." when the call threw; or, at the limit, `ok: null` with "bb did not answer in time, so it may or may not have been done. Look in bb before asking again.", since the call to bb is not taken back and nobody knows. `wanted` answers false once that time is up or the session is over, so that a change to bb that has not begun by then is not begun. The error behind an outcome's "Not done" (its `fault`) is kept in the log as "An action could not be carried out" and never said. What bb answers after the limit, or after the session's end, is told to nobody: it goes to the session's log as "An action bb answered late", with the outcome's sentence, and an ended session's log still takes it. Once the plugin has stopped nothing can be written, and such an outcome is recorded nowhere. A proposal's number is handed on once: a second `action.run` for it throws, is logged, and carries nothing out (CF-4). `tool.run` hands the tool the request's words and beginning. Once the session has ended every other answer is dropped. |
| `server/session/relay.ts` | One session's sound, and nothing else. Upward: each 960-byte frame of the window's microphone to the service, and silence of the same length while the session is muted, whatever the window sends (M-1). Downward: each reply's sound in frames of 40 ms behind the reply's number, one reply after the other: the window's player holds one reply at a time, so a later reply's first frame waits until the window reported the one before it `ended` or `cut`, or the core cut it, or two seconds passed since its end was told (or since a hold of it was resumed), so that a window that never answers cannot silence the session. A plugin's socket cannot tell that its client falls behind, so the pacing is the acknowledgement: a reply's sound goes out no further than 500 ms beyond what the window can have played by its own reports, and a window that stops reporting is taken to play on for 300 ms and no longer. The lead is counted against a report that is one way old, and the sound takes one way back, so the window holds the lead less a round trip and a frame; 200 ms ran the player dry from a round trip of about 110 ms, and round trips through bb Connect were measured at 111 to 150 ms, 250 ms at times. `relay.link.test.ts` plays the relay and the real player over such a link. It tells the core `started` at the window's first report that it plays a reply some of which was sent (a report about a reply none of which went out says nothing), `ended` only when the service has no more of the reply's sound to send (it reported the reply done, which alone ends a reply's sound: `response.output_audio.done` is said for each audio part of a reply, and goes on to the core, which ignores it), all of it was sent and the window reported it played out at the figure that was sent, give or take a millisecond, and `cut` with how far the reply got: at once when the window holds it and has said so, or has nothing of it; otherwise when the window answers. It never counts more as played than it sent, ignores an `ended` that comes early or short of what was sent, and notes once a window that says more or less than it was sent. Only the first socket is taken. |
| `server/session/sessions.ts` | The one live session (SE-4): Talks taken one at a time, take-over, the plugin stopping. A Talk has three limits before it is answered: fifteen seconds for the sign-in, fifteen for the voice service to take the connection, and five, from when the session's settings were sent, for the service to accept them. Only then is it answered, with the session's id and its ticket, and only then is the session shown and logged, the log beginning with what the service took; one that fails on the way fails with a sentence and leaves no session, view or log session. A connection that closes before it opened says to check the key or the sign-in, since that close is all this runtime shows of a refused handshake; a service that stays silent (nothing within the fifteen seconds, or the five) says to try again. The window then has ten seconds to open the sound socket, which is the session's only when it names the session and brings its ticket for the first time: any other is closed at once, with 1008. A sound socket that closes, with whatever code, gives the window one second to say why (End, a Talk given up, `away`) before the session ends as "the connection was lost", and the log says which connection it was. The second is less than the second and a half a cut's answer is waited for, so no reply is asked of the service for a window that is gone. The microphone's frames count as the window's sign of life, at most once in ten seconds: a page out of sight may run its timers only once a minute. Ending a session closes the service's connection and the window's socket, and there is nothing else to close. A window's `session.cancel` gives a Talk up by its number, as "ended by you" or, with `reason: "failed"`, as "the connection was lost"; its `session.intent` is a numbered control for the core, except `lost` and `away`, which say what happened to the window and apply whatever number the controls have reached. Slice 2: the session keeps the screen history, which starts from the thread its Talk named (`session.start`'s `threadOnScreen`, standing as the report before the first numbered one) and takes each `session.screen` report timed when the server heard it, and hands the tools `screen.selected`. The server cannot tell the holding window's report from one by anyone who knows the session's id, and a report numbered far ahead stays the newest: accepted with PS-3, because the screen only proposes (T-4). Its `act` empties the tools' `lastDone` as an action begins, so that "undo that", said while bb has not answered, never means the action before; then it calls `deps.act(proposal, wanted)` and keeps the outcome's `undo`, and its `noUndo` sentence when it has one (nothing to undo after an action that cannot be put back or was not done; kept also when bb's answer came after the runner's limit). `alive` answers why a session that is not live ended from what the kept sessions say, and with no reason when they say none: a session that ends at that very call has closed its log's row by then. |
| `server/log/scrub.ts` | Credential shapes taken out of a text (D-3), in time that grows in step with its length. |
| `server/log/store.ts` | The session log in the plugin's database: its migrations, the last five sessions (D-2), each text scrubbed and cut. |
| `server/forbidden-calls.test.ts` | P-2's scan: the product's source read for the calls this plugin never makes. See *Calls this plugin never makes*. |
| `server/testing/` | `fakes.ts`: bb as it is read, the actions port (it records every call, and can refuse one, hang, or answer a send as queued), a clock a test moves, the voice service, and the holding window's end of the sound socket. `play.ts`: events played into the core. `growth.ts`: how the processor time a piece of work takes grows with the length of what it is given, which a busy machine does not change as it changes the clock's. The core has a helper of its own, `server/core/testing/events.ts`: the events a session gets as short calls, and a session that was greeted, which the tests of the yes and of the echo share. |
| `app/controller.ts` | The device's side of a session, one per window: the microphone, the sound connection, and Talk, End and Mute. It acts on the device first and tells the server afterwards, numbers everything it asks (P-9), and leaves nothing open when a start fails (SE-3): `session.cancel` goes out for every Talk the server may have taken, with `reason: "failed"` unless it was the user's End. The sound context is made and started inside the tap, before anything is awaited. The window is starting until the server said `ready` on its sound socket (SE-6): sound that cannot connect from the window is a start that failed, with its own sentence. A sound socket that closes with 1000 is the server's own close of a session it ended: the window lets go and tells the server nothing. Any other close ends the session here as "the connection was lost", and the server is told `lost`. In bb's phone app (`client: "phone"`) a page that leaves the screen lets go of the microphone and the sound and tells the server `away`, and the screen is kept on while a session is held; a desktop window and a browser tab do neither. The sign of life (`session.alive`) lets go of a session the server no longer has, and mutes a window the server calls muted unless the user unmuted since it was asked; nothing unmutes from it (M-1). An Unmute whose call to the server fails mutes the window again and shows Muted, unless the user has tapped Mute or Unmute since: the server still has the session muted and sends the service silence for every frame, so the card must not say it listens. `check()` asks at once. `state()` is what the device does; `ended()` is why this window's last session ended: "ended by you" from the moment of the user's End, "the connection was lost" when the window lost its sound connection, "the app stopped answering" when a phone's page left the screen, and the server's reason once it gives one, which has the last word. `release()` is for a window whose copy of the plugin is going: it lets the device go and reports a held session as `lost`, never as End. Slice 2: the first sign of life is asked at the moment the window comes to hold, so a session that ended while the sound connected is let go at once, with the server's reason when the answer gives one. `session.start` names the thread on screen when Talk was pressed. `screen()` tells the server the thread on screen as the window comes to hold and at each change, numbered from a count of its own. A report that did not reach the server is owed while it is the newest: the next sign of life tells the screen again, as it is by then and under a new number, and the debt goes when the window lets the session go. A Talk whose sound could not connect asks the server why (`session.alive`, three seconds at most): a session the server ended meanwhile, by a take-over say, shows that ending ("Voice ended: a new session took over.") and not the could-not-connect sentence. A `show` signal is the overlay's to act on: the device does nothing with it. |
| `app/overlay.tsx` | The window's holder: it makes the one Controller when bb mounts the overlay and releases it when the overlay goes (the session ends as a lost connection, not as the user's End), hears the server's signals, reads the session on mount and on reconnect (an answer that is not about the session the window holds says nothing of that one, so `session.alive` is asked at once, and the window lets go on its answer), and keeps what the window knows at module level, one for each load, for the page and the entry points (`useVoice`, `useCard`, `talk`, `end`, `setMuted`, `talkOrEnd`). Of the server's views it keeps only those about this window's own session. It hands the Controller the browser's own device: the sound connection, the microphone, the page's visibility and the screen's wake lock. It shows the card as a toast in bb's own stack: no time-out, and no way to put it away while a session is starting or held (SE-2). The card is never dismissed between two things it says, because bb's stack drops a card shown again while it is being put away: an ending is shown in place, and for a session the server no longer has (`session.alive` answered not live, or the server closed the window's sound socket) the card reads "Voice ended." while the overlay asks `session.alive` for the reason, and "Voice ended: <reason>." once it has it. bb draws the toast's row outside the plugin's part of the page, so the row carries the plugin's scope for its styles and reads the holder itself. Slice 2: it reads the thread this window shows from `useBbContext()` and has the Controller report each change, and again when the realtime connection comes back, since a report made without one is lost. On a `show` signal the window that holds that session navigates to the thread (`toThread`); every other window ignores it. |
| `app/card.tsx` | The card's words and controls from what the window knows: Connecting until the device holds a session the server calls live, Muted and Unmute by the device's own microphone alone (SE-6), then why the session ended, or what failed, with Talk. What the server says of a session counts only once the device holds it. Whether the microphone is muted is the device's to say, for the title and the button alike: a mute by voice reaches the device as a signal, and an Unmute shows before the server has heard of it. There is no Mute before the session is live. A session the device let go of, or the server no longer has, with no reason given yet, reads "Voice ended.": never the state it was last in, which would claim a session that listens (SE-6, P-7). A window that holds no session and never did has no card. |
| `app/page.tsx` | The Voice page: the card's state and controls, and the newest kept session's log, read again when the server says a session changed. Every field of the log is read as possibly missing. It draws no bb id. |
| `app/entry.tsx` | Talk outside the page: the header's button ("Talk", or "End voice" while this window is starting or holding) and the palette's command. Both call the Controller inside their own handler, which is what lets the sound start. |
| `app/sound.ts` | One sound connection for one Talk: the microphone into the plugin's sound socket and the socket onto the loudspeaker, through the two processors of `shared/worklets.ts`. `prime` makes the sound context and starts it, inside the tap. `open` resolves once the server said `ready`; it rejects when the socket closes or the processors cannot load before that, when the sound was closed, and after eight seconds, which is less than the ten the server gives, so that the window's own sentence comes first. Nothing of the microphone is sent before `ready`. Everything the player reports goes up as `played`, in milliseconds. The player counts what it hands the browser, and the browser's output delay (`context.outputLatency`: none where the browser tells none, half a second at most) lies between that and the loudspeaker: it is taken off the figure of a `held` and a `cut` report, never below nothing, and an `ended` report goes up that much later, so that a session that ends on it does not close the sound over its last words. A `playing` report is the count as it is, since the pacing is about what the player has taken. The relay never takes a figure below one the window gave before, so a cut's figure does not go under the last `playing` report. Not measured on a device. `close` is safe at any moment and closes the socket with 1000. Only a connection that was up can be `onLost`. |
| `app/platform.ts` | Which bb client a window runs in: the desktop app, the phone app or a browser tab, told from bb's internals and not its SDK. `stopsWhenHidden` says where a page's microphone and sound stop when it leaves the screen: bb's phone app, and a browser on a phone or a tablet (told from the user agent). A session held there ends then, and the screen is kept on meanwhile. |
| `app/testing/fake-device.ts` | Stand-ins for what the controller reaches outside through: the sound connection, the microphone, the page's visibility, the screen's wake lock, the server's RPCs, and a whole device made of them. |
| `app/testing/bb-icon-names.ts` | bb 0.52.1's icon names, which `app.test.ts` checks the names used here against: bb draws a generic bolt for a name it does not know, and says nothing. |
| `components/ui/`, `lib/` | bb's own button and its helpers, from the `@bb` registry, unchanged. |
| `scripts/live.ts`, `fake-microphone.ts`, `calls.ts`, `session-log.ts`, `wire-watch.ts`, `actions.ts` | The live run without a microphone (`npm run live`), by hand: a throwaway bb, headless Chromium, clips from `say` into a Web Audio stream that stands in for the microphone, and a recording with sound. It holds no session unless it is given `--live` (`calls.ts`). `session-log.ts` reads what a session heard, said, proposed, took for a yes and did from its log, since the page sees none of it; `wire-watch.ts` counts the sound socket's words as they pass and keeps no ticket, neither from the socket's address nor from a Talk's answer. `actions.ts` holds what the actions session expects and counts: the read-backs in the product's words, written out again and not imported from the plugin, so that a run notices a read-back the product words another way; a thread and its messages as the throwaway bb's command line prints them; and the tally of the yeses. Those four have tests. Not part of the plugin: not packaged, not built, and nothing of the plugin imports it. See *The live run*. |

Each of these has its tests beside it. Some files' headers are short and say that this table has the rest: the detail
belongs here. `server.test.ts` loads the whole server in the SDK's fake host with a fake voice service and a fake
window on the sound socket, and `app.test.ts` loads the app's registrations in the SDK's app harness: no test reaches
the voice service, a microphone, a loudspeaker or a bb. Only the live run does, and it is run by hand. The core's
tests are split by what they play: `server/core/step.talk.test.ts` hearing and answering, `step.echo.test.ts` the
voice's own words played back as speech, `step.yes.test.ts` the read-back and the yes as named event scripts (AC-CF-1,
AC-CF-2, the half of AC-CF-3 that exists, something else said by the voice, the end of a read-back played back as
speech, a plain yes too soon after the end, a sound just after the end, an unclear answer and a very short word, a
beginning told twice), and two generated-order tests whose headers say what they assert: `step.order.test.ts`, slice
1's safety net, and `step.yes.order.test.ts`, which plays 2,000 orders of events made from seeds and asserts the one
rule of the yes from the events that went in and the effects that came out, never from what the core believes; it
tells the voice's own sound by the rule as it is written down, not by the core's function. The named scripts of the
yes and of the echo share their events through `server/core/testing/events.ts`. `server/session/sessions.acts.test.ts`
plays a tool, the screen and an action through a whole session, and `server/session/sessions.joined.test.ts` joins
slice 2's parts with nothing stood in for but the outside (the real core, the real tools, the one session, `carryOut`,
and a port that only records): the selected thread proposed, read back and carried out once on a plain yes, bb
answering after the time limit and after End, and "undo that". `server/tools/run.test.ts` holds the refusals of
`propose`, and `server/actions/run.test.ts` the outcomes; the second also carries proposals from `propose` through
`carryOut` ("from the read-back to bb").

## The design in short

**The voice model talks; the plugin's server decides.** The model has no tool that changes anything, so
there is nothing to check after the fact.

1. **Sound passes through the bb server, which holds the one session with the voice service.** That session
   is a plain WebSocket of the server's own, with the credential in a request header, so no credential reaches
   a device. The server relays the sound between the holding window and the service over a socket route of the
   plugin: for the OpenAI key and the ChatGPT sign-in alike, and it is the only transport. Every decision is
   made from what arrives on the server's own connection to the service, in the order it arrives; the window
   adds two things only: how much of each reply it has played, and which thread it shows, which chooses what
   is proposed and decides nothing.
2. **The server starts every reply.** The service is told never to answer by itself, so the server knows
   why each reply exists: the user asked something, or the server has a sentence to say.
3. **The model can read, show and propose.** A proposal is a request to the server ("the user wants to stop this
   thread"), made with the tool `propose`. The server checks it, writes the read-back sentence itself from the
   catalog, and has the voice say exactly that sentence in a reply that sees nothing else: outside the conversation,
   with tools off. It then compares the words the service wrote down of that reply with the sentence, and waits until
   the reply was heard to its end (point 7).
4. **The yes is a fixed rule over the user's written words, not the model's judgement:** the first thing the user says
   that began after the read-back ended, complete, within thirty seconds, not the voice's own words come back, nothing
   but a plain yes, begun half a second or more after that end, and with nothing else said by the voice in between.
   Then the server itself carries out exactly what it stored when it wrote the read-back, once. An answer that could
   not be written down, is only a filler, holds no English letter, is one very short word that is neither a plain yes
   nor an English no ("Ne.", "ja"), or is a plain yes begun sooner than that half second, is asked for once more, with
   the read-back again. Anything else, and a second such answer, drops the proposal.
5. **The server can carry out a fixed list of direct actions and nothing else:** the eight calls of the actions port.
   Handing work to an agent will be, to the server, one more message to a thread, with its own read-back and a record
   that follows it to its outcome in bb (slice 5). Until then the voice says that it comes later.
6. **The whole session is one state machine with no I/O in it:** events in (the service's connection, the relay, the
   window, bb, the clock), effects out. Each acceptance scenario is a test that plays events into it, and a
   generated-order test (`server/core/step.yes.order.test.ts`, 2,000 orders made from seeds) asserts the one rule that
   must never break: no change without a stored proposal, its read-back said as written and heard to its end, and
   after it a complete plain yes for exactly that change, begun half a second or more after that end and within thirty
   seconds, as the first thing said and with nothing said by the voice in between; and no change twice.
7. **What was heard comes from the window's reports, bounded by what the server sent.** The server sends a
   reply's sound itself, never more than a fraction of a second ahead of what the window says it has played,
   and the window reports what it played about ten times a second and at a reply's end, hold or cut. So "heard
   to its end" is: the service completed the reply, the server sent all of it, and the window reported all of
   it played. The server never counts more as heard than it sent. That the sound left the loudspeaker rests on
   the window's word.
8. **Hold first, decide after.** The service only tells that it hears speech begin, and is told never to stop a reply
   by itself: stopping the sound is the plugin's job. Speech over a reply makes the window silent at once, and it
   keeps what it has. When that speech turns out to be noise by the fixed rule (nothing, or filler sounds), or the
   service never commits it, the window goes on from where it held. Otherwise the speech is the user's, words that
   could not be written down included: the window drops the rest, the reply is cancelled if the service is still
   making it, and the service's copy is cut back to what was played, so that the model knows what the user did not
   hear. There is no time window and no loudness threshold in it, so nothing is tuned to one room. It is also the
   first guard against the voice hearing itself: echo that is written down as nothing or as a filler only pauses the
   voice. Slice 2 adds the second: words heard while a reply sounds that are a run of that reply's own words, and
   words heard within a second of its end that are its last words, are the voice's own. They pause it like noise,
   nothing answers them, and they are never a yes. And the third, for the yes alone: a plain yes that began less than
   half a second after the read-back's end is not taken, and a sound in the first second after that end that is
   written down as nothing, as a filler or in other letters is no answer. Echo that is written down as other words, or
   comes later than that, still cannot be told from the user by any rule over the words: it cuts the reply, and over a
   read-back it drops the proposal. The price of the second guard: the user's own words over a reply, when they are
   that reply's words, are taken for its echo.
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
   - A read-back is a reply the server scripts, and has its own rule: the user's words that cut it, before or during
     its sound, drop its proposal, and it is never asked for again; those words are a new request. Ended by the
     service before its sound, it is asked for again, twice at most, and its proposal goes with it.
10. **End is certain.** The session is the server's own socket: closing it ends the voice time. Nothing is
    hung up elsewhere, and nothing can stay open at the service after an ending.
11. **An agent with a shell can speak to a session of its own. The owner accepted this on 2026-12-31 (PS-3).**
    Anything that can run bb commands on the server's machine can start a voice session of its own and send made-up
    sound through the sound socket, a spoken yes included. Such a caller can already do every direct action with bb's
    own commands, so the voice gives it nothing new. There is no extra check of the window: nothing asks whether the
    window that holds the session is in front. The README says so in plain words, and must keep saying it.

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
| P-1 | The user's words are the only authority | `server/core/talk.ts`, `proposal.ts` | A tool is run only in a reply to a request (`onToolCall`: a call in a reply nobody asked for is answered and not run), and a proposal is stored only when that request has written words (`refusal`). A change happens only through `action.run`, which `decided` emits for a plain yes in a later stretch of speech and nothing else emits. No tool and no control in a window carries anything out: a window can start, cancel, end, mute, unmute, say what happened to it (`lost`, `away`), show it is alive, report its screen and read the log. |
| P-2 | The voice has no dangerous tools | `server/tools/specs.ts`, `server/actions/port.ts`, `server/forbidden-calls.test.ts` | The model's tools are the whole list, ten, and none changes bb: the most a tool does is name what the session is to do. The port holds the eight direct actions and is reached from one place, `act` in `server.ts`, which only the core's `action.run` leads to. Handing work over will be a message (slice 5). The test scans this folder's source for the bb calls listed under *Calls this plugin never makes*, and for a call that changes a thread written anywhere but in `server/actions/sdk-port.ts`. |
| P-3 | Unknown words are not consent | `server/core/proposal.ts`, the utterance ledger | No yes is taken while a stretch of speech since the proposal was stored is not known for what it was. An answer whose words failed, did not come within fifteen seconds, are noise, or hold no English letter is unclear, and so are one very short word that is neither a plain yes nor an English "no", "nah" or "bye" (it may be either in another spelling) and a plain yes that began less than half a second after the read-back's end: nothing is done, and the voice asks once more and reads the action back again; a second one drops the proposal. A sound that began within a second of the end and is written down as nothing, as a filler or in other letters is no answer at all, but words that could not be written down are never skipped. A stretch that could not be written down inside an answer makes it no plain yes. **The words for yes are never widened to make such an answer pass.** The same for answers to questions comes with slice 3. |
| P-4 | Words are used once | `server/core/proposal.ts`, `server/session/runner.ts` | `State.proposed` marks the request that proposed: a second proposal of it, or of an older request, is refused, also after the first was dropped. The yes must begin after the read-back's end, so the request's own words cannot be it, and a stretch of speech keeps its first beginning, so one told again cannot move a yes past that end; the stretches taken as the yes are marked `used` and join no request, whenever their commit comes. `action.run` leaves the proposal spent, and the runner hands a proposal's number on once. An answer that belongs to the one item read last comes with slice 3. |
| P-5 | What is read is information | `server/core/talk.ts`, `proposal.ts`, `scripts.ts`, `server/tools/specs.ts` | A tool whose spec says `readsContent` (`briefing`, `read_reply`) marks its request in `State.readContent`. `propose`, `find_action` and `show_thread` called later in that request are not run, and a proposal called for before the reading and answered after it is refused. The next request starts clean. Replies nobody asked for have tools off. An action's outcome, whose sentence holds titles and bb's reasons, is put into the conversation as a quote (`toldOutcome`), never as the session's own word. |
| P-6 | Unprompted speech does nothing | `server/core/talk.ts`, `scripts.ts` | The greeting, every script (a read-back, an outcome, the fixed sentences) and the reply after a tool nobody asked for are asked for with tools off, and a tool call in a reply that answers no request is not run whatever the service does. A proposal needs a request. Announcements and the check-in come with later slices. |
| P-7 | The voice says only what happened | `server/actions/run.ts`, `server/core/proposal.ts`, `server/session/runner.ts` | "Sent to …", "Queued for …", "Started …", "Stopped …", "Renamed: it was …, it is now …", "Pinned …", "Marked … as read" and "Not done: …" are sentences the server writes once bb answered, said as scripts and told to the conversation in one line. A yes is never said as success (F-3). An action bb did not answer for within twenty seconds is said as one that may or may not have been done, and logged as "Not known"; what bb answers later goes to the log ("An action bb answered late") and is said to nobody. Only an error bb's SDK made of a refusal is said as bb's answer. |
| P-8 | Brief, never raw | `server/reading/`, handles | The model names threads by session-scoped handles. From a text on its way to the voice, `spoken.ts` takes out what it recognises: bb's thread, project and request ids (`thr_`, `proj_`, `pint_`), web addresses that start with http or https, and file paths from the root or the home folder. A relative path, a bare host name or an id of another kind passes. Code is given only as its beginning. What the voice then says aloud is steered by its instructions, not enforced. A sentence the server writes names a thread and a project by bb's own title and name, made plain and cut, and holds no bb id; the one thing in it that is not scrubbed is the text the user asked for (a message, a request, a new title), which a read-back and a rename's outcome say whole, as CF-2 requires, whatever it holds. bb's own reason for a refusal is made plain and cut before it is said. |
| P-9 | The latest intent wins | `server/session/`, `server/core/step.ts`, `app/controller.ts` | Every control from a window is numbered and the server applies only the newest. A Talk is named by its window and its number until it is answered, and `session.cancel` gives it up wherever it has got to. There are no call attempts any more: a session is one connection of the server's own, and a Talk elsewhere ends the session before it, before its own begins. A Talk's answer carries a ticket, good once: the sound socket is the session's only for the first connection that brings it. End and Mute act on the device before the network. The window's reports of the thread on its screen are numbered from a count of their own, and the server keeps only the newest; one that did not arrive is told again with the next sign of life, as the screen is by then. |
| P-10 | Rules the user cannot edit away | the fixed prompt core, and all of the above | The user's editable text goes into a marked "how to speak" part of the prompt, after the fixed rules. No check above reads the prompt, so no text in it can loosen one (AC-ACT-2). |

**Where enforcement stops.** P-7 and P-8 hold for the sentences the server writes, which is every sentence that
reports a change. The model's own sentences (a summary, small talk, what it says before it proposes) cannot be forced:
the prompt tells it, and nothing checks them. The design has the session log mark a reply that claims a change the
server did not make; that is not built. The text of a message, a request or a new title is the model's wording of what
the user asked, and nothing checks it against the user's words: what holds is that the user hears it whole in the
read-back, and that exactly the text that was read back is what is sent or written (CF-4). The same goes for what is taken out of other people's text before the voice is
given it: only the shapes P-8's row names, and what the voice reads aloud of the rest is the prompt's to steer. Do not
describe any of this as stronger than that, in this file, the README or the changelog.

**What the yes rests on that is not the server's own.** The rule is fixed; four of the things it reads are someone
else's word:

- **"Heard to its end" is the window's report.** The server sent all of the read-back's sound and the window said it
  played it out. That the sound left the loudspeaker, and that anyone listened, the server cannot know.
- **"Began after the end" compares two arrival times at the server:** when the service's report that speech began
  arrived, and when the window's report that the read-back's sound ended arrived. Neither is the moment at the
  microphone or at the loudspeaker. The service tells of speech some hundred milliseconds after it began, so a
  yes begun that much before the real end can arrive after it. The half second a plain yes must leave
  (`YES_AFTER_MS`) is longer than that lag; it is a first guess, and the log's "N ms after the read-back" is
  there to place it.
- **The yes, and "said as written", are the service's own transcripts,** of the user and of the voice. A yes the
  service writes down another way does nothing. A sound it writes down as a plain yes, begun half a second or more
  after the read-back's end, is a yes: the guard against the voice's own sound covers a run of the reply's words
  while it sounds, its last words within a second of its end and a plain yes within half a second of it, and a
  read-back that would itself end in a plain yes is refused, but a sound written down as "yes" later than that, which
  the read-back does not hold, counts as the user's. Whether the voice said the read-back word for word is likewise
  judged on what the service wrote down of it, not on the sound.
- **The user is any voice at the microphone** of the window that holds the session, and any sound sent up the
  session's sound socket (PS-3, below). Nothing tells one speaker from another.

### Rules that follow for the code

- **Every RPC handler refuses a caller that is not `{ kind: "client" }`** (PS-3 in the tests). Only bb's own app and
  command line start a session, report a screen or read the log; another plugin is refused. bb names its command line
  a client like its app, so this is not an app-only gate.
- **PS-3, accepted by the owner on 2026-12-31.** Anything that can run bb commands on the server's machine can start a
  voice session of its own and send made-up sound through the sound socket, a spoken yes included. Such a caller can
  already do every direct action with bb's own commands. There is no extra check of the window, and none is to be
  added without the owner's word; the README states it under its limits and must keep stating it.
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
starts a `bb` process. What it does call to change bb is the eight calls of
`server/actions/sdk-port.ts` and nothing else: `threads.send`, `spawn`, `stop`, `update` with a
title, `pin`, `unpin`, `markRead` and `markUnread`. A capability missing from the direct actions
will be reached by asking an agent in a message, which the user confirms like any other change
(slice 5; until then the voice says it cannot be done by voice yet), never by adding one of these.

`scripts/` is outside that rule and outside the plugin: the live run drives a throwaway bb of its own through
`tools/shots`, its command line included, and sets codex-realtime's list there. Nothing in the plugin imports it,
and the scan fails a product file that does.

**`server/forbidden-calls.test.ts` scans for them.** It reads every `.ts` and `.tsx` file in this folder but the tests,
the `testing/` folders, `node_modules`, `dist` and `scripts/`, comments included, and fails on: `.archive(`,
`.archiveAll(` and `.unarchive(` on anything, `.delete(` on something named `threads`, `allow_once` and
`allow_for_session`, the string `"merge"`, `terminals` and `automations` as a member's name (`sdk.terminals`, with or
without anything after it) or with a member of their own, a `pluginId` that names automations, `files.write` and
`files.mkdir`, `.updateSettings(`, a call that changes a thread anywhere but in `server/actions/sdk-port.ts`
(`threads.send(`, `threads.stop(` and `threads.update(`, and `.spawn(`, `.pin(`, `.unpin(`, `.markRead(` and
`.markUnread(` on anything; in `server/actions/run.ts`, which asks the port by those names, only one written on
`threads`), `child_process` or the SDK's `process` subpath outside a `host/` folder at the top, and an import that leads
into `scripts/`. Because it reads only `.ts` and `.tsx`, it also fails when the product holds a `.js`, `.mjs`, `.cjs` or
`.jsx` file. It leaves alone what the plugin does do: the voice service's `conversation.item.delete` event, a Map's or a
Set's `delete`, a socket's `send`, a store's `update`, the plugin's own key in its own storage, `toast.dismiss`. It is a
tripwire for a call written the plain way, not a proof: a call reached through another name gets past it. When it fires
on something harmless, change the wording in the source before you think of loosening a rule, and never add a file to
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
- `--actions`, with `--live`: the actions session, after the recorded one and recorded as `actions.mp4`: some four
  minutes more of voice time.
- `--actions-only`, with `--live`: the actions session alone, to save voice time. Neither the short session nor the
  recorded one is held before it.
- `--max-session-seconds` (180 unless given): the longest a session may last before the script ends it.
- `--max-actions-seconds` (300 unless given): the same for the actions session, which is the longest.
- `--yes-rounds` (6 unless given): how many read-backs the actions session's yes count answers with a plain
  "Yes.". Fewer save voice time; with 0 the count is left to the rename's yes.

`calls.ts` refuses flags that say two things, before anything is started: `--live` with `--no-live`, a flag that holds
a session without `--live`, `--actions` with `--actions-only`, and `--short-only` with either of those. What a run
does, and why:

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
- **With `--actions` or `--actions-only`, the actions session.** After the greeting: "Rename the review thread to
  Launch plan.", answered "Yes."; "Tell the Launch plan thread to add tests.", answered "Yes, send it."; "Pin the
  Launch plan thread.", answered "Um." twice, after which the thread must not be pinned; "Mark the Launch plan thread
  as read.", answered "No.", and with "No, cancel that." when the voice asks again (the no was once written down as
  "Ne.", which is asked about), after which the thread must be as it was (the thread is unread by then, so a mark as
  unread would be refused as changing nothing); then the yes count, as many read-backs as `--yes-rounds` says, which
  pin and unpin in turn, each answered with a plain "Yes.", and with "Yes, pin it." or "Yes, unpin it." when the voice
  asks again; and "Goodbye.". A request that brings no proposal is said a second time, and a proposal for anything but
  what was expected is answered with a no. Every read-back is taken from the log's "Proposed" entry and compared with
  the wording the product requirements give (`actions.ts`). An answer is said once the card has left Speaking, and the
  check fails unless the sound socket's own words say that the read-back was played to its end. What bb then holds
  (the title, the message, the pin) is read through the throwaway bb's command line, right before the answer and after
  it, so a change made before the yes fails the check. The report says, of the plain "Yes." said first after a
  read-back, how many were written down as that, how many were taken at once, how many needed the longer answer and
  how many were lost. A step that fails is a failed check and not the end of the session.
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
  why the core holds first and decides after. Since slice 2, echo that is written down as a run of the reply's
  own words pauses it like noise; echo written down as other words still cuts a reply, and how often that
  happens is for the owner's devices to show: the log marks every hold and how it ended.
- **The language hint does not keep a very short word in English.** The hint was sent, and "Stop" was still
  written down in Japanese or Korean letters in two of four rounds (止まっ, 가). The interruption worked all the
  same. Slice 2 decided what to do about short words: a yes written in another script is no yes, nothing is done,
  and the voice asks once more in a way that invites a longer answer. The words for yes are not widened.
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
Slice 2 added the rule this try called for: words that are a run of what the voice is saying, heard while it
sounds, are its own, and so are its last words heard within a second of its end (`server/core/talk.ts`,
`ownSound`). It is tested by event scripts (`server/core/step.echo.test.ts`); no live echo try with the rule is
recorded here.

- **Talk reached the server from all three places**: the Voice page, a thread's header and the command palette,
  each starting the sound inside the tap.
- **A refused Talk showed the server's sentence** on the Voice page in full and on the card, with Talk. bb's
  toast cuts a long sentence after four lines, with "Show more".
- **The card's Mute, Unmute and End** were tapped against a live session, and nothing was left open after it.
- **Not learned:** The throwaway bb's
  server ran under the Node of the shell that started it, not under the runtime inside bb's own app. Nothing
  was tried with an OpenAI key, in bb's desktop app or in bb's phone app.

### 2026-12-31: slice 2, the read-back and the yes

The first live try of the actions session, from a throwaway bb on the ChatGPT sign-in (170 seconds, ended by its limit in the third yes round): 'Rename the review thread to Launch plan.' was read back as 'Rename Review the pull requests in Acme Web to Launch plan?', and 'Yes.' renamed the thread in bb, which had its old title right before the yes. 'Tell the Launch plan thread to add tests.' was read back as 'The message is: add tests. Send it to Launch plan in Acme Web?' (the voice's own lower case), and 'Yes, send it.' sent exactly that. 'Um.' after a read-back was written down as 'Um...', the voice asked again and read the action back once more, and a second 'Um.' dropped it with nothing pinned. 'No.' dropped a mark-as-unread with the thread as it was. Three of three plain 'Yes.' were written down as 'Yes.' and taken at once.

**The second run of the actions session, after the fix rounds** (a throwaway bb on the ChatGPT sign-in, bb 0.52.1,
headless Chromium, a made-up microphone; 268.8 seconds, ended by voice with "Goodbye."): all 47 checks of the run
passed, nothing was left open, and the sign-in file was as before.

- **Rename.** "Rename the review thread to Launch plan." was read back as "Rename Review the pull requests in Acme Web
  to Launch plan?", and "Yes." (written down as "Yes.") renamed the thread; bb had the old title right before the yes.
- **Send.** The read-back was "The message is: add tests. Send it to Launch plan in Acme Web?" (the model gave the
  message in lower case), and "Yes, send it." sent exactly "add tests".
- **A filler for an answer.** A pin was answered with "Um." twice: written down as "ähm" and then as "Um", both ignored
  as fillers. After the first the voice asked again and read the action back once more; after the second the proposal
  was not confirmed and the voice said "Nothing was done.". Nothing was pinned.
- **A no in another spelling.** A mark as read was answered with "No.", which was written down as "Ne.": another
  language's spelling, although the hint is English. It was no plain yes, so the proposal was dropped and nothing
  changed. A no does nothing in any spelling, but a yes can come out as shortly ("ja"), and nobody can tell which it
  was: one very short word has been asked about since that run (`isShortWord`).
- **The yes count.** Seven of seven plain "Yes." said after a read-back were written down as "Yes." and taken at once:
  none needed the longer answer, and none was lost.
- **The model's own sentences.** Before each proposal the voice said a sentence of its own ("Got it, I'll set that up as
  a rename request for the thread you mentioned."), in the third run too, though the default instructions ask it not to
  announce a lookup. One of them, "Okay, I'll pass that along to the Launch plan thread as a message.", speaks of a send
  nobody had confirmed yet, which the fixed rules ask it never to suggest. Nothing checks such sentences (*Where
  enforcement stops*); the read-back and the outcome that followed were the server's.

**The third run, after the rule for one very short word** (`--live --actions-only --yes-rounds 0`; 132.2 seconds, ended
by voice; all 35 checks passed): the rename was carried out on "Yes." (written down as "Yes."); the send was read back
as "The message is: Add tests. Send it to Launch plan in Acme Web?" and "Yes, send it." sent it; "Um." twice was written
down as "Um..." and "ähm", asked about once and then not confirmed; and "No." was written down as "No." this time and
dropped the proposal at once. So the new rule's path, a yes or a no in another spelling being asked about, was not met
live: it is tested by event scripts only (`server/core/step.yes.test.ts`, `words.test.ts`).

**Over the three runs:** eleven of eleven plain "Yes." said after a read-back were written down as "Yes." and taken at
once. In the second and third run every yes began 1.55 to 1.91 seconds after the read-back's end as the server heard of
it (the script waits one second after the sound ends before it answers), so the half-second rule never came into play
live. Voice time in slice 2: 170 s, 268.8 s and 132.2 s, 571.0 s of the 600 allowed.

**Not learned:** a real microphone and loudspeaker: the runs feed made-up speech into the page and have no echo path, so
the echo guard and the half second were tested only by event scripts. A yes said in a real room, by a real voice or with
an accent. The output delay of Bluetooth. bb's desktop app and bb's phone app. An OpenAI key. Starting a thread,
stopping a turn, undo and marking as unread did not run live at all; a rename, a send, pins and unpins were carried out,
and a mark as read was read back and answered with a no. A send to a thread whose turn is running, and so the "Queued
for …" sentences.
