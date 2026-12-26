# Session-churn latency and memory

`pnpm measure:session-churn` runs a fixed session circuit in a hidden, isolated slim Cake. It measures how switch and typing latency change with repeated use, and how much memory remains when the same chat and draft are back on screen. This is an investigation tool, not a CI gate, an accepted baseline, or a model benchmark. It does not use your Cake profile or send prompts.

```sh
# Check the harness: four sessions, one warm-up + two measured laps; not a performance target.
pnpm measure:session-churn --smoke

# Collect chronological timings and memory for the working tree (32 sessions, 1 + 3 laps).
pnpm measure:session-churn

# Open more distinct sessions than Cake keeps transcripts for; one lap is enough.
pnpm measure:session-churn --sessions 60 --laps 1

# A/A: measure run-to-run noise first, from a clean checkout.
pnpm measure:session-churn --baseline HEAD

# Compare a candidate to a named control, alternating fresh launches A, B, B, A.
pnpm measure:session-churn --baseline <control-commit>

# More laps in the same app process, without increasing the fixture or live chat count.
pnpm measure:session-churn --laps 12 --output .performance-captures/churn-soak
```

`--sessions` accepts 4–120 distinct sessions. `--laps` accepts 1–20 **measured** laps per launch. Each additional lap adds one switch per session (32 by default, four with `--smoke`); a comparison makes four launches. The runner builds slim once per distinct application, before measurement. It exports the control revision to a temporary directory; it never changes the current checkout. Locked dependencies must match. A clean A/A reuses the same built application but still gets four separate processes and profiles. Run comparisons on the same idle machine and power configuration; the queues serialize this workload's launches, not all other work on the desktop.

## What is measured

- **Circuit:** Begin at session 0, visit 1 through N−1 and return to 0 on every lap. Each generated session has 12 saved messages, its own transcript marker and an unsent draft. An unused loopback model lets session runtimes start without provider access. Check the destination, type in its composer, and remove the edit; nothing is submitted. Fixture generation, app startup and initial navigation are outside timing. The first complete lap warms all destinations.
- **Latency (ms):** Renderer event to the destination transcript/composer being ready; composer keydown to the expected controlled value at a frame opportunity. Hidden DOM readiness isn't physical pixel presentation. Median and nearest-rank p95 pool the measured visits only; per-lap numbers, including warm-up, show early/late differences.
- **Memory (MiB):** Record main and selected renderer JS heap usage and Electron working sets by PID. Sample after each visit outside the timed interval and after a fixed one-second pause at the anchor, including before the circuit. An idle checkpoint is not proof of completed GC or an empty event queue. No CPU/heap profiling or full trace, and no forced GC in the measured laps. JS heap is not total process memory; OS working sets can share pages and are **not summed** as unique app memory.
- **Growth per distinct session (MiB):** The first lap opens every session for the first time. Eight times along it, outside the timed intervals, force garbage collection and record the renderer heap. Report the slope over all these checkpoints, and over the second half of the sessions. Memory kept for each opened session shows only here: later laps reopen the same sessions and add nothing. With a retention limit, the second-half slope falls once the lap has passed the limit, so open well over twice as many sessions as Cake keeps.
- **Trend:** Report the highest **sampled** value (including warm-up), final idle value, and a least-squares slope in MiB per 100 switches through the end-of-warm-up and subsequent idle checkpoints. The slope excludes first-touch growth and can be negative. Inspect the series: an allocation high-water mark or positive short-run slope isn't proof of a leak. Between-checkpoint peaks may be missed. Helpers are listed by PID with their sampled peak and final working set when still present; they aren't matched across launches.

## Reading a comparison

Results go into a **new** directory under `.performance-captures/session-churn/` by default. `manifest.json` identifies revisions, candidate dirty status, workload, launch order and environment. Each launch writes its raw visits and checkpoints. `summary.json` is written only after every requested launch completes and validates; it includes per-lap timings/idle memory, per-launch summaries, and (for ABBA) control and candidate statistics side by side. Keep raw files with the summary. Use clean revisions for reviewable evidence.

For each statistic, `delta` = mean(candidate launches) − mean(control launches), in the statistic's own units. `repeatSpread` is the larger of the two within-build absolute differences. A delta no larger in magnitude than that spread is **inconclusive**. `higher`/`lower` describes a difference outside the observed spread, **not** statistical significance, an overall score or a pass/fail. Choose a primary metric before optimizing; inspect the others for tradeoffs and rerun promising changes. For the separate calibrated latency suite, see [user-visible performance checks](user-performance.md).
