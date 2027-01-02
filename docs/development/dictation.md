# Local dictation

A Cake text field has dictation only if it asks for it with `dictation`. Pass it when the
text goes to a model as a message or prompt: chat composers, annotation and screenshot
comments, queued and scheduled messages, answers to an agent's questions, the note to
sessions sent back from the merge queue, automation prompts, the focus of a branch summary
and a review's output prompt. Everything else has none: all of Settings, including instructions, and searches, names, paths, addresses,
numbers and keys. **Try dictation** in Settings is the exception, because it tests the
microphone. Password and other non-text input types never have it. A dialog that opens by
itself uses `dictation="click"`: it listens after a click, not when it is focused
automatically, and stops when focus leaves it. VS Code, terminals, browser pages, widgets
and OS-wide typing are not covered. It requires Apple Silicon and macOS 14+.

This page describes dictation in the desktop app. The web app listens
[the same way](#one-way-to-listen), but shows the words only when the recording ends: see
[Dictation in the web app](#dictation-in-the-web-app).

## Setup and use

1. Open **Settings → Voice & Dictation** and download Parakeet, or select an existing
   compatible **Parakeet TDT v2 Core ML** folder. It must contain
   `Preprocessor.mlmodelc`, `Encoder.mlmodelc`, `Decoder.mlmodelc`,
   `JointDecision.mlmodelc` and `parakeet_vocab.json`. MLX, ONNX, Whisper and NeMo
   weights are not interchangeable with these bundles.
2. Enable **Dictation mode**, focus a chat composer or another field with dictation, and
   wait for the speech control to finish preparing. The first Core ML load can take longer while macOS
   prepares the model. Installed users need no Python, Swift, Xcode or developer tools.
   Cake starts loading the model in the background when dictation is turned on and
   when the main window opens with dictation enabled. Focusing a field during that
   load waits for it rather than starting another. A background load failure is
   shown, with Retry, the next time a field is focused.
3. Speech appears progressively. Enter drains recognition before submission where
   the field already supports Enter-to-submit; pauses alone do not submit dictation.
   Existing multiline and slash-menu behavior remains available.
   In chat, Enter or Send stops capture immediately, even if detected speech has
   not produced its first words. **Send pending** means Cake is finishing audio
   already captured, not waiting for silence or reporting delivery. Editing the
   draft, changing its attachments or switching fields cancels that send. If
   finalization fails or takes longer than 30 seconds, nothing is sent. Review
   the visible draft and re-dictate any missing words before sending again.
4. Use the circular waveform to mute/unmute. Escape stops dictation before the field's
   usual Escape action. Muting preserves visible text; unmuting resumes at the caret.
   Mute is shared across windows, including screen-capture annotations. The capture
   overlay inherits the originating window's mute before annotation focus and then
   follows live shared mute updates; an already-observed update takes precedence
   over its initial routing snapshot.

### Allowed voices

Install Parakeet, then open **Settings → Voice & Dictation → Allowed voices**
and choose **Add voice sample**. Record **one** 2–8 second example
in a quiet room with the TV off. Speak naturally; the suggested sentence is optional.
Save to add it to **My voice**. For another speaking style or microphone distance,
add another sample. Use **Add another person** for a consenting speaker; turn on
their switch to include them in a filtered selection. Each sample can be renamed,
re-recorded or deleted independently.

- **Everyone** (default on a fresh installation) uses ordinary dictation without speaker models.
- **Only my voice** accepts a match to **any** personal sample. In older libraries only
  “My voice” was identified. Use **Mark as mine** for your other recordings.
- **Selected voices** accepts a match to your enabled group or any enabled other
  speaker. More samples can improve recall but also increase false accepts.

No enabled samples in Selected voices, a missing selected sample, preparation failure
or locked storage blocks filtered recognition. The former first-speaker opt-in starts
blocked until you choose voices or explicitly select Everyone. Changing the selection
starts a new listening round; visible text stays and old pending audio is dropped.
Dictation commands, including spoken send, use the same filtered recognition.
The setting applies to dictation, recordings and voice mode, on the Mac and in the web app. One check
does it for all of them, with the same limits: see [One check for every microphone](#one-check-for-every-microphone).

This is not authentication. Similar voices, replayed recordings, TV speech and
imperfect separation may still produce text or trigger commands. Review the draft
and leave spoken send off when testing. About one in four short answers, whispers and overlapping
speech may be missed. Test with TV on **after** recording your example.

Recognition re-decodes a bounded recent-audio window with fresh decoder state.
Recent words and punctuation can change as more speech arrives, including across
thinking pauses. Older words settle after two matching hypotheses and at least six
seconds of following audio. A fourteen-second audio budget forces old text to settle
if agreement never arrives, retaining two seconds of left context and a revisable
recent tail. An empty endpoint decode does not erase the last recognized text.
Audio stays in memory.

A pause of 1.5 seconds ends an utterance, as in voice mode, so a noise after it is judged by itself and
[dropped](conversation-mode.md#words-that-nobody-said) however much was said before. The text before the
pause can still change: the next utterance names the last one that had words (`continues`), and the helper
recognizes it with the audio of that one. Its reply holds its own words and, as `earlier`, the text before
it. If the helper restarted in the pause, `earlier` is missing and the text stays as it is. The helper
keeps the last two finished utterances that are `resumable`, until an utterance that continues none.

Focusing a field chooses the destination. Dictation then stays with that field until
an explicit end: Escape, mute, disabling dictation, sending, focusing another dictation
field, leaving the chat (the field unmounts), starting voice mode or changing the speech
model. Except in the click-to-start dialogs above, losing focus never stops or pauses it,
before or after speech: clicking elsewhere in Cake, another app, the desktop, Browser Mode
or the VS Code panel keeps writing into the same field. A field without dictation never
receives the words: typing in it leaves dictation running where it was. Escape only reaches Cake while Cake has keyboard
focus. Typing or moving the caret in the dictating field seals the current spoken span; late
recognition must not replace manually edited text.
The recognition model stays warm while dictation is enabled. The microphone and
audio worklet are reused across field/chat switches with a gap of up to 500 ms;
audio during that gap and queued audio from the old field are discarded. Longer
idle gaps, muting, disabling dictation and stopping release the microphone.
[Voice mode](conversation-mode.md) uses the same recognizer but submits the
normal composer and can speak replies. It temporarily suppresses dictation in its
composer without changing the Dictation preference.

On macOS, microphone denial can be repaired in **System Settings → Privacy & Security
→ Microphone**, then by toggling dictation off/on. Restoring the enabled preference
does not restore a recording: capture prepares only in an eligible focused field.

### One way to listen

Dictation, voice mode and recordings listen with the same code. Change it there, not in one of them:

- [`Hearing`](../../src/renderer/speech/hearing.ts) prepares the model and the voices, opens the
  microphone, says for each frame of 256 ms whether somebody speaks, and turns sound into words.
  `desktopHearing` does it in a window, `remoteHearing` in the web app.
- [`SoundStream`](../../src/renderer/speech/sound-stream.ts) is the one way for sound from a page of the
  web app to the Mac, with `voiceMode.listen` and `voiceMode.recognize`. It survives a lost connection and a
  restart of Cake.
- [`SpeechStart`](../../src/renderer/speech/speech-start.ts) decides when an utterance begins, and how much
  sound from before it belongs to it. `readyToRecognize` says when new sound is worth a request: after one
  frame until there are words, then after three. Voice mode waits for three from the start while Cake itself
  speaks, because the first bit of an echo can read like a command.
- [`Stretches`](../../src/renderer/speech/stretches.ts) cuts dictation and recordings after 1.5 seconds of
  quiet, goes on from the earlier utterance and joins their words to one text.
- `ParakeetWorker.transcribe` is the one way from sound to words.

What differs has a reason:

- Voice mode ends an utterance after **Pause before automatic send**, because its end sends the message. In
  dictation and recordings the end sends nothing, the words stay in the text, and the next utterance can
  still correct them.
- Only voice mode removes Cake's own voice, because Cake speaks only there.
- Only dictation in a desktop window has a spoken submit phrase. Voice mode sends after a pause anyway.
- A recording keeps all its sound until it is over, so **Try again** is possible and nobody has to wait
  for the Mac while talking. Dictation and voice mode fail after 8 seconds without an answer in a desktop
  window, and after 60 seconds of sound in the web app.
- Pages have [their own recognizer process](#path-of-the-audio).

### One check for every microphone

Dictation, recordings and voice mode use the same check, in a desktop window and in the web app.

- **Before listening**, `DictationStore.prepareRecognition` reads the encrypted list and prepares the
  model for the voices. For the web app, `PageSpeechEngine.allowedVoices` does both on the Mac, from the
  Mac's own list, whatever the page asks for.
- **While listening**, `detectVoices` in the native helper reports speech only for an allowed voice. Quiet
  is known at once. Speech waits until its voice is known, usually 0.8 to 1.6 seconds and up to 5.6 when
  voices overlap. `openSpeechCapture` and the recordings of a desktop window keep these pieces in order, and
  `VoiceModeLive` does for the web app.
- **Before reading words**, recognition with a `speakerRoundId` turns other voices into silence.

`VoiceFollower` decides in both places. It compares 1.6 seconds at a time, of which a word such as
“yes” fills a third. `ShortWord` therefore finds a single word with 400 ms of quiet on both sides, and
compares it cut out, with a lower limit of its own.

After a change in any window, `voicesRevision` in the dictation state makes the others read the list again.
Dictation and voice mode then start over. A recording in the web app is recognized again from its beginning,
because each answer to `voiceMode.listen` names the voices that count (`voices`). If the
list can't be read, allows nobody, or the check fails, listening stops with an error that says so. It never
goes on with everyone instead.

Measured with public recordings (LibriSpeech and Speech Commands), one sample per person, and a pause of
3 seconds as in voice mode. No real room or second microphone was part of it:

| Case                                                | Everyone   | Only the speaker |
| --------------------------------------------------- | ---------- | ---------------- |
| One sentence, from its end until the turn is over   | 3.0 s      | 3.0 s            |
| From the start of speech to its first words, median | 0.6 s      | 1.8 s            |
| Slowest tenth of that                               | 0.8 s      | 2.9 s            |
| Words of the speaker, alone                         | 607 of 616 | 595 of 616       |
| Somebody else talks on afterwards: their words      | 884        | 24               |
| The same: until the turn is over, median            | 11.1 s     | 7.0 s            |
| Both equally loud: words of the speaker             | 277 of 616 | 482 of 616       |
| Both equally loud: words of the other               | 177        | 4                |
| Only somebody else talks: turns begun               | 40 of 40   | 0 of 40          |

A single “yes”, “stop” or “no” of 144 people:

| Who says it                                           | Dictation        | Voice mode       |
| ----------------------------------------------------- | ---------------- | ---------------- |
| The speaker: kept, of those that Everyone reads right | 173 of 235 (74%) | 178 of 235 (76%) |
| Somebody else: let in, of all such words              | 8 of 303 (3%)    | 8 of 303 (3%)    |

The check lets nearly the same words through in both. They differ only in the pause that ends an utterance.
Before `ShortWord`, voice mode kept 53% and let in 1%. A short answer shows about 1.2 seconds after its end.
With **Everyone** it usually shows while the word still sounds.

A sample from another microphone makes short answers worse. When somebody else goes on right after the
user, the check needs a few seconds to notice, and the end of the turn waits for that.

### When dictation did not hear you

The desktop log has two `Dictation step` lines for each time the microphone was open.
`start-requested` says why it opened. `ended` says what closed it, for example `muted`, `stopped`
(Escape), `finished` (sending) or `voice-mode`, and how long it listened. Its `speechMs` is how much was
taken for speech, `peak` is the loudest sample from 0 to 1, and `recognized` says whether it became
words. An attempt that never opened the microphone ends with `cancelled` or `failed` instead. No words
are logged.

## Model installation and attribution

Model selection is stored in `<Electron userData>/dictation/settings.json`; managed
Parakeet data lives in its `model/` subdirectory. Downloads require explicit action,
support cancellation and verify every pinned file before publishing an installation.
Removal affects Cake's managed recognition data, not external folders or the bundled
engine.

Use the checked-in manifests for exact versions, sizes and checksums:

- [Parakeet manifest](../../src/services/dictation/parakeet-coreml-manifest.json):
  [NVIDIA Parakeet](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v2),
  [Core ML conversion by FluidInference](https://huggingface.co/FluidInference/parakeet-tdt-0.6b-v2-coreml),
  CC BY 4.0. Cake does not modify the published weights.
- [Bundled detector manifest](../../native/dictation/vad-manifest.json): Silero VAD,
  Core ML conversion by FluidInference, MIT licensed. Detector data and license ship
  with the helper; users do not install it separately.
- [Native package](../../native/dictation/Package.swift) and its checked-in resolution
  pin FluidAudio. Its Apache-2.0 license and third-party notices accompany the helper.
- [Bundled speaker manifest](../../native/dictation/speaker-manifest.json):
  FluidInference Core ML conversions of [pyannote segmentation 3.0](https://huggingface.co/pyannote/segmentation-3.0)
  (CNRS, MIT) and [WeSpeaker ResNet34-LM](https://huggingface.co/pyannote/wespeaker-voxceleb-resnet34-LM)
  (CC BY 4.0), about 13.8 MB total. Cake ships the unmodified conversions with
  FluidInference's `NOTICE.md` and `LICENSE`. The manifest pins and verifies each file.
- [Separator notice](../../native/dictation/Separator-NOTICE.txt): Joris Cosentino’s
  [Conv-TasNet Libri2Mix sep_clean 16 kHz](https://huggingface.co/JorisCos/ConvTasNet_Libri2Mix_sepclean_16k),
  adapted to fixed-shape Core ML under CC BY-SA 4.0. The upstream notice says
  BY-SA 3.0 and metadata says 4.0; section 4(b) of 3.0 allows adaptations under
  a later version with the same license elements. Keep the attribution and
  license with the separate model. The build verifies the checkpoint before
  [conversion](../../native/dictation/convert-separator.py). Neither Python nor the
  original checkpoint ships. No experimental VoiceFilter weights are used.

Recognition, enrollment and filtering run offline. The helper checks enrollment
for sustained speech, overlap and multiple predicted speakers; this cannot tell
a lone TV presenter from a person speaking to the mic. The native process returns
only a normalized 256-value WeSpeaker embedding. The main process encrypts names,
IDs, personal sample membership, embeddings and the allowed selection together with
Electron safeStorage in `<userData>/dictation/voices.enc` (mode 0600). Quit waits for
pending changes. The encrypted selection takes precedence over window snapshots.
An older library without a restrictive snapshot starts paused until the user chooses
a policy. A failed read blocks listening. The next start reads it again.
No enrollment audio is saved to disk, uploaded or logged. Optional utility cleanup
and submission are separate provider operations on accepted text.

While voices are filtered, the models only decide who is talking. As long as an allowed
voice leads, its original audio reaches recognition unchanged, because rebuilt audio costs
words. [`VoiceFollower`](../../native/dictation/Sources/DictationProtocol/VoiceFollower.swift)
decides for every 800 ms of input:

- **Compare.** The newest 1.6 seconds are compared with each enabled reference once per 800 ms,
  so two comparisons cover each block. Silence is not compared.
- **Start.** The first match, or one after ten seconds without the voice, needs a mean cosine of
  0.45, or 0.30 now together with 0.48 over 3.2 seconds. Later ones need 0.40. Audio from up to
  four seconds before a match is recognized with it if it scored 0.30, or 0.17 right beside it, so
  the first words are not lost.
- **While talking.** A short dip or a quiet edge beside a confirmed block is kept, but two weak
  blocks in a row close it. Original audio keeps another 200 ms on both sides.
- **Overlap.** Below 0.60 the segmentation model looks for two people talking at once. Only then,
  or if the match is unclear, Conv-TasNet separates the block. The allowed voice's own track is
  used if the other one is louder than −6 dB beside it, otherwise the original. Until the voice
  was heard, one separated match can be chance; it takes two within four seconds.
- **Everybody else** becomes silence.

A block is settled 800 ms after its end. Until then it is recognized as provisional audio if the
newest comparison fits, so words appear about as early as without a filter. If the block turns
out to be somebody else, the next result removes its words again.

The recognizer reads the recent audio again with every request and sometimes skips a phrase it had
already recognized, mostly beside a pause or another voice. In filtered rounds
`RollingTranscript` puts a phrase of three or more words back unless other words were heard in
its place. After a fragment of a word the recognizer can also hear nothing in the whole rest of the
window. If 800 ms of approved speech have no words, the helper reads that part again by itself.

An isolated 200–450 ms burst with quiet on both sides uses 0.30, which can admit more false
positives on short words. These are empirical thresholds from public voices in simulated rooms, not
probabilities. A voice that resembles an allowed one can pass, and a few words of another person
can remain where turns meet or in pauses over a quieter voice. Three or more talkers, music, room acoustics and changing
microphones can defeat the separation.
The eight-second capture backlog still fails visibly rather than bypassing the
filter. See the [room comparison](../../tools/dictation-experiment/room.md) and the
[replay methodology and limitations](../../tools/dictation-experiment/README.md).

## Native build and distribution

**Use `pnpm build:slim` for ordinary non-native agent work, UI tests and screenshots.**
It neither invokes Swift nor probes its toolchain/downloads native assets, and removes
native output from a preceding full build. Local Swift engines are unavailable in
slim output; startup never compiles them. `pnpm build:start:slim` launches that build.

Full native source builds on Apple Silicon require Swift 6.2+ (Command Line Tools)
and [uv](https://docs.astral.sh/uv/) for build-time conversion of the separator.
On a cache miss, uv obtains Python 3.12, PyTorch, NumPy and coremltools. This is a build-machine requirement, not an installed-app requirement.

```sh
pnpm build:dictation  # recognition helper only
pnpm build:speech    # speech-output helper only
pnpm build           # full application including native engines
```

The [native build scripts](../../scripts/build-dictation.mjs) resolve pinned packages,
build release helpers and stage executables, resource bundles, detector data and
license notices under `out/main/native`. Native build dependencies/assets may be
fetched during building, not installed-app startup or recognition.

Both helpers use [the shared native cache](../../scripts/native-build-cache.mjs)
under `$CAKE_HOME/cache/native-builds/v1` (default `~/.cake/cache/native-builds/v1`).
`CAKE_NATIVE_CACHE` overrides the location. Content keys include native source,
dependency resolution, packaging scripts, manifests/licenses and toolchain/platform
inputs, not the checkout path. Identical inputs across worktrees reuse a complete
bundle. Changes to TypeScript or source timestamps alone do not rebuild Swift.

Per-key locks serialize builds and restaging. Failed builds do not replace successful
bundles. An abandoned lock reports its path: stop remaining native builds before
removing it. Never symlink mutable Swift `.build` trees across source revisions.
Deleting `out/` only restages a valid cached bundle.

Use `CAKE_NATIVE_REBUILD=1 pnpm build` only for deliberate native verification that
must bypass the bundle cache. SwiftPM still uses keyed incremental scratch. A bypass
is also needed after manually changing dependency checkouts, normally immutable inputs.

Distribution must preserve native helpers/resources outside ASAR and sign/notarize
them with Cake. Local helpers need only Apple system frameworks at runtime. No
additional punctuation model, tokenizer or ONNX Runtime is installed.
A missing helper is an application repair/build-mode issue, not a reason to install
a toolchain on the user's machine.

## Talking while drawing on a screenshot

**Talk & Draw** records speech while the user draws. By default, ⇧⌘9 captures the display under
the pointer and starts recording with the freehand pen selected. Only the editor moves to a
Sidecar iPad (identified by its display name) or another external display. Turn off automatic
placement in **Settings → Screen Capture** to stay on the captured display. ⇧⌘8 opens the
ordinary editor, where **Talk & Draw** starts recording in place.

Recording works with dictation off
or muted and changes neither. It needs the installed recognition model and follows the allowed
voices, microphone and **Text processing** settings. Without a model it says so, and notes per
mark work as before.

Widgets record with the same store, in the desktop app and in the web app. See
[one interface for widgets](#one-interface-for-widgets) and [views of widgets](../architecture/s4-artifact-protocol.md#buttons-dictation-and-messages-of-a-view).

- `CaptureRecordingStore` keeps the sound in memory until it is recognized, so the microphone never
  waits for the engine. Each stretch between two pauses is recognized by itself, as in dictation. After an engine failure it reads the audio again once by itself, and then on
  **Try again**. A recording stops after 10 minutes, and **Record more** continues the same timeline.
- `dictation.transcribe` returns each word with its start and end in the audio that was sent.
  The native gate drops silence, so `SpeechTimeline` maps the recognizer's positions back. The
  recognizer stretches a first word over the quiet audio before it, so that word starts where the
  voice does. Measured on generated speech (3 voices, 40 runs), 90 % of word starts are within
  0.18 s and all are within 0.5 s.
- `AudioClock` moves those times to the clock of the pointer events, using the least delayed audio
  packets.
- Freehand strokes at most 1 second and 40 units apart are one mark (`captureMarks`). A mark stands
  between the words spoken when its drawing began (`layoutNarration`). Between two sentences it joins
  the nearer one. Review shows the times; the attached transcript uses just the mark numbers,
  as in “Move this [2] over here [3].” Each close-up shows only its own ink under **Mark N**.
- Cleanup may reword a sentence. `retimeWords` aligns the result with the recognized words, so marks
  stay with them. When a message is cleaned up on sending, `keepsCaptureMarks` rejects a rewrite that
  drops or moves a mark.

After **Stop** the user sees each mark in the words and can move or delete it. **Attach & next**
during a recording attaches at once, and the next screenshot starts to record by itself. If
recognition failed, it shows the problem first instead of attaching.

## One interface for widgets

A widget asks Cake for dictation and gets words with times. It cannot tell where it runs, and the
[SDK](../agent/widget-sdk.md#dictation) offers nothing to tell it by. Do not add a device check to a
widget, a template or the SDK. Cake decides in one place, `RootStore.speechCaptureSource`:

| Window      | Source                                                                                |
| ----------- | ------------------------------------------------------------------------------------- |
| Desktop app | [`desktop-speech-capture.ts`](../../src/renderer/dictation/desktop-speech-capture.ts) |
| Web app     | [`browser-speech-capture.ts`](../../src/renderer/dictation/browser-speech-capture.ts) |

In both, words arrive while the user talks.

`CaptureRecordingStore` owns everything that a widget can notice: phases, pause and resume, the
clock, the limit of 10 minutes, errors and retry. A
[`SpeechCaptureSource`](../../src/renderer/dictation/speech-capture-source.ts) only opens the
microphone and turns sound into words.

- The web app records with the same `opus-recorder.ts` and
  [`RecordedSpeech`](../../src/renderer/dictation/recorded-speech.ts) as the message box. Both windows ask for
  word times with `wordTimes`.
- The recorder says when the sound of each packet reached the page, before compression delays it.
  `AudioClock` uses that, so words and pointer events share one clock, also after a pause.
- If a call or another app takes the microphone, the recording pauses and a notification says why.
  Time in which the page was asleep is not recording time. The user continues with the widget's own
  button.
- `stop()` fails after 15 seconds without a connection. The sound stays, and the next click on the
  widget's button tries again.
- One thing on a page listens at a time. A widget pauses a recording of the message box. The message
  box stops a recording of a widget, whose words still arrive.
- The user starts a recording on Cake's toolbar, which belongs to Cake's own page, so the frame needs
  no microphone permission. The click reaches the widget and comes back as messages. WebKit passes a
  user's tap on [with a message](https://github.com/WebKit/WebKit/blob/main/Source/WebCore/page/LocalDOMWindow.cpp)
  and asks for one only [after a refusal](https://github.com/WebKit/WebKit/blob/main/Source/WebKit/UIProcess/UserMediaPermissionRequestManagerProxy.cpp).
- A reload of the page loses the recording.

## Text processing

**Settings → Voice & Dictation → Text processing** applies to dictation outside chat, to
voice mode, to capture notes and to all recordings, also in the web app:

- **Recognition (default):** use Parakeet's local, revisable recognition directly,
  including its punctuation and capitalization. No provider or second text model.
- **Utility cleanup:** use only the configured utility model. Without one, or on
  processing failure, retain raw recognition rather than substituting the chat model.
  Only the current spoken insertion goes to the provider—not typed prefixes, project
  files, previous messages or microphone audio. Provider retention and billing apply.

The editable **Utility cleanup prompt** and **Reset** control the cleanup guidance.
The default preserves meaning, uncertainty, negations and technical identifiers while
cleaning punctuation, filler, stutters and nearby spoken corrections. A model prompt
cannot guarantee semantic fidelity; review important instructions before submission.

The chat composer always inserts text as recognized, in the desktop app and in the web app.
Chat messages have their own setting, **Instructions & prompts → Post-process prompts on send**.
It cleans the whole message and its comments with the utility model when they are sent, and uses
the latest messages and the project's names to correct misheard words. **Message cleanup** is its
prompt. While the setting is on, comment fields and capture notes insert plain recognition, so that
one text is not cleaned twice. **Show original** on a cleaned message shows what was said.
Other dictation fields and standalone voice mode clean up automatically.
Recognition itself can still revise recent text in either mode.

Tune shared speech detection in **Speech input** settings; capture changes take effect
on refocus or voice-mode re-entry. For microphone noise, output and diagnostic guidance,
see [voice mode](conversation-mode.md#troubleshooting-and-diagnostics).

## Discard filters

`withoutDiscarded` drops a finished utterance that has no other words than a filter. It runs on the Mac
beside the check for [words that nobody said](conversation-mode.md#words-that-nobody-said), in
`ParakeetWorker.transcribe`, so it applies to dictation, recordings and voice mode on every device. A
desktop window sends its filters with each request. Pages don't get them: the window tells them to the Mac
with `voiceMode.share`. In a field, the draft and selection from before the speech come back.

## Dictation in the web app

The iOS keyboard covers half of the screen while it dictates. In the web app a person reads the
chat while talking: the phone records without a keyboard, and the Mac transcribes.

The microphone button of a field starts a recording, and focusing the field never does. Widgets
record [through their own interface](#one-interface-for-widgets). The button comes with the composer, which a chat shows once
its messages are there, and works as soon as the page shows it. The page may learn only later that the Mac
can't transcribe, and then ends the recording. While it runs, a bar takes the place of the composer's controls: the recorded time, cancel, the level of the
microphone, **Add text to message** and **Transcribe and send**. Nothing
opens the keyboard except a tap on the text. The bar doesn't show the words that are already known.

The recording belongs to the field it started in. Another chat shows a red microphone that leads
back. Its text goes after the existing draft, and attachments stay. If no speech was heard,
nothing is sent. If the chat is gone, the text appears in a notice with a Copy button.

### Path of the audio

1. [`opus-recorder.ts`](../../src/renderer/dictation/opus-recorder.ts) opens the microphone in the
   tap, reads 16 kHz mono through the dictation worklet and compresses it with WebCodecs
   `AudioEncoder` to Opus: 20 kbit/s in packets of 20 ms.
2. [`RecordedDictationStore`](../../src/renderer/stores/RecordedDictationStore.ts) owns the
   recording of a field. Its
   [`RecordedSpeech`](../../src/renderer/dictation/recorded-speech.ts) keeps every packet in
   memory until the recording ends, and passes them to a `SoundStream`, which sends them with
   `voiceMode.listen` as in [voice mode](conversation-mode.md#voice-mode-in-the-web-app). The answer
   says for each frame whether somebody speaks.
3. `Stretches` asks for the words of each utterance with `voiceMode.recognize` while the person still
   talks, so the end of a recording only needs the last ones.
4. The Mac keeps the last minute of sound. After a time without a connection there is more, so the
   stream gets at most 50 seconds from the oldest sound that has no final words. An utterance without a
   pause ends after 36 seconds, so that it fits.
5. The native helper decodes Opus in memory with `AVAudioConverter`. No audio is written to disk
   on either side.

While the model loads, `voiceMode.listen` answers every three seconds with `waitingFor: "model"`, and the
page says so and sends no sound yet. If Cake restarted, the Mac asks for the sound again. After a failure,
**Try again** starts at the first sound without final words, and keeps the words before it.

Pages have their own helper process (`PageSpeechEngine`), which recordings share with
[voice mode in the web app](conversation-mode.md#voice-mode-in-the-web-app). Desktop dictation keeps one utterance per process and
kills it to stop, so sharing it would mix or cancel text. The phone never reads or changes
`captureOwner`, mute or the enabled preference, and works with desktop dictation off. The second
process takes about 50 MB of memory. It starts when a page of the web app opens, because macOS
sometimes needs more than a minute to load a model that usually loads in a second. It closes 30
minutes after the last page is gone.

The custom vocabulary, **Allowed voices** and the speech-detection tuning of the desktop app apply. A
change of the allowed voices during a recording starts its recognition again from the beginning, so that
words of somebody who is no longer allowed don't stay. [Discard filters](#discard-filters) and
[Text processing](#text-processing) apply too, as in the desktop app. The spoken submit phrase
belongs to dictation in a desktop window.

`RecordingTarget` is all the recorder knows about a field: an ID, how to insert text, how to send,
and a signal for when the field is gone. A field other than a chat supplies its own.

A form must not read or close a field while words for it are on their way.
[`useFormRecording`](../../src/renderer/components/form-recording.tsx) does this for every form with
a dictation field, annotations included. `submit` waits for `RecordedDictationStore.finishFor`, and
the form stays open if the text does not come or no speech was heard. `leave` asks before a
recording is dropped. In the desktop app, both act at once. The form gives `owner` to its field as
`data-dictation-submission-owner`. A field that goes away in another way, for example because the
person opens another chat, shows its words in a notice with a Copy button.

### Problems

| What happens                                                                                     | What Cake does                                                    |
| ------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------- |
| The Mac has no model, no speech engine or no Apple silicon, or Cake runs without the desktop app | A tap on the microphone says so. Nothing is recorded.             |
| The browser cannot record: plain HTTP, or iOS before 26                                          | The same                                                          |
| The microphone is refused, missing or does not start                                             | Says so. Nothing in starting or stopping it can wait forever      |
| The model still loads                                                                            | Recording starts at once and the Mac catches up                   |
| The model does not load within two minutes                                                       | Says so, keeps the recording and offers Try again                 |
| The Mac does not answer although the connection works                                            | Says so after six seconds. After 45 it offers Try again           |
| The connection is lost                                                                           | Recording goes on in memory and is sent afterwards                |
| A call, a locked screen or another app takes the microphone                                      | Pauses, keeps the audio and offers Resume, Add and Send           |
| A widget starts to record                                                                        | The same                                                          |
| The engine fails                                                                                 | Starts over once from the audio on the Mac, then offers Try again |
| The message cannot be sent                                                                       | The text stays in the message box                                 |
| The page is reloaded or iOS removes it from memory                                               | The recording is lost. The chat says so afterwards.               |

The microphone is at the left of the toolbar, directly after the controls of voice mode. The bar
starts with the recorded time, so a second tap on the microphone reaches no button. **Add text to
message** and **Transcribe and send** also need half a second of sound.

A recording ends at 20 minutes. The Mac takes at most ten seconds per request. Only signed-in clients
reach `voiceMode.*` and `recordedDictation.*`. The `dictation.*` operations, which install models and change voices, stay
on the desktop connection.

When a recording ends, Cake logs `Phone dictation` with its outcome, length, bytes, requests,
reconnects, interruptions, failures, the time from the tap to the text and what that wait was for.
The page counts them and sends them with `recordedDictation.report`.
`Phone dictation engine ready` has the load time. Neither contains audio, text or the chat.

### What iOS provides

- `AudioEncoder` exists since [Safari 26.0](https://developer.apple.com/documentation/safari-release-notes/safari-26-release-notes).
  Cake asks for iOS 26 instead of supporting a second way to record for older versions.
- The microphone needs a tap and HTTPS. A page that is recording may start an `AudioContext`
  without another tap, so the microphone opens first. iOS can ask for permission again.
- The Screen Wake Lock keeps the phone from locking while it records. In Home Screen apps it works
  from iOS 18.4 ([WebKit bug 254545](https://bugs.webkit.org/show_bug.cgi?id=254545)).
- A muted track, an ended track or three seconds without samples count as an interruption.

### Tests

`recorded-dictation-workflow.test.tsx` runs recordings in the app against a stand-in for the Mac that keeps a
minute of sound like the real one (`listeningMac`): lost connections, a restart of Cake, a microphone that
another app takes, other allowed voices and **Try again**. `voice-mode.test.ts` covers the Mac's side.

`tests/integration/phone-dictation.test.ts` drives the built web app (`pnpm build:browser`) at phone
size with a sound file as the microphone, real compression and a lost connection. A scripted
helper counts the packets. The same page also runs in Playwright's WebKit, if it is installed, with
taps, a Mac that stops answering, a slow model and audio that never starts, and at iPad size with a
widget that records, pauses and loses the microphone. At both sizes one tap in the chat opens the widget full screen and
starts its recording. With the two variables
from [Opt-in native verification](#opt-in-native-verification) it also runs a short recording in
WebKit and 30-second and 3-minute recordings through the real helper and model while desktop dictation transcribes, and prints the
bytes per minute and the time from Send to the text. `pnpm visual:capture browser-phone-dictation`
shows every state.

With the same two variables it also marks moments in that widget while a voice speaks, and compares the time of each
word with the moment its sound played. Playwright's WebKit cannot open a real microphone or be put in the background, so those need an
iPad.

## Opt-in native verification

Run protocol tests without a physical microphone:

```sh
pnpm test:dictation:native
```

To exercise the real helper and Core ML model, provide an existing compatible Parakeet
model. Stage the helper outside `out/`: integration setup replaces `out/` with a slim build.

```sh
helper_dir="$(mktemp -d)"
pnpm validation:run -- node scripts/build-dictation.mjs "$helper_dir"
CAKE_DICTATION_TEST_HELPER="$helper_dir/cake-dictation" \
  CAKE_DICTATION_TEST_MODEL=/absolute/path/to/model \
  pnpm test:integration tests/integration/dictation-native.test.ts
```

To also test labeled real speech, set `CAKE_DICTATION_TEST_LIBRISPEECH` to the
`LibriSpeech/test-clean` directory from the [OpenSLR LibriSpeech release](https://www.openslr.org/12/)
(CC BY 4.0, read aloud by LibriVox volunteers). These opt-in tests never open the
microphone. With the same environment variables and a current slim build,
run `pnpm test:electron:run tests/electron/dictation-recorded.smoke.spec.ts`
for the isolated virtual-microphone fixture.

Follow [Electron testing](electron-testing.md) for compiled output and hidden-window
rules. Recorded fixtures and controlled tests do not validate physical-microphone
quality, false accepts across arbitrary voices, or recognition accuracy in a noisy room.
