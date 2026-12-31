# Offline dictation over TV speech

This experiment replays mono PCM at microphone speed into Cake’s native Parakeet TDT v2/Core ML helper. It doesn't launch Cake, edit settings, access the microphone, upload files, or persist a voiceprint. Setup fetches public assets; replay works offline.

The enrolled filter has since changed: it now lets the user's original voice through and separates only overlaps. See [Only my voice in a simulated room](room.md) for the comparison. `filter` results on this page are from the helper before that change (up to commit `833809bfc`).

See [speaker-verified starts](activation.md) for the separate public-fixture comparison of raw audio, continuous filtering, and verify-once activation with pause or speaker-absence reset.

- `raw`: everyone, no speaker filtering.
- `filter`: native enrolled-voice extraction (protocol 6). Each reference is separately enrolled, then all are enabled together. Each case starts a fresh round.
- `extractor`: the prior pinned `open-voicefilter-lite` INT8 mask and d-vector ONNX models, with default CPU-provider scheduling. A clean enrollment clip conditions the mask; the output goes to the filter-off helper.
- `separator`: a 16 kHz Asteroid Conv-TasNet model splits each 1.6 s window into two tracks. The same d-vector encoder scores sufficiently strong tracks against separate clean enrollment. Only the center 800 ms of a confident match reaches the filter-off helper; ambiguous or unmatched blocks become silence. This adds **400 ms of lookahead after each block** plus compute.

The previous extractor leaked TV-only speech outright. Scoring its outputs directly did not show a usable margin in a two-pair probe: on overlapping 800 ms windows, TV-only scored up to 0.48 cosine, while B at equal volume peaked at 0.45 on the input and 0.43 on the extracted signal. Forcing the upstream adaptive mask to full weight changed attenuation by about 1 dB in that probe, without creating a useful margin. Separating both voices first can expose enough of the target to score it, rather than asking a verifier to reject a still-mixed signal.

`separator` uses fixed experimental cutoffs selected with pairs A/B: candidate track RMS must be at least 10% of the louder track's. A single eligible track requires cosine ≥0.56; with two eligible tracks, the best requires cosine ≥0.56 and a ≥0.05 margin, or cosine ≥0.52 and a ≥0.20 margin. The separator restores a common gain by projecting the sum of its two sources onto the input (scale is arbitrary under its training loss). It never boosts a quiet output to a target volume; the scoring copy is RMS-normalized. There is no raw fallback on rejection, and 5 ms edge ramps reduce block clicks. This is not speaker authentication.

## Reproduce on Apple Silicon

From the Cake checkout with its development dependencies already installed, use a private scratch folder **outside the repository**. These setup commands fetch public assets; replay and tests do not fetch anything. Use the existing compatible Parakeet model **directory only**, not its settings file. See [the dictation setup and model attribution](../../docs/development/dictation.md) if you need to acquire it.

```sh
scratch=$(mktemp -d)
model='/absolute/path/to/parakeet-tdt-v2-coreml-directory'

pnpm validation:run -- node scripts/build-dictation.mjs "$scratch/native"
uv venv --python 3.12 "$scratch/venv"
uv pip sync --python "$scratch/venv/bin/python" tools/dictation-experiment/requirements.txt
uv pip install --no-deps --python "$scratch/venv/bin/python" \
  -r tools/dictation-experiment/requirements-separator.txt

git clone https://github.com/linsanzhu/open-voicefilter-lite.git "$scratch/ovfl"
git -C "$scratch/ovfl" checkout bfb557cb27f4ccd5ed8860a107aba9a0345d27ae
curl -fL 'https://huggingface.co/JorisCos/ConvTasNet_Libri2Mix_sepclean_16k/resolve/e1ef95ab7a037950f3a606b9a56760cf94701d3d/pytorch_model.bin' \
  -o "$scratch/convtasnet.bin"
curl -fL https://www.openslr.org/resources/12/test-clean.tar.gz -o "$scratch/test-clean.tar.gz"
shasum -a 256 "$scratch/test-clean.tar.gz"
# 39fde525e59672dc6d1551919b1478f724438a95aa55f874b576be21967e6c23
tar -xzf "$scratch/test-clean.tar.gz" -C "$scratch" \
  LibriSpeech/test-clean/6930 LibriSpeech/test-clean/1320 \
  LibriSpeech/test-clean/5639 LibriSpeech/test-clean/7176 LibriSpeech/test-clean/1089 \
  LibriSpeech/SPEAKERS.TXT LibriSpeech/LICENSE.TXT

export VECLIB_MAXIMUM_THREADS=1 OPENBLAS_NUM_THREADS=1 HF_HUB_OFFLINE=1
pnpm validation:run -- bash -euc '
  for mode in separator raw filter extractor; do
    "$1/venv/bin/python" -B tools/dictation-experiment/benchmark.py --mode "$mode" \
      --helper "$1/native/cake-dictation" --model "$2" \
      --corpus "$1/LibriSpeech/test-clean" --extractor-checkout "$1/ovfl" \
      --separator-weights "$1/convtasnet.bin" --enroll-public-voices > "$1/$mode.jsonl"
  done
' _ "$scratch" "$model"
```

For just `raw` and `filter`, skip the external model downloads and clone; only NumPy and SoundFile are needed. Repeat `filter` with `--references 3` to compare one allowed sample with three. Add `--unpaced` to either native mode for an accuracy-only pass (fixed 800 ms batches, no latency metrics). For a worker restart, profile reload, additional allowed speaker, disabling, deletion, and contamination checks, run:

```sh
CAKE_DICTATION_TEST_HELPER="$scratch/native/cake-dictation" \
  CAKE_DICTATION_TEST_MODEL="$model" CAKE_DICTATION_TEST_LIBRISPEECH="$scratch/LibriSpeech/test-clean" \
  pnpm test:integration tests/integration/dictation-native.test.ts -t 'enrolled voice|short word'
```

The integration replay uses the real `ParakeetWorker` and a temporary profile store with a test codec, not the OS Keychain. `--case substring` selects cases (for example `--case short`). The ONNX code revision and weights used by each arm are checked before model initialization. PyTorch loads the pinned checkpoint with `weights_only=True`. The JSON lines include final transcripts, word counts, interim leakage, timings and `input_pcm_sha256` (matching hashes identify matching input PCM across arms). Keep generated results, recordings, packages and weights out of Git. To run the focused tests:

```sh
pnpm validation:run -- "$scratch/venv/bin/python" -B -m unittest discover -s tools/dictation-experiment
```

## Try your room with local recording replay

Use the same setup, helper and weights as above; **skip the LibriSpeech download**. No need to open or change Cake. Using a local recorder of your choice, record with the Mac and mic in their usual positions. Use non-sensitive test words and playback you have permission to record, with no other people being recorded without consent. Use a private local folder (not Git or a synced folder). The script never records or copies audio and doesn't send it anywhere. It reads the named files only. For the native filter, list one or more separate clean 2–8 s recordings under `samples`. For the historical external models, provide one clean 2–20 s clip under `enrollment`. Use different words from the test clips; raw reads neither field. The embedding only lives in the replay process.

Start with 5–15 s each: TV only and you silent; TV off and you speaking quietly; TV on while you say a short single word; a full sentence with TV already playing, then another with louder TV. Leave a second of actual room sound before and after speaking. Change only the TV volume between overlap takes. Record a longer uninterrupted trial if testing latency drift. The benchmark doesn't know your target:TV ratio from a single mic recording; label the volume conditions, don't treat them as calibrated dB. For each take, export mono 16 kHz WAV (or FLAC). For WAV/M4A inputs supported by macOS, this is a local conversion:

```sh
afconvert -f WAVE -d LEI16@16000 -c 1 "$scratch/input.m4a" "$scratch/input.wav"
```

Create `$scratch/room.json` (paths relative to it). Set `target` to the words you actually spoke (empty for TV-only); `tv` is optional, only if you already know the competing line. `onset_s` can be omitted, or set to the time you first speak within the recording to get the onset-to-native-text proxy.

```json
{
  "enrollment": "enroll.wav",
  "samples": ["enroll.wav"],
  "cases": [
    { "name": "tv-only", "file": "tv-only.wav" },
    { "name": "quiet", "file": "quiet.wav", "target": "The notebook is beside the lamp" },
    { "name": "short-over-tv", "file": "short.wav", "target": "Blue" },
    {
      "name": "tv-leads",
      "file": "overlap.wav",
      "target": "Move the green folder to the top shelf",
      "onset_s": 1.2
    }
  ]
}
```

```sh
export VECLIB_MAXIMUM_THREADS=1 OPENBLAS_NUM_THREADS=1 HF_HUB_OFFLINE=1
for mode in raw filter extractor separator; do
  "$scratch/venv/bin/python" -B tools/dictation-experiment/benchmark.py --mode "$mode" \
    --helper "$scratch/native/cake-dictation" --model "$model" \
    --room-manifest "$scratch/room.json" --extractor-checkout "$scratch/ovfl" \
    --separator-weights "$scratch/convtasnet.bin" --omit-transcript || break
done
```

Each arm sees identical waveform samples at recorded levels plus a 1.6 s zero tail. The runner does not normalize, align, trim, or resample the inputs. `target_retained` measures the annotated target words recovered. If you didn't label the TV line, use `peak_hypothesis_words` on the TV-only cases: a value above zero means native text escaped at some point, even if the final response was blank. On overlap, an exact TV-leak count of zero with no TV reference means **unscored**, not no leakage. `--omit-transcript` keeps recognized text out of stdout; leave it off only if you want to review the text locally. Remove the private recordings and any output when done; don't send or commit them. This is a time-paced replay, not live dictation or an app-visible latency test.

## Fixtures and measurements

[OpenSLR LibriSpeech `test-clean`](https://www.openslr.org/12/) (CC BY 4.0), derived from LibriVox. The tracks are **real human speech** but the mixtures are **digital simulations**, not recordings of a TV in a room. “TV” is simply a second reader, with no music, room reflections, speaker coloration or microphone AGC. Speaker IDs, source tracks and roles:

| Pair | External enrollment | Target scored utterance | TV utterance       |
| ---- | ------------------- | ----------------------- | ------------------ |
| A    | `6930-75918-0002`   | `6930-75918-0000`       | `1320-122617-0022` |
| B    | `5639-40744-0006`   | `5639-40744-0008`       | `7176-88083-0008`  |
| C    | `1089-134686-0000`  | `1089-134686-0001`      | `1320-122617-0024` |

For the native filter, use the following unscored clips from the target's chapter (first suffix only by default): A `0006/0008/0010`, B `0007/0009/0010`, C `0002/0003/0007`. These were screened for successful enrollment only. The native enrollment check rejected A `0007`, B `0005` and C `0004` despite their single-reader corpus labels. The wrong-first case plays the entire competing clip before the target with a 500 ms gap. Short TV-only cases use the first 300 ms without a word reference, so inspect peak hypothesis size.

All three pairs are male/male per the corpus metadata. C has an unseen target and unseen utterances for this iteration, but reuses A’s competing speaker; this is not an independent validation corpus. Each pair also has a quiet target-only case at −20 dB relative to its normal solo level (0.004 vs 0.04 RMS). References come from the corpus chapter transcripts except a manually identified 300 ms `place` crop from A (borrowed from Cake’s native test). B’s seven-word question contains several short words. Each pair has target-only, TV-only, aligned-onset at target:TV +6/0/−6 dB, and TV leading by one second at 0 dB. A also has the isolated crop with and without 0 dB overlap, and a ~25 s continuous replay of its 0 dB pair repeated six times. The first 10 ms bin at or above 1% of each clip’s maximum bin RMS anchors onset (an estimate, not phoneme annotation). Ratios use the stems’ RMS over the common time interval; a shared peak limit preserves the ratio. All arms receive the same original fixture amplitudes and timing. All cases include 200 ms of leading silence and 1.6 s of tail silence. The extractor’s causal PCM reconstruction places output about 65 ms behind input (`(1200 − 160) / 16000` from the upstream window indexing). The runner doesn’t shift it earlier or normalize its output; it clips only if required by the helper’s PCM contract.

**Retention and leakage.** Target retention counts in-order exact matches (longest common subsequence) against the target reference. TV leakage counts exact TV-reference tokens not in the target reference, capped by their TV counts. This is a conservative minimum: shared words, misspellings, inflections and novel substitutions are not attributed to the TV. Conversely, target reference matches can include shared words (e.g. an otherwise TV-only transcript containing `the`), so very small retention counts do not by themselves prove the target voice came through. `peak_tv_leaked` is the largest count in any single reply, including the final. No score conflates an empty transcript with successful target retention. In TV-only, the enrolled filter should emit nothing.

**Timing and queue.** A producer releases 10 ms hops by a monotonic clock, independent of decoding. In extractor mode it calls the upstream `step()` for each hop as it arrives. The helper receives approximately 800 ms batches at the stock raw capture threshold, with one native request in flight. `capture_lag` measures the production/processing lag past the latest hop deadline (including the processing spike when a block becomes available). `pcm_lag` instead measures delivery to the native queue against the original deadline of each corresponding output hop, so it reflects both lookahead and compute. `pcm_batch_end_lag_p95_ms` samples that lag at 800 ms source-time boundaries: the normal batching delay is not counted as front-end lag. For the prior extractor these measure dispatch only, not its separate ~65 ms waveform delay. `last_pcm_lag_ms` includes work done on padded final windows at EOF. `pending_pcm_high_water_ms` excludes the in-flight request and includes the normal 800 ms accumulation; the runner errors above the stock 8 s backlog limit. Native reply time measures round trips for nonfinal batches, not the frontend’s inherent window delays. The experiment uses speech defaults and raw recognition only, not vocabulary bias, utility cleanup or spoken commands.

**Onset-to-text proxy.** The first correct first word must survive all later hypotheses and finalization; first words shared with the TV are excluded. `first_stable_target_word_partial_ms` is measured from scheduled target onset to that first nonfinal native reply; it is null if the word never stabilized or appeared only at finalization. `first_stable_target_word_ms` includes the final reply. `first_partial_from_start_ms` times any nonblank partial from playback start, including any wrong guesses. `final_after_capture_ms` measures time from the scheduled end of all audio (including trailing silence) until the final reply. These are not compositor/visible-text timings. No Electron measurement was made: this runs at the native boundary without touching the app, settings files or window focus, and the existing Electron fixture provisions an isolated settings file. OS audio-device and renderer costs are excluded.

**Resources.** CPU seconds (user + system) and peak RSS are process-wide, including startup/enrollment, separately for the Python driver and native helper. These aren’t power, thermal or Core ML accelerator utilization measurements. Per-hop extractor timing and the continuous case help distinguish steady-state workload from startup cost.

## Native enrollment replay (protocol 6)

The 30 unpaced LibriSpeech cases used the same PCM hashes across raw and both filtered runs. Counts are exact words retained across A/B/C, not percentages. For the long case the same pair repeats, so don't treat its 48 words as independent evidence.

| Case                             |   Raw | One reference | Three references |
| -------------------------------- | ----: | ------------: | ---------------: |
| Solo                             | 22/23 |         23/23 |            23/23 |
| Solo, −20 dB gain                | 23/23 |         23/23 |            23/23 |
| Wrong speaker first, then target | 22/23 |         23/23 |            23/23 |
| Simultaneous +6 dB               |  8/23 |         22/23 |            22/23 |
| Simultaneous 0 dB                |  7/23 |         21/23 |            21/23 |
| Simultaneous −6 dB               |  3/23 |         15/23 |            18/23 |
| TV leads by 1 s                  |  3/23 |         20/23 |            20/23 |
| Continuous overlap, A            | 38/48 |         48/48 |            48/48 |

Neither filtered run emitted any text on the full or short TV-only cases, versus 44 final words across the three full unfiltered controls. No exact TV-only tokens appeared in the filtered partials or finals. On the original unaligned A overlap regression both `0006` and the original `0002` retained “Concord returned to its place”. In a separate enrollment check 3 of 27 single-reader clips were rejected; the worker tests also check rejection of a speaker switch and simultaneous voices within one enrollment.

For an additional false-accept check against A, exclude the five readers in the table and take the lexicographically first FLAC path per remaining `test-clean` reader. From `onset_aligned` take the first 300 ms and up to the first 3 s separately, normalize each to 0.04 RMS, clip to ±1, prepend 200 ms silence and append 1.6 s silence. Run unpaced in 800 ms batches with a new round per clip. For both one and three A references, **0 of 35** other readers passed any nonzero audio (`speakerPassedSpeech`) or produced text at either duration. These are the same readers at both durations and reference counts, not 140 independent negatives. They do not measure false accepts for an arbitrary user or in a real room.

In the paced replay, the isolated 300 ms “place” was recovered at finalization, but not during simultaneous speech (also missed by raw ASR). In a separate `--case target-only` paced run on Apple M4, the first nonempty partial for the six full-length normal and quiet clips arrived 2.61–2.85 s after playback started with one reference, versus 1.64–1.65 s raw. Both include 200 ms before target onset. The pending queue peaked at 800 ms; final replies followed the scheduled end by 76–412 ms filtered versus 47–55 ms raw. The correct opening word sometimes took longer than the first partial: A's normal “Concord” stabilized only at 5.38 s from onset filtered, 4.65 s raw. These are single-run helper measurements during concurrent development, not user-visible deadlines.

### Continuous competing speech at the beginning and end (protocol 6)

This separate, unpaced check used only local test assets. Target: Cake’s native test’s Samantha “quick brown fox” sentence (2.48 s) and its five-sentence rolling-window passage (20.27 s). Enroll a separate 4.16 s Samantha “Could you take a look at how we put together the different parts of streaming transcription?” clip in memory. Competitor: concatenate the public FluidAudio `SlidingWindow/Fixtures` WAVs `01-validation-request` and `02-release-readiness` from the pinned Swift package. This simulates a second talker, not TV acoustics. No mic, personal profiles, unfiltered recognition, vocabulary or Utility processing.

Use 16 kHz mono Int16, trimming only the synthetic clips to 20 ms either side of the first/last sample above 0.002 absolute amplitude. Scale each stem to 0.04 RMS before mixing, then peak-limit the sum by a shared gain if necessary. Send 12,800-sample batches to the enrolled helper, then the remainder with `final: true`. Compare cutting at the target end with continuing the competitor alone for 4.8 s. `speakerPassedSpeech` on each full nonfinal batch after the first indicates nonzero separated output for the **previous** 800 ms center. The final reply can cover multiple centers; it is not a per-word mask.

- At normal levels, with 2.4 or 2.8 s of preceding competition, both passages retained their reference words at both cutoffs. The long mix at 2.4 s initially said “I think so.” The correct first word stabilized after 2.4 s of target audio vs 1.2 s with the other offset (audio clock, not wall latency). The immediate pre-final hypotheses were missing tail words that the explicit final restored. The 41.23 s competitor-only control emitted no partial or final words. This does not rule out leakage in mixtures.
- For the short sentence, attenuate its first and last 600 ms by 12 or 18 dB (gains 0.25 or 0.125, 50 ms linear transitions). Keep the competitor lead fixed at 2.4 s; prepend either 0 or 400 ms of silence to the **whole mix** to change seam alignment without changing overlap. At gain 0.25 the aligned mix recovered all nine words, but the shifted mix lost “The quick” at both cutoffs. Its first target-containing center passed no signal. At gain 0.125 the aligned mix lost “The quick brown” at both cutoffs; with the delayed cutoff it ended in “lazy girl” instead of “lazy dog”. The shifted delayed mix ended in “lazy top”. These substitutions were already in the last partial. Even the quieter solo controls at gain 0.125 had incorrect endings.

This reproduces sensitivity to level and window alignment, not a missing flush or an established cause in a room. A nonzero center doesn’t establish which phonemes survived separation or subsequent speech gating. Next, compare accepted source indices, post-filter gate decisions and word timing at the same offsets on independently labeled human pairs, retaining TV-only negatives. Do not infer that lowering the acceptance threshold is safe.

### Real whispered speech

The quieter LibriSpeech cases above are **not** whispers. For a separate unpaced check, use Daniel Rosehill's [Data-Tool-Sentences](https://huggingface.co/datasets/Hebrish/Data-Tool-Sentences/tree/0daeb8719990a8505c5910a9ef7cb359fd5cfba1) and [Whispered-Sentences](https://huggingface.co/datasets/Hebrish/Whispered-Sentences/tree/30f7625d1397cd7f1df29bf83eae2a5d730bf5e4) (CC BY 4.0), same speaker and phone. Look up these take IDs in each `meta/train.jsonl`, convert the 48 kHz FLAC audio to mono 16 kHz float with `afconvert`, and use the room manifest above with the supplied `text` labels:

| Source    | Independent enrollment samples                       | Scored takes                                         |
| --------- | ---------------------------------------------------- | ---------------------------------------------------- |
| Data-Tool | `20261105T131748Z_dwy8he`                            | `20261106T105838Z_yh2322`, `20261107T122102Z_90es77` |
| Whispered | `20261025T190440Z_9p9eyr`, `20261025T190445Z_u1z5bz` | `20261025T190456Z_q57rat`, `20261025T190501Z_rk15c9` |

With the ordinary reference alone, whisper retention was 0/28. Adding the first whispered sample raised that to 28/28; adding the second made no further change. Ordinary speech stayed at 20/30. Raw ASR retained 28/28 and 26/30 respectively. For each source, mix the first scored take with A's TV track using `onset_aligned` and `make_case` at 0 dB (omit the trailing 1.6 s before room replay adds it back). Adding the whisper sample improved whisper retention from 0/12 to 7/12 and kept ordinary retention at 14/15; neither filtered mix had exact TV leakage. A TV-only control remained blank. This small check does not establish reliable whisper recognition for other speakers.

## Historical protocol 5 results on Apple M4

In this table only, `filter` means the retired first-speaker gate, not the enrolled filter above.

Apple M4 (4 performance + 6 efficiency cores), 16 GiB, macOS 26.3 (25D125), CPython 3.12.15 arm64, ONNX Runtime 1.24.4, and PyTorch 2.15.0 CPU. Used the same staged FluidAudio/Core ML 0.17.4 (protocol 5) helper as the prior experiment. The native dictation, renderer dictation, helper build and dictation service files did not change between the prior and current bases. All 21 Parakeet files matched the `ee09c569f73759e6d44c9bd16766f477b2b36d39` manifest.

The earlier benchmark and its 15-case results are available in [the prior experiment](cake://session/32ededc6-6f9f-4b2e-aa3c-9a91fc839bfc?message=5426e12c) and commit `a4f6c648020727685740d745a4d7702c51be582d`. This iteration uses those fixtures plus three quiet solos and pair C. All four arms were run sequentially, 24 cases and 162.13 s of offered audio per arm. Each arm started its own helper. Case-by-case matching `input_pcm_sha256` values verify identical inputs. These are observations from one host and three pairs, not population estimates. Startup differences reflect uncontrolled cache/OS state and are not latency improvements.

| Digital replay                     | Target words retained: raw / filter / extractor / separator | Final exact TV words leaked: raw / filter / extractor / separator |
| ---------------------------------- | ----------------------------------------------------------- | ----------------------------------------------------------------- |
| Normal target only, A+B+C          | 22 / 21 / 23 / **17** of 23                                 | —                                                                 |
| Quiet target only (−20 dB), A+B+C  | 23 / 21 / 23 / **20** of 23                                 | —                                                                 |
| TV only, A+B+C                     | —                                                           | 44 / 43 / 44 / **0** of 44                                        |
| Aligned onset, target +6 dB, A+B+C | 8 / 1 / 9 / **16** of 23                                    | 0 / 12 / 9 / **0** of 38                                          |
| Aligned onset, 0 dB, A+B+C         | 7 / 1 / 10 / **20** of 23                                   | 5 / 16 / 1 / **0** of 38                                          |
| Aligned onset, target −6 dB, A+B+C | 3 / 2 / 3 / **16** of 23                                    | 37 / 18 / 36 / **0** of 38                                        |
| TV leads by 1 s, A+B+C             | 3 / 3 / 3 / **15** of 23                                    | 25 / 18 / 29 / **3** of 38                                        |
| 300 ms `place`, target only        | 1 / 1 / 1 / **0** of 1                                      | —                                                                 |
| 300 ms `place`, 0 dB overlap       | 0 / 0 / 0 / **0** of 1                                      | 11 / 11 / 0 / **0** of 12                                         |
| 24.96 s continuous 0 dB overlap, A | 38 / 1 / 40 / **45** of 48                                  | 0 / 0 / 0 / **0** of 54                                           |

All three separator TV-only cases had no interim or final words. None of its aligned-onset cases had any exact TV words in an interim reply either. In pair B with TV leading, it returned `Bear, he told me too soon.` The one matching target word there (`me`) doesn't establish target recovery. In the short-overlap test the older extractor's empty final hid 10 exact TV words in an interim reply; the separator sent no hypothesis. For the held-out target C with louder TV, the separator produced `Duff it into you, his belly counselled him.` (7/8, 0 exact TV words); raw, filter and extractor each matched only one shared word and leaked 21, 13 and 21 exact TV words respectively. Exact leakage counts cannot rule out substitutions or extra speech.

**Sustained native-boundary timing.** The continuous fixture was 24.96 s of offered audio. P95 values are within that case, not across sessions. `—` means unavailable or not applicable.

| Metric (ms)                                               |    Raw | Filter |                         Extractor |       Separator |
| --------------------------------------------------------- | -----: | -----: | --------------------------------: | --------------: |
| Capture deadline lag, p95                                 |   2.34 |   4.49 |                              4.54 |          448.08 |
| Front-end compute, p95 / max (hop or block as applicable) |      — |      — |                       0.59 / 1.48 | 679.40 / 703.41 |
| PCM dispatch lag at 800 ms boundaries, p95                |   2.41 |   4.68 | 3.98 (plus ~65 ms waveform delay) |         1082.25 |
| Last PCM dispatch lag                                     |   2.14 |   0.77 |                              1.61 |            3.09 |
| Native nonfinal round trip, p95                           | 119.91 | 179.35 |                            101.51 |          118.16 |
| Native pending PCM high-water                             |    800 |    800 |                               800 |             800 |
| Target onset to stable first word in a native partial     |      — |      — |                                 — |          2642.2 |

Both enrolled arms kept up on this run. The new separator completed the 24.96 s case in 25.18 s (including the final reply); part of its tail was already silent. Its block cost stayed below the 800 ms block period, but lookahead and block compute delayed dispatch by about **1.08 s** at p95 even before decoding. A separator-only repeat (`--case continuous-overlap`) had the identical final transcript and 800 ms queue high-water, with 451 ms p95 block compute, 853 ms p95 dispatch lag at block ends, and 2.35 s to the stable first word in a native partial. It is not a latency improvement over the old extractor in the matched run. The old extractor had fallen behind in the earlier M4 experiment (1.57 s p95 capture lag on this fixture); that slowdown did not recur here, so the cross-run difference cannot be credited to the new candidate. The separator's 0 dB single-utterance first-word partials for A/B/C arrived after 2.32 / 2.42 / 3.94 s; the old extractor got A/B after 4.69 / 1.48 s and never got C. Missing first words are not timing wins.

Over the full suite, driver CPU seconds / peak RSS were 4.01 s / 55.0 MiB (`raw`), 3.83 s / 55.2 MiB (`filter`), 382.39 s / 337.9 MiB (`extractor`), and 101.12 s / 562.5 MiB (`separator`). The offline separator used about 74% less driver CPU than the prior extractor but more peak memory, and far more driver CPU than stock. No arm clipped samples or crossed the backlog cap. This is not a power or thermal measurement.

The separator failed the isolated 300 ms word even without TV; with TV, it returned no word and no attributable leakage. That is a miss, not a successful short-speech result. It also lost five of B's seven words in the normal solo case. This is worth testing with full sentences via private room replay, but not a replacement for Cake dictation. Room-manifest smoke replay in a fresh environment used two public WAV files, not room audio: raw and separator both retained 8/8 solo words, and raw emitted 12 words in the TV-only replay while the separator emitted none. Input hashes matched and `--omit-transcript` removed final text from JSONL. No live mic, external TV or Electron run was attempted; acoustics and app-visible latency were not measured. Do not infer room performance, speaker authentication or redistribution rights from this run.

## Licensing scope

[Conv-TasNet `JorisCos/ConvTasNet_Libri2Mix_sepclean_16k`](https://huggingface.co/JorisCos/ConvTasNet_Libri2Mix_sepclean_16k/tree/e1ef95ab7a037950f3a606b9a56760cf94701d3d), by Cosentino Joris, is derived from LibriSpeech. The model card frontmatter says CC BY-SA 4.0; its license notice says CC BY-SA 3.0. Do not treat this experiment as redistribution clearance (or the checkpoint as a shipping dependency). The benchmark reads the unchanged local checkpoint and does not include it.

The upstream repository includes Apache-2.0 license text. Its README attributes the bundled d-vector weights to the [`maum-ai/voicefilter` checkpoint](https://github.com/maum-ai/voicefilter); that repository did not expose license metadata via GitHub’s license API during this experiment. The upstream README separately mentions LibriSpeech, MUSAN and VoxCeleb2 (via the pretrained speaker model). The software license does **not** establish redistribution rights for the exact checkpoints or settle training-source obligations. Verify the mask and embedding checkpoint grants and provenance before any redistribution. This prototype neither redistributes the weights nor proposes shipping Python/ONNX Runtime.
