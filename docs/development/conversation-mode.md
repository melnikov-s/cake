# Conversation mode: setup and troubleshooting

Conversation mode uses the existing writable conversation in Cake desktop — a Project
Session or Cake Chat — including its model, tools and transcript. It is not a separate
conversational LLM.

## Setup and use

1. Install/select local Parakeet in **Settings → Voice & Dictation**. See
   [dictation requirements](dictation.md). Apple Silicon and macOS 14+ are required;
   models do not download automatically. Voice mode does not require the Dictation
   preference to be enabled.
2. Under **Speech output**, select either [Pocket TTS (local)](local-speech-output.md)
   and download its model, or **ElevenLabs**, supplying your own API key and selecting
   a voice. Each provider retains its speed setting; there is no automatic fallback.
3. Enter conversation mode in an existing Project Session or in Cake Chat and wait for
   capture readiness. A brand-new Cake Chat offers voice after its first typed message.
4. Speech updates the normal composer. A quiet pause after recognized speech arms
   automatic sending of the **complete composer, including typed text and attachments**.
   Resume speaking to reset the countdown, or click the ear during the countdown to
   cancel sending without clearing the draft. Busy conversations queue ordinary follow-up input.
5. Outside the countdown, the ear mutes input without stopping accepted agent work or
   speech output. The button says **Mic on** or **Mic off**. Exit voice mode to return to
   ordinary text interaction; focused-field dictation can resume if enabled.

Voice mode goes on while another app has focus: Cake keeps listening and speaks answers that
arrive. macOS shows its orange microphone dot in the menu bar meanwhile. Cake has no indicator
of its own outside its window.

## When voice mode ends by itself

These end voice mode: switching chats, starting dictation, locking the screen, sleep, closing
the drop-down Cake Chat, listening in another Cake window, and failures. The chat then shows the
reason above the composer until the user dismisses it, sends a message or enters voice mode
again. Lock and sleep come from Electron's `powerMonitor` as `voice-stop-requested`, which goes
only to this Mac's windows.

A microphone that drops out is opened again after 0.5, 1.5 and 4 seconds, with the same policy
as dictation. The voice keeps speaking and the button shows **Reconnecting microphone**. A
speech engine that sends no first audio for 60 seconds or no further audio for 15 seconds, and
playback that does not move for 15 seconds, end voice mode with an error.

A confirmed spoken interruption stops playback, not Pi/tool work. Short acknowledgments
may be ignored while the agent speaks. Interrupted answers remain readable. If recognition
then takes the words back, so that no message is sent, the next answer is spoken again. Voice mode
speaks new assistant prose rather than replaying history, code blocks or tool output.

## Spoken answers and background work

The same response carries the spoken answer and any visual details. After Cake topic
metadata, a leading `[[cake:answer]]`, `[[cake:ack]]` or `[[cake:result]]` marks a single
spoken line. A newline ends speech, not the transcript. `[[cake:display]]` is silent.
The projector removes the prefix, not the answer. If a line break follows the marker, the first
line with text is spoken. A `result` that no background job owns answers the user directly and is
spoken as an answer. Unmarked prose still uses sentence streaming and Markdown filtering; model
adherence is not guaranteed.

Code, tables and links are not read aloud. If nothing else is left in the last message of a
turn, Cake says "The details are in the chat." A backtick that never closes is a plain character,
and a `|` skips a line only in a real table.

An answer is new if it was requested after voice mode started. Integrations need not report that
time; then an answer is new if it follows a user message that was sent in voice mode.

In Project Chat, ask a quick question while a longer investigation runs. The coordinator
chooses tools as usual. A delegated session or investigation launched from an attributable
human voice turn defaults to an asynchronous reply unless explicitly overridden. Specify
the job by name to change or stop it. Reports remain in chat; the window waits for input,
foreground activity and other speech to clear before announcing a short finding. Only
the latest eight announcements wait, for up to two minutes. Switching chats or exiting
drops pending speech, not the work or its report.

## Runtimes

Voice mode is runtime-agnostic. It drives the conversation's ordinary composer, so spoken
input is an ordinary submission that follows that conversation's own queueing rules. Each
submission carries a response mode (`voice` or `text`); Cake adds the voice guidance
reminder only when the mode changes. It goes after the user's words in the message, not into the
system prompt, which keeps the prompt cache.

A voice follow-up can also carry a one-input playback observation. It counts complete
phrases and notes a partial phrase only when a playback buffer ended. Scheduled audio
alone confirms neither playback nor hearing. The observation is model context on that
submission, not editable text or an inherited preference.

- **Project Sessions (plain Pi)** read the previous mode from the active Pi branch.
- **Permanent chats** pass each message to their current session, which records its mode like
  a Project Session does. Worker reports and other sessions' messages keep the current mode
  without adding guidance.
- **Claude, Antigravity and custom integrations** get the same guidance and playback
  observation from `src/services/integrations/voice-guidance.ts`. Cake cannot read the mode from
  their transcripts, so it stores the last mode that the agent read with the session binding. A
  withdrawn or edited message does not count, and the next one repeats the guidance. The user's
  own message never shows it. Cake reads and hides the voice markers in their replies.

## Speech input and text processing

Use **Speech input** settings to tune detection sensitivity and advanced send/interruption
controls. Settings label which controls apply to both dictation and voice mode. Changes
apply to the next capture: refocus a writing field or exit/re-enter voice mode.

Stricter detection can reject more noise but also miss quiet speech. It cannot reliably
separate a hallucinated short word from a genuine short reply. Use a closer/directional
microphone, reduce excessive input gain, or use headphones if speaker leakage triggers
capture. Browser echo cancellation is not a guarantee of full-duplex audio quality.

**Text processing** chooses local Recognition (the default) or optional Utility cleanup. See
[processing privacy and setup](dictation.md#text-processing-three-exclusive-modes).
Gray spoken text is provisional; typed text remains ordinary composer content.
Review important dictated instructions before sending.

## Privacy and billing

Microphone audio and Parakeet recognition stay local. Accepted text becomes normal Pi
input and follows the selected chat provider's policy. Utility cleanup may separately
send the spoken insertion to the configured utility provider and incur costs.

Pocket TTS synthesis is offline after installation. ElevenLabs receives selected assistant
prose, not microphone audio, reasoning, tool logs or the full transcript. Retention and
quota depend on the account plan; free-tier access is not unlimited use or a commercial
license. Cake does not silently switch providers or automatically retry billed synthesis.

The ElevenLabs key is encrypted using Electron safeStorage in
`<Electron userData>/speech-output/settings.json`; insecure/unavailable encryption rejects
persistence. Remote-backend desktop sessions use the viewing desktop's speech services.
Browser/headless clients do not offer native conversation mode.

## Troubleshooting and diagnostics

Missing native engines in a slim build are expected: use a full build only when local
native speech is needed. For microphone permission and model setup, see [dictation](dictation.md).
After configuration, permission or provider failures, fix the cause and explicitly
re-enter voice mode. Normal text chat and accepted work remain available.

Cake's desktop log has a `Voice mode` line for each start, end and microphone retry, and for each
reply. A reply has one outcome: `spoken`, `partly-spoken` or `silent`, with a reason unless all of
it was spoken. The reasons are in `src/contracts/speech/voice-trace.ts`. The schema accepts only
fixed words, numbers, flags and random IDs, so text, audio, paths and device names cannot get in.
When an answer was not spoken, look for its `reply` line first.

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

For ElevenLabs synthesis failures, native main retains the latest private report at
`<Electron userData>/speech-output/last-failure.json`. It includes timing, failure reason,
validated provider request metadata and byte/chunk counts, but no key, voice ID, spoken
text, response body or audio. Check its timestamp: cancellation or a later success does
not replace an older failure. Report that file and the approximate failure time.

Nonzero scheduled samples prove audio scheduling, not that the OS output device is audible.
Check system volume and output selection. Diagnostics do not download models, synthesize
preview audio or retry a provider. Physical microphone quality and paid-provider availability
require explicit live validation, not inference from deterministic tests.
