# Local speech output

Cake can speak on this Mac for [conversation mode](conversation-mode.md) and read-aloud
widgets. It needs Apple Silicon and macOS 14 or later. Installed users need no Python,
Swift or Xcode.

| Engine     | Needs    | Voice           | Model                                                        |
| ---------- | -------- | --------------- | ------------------------------------------------------------ |
| Phonon 31M | macOS 15 | Everly, English | [134 MB](../../src/services/speech/phonon-manifest.json)     |
| Pocket TTS | macOS 14 | Alba, English   | [370 MB](../../src/services/speech/pocket-tts-manifest.json) |

Phonon keeps its state in Core ML, which macOS 14 cannot do. `supportedLocalSpeech` lists the
engines a Mac can run, best first. The first installed one is the default voice, and its downloads
get the first one.

## Other voices

**Settings → Speech output → Voice** also offers voices from integrations. They use `IntegrationVoices`
in [`integration-sdk.ts`](../../src/integration-sdk.ts); the
[guide for authors](../../src/services/agent/skills/create-integration/voices.md) has an example.
`SpeechVoicesLive` keeps the list, the choice and downloads. The choice is in
`speech-output/voice.json`, which older versions of Cake ignore. A chosen voice that fails or is not
installed says so, and the default voice never replaces it. Cake changes the speed of these voices
itself, in `speech-tempo.ts`. Speech runs on the desktop, so a desktop that is connected to a remote
Cake offers only the voices that ship with Cake.

**ZONOS3-Mini** by Zyphra, with the Savannah voice, ships with Cake and uses the same interface
(`src/services/speech/zonos3/`). Its model is a 1.1 GB download under
`speech-output/cake.zonos3/model/`. It takes about 1.6 GB of memory, so the bundled server starts at
the first phrase and stops after 5 minutes without one. The very first start on a Mac can take about
20 seconds. The server's code and the voice are under the MIT license and the model is under Apache 2.0;
the licenses are in `out/main/native/zonos3/licenses`.

`pnpm build:zonos3 [directory]` builds the server from a pinned commit. It needs CMake and Rust, takes
several minutes and is cached like the other helpers. A full build without these tools warns and leaves
ZONOS3 out. Zyphra publishes no binaries. To download the model and save real speech to a file:

```sh
helper_dir="$(mktemp -d)"
pnpm build:zonos3 "$helper_dir"
CAKE_ZONOS3_TEST_SERVER="$helper_dir/zonos3" CAKE_ZONOS3_TEST_OUTPUT=/tmp/zonos3.wav \
  pnpm test:integration tests/integration/zonos3-native.test.ts
```

## Installation and privacy

In **Settings → Voice & Dictation → Speech output**, download the model. Agents use `settings.speech.get` and `settings.speech.update`. There is no
automatic download, and Cake has no other voice to fall back to. The manifests pin exact files, revision, sizes and
SHA-256 digests.

A download is staged and verified. Cake then starts the engine once on the model in its final
place, and only a model that starts counts as installed. Do not move a model after that start:
macOS prepares Phonon for the Neural Engine again for a new path, which took about 4 seconds.

On macOS 15 and later, an installed Pocket TTS speaks until Phonon has been downloaded and
started, also during the download. After that Settings offers to remove the Pocket TTS model.
Cake never removes a model by itself. If Phonon is removed first, Pocket TTS speaks again.

Managed models are under `<Electron userData>/speech-output/<engine>/model/`. The speed
is in `speech-output/pocket-tts/settings.json`, where it was before Phonon, and applies to both
engines. Older files also have `selected`, from when there was a cloud voice; Cake ignores it. `installation.sha256` is a hash of the manifest: any edit to
`pocket-tts-manifest.json` makes existing installations count as missing.

Synthesis is offline after installation. Chat and optional utility cleanup still
follow their selected providers' network/billing policies. Faster speech can sound
less natural even when pitch is preserved; evaluate it by listening.

Attribution ships in each model's `ATTRIBUTION.txt`:

- Phonon 31M and the Everly voice by Gradium, Core ML conversion by FluidInference, under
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
Native inference is opt-in with explicitly supplied pinned assets. These tests download
nothing and use no microphone.

Two Electron tests use the same helper with muted output. `CAKE_TEST_POCKET_TTS_DIR` and
`CAKE_TEST_PHONON_DIR` each name a directory that holds an installed `model`:

```sh
CAKE_TEST_POCKET_TTS_DIR=/path/to/pocket-tts pnpm test:electron:run \
  tests/electron/conversation-mode.smoke.spec.ts -g "moves from an installed Pocket TTS"
CAKE_TEST_PHONON_DIR=/path/to/phonon pnpm test:electron:run \
  tests/electron/widget-speech.smoke.spec.ts
```

The first one downloads Phonon and saves screenshots and the played audio in its test output.

Numerical checks and ASR do not prove naturalness: pronunciation, punctuation prosody and
faster-speed quality need listening. Signing/notarization and minimum-supported macOS
validation are separate release checks. Record test results and listening evaluations in
artifacts, not here.
