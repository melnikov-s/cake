# Voice mode: setup and troubleshooting

Voice mode uses the existing writable conversation in Cake desktop or in the
[web app](#voice-mode-in-the-web-app) — a Project Session or Cake Chat — including its model, tools and transcript. It is not a separate
conversational LLM.

## Setup and use

1. Install/select local Parakeet in **Settings → Voice & Dictation**. See
   [dictation requirements](dictation.md). Apple Silicon and macOS 14+ are required;
   models do not download automatically. Voice mode does not require the Dictation
   preference to be enabled.
2. Under **Speech output**, download the [local voice](local-speech-output.md).
3. Enter voice mode in an existing Project Session or in Cake Chat and wait for
   capture readiness. A brand-new Cake Chat offers voice after its first typed message.
4. Speech updates the normal composer. While the agent works or speaks, Cake keeps what you say and sends it
   [when it is your turn](#taking-turns-with-the-agent). Otherwise, a quiet pause after recognized speech arms
   automatic sending of the **complete composer, including typed text and attachments**.
   Resume speaking to reset the countdown, or click the ear during the countdown to
   cancel sending without clearing the draft. Busy conversations queue ordinary follow-up input.
5. Outside the countdown, the ear mutes input without stopping accepted agent work or
   speech output. The button says **Mic on** or **Mic off**. Exit voice mode to return to
   ordinary text interaction; focused-field dictation can resume if enabled.

On the Mac, voice mode goes on while another app has focus: Cake keeps listening and speaks answers that
arrive. macOS shows its orange microphone dot in the menu bar meanwhile. Cake has no indicator
of its own outside its window.

## When voice mode ends by itself

Switching chats, starting dictation, starting voice mode on another device,
[ending it from another device](#voice-mode-on-another-device) and unrecoverable errors
end voice mode. On the Mac, locking the screen, sleep and closing the drop-down Cake Chat also end it. The chat then shows the
reason above the composer until the user dismisses it, sends a message or enters voice mode
again. What the user had said by then is still recognized and goes to the composer, unsent. Only a
failed recognizer loses it. Switching chats shows no reason. Lock and sleep come from Electron's `powerMonitor` as
`voice-stop-requested`, which goes only to this Mac's windows.

A microphone that drops out is opened again after 0.5, 1.5 and 4 seconds, with the same policy
as dictation. The voice keeps speaking and the button shows **Reconnecting microphone**. A
speech engine that sends no first audio for 60 seconds or no further audio for 15 seconds, and
playback that does not move for 15 seconds, end voice mode with an error.

With **Let speech interrupt answers** on, a confirmed spoken interruption stops playback, not Pi/tool work. Short acknowledgments
may be ignored while the agent speaks. Interrupted answers remain readable. If recognition
then takes the words back, so that no message is sent, the next answer is spoken again. Voice mode
speaks new assistant prose rather than replaying history, code blocks or tool output.

The microphone can hear Cake's own voice. `separateEcho` compares what was heard over the voice with
what Cake said last. Fewer than three words are an echo only if Cake said exactly these in a row, and
**stop** and **wait** never are. From three words on, three quarters of them are enough. If echoed
words come before others, the interruption needs more proof, because the recognizer invents an end
for an echo that breaks off. Once the voice is silent, everything the user says is ordinary speech,
also in an utterance that began over the voice. While speech doesn't interrupt, the
[stricter rules for kept words](#taking-turns-with-the-agent) apply.

### Words that nobody said

The recognizer makes a word or two of sounds that are not speech: coughs, sneezes, breathing, sips,
knocks and steps, and the remains of Cake's own voice after echo cancellation. Almost half of these
words are “Yeah.” Silence, hum and steady noise don't do it, because the speech detector stops them.
It happens on the Mac and in the web app alike, and in dictation, which uses the same recognizer.

`withoutInvented` (`src/utils/invented-words.ts`) drops them where the Mac gets the words from the native
helper (`ParakeetWorker.transcribe`), so for dictation, recordings and voice mode on every device. It
decides from two numbers that the helper measures for an utterance of at most three words (`evidence`):

- `confidence`: how sure the recognizer is of its least certain piece of a word.
- `speech`: how much the sound is speech, by the sound classifier of macOS (`SoundClassifier.swift`).
  The speech detector can't tell: it is often certain that a cough is speech.

The odds of both are multiplied, and below 0.1 nobody said the words. For the same effect, `speech`
alone loses about 1.6 times as many real answers, and `confidence` alone more than 30 times as many.
There is no list of words.

Voice mode then treats the sound like any noise without words: nothing is sent, no answer is interrupted, a wait for the rest of
a sentence goes on, and the end-of-speech model is not asked. The noise itself still starts the pause
again, like every sound that the detector takes for speech. Dictation and recordings cut at pauses of 1.5 seconds, so a noise after a pause is checked too. One
directly after words is not. The check takes about
30 ms, and if macOS has no answer, the words count as said.

Measured on public recordings (ESC-50 and Speech Commands v0.02), replayed like voice mode does. The
rule was found on one part and did as well on the rest, and the limit was set on all of them. Answers are counted if they were recognized
correctly. Their loudest sample was at −10, −30 and −42 dBFS, over a room noise of −60 dBFS:

| Sound                                              | Words before | Words now |
| -------------------------------------------------- | ------------ | --------- |
| 1,664 clips of noises, half of them quiet          | 260          | 22        |
| “Yeah.” among them                                 | 113          | 4         |
| 160 clips of laughing and crying                   | 38           | 6         |
| 23 clips of silence, hum and steady noise          | 0            | 0         |
| “Yes”, “no”, “stop” at a normal level, 360 clips   | 334          | 334       |
| The same, quiet                                    | 335          | 333       |
| The same, so quiet that the recognizer misses most | 107          | 105       |
| 240 pieces of Cake's voice, broken like an echo    | 186          | 118       |

Through the Opus compression of the web app, the 260 clips with words gave words in 179 cases before
and in 27 now, and 321 of 324 normal and quiet answers got through.

What is left of the noises is mostly a sneeze or cough with a voice in it, or more than three words.
Broken pieces of Cake's voice are speech, so this check can't find most of them. The rules for the
echo above are for those. Beside real words in one utterance, the recognizer invented nothing in about
220 mixed recordings. `dictation-native.test.ts` repeats the check with noise made by a formula.

## The end-of-speech model

**Settings → Models → End-of-speech model** is off by default. Then the pause setting alone decides
when a turn is sent. With a chat model or a classifier, Cake asks at each pause whether the user has
finished (`src/domain/dictation/speech-end.ts`). Both kinds give one of three verdicts:

| Verdict    | Meaning                                                                       | Sent after the last word                         |
| ---------- | ----------------------------------------------------------------------------- | ------------------------------------------------ |
| Finished   | A complete request, question or answer. For a classifier, at least 70%        | 1 second, or the normal pause if that is shorter |
| Unsure     | A complete statement, such as an observation, or a lone filler                | The normal pause                                 |
| Unfinished | The last sentence breaks off, or the user is still thinking or announces more | Never by itself                                  |

- A complete statement waits for the normal pause because people often say several in a row. After
  1 second, Cake would cut in between two of them.
- A classifier's turn is held whenever "unfinished" has the highest score. Holding only from a
  higher score, such as 80%, sends more broken-off sentences, far more with some models.
- If "finished" has the highest score but less than 70%, the runner-up decides: the turn is held if
  "unfinished" scores higher than "unsure", and otherwise sent after the normal pause.
- The model gets the user's words with the end of the reply that they heard last
  (`heardReply`), as far as it was spoken. That can be a background report, but only once it was
  spoken. Before anything was spoken, it is the last answer in the chat, without background work. An
  unrelated reply makes complete sentences look unfinished.
- The question goes out after the first quiet piece of 256 ms. Before that, `flush` makes the
  recognizer read everything heard so far, because its running text can lack the last word. On the web,
  `voiceMode.recognize` sends the same flag to the Mac. Only the last chunk of a catch-up request
  needs this extra pass.
- A late verdict still counts until the turn is sent. When speech goes on, the verdict is void and
  its request is canceled. In a widget, `finishedTalking` uses the same verdict, and drawing can
  still put off the turn.
- An unfinished sentence stays in the composer. After the normal pause, but not before 3 seconds,
  Cake starts waiting: **Not finished yet?** shows above the composer, or as the status in the toolbar
  of a widget that has joined. A soft sound (`waiting-sound.ts`) plays once at that moment,
  unless the user is muted or the agent speaks. It has no setting.
- The waiting ends with the next words, which join the same message, with **Send now**, and when the
  user sends or clears the message by hand. Noise without words does not end it. The next pause asks
  about everything the user has said for the message, but not about what they typed.
- Reports from background work are not spoken into the waiting.
- Without an answer before the normal pause ends, that pause ends as if the model were off. After
  three failures in a row, `SpeechEndHealth` asks no more for a minute, and then one pause tries
  again. A notice says why, once for each stretch of failures, and Settings says it too.

## Sending or clearing unsent words

**Send now** and **Clear what you said** show while there are words that the user has said and not sent:
beside the voice controls in the chat, at the bottom right of a widget that has joined, and in the card
that Cake shows at the top while that widget is covered or scrolled away. The chat has them also while a
widget holds the words, because its message box can cover the widget. On a touch screen they stay out of
the widget's corner, which iPadOS uses to resize the window and to open a note. They work while Cake listens, in a pause, while it waits for the rest of a sentence, and while muted.

- `sendNow` notes how much sound has arrived. Once the detector has judged all of it, `closeForSend` ends
  the stretch of speech, and the message goes out when its last words are recognized. What the user says
  later is another message. The detector judges pieces of 256 ms, so a word begun right at the press
  still goes with the first one.
- `clearUnsent` also drops sound that is not judged or recognized yet, so nothing comes back later. Voice
  mode stays on, and so does the mute. In the composer, typed text stays, and so does a spoken stretch
  that the user has edited (`withoutSpoken`).
- A widget gets `onClear` and drops the marks of those words. A turn that it is still writing, or that a
  mute has stopped, is not sent.

## Taking turns with the agent

Speech doesn't interrupt the agent by default. While the agent works or speaks, Cake goes on listening and
recognizes what the user says. The words show as unsent and are kept, with their marks on a board.

- `agentsTurn` is true while the chat is busy or has a message on its way, and while the voice speaks or has
  something to say. It ends 600 ms after all of that is over. A `[[cake:ack]]` line while the work goes
  on does not end it. Work that no user message started counts as well.
- No pause is judged and nothing is sent meanwhile. A stretch of speech still ends after the usual pause, so that
  the recognizer finishes its words. At the end of the turn the pause begins anew: the
  [end-of-speech model](#the-end-of-speech-model) is asked about all the kept words, and they go out
  together with what the user adds.
- **Send now** stops the voice and sends the kept words at once. The work goes on, and the message joins it
  like every other message. The Send button of the message box does the same with kept words. **Clear what you said** drops them. **Stop answer** only silences the voice; it
  shows in the chat and in a widget's toolbar while an answer plays. In the chat, pressing the ear during
  the countdown keeps the words in the message box.
- After a mute, the kept words wait for the next spoken ones, as always.
- Findings of background work and messages that wait for silence wait for the kept words too.
- A widget's toolbar shows whose turn it is: the robot while the agent works, the speaker while it speaks, and the
  level meter when it is the user's turn. A message with a pause sign on it, beside them, means that words are kept. In the
  chat, **Sent when the agent is done** shows above the message box.

Every word is kept, however few they are, so Cake's own voice must not be among them. `withoutVoice` compares only
the words that were said while a phrase could be heard, by their times, with exactly these phrases. Words
from before and after the voice are always the user's. If at least three words are an echo, or the
sound right before them was one, the echoed words are removed, and what is left counts only if it is long enough to
be an interruption. Without an echo, what the user says stays as it is, also if it quotes the answer. Two limits
remain: one or two words over the voice that Cake is just saying are dropped, and a piece of echo that the
recognizer hears as other words is kept. Both need echo cancellation to fail or an unlucky choice of words.

**Let speech interrupt answers** turns this off: four words or a short command then stop the voice, other
words over it are dropped, and a message goes out after the pause also while the agent works. The
setting applies at once. It was on by default before, and saved settings contain every default. `interruptionsChosen`
therefore marks a choice, and without it the saved value does not count.

## Allowed voices in voice mode

Voice mode uses [the same check as dictation](dictation.md#one-check-for-every-microphone), with the
same limits and errors. Speech of other people counts as quiet: it adds no words, does not interrupt an
answer and does not start the pause before sending again.

- Time is counted in samples of sound, so the wait for a voice falls into the pause before sending.
- **Send now** and **Clear what you said** show once there are words, so later than with **Everyone**.
  Send waits for sound whose voice is not known yet. Clear drops it.
- When the microphone closes, sound whose voice is not known yet goes to recognition, which checks it again.
- An open microphone starts over when the setting changes. Sound that was not recognized by then is dropped.
- The `ended` line of the log has `otherVoicesMs`, the speech that was ignored.

## Voice mode with a widget

A widget can join voice mode, for example a drawing on which the user marks what they talk about.
There is no second mode: `ConversationModeStore` still owns the microphone, the pause, the
interruptions and the voice, and the widget takes the place of the composer (`ConversationTurns`).
`WidgetConversationStore` keeps the words of a turn and asks the widget for the message. See
[the widget SDK](../agent/widget-sdk.md#voice-mode) for what a widget gets.

- Starting from the widget turns voice mode on. If it is on already, the widget joins without
  reopening the microphone or stopping the voice. Speech goes where it began: a sentence that
  started in the chat is sent from there.
- `finishedTalking` is the one place that decides that the user has finished talking, for the
  composer and for widgets. `sendDueTurn` then waits up to 2 seconds more while the pen is down or
  was lifted less than a second ago. A longer drawing does not hold back the answer.
- The recognizer ends the last word up to half a second late, and the detector works in pieces of
  256 ms. The end of the last word is therefore never later than the beginning of the last piece with
  speech. A stroke begun in the uncertain time counts as drawn after the word, so that it stays.
- When a widget joins, Cake loads the local voice with a word that nobody hears. Otherwise the first
  answer waits 6 to 8 seconds for it.
- **Mute** in the widget's toolbar and the ear in the chat change the same state. Muting turns
  only the microphone off; the answer goes on, new answers are spoken, and the user can keep drawing. What was said before the mute is
  still recognized for the widget and waits, also through silence after **Unmute**, until the user says
  something new. Both go out as one turn, with the marks made meanwhile. Words recognized only after
  the mute don't interrupt the answer. In the chat, the words go to the composer, also those that are
  recognized after the mute, and go out with the next spoken message.
- A widget gives its marks away when it writes a turn. If a mute, a lost microphone or a lost connection
  stops that turn, `WidgetConversationStore` keeps what the widget wrote (`unsentTurns`) and asks it only
  for the words said later. `joinTurns` makes one message of both, with a new name for a picture or
  footnote that two parts call the same. **Send now** without new words sends the kept turn as it is;
  marks made after it wait for the next words. If the widget failed to write it, Cake asks again for all
  the words.
- The toolbar shows the status as an icon, with its name for screen readers and as a tooltip: starting,
  listening, muted, reconnecting, waiting for the rest of a sentence, sending, thinking or answering.
- After **Unmute** the status is Starting until the microphone is open.
- **End voice mode** in the widget's toolbar ends voice mode everywhere. If the widget closes or
  reloads, voice mode goes on in the chat. Words that no turn has taken go to the composer.
- A picture that did not change since an earlier turn is not drawn, read or uploaded again. The widget
  names it (`repeatImages`), from the pictures that the chat still shows for this conversation, and
  the message carries its [task input](../architecture/task-inputs.md) reference.
- A widget works the same in the web app and is not told where it runs.

## Voice mode on another device

While a chat is in voice mode on one device, every other window and device that shows this chat says
so above the message box, for example **Voice mode is on · iPad**, with **End**. This covers Project
Chats, Cake Chat and Project Sessions, between the Mac, the web app and a second Cake window.
Without this line, the chat is not in voice mode on another device.

Typing does not end voice mode. In a Project Chat the agent also answers typed messages as spoken
ones while it is on, whatever device they come from. In Cake Chat and Project Sessions a message
typed on another device gets a text answer, but the first device still listens and speaks.

**End** works without the device that has voice mode. Cake forgets it at once, so the next typed
message gets a text answer, and the agent's work goes on. The device closes its microphone and its
voice, keeps the unsent words and says where voice mode was ended. If it cannot be reached, it does so
when it is back.

`ChatVoicePresence` is the one record of who has voice mode: chat, device, and whether the user
talks. It is only in memory. Windows follow it with `voiceMode.observeHold`, and
`VoicePresenceStore` shows it. A device keeps it with `voiceMode.hold` and reports every 15 seconds
with `voiceMode.report`. Without a report for 90 seconds (`VOICE_LEASE_MS`), voice mode is over on
both sides, for a device that is locked, closed, asleep or offline. The time is longer than a minute
because browsers can run the timers of a hidden tab only once a minute. The device checks the time
itself, so it stays off also if Cake restarted meanwhile. A page that reloads ends its own voice mode
when it is back. A closed tab is noticed only after the 90 seconds.

## Voice mode in the web app

Set up the voice and recognizer on the Mac as above. On an iPad running iPadOS 26 or later, open
Cake's HTTPS address in Safari and sign in. Tap **Voice** in an existing chat or **Voice mode** on a
full-screen drawing board. Allow microphone access and wait for **Mic on** in the chat or the red
level meter on the board. Keep the page in the foreground.

The iPad records and plays sound. The Mac detects speech, recognizes words and generates the voice.
Both use `ConversationModeStore` for turn timing, interruptions and drawings. `RemoteVoiceStore`
supplies `Hearing`, `SpeechPlayback`, the voice and the settings for the browser. Recording has the
same requirements as [dictation in the web app](dictation.md#dictation-in-the-web-app).

**Listening.** `remoteHearing` compresses the microphone to Opus and sends it with `voiceMode.listen`,
which answers with one verdict of the detector for each 256 ms. `voiceMode.recognize` then names a
range of that sound and gets its words, also while the user still speaks. Both sides keep the last
minute of sound in memory. Every request names its position, so it can be repeated, and either side
can start over after a lost connection or a restart of Cake. Nothing is written to disk.
[Recordings](dictation.md#path-of-the-audio) use the same two requests and the same `SoundStream`.

**Speaking.** `voiceMode.speak` streams a phrase while the Mac still makes it. A page that lost its
connection asks for the rest of the phrase by its number of chunks. The sound is uncompressed, about
0.5 Mbit/s while Cake speaks. Playback starts 150 ms behind to bridge small delays. The page opens the
microphone before the speaker and keeps the speaker open between answers, because Safari allows
sound without another tap only in a page that records.

**Mute.** For the same reason, **Mute** doesn't close the microphone in the web app. `PageMicrophone`
pauses the recorder: the track is disabled, so the browser delivers silence, and nothing is compressed or
sent to the Mac. iPadOS goes on showing its microphone sign. **Unmute** hears again with the same
microphone, as a new stream. The microphone closes when voice mode ends, and when the connection has been
gone for 15 seconds. If a call takes it while muted, **Unmute** opens another. Before this, a mute closed the
microphone, and the iPad stopped the voice until **Unmute**: a reply in the log that was muted for 1,098 ms
has `heldMs: 1080`. On the Mac, a mute closes the microphone, which has no effect on the speaker there.

**One device at a time.** Turning voice mode on takes it from every other device of this Cake
(`voiceMode.hold`), whatever chat it was in. The other one stops listening and speaking, keeps
unsent words in its composer and says where voice mode started. A device that comes back later does
not take it back by itself. Every other device [shows who has it](#voice-mode-on-another-device).

**Settings** are those of the desktop app: its windows share pauses, thresholds, short commands and
text processing in memory with `voiceMode.share`. The discard filters go to the Mac with them, but not to
pages. Without a desktop window, defaults apply. Models and
voices can be changed only on the Mac, and the web app says so if one is missing.

| What happens                                        | What Cake does                                                                                       |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| The connection drops for 15 seconds during startup  | Cancels startup and closes the microphone. Start voice mode again after reconnecting                 |
| The connection drops briefly while listening        | Keeps the microphone open and sends the turn after reconnecting and the usual pause                  |
| The connection drops for 15 seconds while listening | Closes the microphone, says so and keeps the words. After **Unmute** they go out with the next words |
| Cake hears nothing from the iPad for 90 seconds     | Voice mode is over and does not resume. The words stay in the message box                            |
| A call, Siri or another app takes the microphone    | Opens it again with the retries above. If that fails, voice mode ends and the words stay             |
| The page is in the background or the iPad is locked | iOS gives it no microphone. Cake opens it again if the page is visible within 90 seconds             |
| The page is reloaded                                | Voice mode is over. What was not in the composer yet is lost                                         |

## Spoken answers and background work

The same response carries the spoken answer and any visual details. After Cake topic
metadata, a leading `[[cake:answer]]`, `[[cake:ack]]` or `[[cake:result]]` marks a single
spoken line. A newline ends speech, not the transcript. `[[cake:display]]` is silent.
The projector removes the prefix, not the answer. If a line break follows the marker, the first
line with text is spoken. A `result` that no background job owns answers the user directly and is
spoken as an answer. Unmarked prose still uses sentence streaming and Markdown filtering; model
adherence is not guaranteed.

A sentence is spoken as soon as it is known to be complete: when more text follows it, or when a tool
call or thinking begins after it. So a line before a tool call plays while the agent still writes the
call's arguments. The tool does not wait for the voice.

A full stop at the end of what has arrived is not enough: `3.` can become `3.5`, `index.` can become
`index.ts`, and `..` can become an ellipsis. Waiting for the next piece costs little. Claude's answers
arrive in bursts: first often a lone `[` of the voice marker, then, 0.25 to 0.55 s later in four
measured answers, a burst with the first sentence and what follows it. A short answer is then
complete. Speech was requested 3 to 19 ms after the sentence reached the window in scripted answers.

Code, tables and links are not read aloud. If nothing else is left in the last message of a
turn, Cake says "The details are in the chat." A backtick that never closes is a plain character,
and a `|` skips a line only in a real table.

An answer is new if it was requested after voice mode started. Integrations need not report that
time; then an answer is new if it follows a user message that was sent in voice mode.

Voice mode speaks only what the chat shows. A permanent chat keeps a turn that no user message
started in a row of background work, and none of it is spoken, also while it streams and also if the
agent marked a line as speech. `speechVisibility` takes this from `arrangeConversation`, which draws the
chat, so the backend sends no field for it. If the chat shows such a reply after all, because it
turns out to answer the user, it is spoken then. When a long turn pushes its own message out of the
loaded transcript, voice mode remembers whether it was the user's.

What the agent says after `messages.show-result` is in the chat, and is announced once the turn is
over: the line it marked with `[[cake:result]]` or `[[cake:answer]]`, or else the first sentence of its
last message. A silent remark after the marked line does not cancel it. A failure does.

In Project Chat, ask a quick question while a longer investigation runs. The coordinator
chooses tools as usual. A delegated session or investigation launched from an attributable
human voice turn defaults to an asynchronous reply unless explicitly overridden. Specify
the job by name to change or stop it. Reports remain in chat; the window waits for input,
foreground activity and other speech to clear before announcing a short finding.

### Order of spoken lines

The user hears the newest line. Every line has the place of its message in the conversation, and once
a line has begun, no older one begins. The rules are in `ConversationModeStore.outdated` and are the
same on the Mac and the iPad, in chats and on boards:

- **Answers.** As soon as a line of a newer answer is ready, what is left of an older answer is
  dropped. Sound that is already playing finishes its sentence. The sentences and messages of one
  answer stay in order.
- **Lead-ins.** A `[[cake:ack]]` line is skipped if the next line is ready before it begins, also while
  the voice still makes it. One that has begun finishes.
- **Results of background work** wait while the user talks, while a message is unfinished, goes out or
  is queued, and while an answer is due or plays. In the next quiet moment the newest one plays,
  unless a newer line was spoken meanwhile. The older ones that waited with it are then outdated.
  Up to eight wait, for two minutes each.

A skipped line stays in the chat. The user's next message in that chat names it to the agent, after
the playback observation, and asks to offer it at a natural break if it still matters. It starts no
turn. This covers results that were outdated, expired, pushed out, interrupted, too long, or still
waiting when voice mode ended, and answers that a newer one replaced. It does not cover lead-ins, or
an answer that the user interrupted, which the playback observation describes. The list holds the
beginnings of the last ten lines, is only in the window's memory, and goes out once: a message that is
taken back takes it along.

In Cake Chat and Project Chats, the agent offers new “Needs you” items by voice when a subject is
settled, because the user may not see the bar above the message box. It names the item, gives the
finding only if the user wants it, and clears the item once that was delivered or decided. This is
guidance in `src/services/agent/runtime/prompts/voice-attention.md`, and for Project Chat in
`voice-chat.md`, not a feature of the window: nothing is announced while the user is silent, and the
agent learns of items that Cake flagged only by listing them. Project Sessions don't get it, because
they cannot edit these to-dos.

## Project Chat in voice mode

In Project Chat, also on its drawing boards, the user talks with an agent whose system prompt is
written for a spoken conversation. It is the same chat with the same history, tools and permissions.
Project Sessions, global Cake Chat and side chats keep their prompt and get only the
[voice guidance](#runtimes).

**The prompt** is `src/services/agent/runtime/prompts/voice-chat.md`. It begins with the live
conversation, so on Claude it replaces Cake's general rules for Claude too
(`OpenSessionRequest.ownRules`). Security rules, permissions, the project scope and the rule that only
the user's words approve something are in it, in fewer words. After it come the instructions from the
settings, the project's own instructions, the skills, the work that is running, what needs the user,
and about 6,000 tokens of the latest messages instead of 2,000. If a rule changes in `cake-chat.md`,
`project.md` or `claude/instructions.ts`, check whether it belongs here as well.

**Entering and leaving compact the chat.** Each starts a [new session](../architecture/cake-storage.md),
with the reason `voice-entered` or `voice-left`.

- Voice mode that ends within a second changes nothing.
- The new session starts as soon as voice mode is on, before the user has said anything. What they say
  meanwhile waits for it and goes out first.
- If a reply runs at that moment, it stops after its current step and goes on in the new session, which
  gets what was written and done so far. Nothing runs twice.
- After voice mode the session stays until the user types. Turning voice mode off and on again therefore
  starts nothing new. Reports that arrive by themselves move on to the normal prompt after one minute.

**The user's words never queue.** If a turn runs, they join it, whoever started it. Pi and Claude read
them after the step that is running: one tool call, or the text they are writing. Nothing is stopped for
it, so no result is lost and no tool call is repeated. If the turn ends first or cannot take them, they
go out next, before everything that waits.

**Everything else waits for silence.** Reports, messages from agents and schedules, and Cake's own
updates stay in the chat's queue, also those sent as steering. They start a turn only after five seconds
in which the user says nothing, has no message on its way and waits for no answer. The user's next
message names what waits, without the results, so that the agent can offer them. The queue is saved, so
a restart loses nothing. When voice mode ends, they go out at once.

The window reports `talking`, `quiet` or `off` with `voiceMode.report`: on each change and every
15 seconds. `ConversationModeStore.hasFloor` decides it. A window that says nothing for 90 seconds
[no longer has voice mode](#voice-mode-on-another-device), so a crash holds nothing back for longer.
The rules are in `src/domain/cake-chats/chatVoice.ts`.

**Short assignments.** `<cake-voice>` gives the agent the ref of each message of the user. It passes that
ref to a worker with `messageRefs`, instead of writing the details down again.

## Runtimes

Voice mode is runtime-agnostic. It drives the conversation's ordinary composer, so spoken
input is an ordinary submission that follows that conversation's own queueing rules. Each
submission carries a response mode (`voice` or `text`); Cake adds the voice guidance
reminder only when the mode changes or compaction dropped it. It goes after the user's words in the
message, not into the system prompt, which keeps the prompt cache.

The guidance tells every agent to say in one sentence what it is about to do before its first tool
call, also a quick one, and to make the call in the same message. Later calls are not narrated unless
something meaningful changes, and an answer without tools has no such line.

An agent that has `subagents.start` is also told to make at most one quick call itself and to hand
everything longer to a subagent, so that the user can go on talking. A successful start is then
confirmed in the chat only, and a failed one aloud. Messages without a mode, such as worker reports
and other sessions' messages, keep the current one.

A voice follow-up can also carry a one-input playback observation. It counts complete
phrases and notes a partial phrase only when a playback buffer ended. Scheduled audio
alone confirms neither playback nor hearing. The observation is model context on that
submission, not editable text or an inherited preference. The
[lines that were skipped](#order-of-spoken-lines) follow it, also on a typed message after voice mode.

- **Project Sessions (plain Pi)** read the previous mode from the active Pi branch. When
  compaction drops the voice guidance, Cake puts it back right after the summary, so a run that goes
  on and messages that waited have it too.
- **Global Cake Chat and side chats** pass each message to their current session, which records its
  mode like a Project Session does. They compact by starting a new session, which gets the guidance with
  its first message, also if that is a report.
- **Project Chat** gets no guidance reminder: its session for voice mode has
  [a system prompt of its own](#project-chat-in-voice-mode). The playback observation stays.
- **Claude, Antigravity and custom integrations** get the same guidance and playback
  observation from `src/services/integrations/voice-guidance.ts`. Cake cannot read the mode from
  their transcripts, so it stores the last mode that the agent read with the session binding. A
  withdrawn or edited message does not count, and the next one repeats the guidance. So does the
  first message sent after the integration reported a compaction. A message that was already queued
  then does not. The user's own message never shows it. Cake reads and hides the voice markers in their replies.

## Speech input and text processing

Use **Speech input** settings to tune detection sensitivity and advanced send/interruption
controls. Settings label which controls apply to both dictation and voice mode. Changes
apply to the next capture: refocus a writing field or exit/re-enter voice mode. **Let speech interrupt
answers** is the exception and applies at once.

Stricter detection can reject more noise but also miss quiet speech. It is not needed against
[words that nobody said](#words-that-nobody-said). Use a closer/directional
microphone, reduce excessive input gain, or use headphones if speaker leakage triggers
capture. Browser echo cancellation is not a guarantee of full-duplex audio quality.

**Text processing** chooses local Recognition (the default) or optional Utility cleanup. See
[processing privacy and setup](dictation.md#text-processing).
Gray spoken text is provisional; typed text remains ordinary composer content.
Review important dictated instructions before sending.

The other interruption settings are hidden while **Let speech interrupt answers** is off, because they have
no effect.

## Privacy and billing

The browser sends microphone audio to the Mac over Cake's signed-in connection. Parakeet runs on
the Mac. Cake does not save microphone or playback audio to disk. Accepted text becomes normal Pi
input and follows the selected chat provider's policy. Utility cleanup may separately
send the spoken insertion to the configured utility provider and incur costs.

An end-of-speech model gets the last 1,000 characters of what was said and the last 300 of the
reply they heard last, at every pause, also when the user goes on talking. Typed text is not sent.

Speech output runs on this Mac and is offline after installation. Remote-backend desktop sessions use the viewing desktop's speech services.
The Mac buffers up to a minute per browser microphone in memory for retries. Every 30 seconds it drops
streams idle for at least two minutes. It releases a spoken phrase after 15 seconds without a listener
or when another phrase supersedes it. A headless server has no voices and offers no voice mode.

## Troubleshooting and diagnostics

Missing native engines in a slim build are expected: use a full build only when local
native speech is needed. For microphone permission and model setup, see [dictation](dictation.md).
After configuration, permission or engine failures, fix the cause and explicitly
re-enter voice mode. Normal text chat and accepted work remain available.

Cake's desktop log has a `Voice mode` line for each start, end, mute, unmute and microphone retry, for
each thing it heard, and for each reply. If it did not react to speech, look between `started` and
`ended`:

- `heard` says what became of the speech: `sent`, `kept` in the message box with a reason,
  `to-widget` if a widget that joined sends it with its next turn, `ignored` because it did not
  interrupt an answer in time, `empty` because no words were recognized, `noise` because
  [nobody said](#words-that-nobody-said) the recognized words, `cleared` because the user threw it
  away, or `stopped` because the microphone closed first. Repeated `empty` and `ignored` lines are collapsed to one a minute.
- `confidence` and `speech` in a `heard` line are the two numbers of that decision, in percent. Every
  utterance of at most three words has them, also one that was sent.
- No `heard` line means that nothing was taken for speech. The reason `agents-turn` means that the words
  [waited for the user's turn](#taking-turns-with-the-agent). `ended` has the total, `speechMs`, and the
  loudest sample, `peak`, from 0 to 1. A peak of 0 is a silent microphone.
- No `started` line means that dictation was listening, or nothing was. Dictation has
  [lines of its own](dictation.md#when-dictation-did-not-hear-you).

A reply has one outcome: `spoken`, `partly-spoken` or `silent`, with a reason unless all of
it was spoken. The reasons are in `src/contracts/speech/voice-trace.ts`. The schema accepts only
fixed words, numbers, flags and random IDs, so text, audio, paths and device names cannot get in.
When an answer was not spoken, look for its `reply` line first. Minimized background work has no such
line; the copied diagnostics list it with the decision `minimized`. A `speech-end` line is one pause
that a model was asked about: its verdict, or the reason for the normal pause, and the times from the
last sound to the question, the answer and the send. A classifier's line also has its three scores in
percent: `finished`, `unsure` and `unfinished`. `wordsChanged` says whether the final recognition, which
is what gets sent, has other words than the model was asked about. Case and punctuation don't count,
and neither does the cleanup by a utility model. It is missing if the pause was over before the final
recognition, as for a held turn.

If a reply had pauses or cut words, its `reply` line says where they came from. Each field is the
longest case in that reply, in milliseconds:

| Field          | What it shows                                                                                                                     |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `gapInsideMs`  | The sound ran out inside a sentence, which cuts words. 0 is normal. Missing if no sentence played beyond its first piece.         |
| `gapBetweenMs` | The sound ran out between two sentences. It includes waiting for the agent to write the next one. Missing with only one sentence. |
| `heldMs`       | The device stood still although sound was left, for example for a call. Nearly 0 is normal.                                       |

Cake does not pause or lower the voice while it decides whether speech is an interruption. A
confirmed one ends the reply, with the reason `interrupted`. If all three fields are small, a pause is
in the sound that the voice made, or the device lowered the sound, for example for its echo
cancellation, which Cake cannot see. The [silence around a sentence](local-speech-output.md#pauses-between-sentences)
is part of the sound, so it does not count as a gap.

A `turn` line shows where the time of one spoken turn went, from the last sound until its answer can
be heard. It is written at the first playback, or when the next turn or the end of voice mode shows
that there was none. `turn` is the message's ID, which `Session turn accepted` has too.

| Fields                                         | What they show                                                      |
| ---------------------------------------------- | ------------------------------------------------------------------- |
| `recognitionMs`, `recognizedMs`                | Final recognition began and ended.                                  |
| `askedMs`, `answeredMs`                        | The end-of-speech model. Missing if none was asked.                 |
| `endedMs`                                      | The pause was over, and the turn began to go out.                   |
| `writtenMs`                                    | The widget had its message and pictures. Missing without a widget.  |
| `dispatchedMs`, `acceptedMs`                   | The message left the window, and the chat had it.                   |
| `shownMs`, `firstTextMs`                       | The message and the first text of the answer arrived in the window. |
| `synthesisMs`, `audioMs`                       | The voice was asked for the first sound, and returned it.           |
| `playedMs`                                     | The first sound began to play.                                      |
| `pictures`, `pictureBytes`, `repeatedPictures` | New pictures, and those that went by name.                          |

All times count from the end of the last 256 ms piece that the detector took for speech. That is an
estimate, so compare differences between fields rather than the absolute values. `playedMs` is an
estimate too: the end of the first buffer minus its length. The steps overlap. Recognition runs
inside the pause, `shownMs` can come before `acceptedMs`, and the voice starts while the agent
still writes, so the differences don't add up to a total. The time to the first token of the model
is part of `acceptedMs` to `firstTextMs`, and Cake can't separate it from transport.

`firstTextMs` counts from the first text after the voice marker. Older logs, such as those
of build `523e1963b`, count from the first piece of the marker for every agent except Pi. There,
`firstTextMs` to `synthesisMs` includes up to about 0.6 s in which no words had arrived.

Use **Settings → Voice & Dictation → Copy voice diagnostics** after an attempt. Window-local
metadata is also logged under `[cake.voice]`; it records capture/playback transitions,
phrase lengths, timing and audio scheduling, not conversation text, credentials or PCM.
The report keeps 100 events and 20 turn summaries. Offsets in milliseconds use a
window-local monotonic clock per turn. Last detected speech is a VAD proxy, not the
physical end of speech. Submission to input projection includes transport and queue
delay; association is in observed input order. The first buffer end is a playback
upper bound, not the start time. Rendered duration and gaps use completed buffers
and the Web Audio clock, not a recording. Missing stages are unknown. A duration
cap or retracted barge-in is a suspicion, not a classified error. The trace clears on reload. Error details may additionally include unaccepted recognized
text, so inspect them before sharing.

Nonzero scheduled samples prove audio scheduling, not that the OS output device is audible.
Check system volume and output selection. Diagnostics do not download models, synthesize
preview audio or retry the engine. Physical microphone quality and the sound of the voice
require explicit live validation, not inference from deterministic tests.

## Tests

`widget-conversation-workflow.test.tsx` runs the rules for turns, interruptions, mute and the echo
twice: with the microphone of a desktop window, and with that of the web app and a Mac that knows only
what it was sent. It also covers words that nobody said, lost connections, a restart of Cake and a
second device. `invented-words.test.ts` has the limit between noise and quiet answers.
`voice-mode.test.ts` covers the Mac's side. Both conversation and Mac tests cover
[allowed voices](#allowed-voices-in-voice-mode), with a stand-in for the check.

The parts “talking on Pi” and “talking on Claude” of `permanent-chat-sessions.test.ts` cover
[Project Chat](#project-chat-in-voice-mode) on the real backend: the prompt, the new sessions, messages
during a turn, what waits for silence, and a restart. “look at this” covers an open drawing board.

`voice-background-turns.test.ts` runs voice mode on a chat that the real backend streams, and checks what
is spoken of a background turn. Only the microphone, the engine and the speaker are stand-ins.

`voice-mode-browser.smoke.spec.ts` holds a spoken conversation between a hidden Cake and WebKit at iPad
size, in a chat and on a board, with the real recognizer and voice. It opens no microphone and plays
nothing aloud. It prints the times from the end of speech to the message and from the first text to the
first sound, for both devices, and saves screenshots in `.visual-captures/voice-mode-browser`. It needs
macOS, both helpers in one directory outside `out/`, and both models:

```sh
helper_dir="$(mktemp -d)"
pnpm build:dictation "$helper_dir" && pnpm build:speech "$helper_dir"
pnpm build:slim
CAKE_VOICE_TEST_HELPERS="$helper_dir" CAKE_DICTATION_TEST_MODEL=/path/to/parakeet \
  CAKE_SPEECH_TEST_MODEL=/path/to/phonon/model \
  pnpm test:electron:run tests/electron/voice-mode-browser.smoke.spec.ts
```

These timings run from the last non-silent input sample to the scripted agent receiving the message,
and from its first text to the first non-silent sample scheduled in Web Audio. They exclude physical
speaker latency. The test feeds recorded synthetic speech to a simulated microphone and dispatches
pen events. It cannot verify Safari's permission prompts, acoustic echo cancellation or audio routing.

### Quick check on an iPad with Apple Pencil

1. Use the built-in speakers, not headphones. Ask for a long answer and stay quiet. Only the iPad
   should speak. The answer should finish, and no words of its own should show as unsent or go out.
2. Ask again, and say “explain the other box too” over the answer. The voice should go on, the words should
   show as not sent, and go out after the answer. Then do the same with **Send**: the voice should stop at
   once. Check that each message contains your words once, without Cake's. Mute during an answer:
   the voice should go on without a gap, and the next answer should be heard while muted.
3. On a board, say “Move this box down” and circle the box with Pencil as you say “this.” Check that
   one turn includes the mark. Mute mid-sentence, draw, unmute and finish. Check that both halves arrive.
4. Switch apps or lock and unlock, then try a call or switch Bluetooth audio. Check for one working
   microphone and speaker on return, or a clear stop notice. End voice mode and check the mic indicator.
5. Drop Wi-Fi for 15 seconds while speaking. Check that the mic turns off. Reconnect, unmute and finish
   the thought. Start voice mode on the Mac and confirm the iPad stops and explains the handoff.
