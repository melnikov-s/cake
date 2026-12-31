# Speaker-verified dictation starts

This is a public-fixture replay into Cake’s stock Parakeet TDT v2/Core ML helper. It does not change live dictation, open Cake, use a microphone or profile, persist an embedding, or upload audio. The only network access needed is to get public assets and Python packages during setup.

These results are from the helper up to commit `833809bfc`, whose filter separated every block. The current filter is compared in [Only my voice in a simulated room](room.md).

## Arms

| Mode      | What reaches Parakeet                                                                                                                                                                        |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `raw`     | The original mixture, with native recognition VAD but no speaker filtering.                                                                                                                  |
| `filter`  | The native protocol-6 continuous extractor’s approved PCM.                                                                                                                                   |
| `pause`   | Once the native verifier matches, buffered original PCM then the unmodified mixture. Rearm after three consecutive non-speech Silero frames (768 ms, rounded to the next 10 ms capture hop). |
| `absence` | The same start and raw passthrough. Rearm after two consecutive negative speaker windows (1.6 s of centers, plus 400 ms lookahead and any window/compute delay).                             |

The two activation arms use a separate stock helper as a verifier. They read only `speakerPassedSpeech`, which means the native extractor approved nonzero PCM in that center; they do not forward the verifier’s audio or its transcript. The first decision uses 1.2 s of input; each following request makes precisely one 800 ms center eligible, with 400 ms lookahead. A rejected center releases zeros while retaining 200 ms of original pre-roll before the next center. When a match arrives, the retained pre-roll, matched center, and lookahead are sent as original PCM, in order. Thereafter, raw audio is forwarded immediately until the reset decision. Neither reset retracts already forwarded audio. In `pause`, no speaker checks run while open; the silence test still uses the mixed signal. In `absence`, the verifier keeps running while open. Each reset starts a new verification round. All rejected time goes to the raw recognizer as silence to preserve the input timeline and a single transcript. A late match can still miss the first words if they fell outside the retained pre-roll.

All enrolled arms use the same separate public enrollment utterance per target. No thresholds were tuned against these fixtures. A native speaker match is not authentication, and it does not establish that a particular word or the start of the turn was verified.

## Reproduce

On Apple Silicon, use the helper and public `LibriSpeech/test-clean` asset from the [native setup](README.md#reproduce-on-apple-silicon). Skip the external extractor/ONNX/Asteroid models entirely. `numpy==2.4.6` and `soundfile==0.13.1` in a Python 3.12 virtualenv are sufficient (they are also in the existing requirements). Point `model` to the compatible Parakeet model directory, not a settings file. Run the four arms **serially** for latency, with no live microphone or app integration:

```sh
export VECLIB_MAXIMUM_THREADS=1 OPENBLAS_NUM_THREADS=1 HF_HUB_OFFLINE=1
pnpm validation:run -- bash -euc '
  for mode in raw filter pause absence; do
    "$1/venv/bin/python" -B tools/dictation-experiment/activation_benchmark.py --mode "$mode" \
      --helper "$1/native/cake-dictation" --model "$2" \
      --corpus "$1/LibriSpeech/test-clean" > "$1/activation-$mode.jsonl"
  done
' _ "$scratch" "$model"

"$scratch/venv/bin/python" -B tools/dictation-experiment/summarize_activation.py \
  "$scratch"/activation-{raw,filter,pause,absence}.jsonl
pnpm validation:run -- "$scratch/venv/bin/python" -B -m unittest discover -s tools/dictation-experiment
```

The summary rejects missing, mismatched, or duplicate trials across arms. Its manifest digest uses the sorted `(target clip, case)` keys and input PCM hashes. The per-case JSONL contains the final public-fixture transcript, gate opening/reset input times, target span boundaries, and wall-clock timing from real-time replay. Keep JSONL, audio, and model files outside Git.

## Fixtures and measurements

The suite uses three LibriSpeech target readers and two competing readers (three pairings; A and C reuse one TV reader). Each pairing has a clean sentence, full TV-only, a 300 ms TV-only excerpt, three aligned overlaps (+6/0/−6 dB target:TV), 0 dB overlap with TV starting first and continuing alone, and a quiet-pause/rearm trial. In the quiet-pause trial the target speaks, a 1.6 s silent gap offers time to rearm, a separate TV utterance plays, then the same target sentence returns with no second quiet gap. A also has the manually identified 300 ms `place` crop alone and at equal overlap. The TV-leading trials use complete, back-to-back public utterances by the same competing reader before, during and after target speech. The single-channel mixtures have known relative levels and separate text references; there is no actual TV, music, non-speech background, room echo, or recording-device response. Repeated clips and overlapping conditions are not independent trials.

- **Target retention** counts in-order exact words (longest common subsequence). **D/S/I** are minimum word-edit alignment counts, with the whole hypothesis scored against target text; TV counts as errors too. D alone is not the number of missing words, because TV can replace one as a substitution. First-word timing excludes first reference words shared with the TV and requires the word to survive through finalization. Report the number timed with every latency statistic; a miss is not a fast result.
- **False starts** count a nonempty native hypothesis while no target has yet begun (any reply for a TV-only trial), plus verifier opens before onset for the activation arms. Baselines do not have a discrete verified-start event.
- **TV leakage** counts exact TV tokens unique to the named reference phase and not in the target. `before`, `mixed`, and `after` refer to the TV source segment, not when a token was emitted; `gap` is the interlude in the rearm test. `peak` includes all interim hypotheses and the final. Exact-token leakage undercounts paraphrases and substitutions and cannot attribute shared words. The short TV-only crops have no reliable word reference; any hypothesis counts.

## Matched run on Apple M4

One paced run per arm on macOS 26.3, with the stock protocol-6 helper (FluidAudio 0.17.4). **26 inputs per arm** (104 replays), 252.37 seconds per arm, with 20 target-bearing inputs (23 target turns, 163 reference words) and six TV-only inputs. All 26 PCM hashes matched across all four arms. Sorted input manifest SHA-256: `046dcd055093f33e450a5efce53a72eae5e43568d9d7fa8cc89be063484cef7f`. Local helper binary SHA-256: `a8bf17b69211bd205bb4fc0726fee20880460e26a809e84f9bef479ec4876b12` (a rebuild need not produce identical binary bytes).

| Target words retained                   | Trials |           Raw | Continuous filter |        Pause |      Absence |
| --------------------------------------- | -----: | ------------: | ----------------: | -----------: | -----------: |
| Clean sentences                         |      3 |         23/23 |             22/23 |        23/23 |        23/23 |
| 300 ms `place`, clean                   |      1 |           1/1 |               1/1 |          1/1 |          1/1 |
| 300 ms `place`, equal overlap           |      1 |           0/1 |               0/1 |          0/1 |          0/1 |
| Aligned overlap, target +6 dB           |      3 |          8/23 |             22/23 |         8/23 |         8/23 |
| Aligned overlap, equal level            |      3 |          7/23 |             21/23 |         8/23 |         8/23 |
| Aligned overlap, target −6 dB           |      3 |          3/23 |             15/23 |         2/23 |         2/23 |
| TV leads and continues                  |      3 |          4/23 |             19/23 |         1/23 |         2/23 |
| Quiet pause, TV, target restarts        |      3 |         45/46 |             45/46 |        43/46 |        38/46 |
| **All target-bearing cases**            | **20** |    **91/163** |       **145/163** |   **86/163** |   **82/163** |
| Total target edit alignment (D / S / I) |     20 | 24 / 49 / 204 |        11 / 7 / 0 | 55 / 22 / 52 | 58 / 24 / 32 |
| First target word retained in final     |     20 |          8/20 |             16/20 |         9/20 |        10/20 |

A shared word can match the target by chance; pair A’s one matched word in the TV-leading activation tests was `the`. Both activation policies eventually opened in all three TV-leading trials, but neither reliably transcribed the target from the raw mixture. In pair B’s pause/rearm trial, backfill began 565 ms after the second onset; `Who touches me?` at the start of that turn was missing. The 300 ms overlapping target never opened either gate.

| False starts and exact TV leakage (final / peak)       |       Raw | Continuous filter |   Pause | Absence |
| ------------------------------------------------------ | --------: | ----------------: | ------: | ------: |
| Full TV-only trials with any text (of 3)               |         3 |                 0 |       0 |       0 |
| Short TV-only trials with any text (of 3)              |         1 |                 0 |       0 |       0 |
| TV-leading trials with text before target onset (of 3) |         3 |                 0 |       0 |       0 |
| Full TV-only exact tokens (of 171)                     | 167 / 167 |             0 / 0 |   0 / 0 |   0 / 0 |
| TV before target in TV-leading trials (of 46)          |   44 / 45 |             0 / 0 |   0 / 0 |   0 / 0 |
| TV middle segment in those trials (of 36)              |   20 / 32 |             0 / 0 | 12 / 33 | 11 / 23 |
| TV continuing after target in those trials (of 42)     |   26 / 33 |             0 / 1 | 14 / 29 |   0 / 1 |
| TV in the quiet-pause rearm trials (of 57)             |   55 / 55 |             0 / 0 |   0 / 0 |   8 / 9 |

Neither activation gate opened in any of the six TV-only trials or before the target in any target-bearing trial. With TV continuing, the absence gate reset 1.69–2.62 s after target offset in input time. The pause gate reset 6.78–11.90 s after target offset, after the TV had finished in all three cases. On pair B, the pause arm’s empty final hid 11 exact tail words from an earlier hypothesis. A silence reset did better in the separate quiet-gap trials: it cut out the TV interlude, whereas waiting for two negative speaker windows let some of that TV through.

| Time from target onset to stable first word in a native partial |            Raw | Continuous filter |          Pause |        Absence |
| --------------------------------------------------------------- | -------------: | ----------------: | -------------: | -------------: |
| Clean sentences, median (timed / 3)                             |  1.449 s (3/3) |     2.359 s (2/3) |  1.154 s (3/3) |  1.182 s (3/3) |
| 300 ms clean word                                               |        1.449 s |        Final only |        1.141 s |        1.167 s |
| TV leads and continues, median (timed / 3)                      |        — (0/3) |      3.28 s (2/3) |        — (0/3) |  7.891 s (1/3) |
| All target-bearing cases, median (timed / 20)                   | 1.449 s (8/20) |   2.387 s (14/20) | 1.194 s (9/20) | 1.167 s (9/20) |

The first gate decision arrived at 1.0 s after clean target onset in input time (1.2 s from capture start); backfill could send a larger initial batch than raw replay, so that wait is not simply added to the raw first-word time. Timing medians are conditional on getting the word; the arms did not time the same set of successful cases. The activation sidecar also runs the stock helper’s recognition path to get a speaker bit. It shares compute with the raw decoder and synchronously stalls simulated capture on a slow reply. Maximum capture lag was 15 / 28 / 1,132 / 1,281 ms and peak pending PCM was 800 / 880 / 2,250 / 2,210 ms, in table order. No case hit the 8 s backlog limit or clipped samples. This is a one-run native-boundary measurement, not app-visible latency or a profile of a dedicated verifier.

## Recommendation

Do not replace continuous filtering with either activation policy based on this run. Both gates stopped TV-only starts and preserved clean speech, but opening onto the unchanged mixture still lost target words and exposed TV. The absence policy is the better of the two for a TV that keeps talking after the user stops; the pause policy performed better when there was an actual quiet gap. Neither separated overlapping voices once open. Keep unfiltered Parakeet available for users who prefer its behavior. These additive audiobook mixtures are small, use repeated voices and utterances, and in this run favored continuous filtering. They do not contradict a different result with a particular user and a real TV. If pursuing activation further, measure onset recall and post-offset leakage on held-out public mixtures with varied room acoustics and TV-like sources before evaluating any live change.
EOF
