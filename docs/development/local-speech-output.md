# Local speech output

Cake can speak on this Mac for [voice mode](conversation-mode.md) and read-aloud
widgets. In voice mode the [web app](conversation-mode.md#voice-mode-in-the-web-app) plays the
same voice; read-aloud widgets speak only in the desktop app. It needs Apple Silicon and macOS 14 or later. Installed users need no Python,
Swift or Xcode.

| Mac                | Engine     | Voices                        | Model                                                        |
| ------------------ | ---------- | ----------------------------- | ------------------------------------------------------------ |
| macOS 15 and later | Phonon 31M | 37 English, Everly by default | [134 MB](../../src/services/speech/phonon-manifest.json)     |
| macOS 14           | Pocket TTS | Alba, English                 | [370 MB](../../src/services/speech/pocket-tts-manifest.json) |

Phonon keeps its state in Core ML, which macOS 14 cannot do. `supportedLocalSpeech` picks the one
engine of a Mac, and no other engine speaks in its place: until the model is downloaded, Settings and
voice mode say so and offer the download.

## Phonon's voices

[`phonon-voices.json`](../../src/services/speech/phonon-voices.json) lists the voices, with a short
description by Cake and a pinned checksum. Each is a 256 KB file. Cake downloads it when the user first
listens to the voice or chooses it, and a voice chosen before the model comes with the model. The model's
own manifest does not name them, because its hash marks an installation: a change there would make every
user download 134 MB again.

The helper takes the voice with each phrase, so a new choice speaks from the next phrase on, without a
restart. It checks the file's checksum each time. A voice that has spoken keeps about 6.5 MB of memory until
the helper stops.

Gradium publishes [42 English voices](https://huggingface.co/gradium/phonon-voices). FluidInference has
converted 37 of them: 12 American, 13 British and 12 characters. Sterling, Marlowe, Brooklyn, Reuben and
Tilly are missing. The conversion of a voice is its `speaker_wavs`, transposed and multiplied with
`speaker_proj_weight.bin`.

The choice is in `speech-output/pocket-tts/settings.json`, beside the speed.

## Voices from integrations

The same picker offers voices from integrations. They use `IntegrationVoices`
in [`integration-sdk.ts`](../../src/integration-sdk.ts); the
[guide for authors](../../src/services/agent/skills/create-integration/voices.md) has an example.
`SpeechVoicesLive` keeps the list, the choice and downloads. The choice is in
`speech-output/voice.json`, and null there means one of Cake's own voices. A chosen voice that fails or
is not installed says so, and no other voice replaces it. Cake changes the speed of these voices
itself, in `speech-tempo.ts`. Speech runs on the desktop, so a desktop that is connected to a remote
Cake does not offer them.

Cake shipped a voice of ZONOS3-Mini for a short time. A saved choice of it means Cake's own voice.

## Pauses between sentences

Cake asks for one sentence at a time, and Phonon puts about 0.1 s of silence before each and 0.5 to
0.75 s after it. `phrase-sound.ts` shortens this to 0.05 s and 0.18 s, divided by the speed, for
voice mode, read-aloud widgets and the voice samples in Settings. Pauses inside a sentence stay. It
counts as silence only what is far softer than the end of a word; a voice whose own noise is louder
than that keeps its silence. Voices from integrations are not changed.

The engine makes speech about ten times faster than it plays. Each phrase starts with 0.3 s of sound at
once, and the web app gets up to ten pieces of 80 ms in each message. Its next message waits until the
page has confirmed the last one, so single pieces would arrive slower than they play on a slow network
and cut words.

## Installation and privacy

In **Settings → Voice & Dictation → Speech output**, download the model. Agents use `settings.speech.get` and `settings.speech.update`. There is no
automatic download, and Cake has no other voice to fall back to. The manifests pin exact files, revision, sizes and
SHA-256 digests.

A download is staged and verified. Cake then starts the engine once on the model in its final
place, and only a model that starts counts as installed. Do not move a model after that start:
macOS prepares Phonon for the Neural Engine again for a new path, which took about 4 seconds.

Cake never removes a model by itself. While downloads of Pocket TTS (on macOS 15 and later) or
ZONOS3 are left, Settings shows a button that deletes them.

Managed models are under `<Electron userData>/speech-output/<engine>/model/`. The speed
is in `speech-output/pocket-tts/settings.json`, where it was before Phonon, and applies to every
voice. Older files also have `selected`, from when there was a cloud voice; Cake ignores it. `installation.sha256` is a hash of the manifest: any edit to
a manifest makes existing installations count as missing.

Synthesis is offline after installation. Chat and optional utility cleanup still
follow their selected providers' network/billing policies. Faster speech can sound
less natural even when pitch is preserved; evaluate it by listening.

Attribution ships in each model's `ATTRIBUTION.txt`:

- Phonon 31M and its voices by Gradium, Core ML conversion by FluidInference, under
  Apache 2.0. The license comes with the model, and
  [the notice](../../native/speech/Phonon-NOTICE.txt) with the helper. FluidInference's
  repository as a whole is tagged CC BY 4.0, but the Phonon folder has its own license. Larger
  Phonon models are non-commercial; do not use them.
- Pocket TTS by Kyutai, Core ML conversion by FluidInference, and Alba voice by Alba MacKenna,
  under CC BY 4.0. See
  [Alba's source/license](https://huggingface.co/kyutai/tts-voices#alba-mackenna).

## Build and distribution

`pnpm build:speech` builds [`native/speech/`](../../native/speech/) with its checked-in
dependency resolution and stages the helper, resources, manifests and licenses in
`out/main/native`. Full builds include native speech; ordinary agent/UI work uses
`pnpm build:slim`, which omits it without compiling Swift or downloading native assets.
See [native build caching](dictation.md#native-build-and-distribution) for source-build
requirements, cache invalidation and explicit bypass.

Speech and dictation pin FluidAudio separately. In 0.18, FluidAudio's `.english` Pocket TTS
moved to newer weights; the helper asks for `.english2026Apr`, which the pinned model is.

Package native assets outside ASAR and sign/notarize the helper along with Cake.
No Python or developer toolchain is required on the installed user's machine.

## Native verification

```sh
pnpm validation:run -- swift run --package-path native/speech SpeechTempoTests
helper_dir="$(mktemp -d)"
pnpm build:speech "$helper_dir"
export CAKE_SPEECH_TEST_HELPER="$helper_dir/cake-speech"
CAKE_SPEECH_TEST_PHONON_MODEL=/path/to/phonon/model \
  CAKE_SPEECH_TEST_POCKET_TTS_MODEL=/path/to/pocket-tts/model \
  pnpm test:integration tests/integration/local-speech-native.test.ts
```

Integration setup replaces `out/` with a slim build, so stage the helper outside `out/`.
Native inference is opt-in with explicitly supplied pinned assets. No test uses a microphone or plays
sound. With `CAKE_SPEECH_TEST_OUTPUT` set to a directory, another test in that file downloads Phonon and
three voices through Cake's own code and saves what each says.

Two Electron tests use the same helper with muted output. `CAKE_TEST_POCKET_TTS_DIR` and
`CAKE_TEST_PHONON_DIR` each name a directory that holds an installed `model`:

```sh
CAKE_TEST_POCKET_TTS_DIR=/path/to/pocket-tts pnpm test:electron:run \
  tests/electron/conversation-mode.smoke.spec.ts -g "ignores an installed Pocket TTS"
CAKE_TEST_PHONON_DIR=/path/to/phonon pnpm test:electron:run \
  tests/electron/widget-speech.smoke.spec.ts
```

The first one downloads Phonon and saves screenshots and the played audio in its test output.

Numerical checks and ASR do not prove naturalness: pronunciation, punctuation prosody and
faster-speed quality need listening. Signing/notarization and minimum-supported macOS
validation are separate release checks. Record test results and listening evaluations in
artifacts, not here.
