#!/usr/bin/env python3
"""Compare raw dictation and voice filters on public voices in a simulated room."""

import argparse
from collections import Counter
import json
from pathlib import Path
import platform
import statistics
import tempfile
import time

from benchmark import (BATCH, Case, Helper, RATE, accuracy, aligned_count, encoded_pcm,
                       prepare_voice, process_usage, replay, words)

ROWS = (("alone", "Alone"), ("quieter", "Over a quieter voice"),
        ("equal", "Over an equally loud voice"), ("between", "Another voice before and between sentences"),
        ("after", "Another voice after the user stops"))


def foreign_words(target, background, heard):
    """Words heard that only the other voice said."""
    said = set(target)
    return sum((Counter(word for word in background if word not in said) & Counter(heard)).values())


def edits(reference, heard):
    previous = list(range(len(heard) + 1))
    for i, want in enumerate(reference, 1):
        row = [i]
        for j, got in enumerate(heard, 1):
            row.append(min(previous[j] + 1, row[-1] + 1, previous[j - 1] + (want != got)))
        previous = row
    return previous[-1]


def measure(trial, events):
    """`events` are (seconds, text) replies, the last one final."""
    final = words(events[-1][1])
    heard = [words(text) for _, text in events]
    # Any of the first four words, because a single one may never be recognized.
    opening = {word for word in trial.target[:4] if word not in trial.background}
    first = None
    for (when, _), text in zip(reversed(events), reversed(heard)):
        if not opening.intersection(text):
            break
        first = when - trial.onset_s
    foreign = [foreign_words(trial.target, trial.background, text) for text in heard]
    return dict(
        kept=aligned_count(trial.target, final), spoken=len(trial.target),
        edits=edits(trial.target, final), foreign=foreign[-1], foreign_peak=max(foreign),
        most_words=max(map(len, heard)), first_word_s=first and round(first, 3))


def enroll(helper, samples):
    for index, sample in enumerate(samples):
        try:
            return prepare_voice(helper, [sample])
        except RuntimeError:
            if index == len(samples) - 1:
                raise


def run(args):
    from room_fixtures import suite

    with tempfile.TemporaryDirectory(prefix="cake-room-") as scratch:
        def launch():
            started = Helper(args.helper.resolve(), args.model.resolve(), scratch)
            started.read("ready")
            return started

        helper = launch()
        try:
            speaker, seconds, computed, count = None, 0.0, 0.0, 0
            for trial in suite(args.corpus, args.split, args.voices):
                if args.case and args.case not in trial.name:
                    continue
                if args.mode == "filter" and speaker != trial.speaker:
                    enroll(helper, trial.enrollments)
                    speaker = trial.speaker
                count += 1
                key = f"{trial.speaker}:{trial.name}"
                case = Case(trial.name, trial.pcm, trial.target, trial.background, trial.onset_s)
                if args.paced:
                    row = replay(helper, case, key, args.mode, None,
                                 inspect_events=lambda events: measure(trial, events))
                else:
                    events, clock, crashed = [], 0.0, False
                    for start in range(0, len(trial.pcm), BATCH):
                        batch = trial.pcm[start:start + BATCH]
                        begin = time.perf_counter()
                        try:
                            text = helper.request(
                                "transcribe", "text", utteranceId=key, pcm=encoded_pcm(batch),
                                final=start + BATCH >= len(trial.pcm),
                                **(dict(speakerRoundId=key) if args.mode == "filter" else {}))
                        except (RuntimeError, BrokenPipeError):
                            # The user keeps what was shown last.
                            crashed, speaker = True, None
                            helper.process.kill()
                            helper.process.wait()
                            helper = launch()
                            break
                        spent = time.perf_counter() - begin
                        computed += spent
                        # When this reply would have come in a live session.
                        clock = max(clock, (start + len(batch)) / RATE) + spent
                        events.append((clock, text))
                    row = {**accuracy(case, events), **measure(trial, events), "crashed": crashed}
                if args.mode == "filter" and speaker:
                    helper.request("endRound", "roundEnded", speakerRoundId=key)
                seconds += len(trial.pcm) / RATE
                print(json.dumps(dict(kind=trial.kind, speaker=trial.speaker, **row)), flush=True)
            if not count:
                raise ValueError("No matching cases")
        finally:
            helper.close()
    print(json.dumps(dict(summary=True, audio_s=round(seconds, 1), waited_s=round(computed, 1),
                          **process_usage())))


def summarize(paths):
    arms = {}
    for item in paths:
        name, path = item.split("=", 1)
        rows = [json.loads(line) for line in Path(path).read_text().splitlines()]
        arms[name] = ([row for row in rows if "kind" in row], next(r for r in rows if "summary" in r))
    inputs = [{(r["speaker"], r["case"]): r["input_pcm_sha256"] for r in rows}
              for rows, _ in arms.values()]
    if any(other != inputs[0] for other in inputs) or not inputs[0]:
        raise ValueError("The arms did not hear the same inputs")

    def total(rows, key):
        return sum(row[key] for row in rows)

    table = [["", *arms], ["---", *["---:"] * len(arms)]]
    cases = list(dict.fromkeys((r["kind"], r["case"]) for r in next(iter(arms.values()))[0]))
    for kind, title in ROWS:
        for name in [None, *[case for group, case in cases if group == kind]]:
            line = [f"**{title}**" if name is None else name]
            for rows, _ in arms.values():
                chosen = [r for r in rows if r["kind"] == kind and name in (None, r["case"])]
                line.append(f"{total(chosen, 'kept')}/{total(chosen, 'spoken')} "
                            f"(+{total(chosen, 'foreign')})")
            table.append(line)
    lone = {name: [r for r in rows if r["kind"] == "other"] for name, (rows, _) in arms.items()}
    table.append(["**Only another voice**: inputs with any text", *[
        f"{sum(r['most_words'] > 0 for r in rows)}/{len(rows)}" for rows in lone.values()]])
    after = {name: [r for r in rows if r["kind"] == "after"] for name, (rows, _) in arms.items()}
    table.append(["After the stop: inputs with over 5 foreign words, at the end / ever", *[
        f"{sum(r['foreign'] > 5 for r in rows)} / {sum(r['foreign_peak'] > 5 for r in rows)}"
        for rows in after.values()]])
    line = ["First word, alone or over a quieter voice: median / p90 (seen)"]
    for rows, _ in arms.values():
        chosen = [r for r in rows if r["kind"] in ("alone", "quieter")]
        times = sorted(r["first_word_s"] for r in chosen if r["first_word_s"] is not None)
        line.append(f"{statistics.median(times):.2f} / {times[int(len(times) * .9)]:.2f} s "
                    f"({len(times)}/{len(chosen)})" if times else "-")
    table.append(line)
    table.append(["Helper crashes", *[
        str(sum(r.get("crashed", False) for r in rows)) for rows, _ in arms.values()]])
    table.append(["Helper CPU time / peak memory", *[
        f"{usage['helper_cpu_s'] / usage['audio_s'] * 100:.1f}% / {usage['helper_peak_rss_mib']:.0f} MiB"
        for _, usage in arms.values()]])
    for line in table:
        print("| " + " | ".join(line) + " |")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    runner = commands.add_parser("run", help="Print one JSON line per input")
    runner.add_argument("--mode", choices=("raw", "filter"), required=True)
    runner.add_argument("--split", choices=("tune", "check", "held"), required=True)
    runner.add_argument("--helper", type=Path, required=True)
    runner.add_argument("--model", type=Path, required=True)
    runner.add_argument("--corpus", type=Path, required=True, help="LibriSpeech/test-clean, or LibriSpeech/dev-clean for held")
    runner.add_argument("--voices", type=int, help="Only the first enrolled speakers of the split")
    runner.add_argument("--case", help="Run only case names containing this substring")
    runner.add_argument("--paced", action="store_true", help="Replay at microphone speed")
    summary = commands.add_parser("summarize", help="Print one table for several runs")
    summary.add_argument("runs", nargs="+", metavar="NAME=FILE")
    args = parser.parse_args()
    if args.command == "summarize":
        return summarize(args.runs)
    if platform.system() != "Darwin" or platform.machine() != "arm64":
        parser.error("The Core ML helper requires Apple Silicon macOS")
    run(args)


if __name__ == "__main__":
    main()
