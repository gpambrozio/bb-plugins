# AGENTS.md

`voice-pilot` runs bb by voice: OpenAI realtime (`gpt-realtime-2.1`) over WebRTC from the window, with the
call's sideband, the tools and the credential on the bb server. It combines firstmate-voice's session (PR
https://github.com/gpambrozio/bb-plugins/pull/112, branch `fm/firstmate-voice-phase1`) with the briefing
plugin's gathering and rendering (PR https://github.com/gpambrozio/bb-plugins/pull/127, closed, head
`da2a3d7`) and a tool set for bb itself, in the spirit of the third-party Handsfree plugin
(swairshah/bb-handsfree) but written from scratch: **Handsfree's repository has no license, so none of its
code may be copied here.** Read it to learn what it does, never to lift code.

The repository root `AGENTS.md` covers what every plugin here shares. This file holds what is specific to
the voice.

## Orientation

| File | What it owns |
| --- | --- |
| `server.ts` | Wiring: settings, the app's RPCs (behind `server/rpc.ts`'s client-only gate), thread events → announcements, `onDispose`. |
| `server/session.ts` | One live session (`VoiceSessions`, whose starts run one at a time so two Talks at once never leave an untracked call, and which a disposal mid-start reaches): the call, the sideband, the greeting at start, event dispatch, tools, announcements, renewal at the hour's cap, the pause and resume on the phone, the ten-minute check-in, the app's heartbeat and the thread on its screen. |
| `server/tools.ts` | The tool list and `VoiceTools`, which runs each call: reads, changes (each read back by name and made on the user's yes, `change`), questions, denying an approval, links, `end_session`. |
| `server/rich.ts`, `server/links.ts`, `app/links.ts` | A reply in full for the voice: bb's ```ui blocks parsed and flattened, links numbered for the session (balanced parentheses, nested ones too, stay in an address, bare or in Markdown: an OData `$filter=startswith(tolower(Name),…)` once ended at its first ")", astra pass 4, finding 21, and an apostrophe inside them stays too, while quotes around a link stay out, astra pass 5; an apostrophe between two of a bare link's characters stays as well, `/wiki/Flannery_O'Connor` once ended at `O`, astra pass 6, finding 21); what `open_link` may open; a link to this bb's own thread. |
| `server/questions.ts` | bb's pending interactions as the voice reads and answers them: parse, read aloud, build answers. |
| `server/spoken-form.ts` | The spoken form of a web address the voice wrote, read back for a yes before it opens: every character that matters, and letter case, said as a word; none when it could be heard as another. |
| `server/policy.ts` | Your words from the transcript (`UtteranceLog`), `saidYes`, rate limits, one send at a time. A change within three seconds of the last waits out the gap in `VoiceTools.sending`, holding the one place (a second change meanwhile is refused, never queued), and the session's end drops it unsent; past twelve in five minutes it is refused as too soon, with roughly when to try. |
| `server/bb-port.ts` | `BbPort`, everything the tools do in bb, and its implementation over `bb.sdk`. |
| `server/greeting.ts`, `server/instructions.ts` | The running threads for the greeting; the editable instructions' default and the fixed rules after them. |
| `server/announce.ts` | The announcer (from firstmate-voice) and the scripts for thread news. |
| `server/credentials.ts`, `server/openai-call.ts`, `server/openai-port.ts` | The two connections (API key, ChatGPT through codex-realtime); the SDP exchange, hangup and sideband. |
| `server/hooks.ts`, `host.ts`, `host/*`, `shared/hooks.ts`, `shared/host-contract.ts`, `app/machine.ts`, `app/hooks-section.tsx` | The voice hooks, unchanged from firstmate-voice but for the names (`VOICE_PILOT_HOOK`, `VOICE_PILOT_REASON`, `~/.config/voice-pilot/hook`). |
| `shared/prompt-edit.ts`, `server/prompt-edits.ts`, `app/prompt-edit.tsx`, `app/prompt-edit-view.ts` | The voice's staged edit of its own instructions: the changes and the diff, the store, the RPCs (`promptHandlers`), the review card and the badge's pencil. |
| `app/hook-file.ts`, `app/hook-editor.tsx`, `host/hook-file.ts` | The settings' **Open the script**, handed to the Voice page's file panel, and Voice Pilot's hook editor there: load and save on the hook's machine. |
| `server/debug-log.ts`, `server/debug-store.ts`, `app/debug.tsx`, `app/debug-view.ts`, `app/open-settings.ts` | The session's log, the last five kept in the plugin's SQLite, its client-only RPCs, the side-panel tab with its session selector, the view the Voice page embeds, and its Settings button. |
| `server/briefing/*` | briefing's server code from PR #127 at `da2a3d7`, without its CLI; `sdk-ports.ts` exports `toRow`, `chunks` and `ListRow` for `bb-port.ts`. |
| `app.tsx`, `app/controller.ts`, `app/overlay.tsx`, `app/page.tsx`, `app/webrtc.ts`, `app/platform.ts` | The registrations; the per-window controller (with the microphone watch, the user's Pause, bb shell's state and the Media Session); the toast (an app overlay that holds the call; the live card draws its own Mute, Pause and End row); the Voice page; the WebRTC leg; the client and bb shell's background-audio contract. |
| `scripts/e2e-desktop.ts` | The live run (below). |
| `shots/shots.mjs` | README screenshots through `tools/shots` (no call: that dev bb cannot reach OpenAI). |

## Invariants

- **Nothing is merged, archived, deleted, renamed or published, and no setting changes, by voice.** There is
  no tool for any of it (the Instructions change only through an edit the owner applies, below) (`tools.test.ts` checks the names), and `BbPort` has no such call. Do not add a
  generic "run a plugin command" tool: other plugins' commands can do all of these.
- **A question is answered only with your spoken choice.** `answer_question` works only on an interaction
  `read_question` read in this session in the last ten minutes, still pending; an option must be one of the
  question's own, by number or label (`buildAnswers`), and one your words since the read name (`optionNamed`:
  its number, its label, or a word of its label no other option has); a free-text answer is what you said after
  the read, from the transcript (`UtteranceLog.between`), never text from the model. No answer without your
  words, and no answer takes words said before the last answer, decision or send (`consumedTo`): reading A,
  answering B, then answering A once sent B's words to A too (review pass 3). Naming is not choosing
  (`notAChoice`): a question, a negation word that is no option's label, or words that also name an option not
  picked are asked again, and the words looked at are spent (`askAgain` moves `wordsFrom`); "What is the
  difference between Postgres and SQLite?" once picked either (astra pass 2, finding 4), and alternatives or a
  hedge ("or", "maybe", "probably", "I guess") are asked again too: "Postgres, or maybe SQLite" once picked both
  of a multi-select (astra pass 3); "Postgres and SQLite" picks both. Only the question read
  last takes an answer: one read before another still waiting is read again first. The result says what was sent,
  and the instructions tell the voice to say it back. **One free-text answer per call**: a span of
  transcript has no boundary between two answers, so "Call it Atlas. Next Friday." once went to both
  "Project name?" and "Target date?" (review pass 1). A call that answers some questions is kept on the read
  entry (`drafts`), the next answer's words start after it (`wordsFrom`), a re-read keeps the drafts, and
  bb gets every answer at once when the last one comes. **A form of several questions is asked one question at a
  time, in order** (`nextQuestion`): `read_question` reads only the next one, a call answers that one alone (a
  call naming two, or a later one, is refused, and naming a later one spends the words), and the result gives the
  `next_question` to read; an optional one is asked too and skipped only on the user's word (`skip`, kept in
  `skipped`). One "the second one" said to the database question once answered the unasked environment question
  too (astra pass 4, finding 25). A skip needs the user's plain word to skip (`notASkip`): the whole utterance, fillers aside, is one of
  `SKIP_UTTERANCES` ("skip this question", "pass", "leave it blank"), with no question and no option of the
  question named. A clarifying question once skipped and sent the form (astra pass 5, finding 29), so did "Don't
  skip it", when a skip word anywhere counted (astra pass 6), and so did "None" said to a question that offers None
  (astra pass 7): "none", "nothing" and "no answer" are no skip words, and a named option wins.
  **`read_question` reads, and marks read, one item at a time**: the first of the thread, or the one its
  `interaction_id` names, with the others listed in `also_waiting`; only the item read last takes an answer or a
  deny (`fresh`). Marking every item of the thread let "the second one" said to one question answer an unread
  form beside it (astra pass 5, finding 30).
- **Nothing is approved by voice.** Every approval bb asks for (a command, a file change, a plan, a tool, a
  permission grant, and with them what approving for the session grants) is read aloud as faithfully as it can be
  (`approvalWhat`: what it asks, its detail, where a command runs, its reason; a detail over `DETAIL_VOICE_MAX`
  is cut and says so) and ends with "Approving it is done in bb's own approval screen, not by voice"
  (`APPROVE_IN_BB`). There is no tool that approves: `deny_request` denies one item read in this session (`fresh`),
  only when bb offers a deny, and only on the user's words since it was read asking to deny it (`askedToDeny`: every
  sentence a plain denial or filler, no question, and no "no" after the denial, which takes it back: astra review 2,
  passes 1 and 2, finding 3). Words that are no plain denial are spent, so the "deny it" that answers asking again is
  taken on its own (pass 2, finding 19). A plain denial is then read back by name for the user's yes, as every change
  is (below). **A denial, a link's yes and a question's answer act only on words that
  were all transcribed**, one rule for all three: `UtteranceLog.answer` reads the words and whether every utterance
  in the span has its transcript together, after one wait of at most `TRANSCRIPT_WAIT_MS`. An utterance whose
  transcription failed, or is still missing then, may have been "No, wait", so the answer is unknown, not silence:
  nothing is sent or kept (a question stays open, no draft is saved), the words are spent, and the voice asks for a
  fresh answer (`INCOMPLETE`). "Deny it" followed by a failed transcript once denied (pass 3, finding 31); words and
  completeness read in two waits let a late "No, wait" complete the earlier "Deny it" (pass 4, finding 31); and "The
  first one" followed by a failed transcript answered a question (pass 4, finding 37). Words said but no longer kept
  count the same (`Answer.lost`): older than `UTTERANCE_MAX_AGE_MS`, pushed out of the last `KEPT` utterances, or past
  `MAX_WORDS_CHARS`; the voice then asks for the whole answer again, in one go (`LOST`). "Keep the production database
  unchanged" and, over three minutes later, "Use the copy from Tuesday" once answered a question with the second
  alone (pass 5, finding 46). `words` alone is for context
  (a send's note), never for a decision. Six review passes tried to make a yes by voice approve exactly what was
  heard, and each found a request a listener could not tell apart by ear: `cp .env backup` read as `cp env backup`
  (astra pass 5, finding 2), `git add src/ *.ts` as `git add src/*.ts` (pass 6, finding 2), a plan's `git add .`
  heard without its dot (pass 7, finding 2), a shell command sent as a generic tool (pass 7, finding 33), and a
  Claude Code edit that names no file (pass 7, finding 34). Do not bring voice approval back: its read-backs were
  the hole, not the way they were spelled.
- **Messages and new threads go in the model's wording, with your request's words beside them.** Each
  carries, as an agent-only part framed as context and not instructions, the words of the request alone:
  what you said from the start of the last voice response before you last spoke (`requestStart`), never
  before the last send. The first live run sent every word since the session began, and the thread's agent
  answered "what's waiting on me?" and the question's answer as if they were addressed to it, then went on
  role-playing the voice in its later turns (`session.test.ts`, "the note beside a message"). A send (and a stop)
  with no words of yours for it is refused (`UNASKED`). The result says what was sent. Sends are `queue-if-active`, so a spoken message never steers a running turn.
- **Every change is confirmed by name** (the owner's rule after astra review 2, pass 9). `send_message`,
  `start_thread`, `stop_thread`, `deny_request` and `answer_question` once a question's answers are complete go
  through `VoiceTools.change`: the first call checks the request as before (the user's words asking for it,
  `UNASKED`; a plain denial, `askedToDeny`; the answer's own rules) and, instead of changing anything, holds one
  `Proposal` bound to the tool and its exact target (a thread id, a project id, or a thread's waiting item), with
  `make`, the change read back and nothing else (the message, prompt or answers it was proposed with), and answers a
  `read_back` that names the thread with its project (`spokenThread`), or the project for a new thread, and says what
  will be done, the question last: "Stop Fix the login test in web?", "The message is: Add tests. Send it to Fix the
  login test in web?", "The request is: … Start it as a new thread in web?", "Answer Backlog with SQLite. Send it?",
  "Deny what Fix the login test is asking for?". A second call for the same tool and target makes it only on the
  user's plain yes (`saidYes`) to that read-back, through the link's `yesTo`: said after the voice's reply ended with
  the whole read-back and was heard to its end, before the voice said anything else, in words all transcribed, within
  `CHANGE_CONFIRM_MS` (30 s) of hearing it; the yes is spent (`consumedTo`) and the proposal is gone, so it is made
  once. A call before the user answered, in time, is told to wait. Anything else drops it: a no or any other words
  (an "um" included), silence past the window, a read-back cut off or not said word for word, a call for another
  change or target (which is proposed afresh), reading another question, a pause (`forget`, from
  `VoiceSession.pause`) and the end (`close`). Whatever id the model passes, nothing changes without a matching
  confirmed proposal. This replaced a check of the screen's timing at the change (`held`, passes 7 and 8), which kept
  failing: "Stop this thread" in A, a lookup that found A, a move to B and a "Please" stopped B (pass 9, finding 40a);
  "Fix login on Android" said released a stop of "Fix login on iOS", a thread titled "CI" passed unnamed, and one
  clarification released a second stop (40b); "this project" read from a moving screen started a thread in the other
  project (53); and the hold, being the session's, refused another thread's answer after the stop was abandoned (52).
  `tools.test.ts` ("no change reaches a target the user did not confirm by name") and `session.test.ts` keep each
  reproduction. The answer to a read-back is `saidYes`'s plain yes only: "No, the second one" drops the proposal, and
  the voice proposes the change the user then asks for.
- **The rules are not editable.** The **Instructions** setting (greeting included) is the owner's;
  `RULES` always follows it. They are a second line only: the tools and the transcript checks are the first.
- **What the voice says by itself calls no tool.** The greeting, the cue that it is back and every announcement
  are `response.create`s with `tool_choice: "none"` (`SPEAK_ONLY`): an announcement puts an agent's reply in
  the conversation, and a reply asking to forward work must not become a send (review pass 3).
- **It speaks first.** The sideband's first opening sets the tools, puts the running threads in as an item
  and asks for the greeting, before any word from the microphone. A renewal says nothing.
- **No other plugin opens or steers a session,** and the credential never reaches the app or any log:
  firstmate-voice's invariants (`requireApp`, `redact`/`scrub`, the token held for one call) carry over
  unchanged. bb names its app and its command line the same `client`, so anything that can run `bb` against
  the owner's bb can start a session; it could reach bb's own thread APIs anyway.
- **Hooks:** firstmate-voice's model and guarantees, unchanged (its `AGENTS.md`, "A hook never holds the
  call up", and the hook's `BB_SERVER_URL`). No RPC, setting or host call takes a path (`rpc.test.ts` checks
  every input): a machine's hook is the first of `HOOK_NAMES` in `~/.config/voice-pilot/` (`hook`, then
  `hook.sh`, `.bash`, `.zsh`, `.fish`, `.py`, `.js`, `.mjs`, `.rb`, `.pl`), and only it runs. `hook` stays
  first so a machine set up before the others existed runs what it ran. The status names it and any others.
- **The hook editor writes the hook file, by name, on its machine.** The owner asked for an editor, so
  `hooks.read` and `hooks.write` (app-only, `requireApp`) reach the host entry's `read` and `write`
  (`host/hook-file.ts`): `write` takes one of `HOOK_NAMES`, never a path, and only when the file still has the hash
  it was loaded with, else `conflict` (null when it is gone; nothing is created). It writes the new text to a file
  of its own beside the real file (a link's target, so a link stays a link) with the old mode, so an executable hook
  stays executable, reads it back, and renames it over only once every byte landed: truncating in place first left
  an empty or partial hook on a full disk, reported as saved (astra review 2, pass 1, finding 15). Right before the
  rename it reads the file's bytes, size and times again: an editor saving in place keeps the same file, and its
  edit was once renamed away (pass 2, finding 25). A rename makes a new file, so a hook with other hard links (a
  dotfiles checkout) or an access control list (`ls -lde` on macOS, the `+` of `ls -ld` on Linux) is `failed`, with
  why, instead of cut loose (finding 26). Saves to one file run one at a
  time, each reading, comparing and writing through one descriptor of the existing file: two windows saving the
  same loaded text once both passed the check (review pass 3). Text over `HOOK_EDIT_MAX` in UTF-8 bytes (the
  limit the editor loads by) is `failed` before anything is touched: counted in characters, two-byte text once
  saved and then would not load (astra pass 3, finding 24). A write the machine refuses
  is `failed` with its reason; a host call that throws or takes over `HOOK_EDIT_TIMEOUT_MS` is "Could not reach
  <machine>", so the two never mix. bb names its command line a client too, so an agent with `bb` can call
  `hooks.write`; it could already write any file on any machine with `bb file write --host`, so this adds no
  reach. The editor (`app/hook-editor.tsx`) is a `fileOpener` with no extensions, opened by name
  (`opener: "hook-editor"`) in bb's file panel; it takes the machine from bb's `source.experimental_hostId`
  (bb restored the tab with it after a page reload) or from the window's note of what it opened, kept by machine
  and path and taken once as the tab opens; a path opened on two machines, with no machine from bb, is never
  guessed (astra pass 2 and 3, finding 20). Opening it from the settings leaves the machine for the tab that open
  makes (`claimEditorMachine`, taken once, within ten seconds), and a tab that still cannot tell offers the
  machines to pick from: reopening from the settings once left the new tab as unsure as before (astra pass 4). An older bb
  without file openers registers none, and the settings' button then opens bb's own preview.
- **Why not bb's File Editor.** bb 0.50.1 picks a plugin file opener by extension, and `opener` names only the
  calling plugin's own, so an extension-less file opens in bb's read-only preview. A `hook.sh` does open in
  bb's File Editor (`monaco-editor`), but that editor resolves a `host` file only through an environment
  (`environments.get(environmentId)`), and a plugin's `host` target has none: it showed "This file has no
  environment to resolve it against".
- **The hook script opens beside the Voice page.** bb's settings page has no file panel (`openFilePreview`
  answers false there, bb 0.50.1), so the button hands the request to the Voice page (`app/hook-file.ts`),
  which opens it as it mounts; a request older than ten seconds is dropped.
- **The voice never changes its own instructions; it proposes.** `propose_instructions_edit` stages one edit
  (`server/prompt-edits.ts`, in `bb.storage.kv`), as changes quoted from the owner's part or as a whole text;
  only `prompt.apply` (as staged, or the owner's tweak) and `prompt.reject` change or drop it, behind
  `requireApp`. One waits at a time: a new one replaces it and records what it replaced, and apply or reject
  of an id that is no longer the staged one is refused, so a newer edit is never applied blind. Stage, apply
  and reject run one at a time (`inTurn`), and apply and reject delete the stored edit only while it is still
  theirs (`drop`): an Apply whose setting write was still landing once deleted a replacement the voice staged
  meanwhile (review pass 1). The queue is per copy, and during a reload two copies are loaded, so an Apply
  first stores a claim on the edit (`applying`: its text and time), then writes the setting; either copy
  refuses to apply or reject a claimed edit, so an old copy's slow write can no longer land after the new copy
  reported a Reject or applied a tweak (review pass 2). A claim older than `APPLY_CLAIM_MS` is from a copy that
  went away mid-write: `staged()` finishes the edit if the setting holds its text and otherwise puts it back up
  for review; a failed write clears its own claim. An Apply carries the instructions its diff was drawn
  against (`reviewed`) and is refused when the setting holds anything else, and a change to the setting
  invalidates the review's read, so it redraws: an Apply once wrote the proposal over a change made in another
  window or bb's settings form that the owner never saw (astra review, finding 12). The page keeps a tweak
  with the id of the edit it was started on and shows it only on that edit: a tweak of an edit rejected in
  another window once stayed open on the next edit and applied there (finding 13). Applying
  writes the **Instructions** setting, which a session reads once as it starts (`VoiceSession`'s
  `config`, reused by renewals and resumes), so it reaches the next session only. The rules say to propose
  only on the user's own words, never on an item's, a tool result's or an agent's. The Voice page shows the
  edit as bb's diff view (`experimental_Diff`, from `unifiedPatch`) and the sidebar badge adds `✎`: the
  SDK's badge has no icon, and bb's icon-only rail draws any badge as a dot with its label in the tooltip.
- **A link opens only from what the session read, or on the user's yes.** `open_link` takes a link number
  from `read_reply` or a finished turn's reply (the session's `LinkList`), or a URL that is one of those. Any
  other URL is one the model wrote: it answers a read-back ("It is not a link from anything read in this
  session. Open https colon slash slash github dot com …?") and opens only on the user's yes to it. Only http(s)
  without a user name or password, and `@thread:` mentions, which open as threads. The window opens it
  (`useBbNavigate().openUrl`, or `toThread` for a link to its own bb's thread) and the card says what it opened.
  The voice says it opened only once that window answers `session.opened` (an `openId` per request): it can refuse,
  or miss the signal while bb's link is down, and the voice once said "opened" either way (astra review 2, pass 2,
  finding 27). No answer within `OPEN_ACK_MS` is reported as unconfirmed. A thread is shown the same way, by
  `open_thread` or a bb thread link (`inWindow`, `answerOpened`; pass 3, finding 27). A read reply's links carry
  their number and where they go in brief (`linkBrief`: site and path, no query), never the whole address, which
  stays in the `LinkList`: four links with long download addresses once made one result too large to page (pass 3,
  finding 35).
  What that yes takes, each part paid for when it served approvals too:
  - **The address is said in its spoken form** (`server/spoken-form.ts`): every character that matters as a word
    ("dot", "slash", "dash") and letter case as "capital" or "all caps", from the whole address, never the card's
    short label (`https://www.example.org/docs` and `http://example.org/docs` once read back the same, astra pass
    6, finding 31). The comparison ignores only case and the punctuation at word ends, which the spoken form never
    needs: when it dropped a word's dots, "cp env backup" passed for `cp .env backup` (astra pass 5, finding 2). An
    address whose spoken form could be heard as another (a literal "dot" in it, a character with no name) is not
    opened by voice; a word of mixed scripts splits where its case turns (`東京App` once sent the splitter round
    for ever, astra pass 6, finding 32).
  - **The yes is said after the whole read-back was heard** (`saidYes`: a yes word, no no word, no question,
    nothing but yes words), checked on the transcript. The window opens when the read-back's audio ends
    (`readBack`: the first response after it was prepared that is not the voice's own announcement); a read-back
    cut off counts as never said, and a yes said over it is no yes.
  - **Only the voice's next response may act on it**, before the voice says anything else: a yes to an
    announcement made after the read-back once counted (astra pass 2, finding 2), and "Yes", a follow-up, then
    "actually no, wait" once still did (astra pass 3).
  - **That reply ended with the whole read-back, word for word** (`endsWithReadBack`): a reply that asked "Would
    you like me to read it again?" instead once took the yes (astra pass 4, finding 2). A read-back not said that
    way is over, and is prepared again. A yes, once used, confirms nothing else (`consumedTo`), and reading a
    question drops a read-back waiting for its yes. Within two minutes (`CONFIRM_WINDOW_MS`).
- **A finished turn is told from its reply.** The reply (the idle event's `lastAssistantText`, else bb's
  latest reply) goes in the conversation in full, flattened, as a `[voice-pilot-news]` item marked as
  information, then the model says in a sentence what the agent did. Finished turns queued together are
  merged into one response, a line each (`Announcer.pump`). **Every announcement puts its news in the conversation
  right before its response** (`announcementCue`, a `[voice-pilot-news]` item, not kept for replays), and **one whose
  words do not tell its news is said again**, once (`tellsNews`: half of the title's words, and for a waiting or a
  failed thread a word that says so, `NEWS_WORDS`; `Announcer.said`, judged when the response is done or as its words
  come after). "I sent your message to Fix the login test" once passed for that thread's waiting announcement (astra
  review 2, pass 5, finding 43). One sentence must hold the thread's name (`nameEnd`: the longest run of the title's
  words in order) and then the news word, not the project's: "I sent your message to Fix approval dialog" does not
  pass on its title's "approval" (pass 6), nor "I sent your question to Fix approval dialog" on the "question" before
  it (pass 7), nor "I sent the question to Fix the login test" on its first "the" taken for the name (pass 8), and
  "Retry failed jobs failed." still does (finding 43). The news is the clause right after the name (`NEWS_CLAUSE`,
  anchored there, with "in <project>" allowed between), so "I sent Fix the login test your question" does not pass
  either, and a name with punctuation inside ("Update Node.js dependencies") is matched across it: splitting sentences
  at every dot once failed the plugin's own script (pass 9). The model reads a response's
  instructions with the conversation and answered the talk before it when that was last: in the owner's session of
  2026-12-07 the four announcements asked for right after their news item were told, and the four asked for after
  more talk, or with no item at all (a thread waiting on the user), answered the talk instead, so a waiting question
  went unannounced. Waiting and failed threads are still scripts
  said word for word.
- **Only words are answered.** The call's turn detection (semantic VAD, far-field noise reduction) has
  `create_response: false`: the server answers no turn by itself. `VoiceSession.heard` creates the response
  once the turn's transcript has a real word (`isNoise`: not empty, punctuation or filler such as "hmm"),
  deletes a noise turn's item from the conversation and logs it as ignored, answers a failed transcription
  from the audio, and holds announcements until the transcript (or `WORDS_WAIT_MS`). With the server's own
  `create_response: true`, a mumbled "hmm" was answered ("Sounds like you're thinking…") in a live run; with
  this, it is not, and a real answer starts about 280 ms after you stop instead of at once
  (`e2e-results/2026-11-24-e2e-noise.json`). `interrupt_response` stays on, so noise can still cut the voice.
- **On the phone, leaving the screen pauses; it never ends the session.** bb's mobile app is suspended when it
  leaves the screen (its microphone and audio stop), so its sessions (`client: "mobile"`, `pausable`) pause:
  the app lets the microphone and the leg go and says `session.pause`; the server hangs the call up (no voice
  time is spent) and keeps the session: the recent talk, the `LinkList`, the threads sent to, and the news
  that comes meanwhile (`missed`, at most 20). Back on the screen, the app makes a new microphone stream and
  leg and sends `session.resume`: a new call, given the conversation so far and a `[voice-pilot-resumed]` note, asks for
  `vp_resume` ("I'm back") and then tells the news. A phone suspended before the pause got out is paused when
  its heartbeat stops or its call goes; a pause that lasts `PAUSE_END_MS` (30 minutes) ends the session.
  The window and the server keep in step (astra review 2, pass 1): the heartbeat runs while paused too, and on a
  return to the screen or a page restored from the back-forward cache; `session.alive` says whether the server has
  the session paused with no call (`hasNoCall`), so a live window that missed the pause pauses, and a paused window
  whose pause the server missed tells it again. A resume the server made a call for but the device could not
  connect to is paused on the server again (`tellPaused`). A microphone lost while a Talk connects is kept
  (`lostWhileConnecting`) and pauses the session once it is live; an interruption's end off the screen picks a
  session up only where the shell keeps audio going. Late answers from an earlier transition are told apart by
  attempt. **Every pause and resume the window sends is numbered** (`intent`, counted from Talk, retries and
  rollbacks included), and the server takes one only when it is newer than every one before it (`inOrder`): a pause
  asked before a Resume that reached the server after the Resume's call connected once hung that call up (passes 2
  and 3, findings 5 and 30). A pause the server makes itself has no number and always counts. A heartbeat's answer
  counts only when the controller's `attempt` has not moved since it was sent. **Why the server paused travels with
  the pause**, in the `state` signal (`kind`) and in `session.alive` (`pausedFor`), and both go through one rule
  (`pickUpIfBack`): an absence pause on a visible window is picked up at once, a user's or an interruption's is kept
  (finding 22). **Talk goes live only once the server has the thread on screen** (`confirmFocus`, after the leg
  connects, until the thread sent is the one showing): a focus update that failed once let "stop this thread" act
  on the thread of before (finding 20); a start that cannot tell bb ends, for the user to try again. Until then the
  new call's microphone is switched off (`holdForFocus`, at Talk and at Resume, whatever Mute says meanwhile): the
  leg carries audio as soon as it connects, and a command said while the card still said "connecting" once reached
  the old thread (pass 4, finding 20). **The microphone is on only while the window's newest thread on screen is
  the server's** (`applyMic`): every move numbers its report (`focusSeq`, sent by `session.focus`, the heartbeat and
  the resume), the microphone goes off at the move and comes back when the server confirms that number
  (`focusAcked`), and the server keeps the newest number it got, so an older report (a heartbeat sent before the
  move, answered after) cannot undo a newer one. A move while live whose report failed once left "stop this thread"
  on the thread just left (pass 5, finding 40). **"This thread" is the one on screen as the user said it**: the
  server keeps when the screen changed and when speech started, and `current_thread` gives every thread on screen
  from the start of the words its response answers until now (`onScreenSince`); when that is more than one, it names
  them and the voice asks which one the user means before acting. "Stop this thread", said in A, once stopped B, moved
  to before the voice asked (pass 6, finding 40). Those words start at the first utterance of the request that may
  hold words (`requestStart`, `UtteranceLog.firstWordsAfter`), not its last: "Stop this thread" in A, a move, and
  "Please" in B made one request that stopped B (pass 7). A response cut off before it called a tool does not end a
  request (`unanswered`): "Please" said over the response to "Stop this thread" once made a request of its own (pass
  8). That only helps the voice propose the right target: what keeps a change off a target the user did not mean is
  the read-back by name (**Every change is confirmed by name**, below). `confirmFocus` asks only while its start or resume is current: one
  ended meanwhile once asked for ever, bb answering for a session it no longer had (pass 6, finding 47); and a
  failure ends it only when its report is still the newest, so an older one failing after a newer one was taken
  does not end a Talk on the right thread, nor one whose number a move's own report got taken (passes 6 and 7, finding
  48). A Resume overtaken by a newer one changes neither the newer
  one's microphone hold nor its stream (pass 5, finding 41). A system mute
  during the start counts once live only while the track is still muted; an ended track always does (finding 21).
  **A peer that fails while the system holds the microphone** (muted not by the user, or ended) pauses as an
  interruption instead of ending: a phone call can do both at once (finding 32). Announcements not yet heard when a
  pause, a resume or a renewal takes the call go to the next call (`takeUnheard`, findings 24 and 33), and one of a
  thread waiting on the user is said only while bb still has that interaction pending (`stillDue`, finding 34).
  **During a renewal the old call still counts how its speech ends** (`onRetiringEvent`: what it said, heard or cut),
  and its announcer starts nothing new (`Announcer.retire`); what it was cut off saying is told to the new call at the
  switch (finding 9). The user still talks into the old leg until the device switches: those words count, go to the
  new call (`mirror`), and are answered there at the switch unless the old call answered them, heard to the end,
  with no tool it asked for left unrun (`handover`; pass 4, finding 36). Its tools are never run. **One leg has the
  microphone at a time**: the new leg connects without it (`openLeg`'s `microphone: false`) and takes it only at the
  switch (`Leg.useMicrophone`), so one sentence never reaches both calls and is answered twice (pass 5, finding 42).
  The switch (`renewed`) answers without waiting for bb to recheck the news the old call carried (`carryUnheard`): the
  window gives the new leg the microphone only once it answers, and a slow bb once left neither call listening (pass
  6, finding 49).
  The old leg's words are matched to the response made for them, not to whatever response ends next; transcripts
  still on their way are waited for (`TRANSCRIPT_WAIT_MS`) before its call is hung up, those committed on the call
  before the renewal began included (`Call.transcribing`, pass 6, finding 36), however old: a transcript can come
  later than the wait after its words, and one 5.2 seconds old came 100 ms after the old call was hung up (pass 9,
  finding 51). One lost with a dropped socket once held up a renewal much later (pass 7, finding 50), and forgetting
  all of them at a reconnect lost a question asked a second before (pass 8): after a reconnect those still due get the
  usual wait, and are then settled once (`settleAfterReconnect`): marked failed, and the voice asks for them again
  (`RECONNECT_LOST`), unless a renewal under way has them in its handover; the answer waits until the new
  call has the talk (`answerOnPrime`); and words that could not be made out are asked again (`HANDOVER_LOST`) (pass
  5, finding 36). **A call's announcer
  starts nothing until the call has its conversation** (`Announcer.ready`, at priming): an announcement carried to
  a renewal whose socket was not yet open was sent on it, lost, and held every later one (pass 4, finding 33). **A
  resumed call gets the conversation as its socket opens**, and only then is the news kept meanwhile checked against
  bb (`finishResume`): checked first, a slow bb left the new call answering with no talk at all (pass 4, finding 38).
  That check leaves out only the news it looked at, and only while its resume is still the call's: one overtaken by
  another pause and resume once emptied the queue those had (pass 5, finding 45). **The "I'm back" recap waits for a
  response under way** (`Call.recap`), and is asked again when OpenAI refused it for one: asked for during the
  user's reply, it was refused and never asked again (pass 5, finding 44); a socket that drops and reopens takes that
  response as over, so the recap goes then (pass 6, finding 44). The overlay tells the controller when it mounts; once no overlay holds it (the plugin
  turned off, removed or reloaded), it lets its call, microphone, heartbeat and headphone handlers go and says End
  where the server can still hear (finding 29). The
  desktop app and a browser tab are unchanged: a hidden window keeps talking, and a lost call or heartbeat
  ends the session. Pause runs no hooks: the mobile app has none. A pause, a resume and a renewal each start a new
  call attempt (`generation`), and a call that lands for an older attempt is hung up instead of installed: two
  quick trips off the screen once left a paid call nobody held (review pass 3). The app listens for the screen
  from Talk on, and checks it again as the call connects, so a phone that left while connecting ends the attempt
  or pauses at once (astra pass 2, finding 19). Every await of a Talk (the machine lookup included) is followed by
  a check that the attempt is still current before `session.start`, which ends any other session: an End during
  the lookup once still sent the start and cut another device's call (finding 18). The app tags its own pause (`pauseId`) and the
  server's "paused" carries it back, so the answer to a pause that comes after bb is back leaves the resume alone;
  a pause of the server's own carries none and still pauses (astra pass 3, finding 22).
- **Every call of a session carries the whole conversation.** A Realtime call cannot take a second WebRTC leg:
  a new offer always makes a new call, and OpenAI documents no way to reattach one or reuse a conversation (the
  WebRTC, server-controls and conversations guides, December 2026). So a renewal and every resume give the new
  call the session's `Conversation` (`server/conversation.ts`) as items, oldest first: the user's words as `user`
  `input_text`, the voice's as `assistant` `output_text`, and everything this side put in (the running threads,
  news, finished replies, and each tool call with its answer) as `system` messages, the newest that fit
  `HISTORY_CHARS` (32,000 characters, about 8,000 tokens). Then a note: `[voice-pilot-renewed]`, or
  `[voice-pilot-resumed]` with why and how long it paused and how much news came meanwhile. The notes are not
  kept in the log (each call hears about its own pause only). A history item OpenAI refuses (`vp_history_*`
  error) goes back in as a `[voice-pilot-earlier]` system message; it is not a refused response. A tool answer
  that lands after a pause took its call is kept: the tool did its work. Before this, a resume had only a
  ten-line recap, and the owner's phone test found the voice "starting a whole new session".
- **The card's Pause is a pause of its own kind** (`pausedBy: "user"`, `session.pause` with `kind: "user"`, which
  the server takes from any client, as an interruption): the microphone and the call go and the threads are still
  followed, as for any pause, with the same replay, recap and thirty-minute end. Only Resume (the card's, the Voice
  page's, or the Media Session's play) picks it up: bb coming back on the screen and the end of an interruption
  leave it paused. bb's toast card draws two buttons at most (its action and cancel, bb 0.51), so the live card,
  with Mute, Pause and End, draws its own row of bb's link-styled toast buttons as its description and sets
  neither; End there dismisses its card itself, as bb's cancel does. Paused, the card is back to plain options
  (Resume and End). `session.pause` still takes the older `interruption: true`.
- **An interruption pauses in every client.** The app watches its microphone track (`watchMic`): `ended`, or a
  system `mute` lasting `MIC_MUTED_PAUSE_MS` (3 s), pauses as an interruption (`session.pause` with
  `interruption: true`), which the server accepts from any client, desktop and browser included; leaving the
  screen still pauses only a phone's session. The first reason of a pause is kept (`pausedFor`), and the resume's
  note and cue say why it paused (`resumeNote`, `resumeNow`); a resume that comes with no pause first is "bb
  left the screen". A device probe on the owner's iPhone (bb shell with the `audio` background mode) found a phone call muting the track, suspending the app for the
  call and failing the peer connection, with capture still muted on return: without the watch the session
  stayed live and deaf. The Mute button disables the track, which fires no `mute`. A pause on the desktop
  closes the hooks' talking and speaking pairs (`reconnected`); listening goes on until it picks up or ends.
- **bb shell is feature-detected, piece by piece, and everything else behaves as before** (`app/platform.ts`).
  `window.bbShell.backgroundAudio.available === true` means hidden keeps the microphone and audio, so leaving the
  screen pauses nothing there; the shell's own `webkit.messageHandlers.bbShellBackgroundAudio` handler (never
  just `messageHandlers`: bb's own iOS app is a WKWebView too) hears `{ id: "voice-pilot", state, muted, title }`
  on each change; a `bbshell:audio-interruption` event with `ended: true` picks up a session paused for an
  interruption while still away, and a failure waits for the return. A missing or throwing piece changes nothing.
  The Media Session (where `navigator.mediaSession` exists) shows "Voice Pilot" and the thread on screen (the
  overlay reads its title); pause mutes, play unmutes or picks a paused session up, and `hangup` (skipped where
  the browser does not know it) ends. `togglemicrophone` (`details.isActivating`, false for muted) is the
  page-wide microphone mute: bb shell holds an AirPods stem press, and the sessions' own `muted: true`, as
  WebKit's capture mute, and WebKit calls it and mutes the track (bb-shell-ios#16, its page contract's
  "Background audio" → Mute). It is the Mute button's mute (`setMuted`); a state already held changes nothing,
  no `isActivating` toggles, and it is ignored unless live. **The user's own mute never pauses**: the microphone
  watch starts no interruption wait while the session is muted, and a wait (the track's `mute` can come before the
  press) pauses only if, at its end, the session is not muted and the track still is. An unmute with a track still
  muted starts the wait (`micRearm`): that mute was a call's, so a call during a mute still pauses three seconds
  after the unmute, and the track's own `unmute` cancels it. The shell's `bbshell:audio-interruption`
  `ended: false` also pauses a live session. Without the shell,
  a browser's own mute controls mean the same thing where it calls the handler at all.
- **"Headphone mute pauses the session" (off by default) pauses on the press and holds the microphone.** On, a
  `togglemicrophone` that would mute an unmuted live session pauses it instead, as the card's Pause does
  (`kind: "user"`, so only a resume picks it up), and the next one that does not mute (`isActivating` true, or no
  state) resumes it through `resume()`, with the same replay and recap. WebKit calls `togglemicrophone` only while
  the page captures (bb shell's page contract, Background audio → Mute) and the shell lets its mute go when the
  capture stops unless the sessions report `muted`, so stopping the microphone would leave the resume press
  nowhere to go: the pause keeps the stream (`pause`'s `hold`, `holdMic`), its tracks disabled and only `ended`
  watched, with no leg (the heartbeat still checks the session), and the shell hears `state: "paused", muted: true` (`holdsMic()`), so it
  keeps the capture muted and the next press is an unmute. `resume()` puts the held stream on the new leg with no
  second `getUserMedia`. A held track that ends lets the hold go (Resume then asks for a new microphone); End and the
  server's end stop it. The Mute button's mute, which the shell echoes as `isActivating: false`, stays a mute: a
  session already muted is never paused by a press. The overlay hands the setting over (`useSettings`,
  `setPressPauses`). Checked on the owner's iPhone with bb shell build 29 (which holds play-and-record while the
  mute is held): the press pauses, stays paused, and the next press resumes.
- **A pause the user asks for says "Pausing"** (the card's Pause and the headphone press; `pause`'s `cue`). The
  microphone goes off at once (disabled, or held), the live leg is detached from the session and kept, and the page
  sends straight on its data channel `response.cancel`, `output_audio_buffer.clear` and an out-of-band
  `response.create` (`conversation: "none"`, `input: []`, `tool_choice: "none"`, `PAUSE_CUE_INSTRUCTIONS`,
  `metadata.vp_cue`), then `session.pause` with `cue: true`. The leg goes `PAUSE_CUE_TAIL_MS` after OpenAI's
  `output_audio_buffer.stopped` for that response, at once on its refusal or cut, and after `PAUSE_CUE_MAX_MS`
  (2.5 s) at most, so the call cannot say more; a resume, End or the server's end cuts it. The server takes the
  session paused at once (the call is no longer `this.call`, so nothing it says is the talk and news waits) and
  hangs that call up after `PAUSE_CUE_MS` (4 s), or at once on a resume or the end. Chosen over a local clip: a
  clip cannot be the session's voice (the voice is a setting, and making clips would need the owner's key), and
  playing anything new would start audio output, which a phone in the background may refuse (below); the cue
  comes on the audio path already playing. The shell sees only the pause's own state (`paused`, muted when held);
  nothing during or after the cue tells it to unmute. Pauses Voice Pilot makes itself (an interruption, leaving
  the screen, the server's) say nothing. Measured before it existed, a speak-only response with the full context
  took 0.6 to 1.0 s from `response.created` to its audio (the owner's session of 6 December 2026); the cue's own
  timings go in the debug log (`session.report`, "pause-cue").
- **The window reports its audio a few seconds into each call** (`reportCallAudio`, `CALL_AUDIO_REPORT_MS`, to the
  debug log through `session.report` "call-audio"): hidden or not, whether the audio element plays, the microphone
  track's state, and the leg's packets and audio energy each way (`legAudioStats`). It exists for a silent resume
  on the owner's phone (bb shell build 29, 6 December 2026): two headphone resumes made while bb shell was in the
  background connected (the shell heard `live`, set only after `leg.connected()`), and OpenAI spoke into each ("I'm
  back and listening", `output_audio_buffer.started`/`stopped` in the debug log), but nothing was heard, there or
  once bb shell was brought to the front; the owner's earlier press resumes had worked. Voice Pilot's page does the
  same whether hidden or not, so the audio stopped on the device, where the shell changes the audio session as the
  press comes while the new peer connection starts its audio in the background. The report says next time which way
  the audio stopped.
- **The sideband primes once, on the first opening that takes** (`Call.primed`, not the retry count: a dropped
  first handshake once left a call with no tools and no greeting). A later reopening takes what was under way
  as over (`reconnected`): the lost `response.done` once held every later reply back (review pass 3). The
  hooks take it the same way (`SessionHooks.reconnected`): the talking pair closes, and the speaking pair after
  the usual quiet spell unless the voice is heard again, while listening goes on; a lost stop once left a ducking
  hook holding other audio down (astra pass 4, finding 28). A call is
  primed only once the greeting (or the resume cue) went out on an open socket: a drop while bb read the thread
  list leaves it unprimed, and the next opening primes again (`priming` keeps a reopening from starting a second
  one while the first still waits); that drop once lost the greeting for good (astra pass 2, finding 8).
- **"Mute" mutes, never ends.** `mute_microphone` publishes a `mute` signal; the window holding the call
  disables its microphone track as its Mute button does and answers `session.muted`, and only then does the voice
  say so (`MUTE_ACK_MS`; a heartbeat still unmuted while it waits gets the signal again, and no answer is a
  failure the voice reports: a missed signal once left the microphone on, review pass 3). It says how to unmute (a tap: once muted,
  nothing said is heard, so there is no unmute by voice). The card says so too. A muted session is still
  asked at ten quiet minutes, and ends when nobody unmutes to answer.
- **Ten quiet minutes ask; they do not end.** `checkingIn` (from the idle check) queues `CHECK_IN_NOW` as an
  announcement, so it waits for a gap like any other (never over the user or the voice's reply). Real words
  from the user afterwards (`answeredCheckIn`, on a transcript that is not noise) keep the session and drop a
  check-in not yet asked; a stop is the model's `end_session`, as at any time; no words within
  `CHECK_IN_WAIT_MS` (25 s, fixed: not a setting) of the question's audio ending end it with the old reason,
  "quiet for ten minutes", which owners' hooks may match. A check-in still unasked after `CHECK_IN_STUCK_MS`
  ends the session too, a pause drops it (the minutes start over on resume), and a renewal re-asks on the new
  call at once: asking it was activity, so waiting for ten more quiet minutes once left an unanswered session up
  (astra review 2, pass 2, finding 23). The minutes start over on the user's transcribed words and on the voice's responses, never on a speech
  start: a cough or room noise starts speech too, and repeated noise once kept a session open for good (astra
  review, finding 14).
- **The window holding the call is the one the voice drives.** `open_thread` publishes an `open` signal with
  the session id; only the controller holding that session navigates. The window reports the thread on its
  screen at Talk, on every heartbeat, when it changes (paused or picking up too) and with the resume's offer, so a
  resumed call's first tool acts on the thread on screen now (astra review 2, pass 1, finding 1). The shell's
  title is cut to `SHELL_TITLE_MAX`: a longer one made it refuse the whole report.

## Decisions

- **briefing's code is copied in, not depended on.** The owner closed PR #127 and is uninstalling the
  briefing plugin, since this plugin replaces it; there is no shared code across plugin folders (bb's build
  refuses a server import from outside the plugin), and briefing offered only a CLI, which a server cannot
  call. The copy is `server/briefing/` with its tests; change it here.
- **Tools run on the server, from the sideband** (firstmate-voice's design), not in the window as Handsfree
  does. The window that holds the call (an app overlay, mounted once per window) survives navigation, so
  showing a thread does not end the call, and nothing a page realm does decides what a tool may do.
- **Two connections** (the owner's spec): an OpenAI API key as a secret setting, and the ChatGPT
  subscription through codex-realtime. *Auto* prefers the key when one is set.
- **Questions bb exposes, as of bb 0.50:** a provider's `user_question` (Claude Code's own AskUserQuestion)
  is resolved with `threads.interactions.resolve({ resolution: { kind: "user_answer", answers } })`; bb's
  bundled *Ask User Question* plugin's form (`origin.pluginId` `ask-user-question`, questions in
  `payload.data`) is answered with `threads.interactions.respond({ value: { answers } })`, the same
  `answers` shape (read from bb 0.50's bundle). An approval is denied with `resolve({ resolution: { decision:
  "deny", grantedPermissions: null } })`; nothing approves one by voice. Any other form is named and left to bb.
- **Announcements:** a thread waiting on you (once per interaction), a failed thread, and a finished turn of
  a thread you messaged by voice; *all* adds every root thread's finished turn. Hidden threads never.
- **Greeting length:** at most five threads named, one short sentence each, the rest as a count; the
  instructions keep it under twenty seconds. Live: 9.7 s from Talk to the end of the greeting.
- **UI:** a Voice page in the sidebar (Talk, End, Mute, state, the log; a *Live* badge on its entry), Talk in
  every thread's header (bb folds a plugin's header actions into one split button, with the debug log in its
  menu), palette commands, the toast while live, and the debug tab in a thread's side panel.
- **Kept debug logs:** each entry is written as it is added to `bb.storage.database()` (`debug-store.ts`,
  append-only `DEBUG_MIGRATIONS`); a session's start deletes all but the newest `DEBUG_KEEP_SESSIONS` (5) and any
  entry of no kept session, and an entry is stored only while its session is kept: a reply read that finished after
  its session was dropped once stayed for good (astra pass 3, finding 23).
  `DebugLog` enforces both caps (2,000 entries, `DEBUG_MAX_SESSION_CHARS` = 1,000,000 characters, briefings
  kept) and drops the same seqs from the store, so a kept session reads as the live one did. Each page says
  the oldest seq still kept of the briefings and of the rest (`keptFrom`), and an open view drops what is older
  (`mergePage`): it once kept every entry the cap had dropped, past the caps (astra review, finding 15). A failed write
  (bb closes the file at dispose) stops storing that session with one warning and never ends the call. The
  live session reads from memory, every other from the store, so a reload's new copy shows the old copy's
  session as soon as it has ended. Every text is `scrub`bed before memory or disk: keep `scrub` widening
  rather than adding a second filter at the store. A JSON text is scrubbed string by string before it is printed
  (`scrubText`): printed first, a quoted value's quotes are escaped and the text rules miss them, which let a
  quoted password in a `read_reply` answer reach the kept log (astra pass 2, finding 10). A tool's answer is
  logged from the answer itself, never from the copy cut for the model (that copy holds it as escaped text), and
  `scrub` reads escaped quotes and unquoted `password: value` too (astra pass 3). A credential header's whole
  value goes, whatever its scheme or case (`Authorization`, `Proxy-Authorization`, `Cookie`, `Set-Cookie`), and
  so does a Basic credential in a URL (`user:…@`) or a curl `-u`: an HTTP trace's `Authorization: Basic …` once
  reached the kept log (astra pass 4, finding 26). The value runs to the end of the line, quotes and all, or to
  the quote that opened the header (`-H "Cookie: …"`), and anything under a secret- or credential-named key of
  structured data goes whatever it holds (`redactAll`), JSON inside a text too (`scrubEmbedded`: a reply sits as a
  string in a tool's answer, and a capture's `request.cookies` there kept its session value, astra pass 7, finding
  26): a quoted `Set-Cookie` value and a JSON `Cookie` header
  once reached it (astra pass 5). A name/value record (`{ name, value }`, as a browser capture or HAR lists
  headers) whose name is a credential loses its value, structured or printed (`isSecretRecord`): a `Cookie`
  record once reached both the context and tool-result rows (astra pass 6, finding 26).
- **Settings button:** the debug view's *Settings* pushes bb's internal `/settings/plugins/voice-pilot` route
  (`app/open-settings.ts`, as `firstmate-crew` does). A moved route lands on bb's not-found page without
  failing, so the Voice hooks section, drawn only on that page, marks it shown on mount; when it has not
  within three seconds, a toast says where the settings are. Keep that section on the settings page, or move
  the mark with it. Live (bb 0.50.1): the section mounted 84 ms after the tap.

## Live checks

Only in a dev bb, never the owner's (root `AGENTS.md`, "A dev bb for live checks"; use ports of your own if
another worker may hold 48886). Install `codex-realtime` (with `voice-pilot` in its *Plugins that may use the
sign-in*) and this plugin, set the general setting `onboardingCompletedAt`, make a project, and start a
Claude Code thread asked to use AskUserQuestion. Then

```
node scripts/e2e-desktop.ts --url http://127.0.0.1:<port> --question <thread id> --bb <dev-bb CLI wrapper> \
  [--answer Green] [--desktop-host <host id>] [--video]
```

It checks that the voice speaks first, reads the question with its options, answers it with the spoken
choice and says it back, and ends on "goodbye"; it spends about a minute of voice time.

- **Do not fake `window.bbDesktop` in a headless page:** bb's own app takes it for Electron and crashes
  ("bb hit an error and stopped"). For the hooks, `--desktop-host` rewrites the page's `session.start` in
  flight to name the machine as a desktop client; the plugin code is unchanged.
- **An answered interaction leaves `bb thread interactions list`**; read it with `show <id> <thread>`.
- `e2e-results/2026-11-23-e2e-desktop.json` is the run behind the first release: greeting first word 2.2 s
  after Talk, greeting over at 9.7 s, the question read via `list_waiting` + `read_question`, answered
  "Sans" (option 2) and said back, all six hook moments on the machine, `listening-stopped` "ended by voice".
  `e2e-results/2026-11-23-e2e-actions.json` adds the actions (`--actions --tell`): `find_threads` and
  `send_message` to a fresh Claude Code thread, which acted on the message; `start_thread` in the project
  (a new worktree, from `environment: { type: "project-default" }`); announcements of both threads finishing
  their turns. One earlier run answered a question with `use_spoken_words` though the user named an option;
  the rules now say to pass the option.
- `e2e-results/2026-11-24-e2e-rich.json` (`--rich <thread>`): a Claude Code thread whose reply held a ```ui
  table of two pull requests; the voice named both from `read_reply`, opened the first by voice (a new tab in
  headless Chromium; the card said "Opened example.com/acme/web/pull/20"), messaged the thread and told its
  finished turn from the reply. The run before it found the receiving agent reading "tell the release review
  thread to…" in the request's note as a request to message another thread; the note now names the thread.
- `e2e-results/2026-11-25-e2e-pause.json` (`--pause`): the page set a `window.bb.native` bridge once bb's
  app had loaded (bb reads it only at start), so the session was a phone's, and was hidden and shown again
  as bb leaving the phone's screen. Hidden: the card said Paused, the server logged the pause and hung up the
  call, and no call event came for the 10 s away. Shown: the card was back in 0.8 s, the voice said "I'm
  back and listening." 1.7 s after, on a new call, and recalled the word it was told before the pause. "Mute
  the microphone, please" muted (card: Muted, "Tap Unmute to talk again"), the voice said "You're muted now.
  Tap Unmute to come back.", and a question asked while muted got no event at all.
- `e2e-results/2026-11-27-e2e-prompt-edit.json` (`--prompt-edit`): "call me Captain" staged an edit (the
  voice: "It's staged on the Voice page for you to review…next voice session"), and "make that Skipper"
  replaced it (`replaced` named the Captain edit, the card said so); the setting stayed as it was. Tweak
  (Skipper → Commodore) and Apply tweak wrote it; the session in progress kept its instructions, and after
  goodbye the next one greeted "Hi Commodore." An "answer only in French" edit was then rejected on the page,
  and the instructions stayed as applied. The badge: bb's icon-only rail drew a dot on the Mic icon. The
  settings' **Open the script** was checked in a dev bb started with a throwaway `HOME` (so the host entry
  read a scratch hook file, not the owner's): it landed on the Voice page with the script in bb's file panel.
- `e2e-results/2026-11-27-hook-editor.json`: the hook editor, in a dev bb with a throwaway `HOME` holding a
  `hook.sh` (755). It loaded the script, saved an edit (file changed, still 755), warned when a line was
  appended on disk behind it (file untouched) and Save anyway replaced it (still 755); a page reload restored
  the tab and it loaded again; with the dev bb's host daemon stopped (SIGSTOP), Save said "Could not reach
  <machine>…" after 10 s, keeping the edit. Never point such a check at the owner's home folder.
- **Not checked live:** every change read back by name for a yes (unit-tested; `scripts/e2e-desktop.ts` says "Yes."
  after each read-back, but has not been run since: the runs above predate it), the badge's `✎` text in bb's list layout of the sidebar (the run's was the rail),
  several turns finishing together (unit-tested), a bb link opened from the voice
  (unit-tested), a link in a real browser tab or bb's mobile app, a deny by voice (unit-tested; needs
  a provider that asks), the API-key connection, a real microphone and speaker, bb's desktop app (the hooks
  were driven by the rewrite above) and the phone: a real suspension of bb's mobile app (whether its web view
  lets a microphone be asked for again, and audio play, on return without a tap; Resume is the fallback),
  and a phone that never got to say it left (the heartbeat path is unit-tested).
