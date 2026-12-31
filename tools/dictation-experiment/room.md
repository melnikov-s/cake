# Only my voice in a simulated room

This compares three ways to dictate on identical audio: `Raw` (setting off), `Before` (the filter up to commit `833809bfc`, which separated every block) and `Now` (the filter that lets the user's original voice through, see [how it decides](../../docs/development/dictation.md)). Nothing here opens Cake, uses a microphone or a saved voice, or uploads audio.

## Inputs

[`room_fixtures.py`](room_fixtures.py) builds 18 recordings per enrolled speaker from LibriSpeech: a user 0.45–0.75 m from the laptop, another voice from a small loudspeaker 2–3 m away, echo of a furnished-size room (0.25–0.55 s) and steady noise. The voice sample is a different sentence in the same room. Half of the speakers compete with one reader, half with two who take turns.

- **Alone:** without echo, with echo, three sentences with pauses of 1 and 3 seconds, and a quiet recording whose first and last words fade.
- **Over a quieter voice:** 5, 10, 15 and 20 dB quieter, and 10 dB with a pause of 4 seconds. The other voice starts 2 seconds before the user and goes on for 6 seconds after.
- **Over an equally loud voice:** two without echo, one with.
- **Another voice before and between sentences:** 5 dB quieter, never at the same time.
- **Another voice after the user stops:** equally loud and 10 dB quieter, for 8.6 seconds.
- **Only another voice:** at the user's level, 10 and 20 dB below.

Thresholds were chosen on 20 speakers of `test-clean` (`tune`). Its other 20 (`check`) were used to look for failures and led to a stricter start. The table is from 20 speakers of `dev-clean` (`held`): the new helper ran on them once, after its code was final.

## Result on the 20 held-out speakers

Words of the user that were kept, and in parentheses words that only the other voice said. 360 recordings and 81 minutes per column, on an Apple M4.

|                                                                     |                      Raw |                  Before |                     Now |
| ------------------------------------------------------------------- | -----------------------: | ----------------------: | ----------------------: |
| **Alone**                                                           |           1471/1502 (+0) |          1183/1502 (+0) |          1441/1502 (+0) |
| alone-dry                                                           |             245/248 (+0) |            217/248 (+0) |            245/248 (+0) |
| alone-room                                                          |             238/245 (+0) |            188/245 (+0) |            238/245 (+0) |
| alone-pauses                                                        |             734/751 (+0) |            597/751 (+0) |            721/751 (+0) |
| alone-quiet-edges                                                   |             254/258 (+0) |            181/258 (+0) |            237/258 (+0) |
| **Over a quieter voice**                                            |        1980/2511 (+1631) |         1647/2511 (+15) |        2131/2511 (+192) |
| behind-20dB                                                         |           452/503 (+189) |            371/503 (+1) |           469/503 (+26) |
| behind-15dB                                                         |           432/493 (+303) |            375/493 (+2) |           469/493 (+49) |
| behind-10dB                                                         |           390/506 (+314) |            331/506 (+5) |           440/506 (+31) |
| behind-5dB                                                          |           330/503 (+383) |            237/503 (+6) |           322/503 (+47) |
| behind-10dB-long-pause                                              |           376/506 (+442) |            333/506 (+1) |           431/506 (+39) |
| **Over an equally loud voice**                                      |           217/751 (+611) |            489/751 (+0) |           491/751 (+32) |
| equal-dry-1                                                         |            73/248 (+136) |            219/248 (+0) |            214/248 (+1) |
| equal-dry-2                                                         |            70/245 (+107) |            204/245 (+0) |            210/245 (+7) |
| equal-room                                                          |            74/258 (+368) |             66/258 (+0) |            67/258 (+24) |
| **Another voice before and between sentences**                      |           433/493 (+474) |            417/493 (+1) |            479/493 (+2) |
| between-sentences-5dB                                               |           433/493 (+474) |            417/493 (+1) |            479/493 (+2) |
| **Another voice after the user stops**                              |           481/493 (+950) |            381/493 (+1) |           480/493 (+16) |
| after-stop-10dB                                                     |           244/248 (+479) |            207/248 (+1) |            243/248 (+5) |
| after-stop0dB                                                       |           237/245 (+471) |            174/245 (+0) |           237/245 (+11) |
| **Only another voice**: inputs with any text                        |                    60/60 |                    2/60 |                    0/60 |
| After the stop: inputs with over 5 foreign words, at the end / ever |                  40 / 40 |                   0 / 0 |                   0 / 0 |
| First word, alone or over a quieter voice: median / p90 (seen)      | 1.38 / 10.99 s (163/180) | 2.45 / 4.65 s (157/180) | 1.79 / 3.04 s (170/180) |
| Helper crashes                                                      |                        0 |                       0 |                       0 |
| Helper CPU time / peak memory                                       |            5.7% / 82 MiB |         30.9% / 236 MiB |         24.4% / 228 MiB |

Every number is a sum over 20 speakers, not a percentage of users. The filter with the setting on still loses more than `Raw` when the user is alone, mostly at faded edges and in short first sentences whose voice doesn't resemble the sample.

On the 20 speakers used for tuning the order is the same: alone 1375, 1084 and 1336 of 1406 words; over a quieter voice 1828, 1423 and 1899 of 2341; equally loud 237, 436 and 453 of 703; only another voice, recordings with text, 60, 1 and 0 of 60.

First-word times in the table come from runs faster than real time on a shared, busy Mac. At microphone speed, for the first 6 held-out speakers, median seconds from the start of speech until a word of the opening stays on screen, over the recordings where all three found one:

|                                      |  Raw | Before |  Now |
| ------------------------------------ | ---: | -----: | ---: |
| Alone (23 of 24 recordings)          | 1.27 |   2.25 | 1.32 |
| Over a voice 10 dB quieter (8 of 12) | 5.29 |   3.04 | 1.97 |

The final text followed the end of the recording after a median of 89, 321 and 60 ms alone. CPU time excludes the GPU and Neural Engine. Over a quieter voice the new filter has the most to do. Three alternating runs of those 12 recordings took 84, 75 and 42 CPU seconds before and 60, 64 and 45 now, so there it costs about the same. Peak memory of both varies between about 200 and 500 MiB with what Core ML keeps loaded.

## What it doesn't do

- **Pauses over a quieter voice.** The user's original audio also carries what is behind it. Over a quieter voice that is about two words per recording, at most 11, against almost none before. It is the price of the words that are no longer lost.
- **Similar voices.** One of 180 recordings with only another voice, over all 60 speakers, still produces text: speaker 908 passes as 5105 with one sentence. The old filter let the same recording through, and three others with one or two words each. In the tuning set one other voice of 20 that spoke before the user came through with 17 words, because it resembled the user.
- **An equally loud voice in an echoing room.** All three lose most words.
- LibriSpeech is read aloud, the echo is computed, and there is no music, laughter or more than one other voice at a time. A real room still has to confirm it.

## Reproduce

Use the helper, model and Python environment of the [native setup](README.md#reproduce-on-apple-silicon), without the external models. Get the second corpus and extract both corpora completely:

```sh
curl -fL https://www.openslr.org/resources/12/dev-clean.tar.gz -o "$scratch/dev-clean.tar.gz"
shasum -a 256 "$scratch/dev-clean.tar.gz"
# 76f87d090650617fca0cac8f88b9416e0ebf80350acb97b343a85fa903728ab3
tar -xzf "$scratch/dev-clean.tar.gz" -C "$scratch"

for mode in raw filter; do
  "$scratch/venv/bin/python" -B tools/dictation-experiment/room_benchmark.py run --mode "$mode" \
    --split held --helper "$scratch/native/cake-dictation" --model "$model" \
    --corpus "$scratch/LibriSpeech/dev-clean" > "$scratch/room-$mode.jsonl"
done
"$scratch/venv/bin/python" -B tools/dictation-experiment/room_benchmark.py summarize \
  Raw="$scratch/room-raw.jsonl" Now="$scratch/room-filter.jsonl"
```

`--split tune` and `--split check` take `test-clean`. A run hands over 800 ms at a time as fast as the helper answers, and takes about half an hour with the filter; `--paced` replays at microphone speed. `summarize` refuses runs that didn't hear the same samples.
