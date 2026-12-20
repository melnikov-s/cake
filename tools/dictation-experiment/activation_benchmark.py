#!/usr/bin/env python3
"""Compare open-on-match activation with raw and stock continuous dictation on public fixtures."""

import argparse
from collections import Counter
from contextlib import ExitStack
from dataclasses import dataclass, field
import json
from pathlib import Path
import platform
import tempfile
import time

import numpy as np

from activation import Activation, NativeProbe
from benchmark import (Case, ENROLLMENTS, HOP, Helper, PAIRS, RATE, load_clip, load_reference,
                       make_case, onset_aligned, prepare_voice, replay, rms, words)

MODES = ("raw", "filter", "pause", "absence")
TV_BOOKENDS = {
    "1320-122617-0022": ("1320-122617-0018", "1320-122617-0019"),
    "7176-88083-0008": ("7176-88083-0005", "7176-88083-0006"),
    "1320-122617-0024": ("1320-122617-0020", "1320-122617-0021"),
}


@dataclass
class Trial:
    case: Case
    target_spans: list[tuple[float, float]] = field(default_factory=list)
    phase_words: dict[str, list[str]] = field(default_factory=dict)


def trim(audio):
    return onset_aligned(onset_aligned(audio)[::-1])[::-1]


def fixture_suite(corpus, target_id, tv_id):
    original = load_clip(corpus, target_id)
    target = trim(original)
    ref = load_reference(corpus, target_id)
    tv = trim(load_clip(corpus, tv_id))
    tv_ref = load_reference(corpus, tv_id)
    before_id, after_id = TV_BOOKENDS[tv_id]
    before = trim(load_clip(corpus, before_id))
    before_ref = load_reference(corpus, before_id)
    after = trim(load_clip(corpus, after_id))
    after_ref = load_reference(corpus, after_id)
    empty = np.empty(0, dtype=np.float32)

    def solo(name, stem, transcript):
        case = make_case(name, stem, transcript, empty, [])
        return Trial(case, [(case.onset_s, case.onset_s + len(stem) / RATE)])

    yield solo("clean", target, ref)
    yield Trial(make_case("tv-only", empty, [], np.concatenate([before, tv, after]),
                          before_ref + tv_ref + after_ref),
                phase_words={"only": before_ref + tv_ref + after_ref})
    yield Trial(make_case("short-tv-only", empty, [], tv[:4_800], []))
    for db in (6, 0, -6):
        case = make_case(f"overlap-{db:+}dB", target, ref, tv, tv_ref, db=db)
        yield Trial(case, [(case.onset_s, case.onset_s + len(target) / RATE)], {"mixed": tv_ref})
    # Make TV speech continuous at the endpoints (no inserted quiet). Repeat the
    # middle utterance if needed so the scored TV-only tail starts after target offset.
    repetitions = (len(target) + len(tv) - 1) // len(tv)
    middle = np.tile(tv, repetitions)
    mixed_ref = tv_ref * repetitions
    case = make_case("tv-leads-and-continues", target, ref, np.concatenate([before, middle, after]),
                     before_ref + mixed_ref + after_ref, db=0, tv_lead_s=len(before) / RATE)
    yield Trial(case, [(case.onset_s, case.onset_s + len(target) / RATE)],
                {"before": before_ref, "mixed": mixed_ref, "after": after_ref})

    clean = solo("quiet-pause-rearm", target, ref)
    start, end = clean.target_spans[0]
    # Keep the stock 1.6 s settling tail as a real gap, then TV-only speech, then
    # the same target utterance for a second onset. Leave no second quiet gap.
    interlude = after * (0.04 / rms(after))
    second = (len(clean.case.pcm) + len(interlude)) / RATE
    signal = np.concatenate([clean.case.pcm, interlude, clean.case.pcm[round(start * RATE):]])
    signal = np.pad(signal, (0, (-len(signal)) % HOP))
    yield Trial(Case(clean.case.name, signal, ref * 2, after_ref, start),
                [(start, end), (second, second + end - start)], {"gap": after_ref})

    if target_id == "6930-75918-0000":
        # The 300 ms 'place' crop is also used by the stock regression fixture.
        short = trim(original[32_000:36_800])
        yield solo("short-clean", short, ["place"])
        case = make_case("short-overlap", short, ["place"], tv, tv_ref)
        yield Trial(case, [(case.onset_s, case.onset_s + len(short) / RATE)], {"mixed": tv_ref})


def edit_counts(reference, heard):
    """Minimum edits; on ties prefer a match, then substitution, deletion, insertion."""
    prev = [(0, 0, i) for i in range(len(heard) + 1)]  # D/S/I
    for i, want in enumerate(reference, 1):
        row = [(i, 0, 0)]
        for j, got in enumerate(heard, 1):
            d, s, ins = prev[j - 1]
            if want == got:
                row.append((d, s, ins))
            else:
                a, b, c = prev[j]
                x, y, z = row[-1]
                row.append(min(((d, s + 1, ins), (a + 1, b, c), (x, y, z + 1)), key=sum))
        prev = row
    return dict(zip(("target_deletions", "target_substitutions", "hypothesis_insertions"), prev[-1]))


def measure(trial, events):
    case = trial.case
    final = words(events[-1][1])
    hypotheses = [words(text) for _, text in events]
    early = [len(tokens) for (when, _), tokens in zip(events, hypotheses)
             if case.onset_s is None or when < case.onset_s]
    phase_leak = {}
    for phase, refs in trial.phase_words.items():
        ambiguous = set(case.target)
        for other_phase, other_refs in trial.phase_words.items():
            if other_phase != phase:
                ambiguous.update(other_refs)
        attributable = Counter(word for word in refs if word not in ambiguous)
        phase_leak[phase] = dict(
            attributable=attributable.total(),
            final=(attributable & Counter(final)).total(),
            peak=max((attributable & Counter(tokens)).total() for tokens in hypotheses),
        )
    first = case.target[0] if case.target and case.target[0] not in case.tv else None
    return {**edit_counts(case.target, final), "final_words": len(final),
            "first_target_word_retained": first in final if first is not None else None,
            "peak_words_before_target": max(early, default=0), "phase_leak": phase_leak}


def run(args, emit):
    model = args.model.resolve()
    binary = args.helper.resolve()
    staged = [(target, tv, [trial for trial in fixture_suite(args.corpus, target, tv)
                            if not args.case or args.case in trial.case.name])
              for _, target, tv in PAIRS]
    if not any(trials for _, _, trials in staged):
        raise ValueError("No matching cases")
    activated = args.mode in ("pause", "absence")
    with ExitStack() as stack:
        def launch():
            scratch = stack.enter_context(tempfile.TemporaryDirectory(prefix="cake-activation-ctc-"))
            start = time.perf_counter()
            helper = Helper(binary, model, scratch)
            stack.callback(helper.close)
            if helper.read("ready") is not True:
                raise RuntimeError("Native helper did not warm up")
            return helper, round((time.perf_counter() - start) * 1000)

        recognizer, ready_ms = launch()
        verifier, verifier_ready_ms = launch() if activated else (None, None)
        emit(dict(recognizer_ready_ms=ready_ms, verifier_ready_ms=verifier_ready_ms))
        for target, tv, trials in staged:
            if not trials:
                continue
            enrollment = ENROLLMENTS[target][0] if args.mode != "raw" else None
            if enrollment:
                start = time.perf_counter()
                prepare_voice(verifier or recognizer, [load_clip(args.corpus, enrollment)])
                emit(dict(target_clip=target, enrollment_clip=enrollment,
                          enrollment_ms=round((time.perf_counter() - start) * 1000)))
            for trial in trials:
                run_id = f"{target}:{trial.case.name}"
                probe = NativeProbe(verifier, run_id) if activated else None
                activation = Activation(probe, args.mode) if activated else None
                native_mode = "filter" if args.mode == "filter" else "raw"
                row = replay(recognizer, trial.case, run_id, native_mode, None, activation=activation,
                             inspect_events=lambda events: measure(trial, events))
                if native_mode == "filter":
                    recognizer.request("endRound", "roundEnded", speakerRoundId=run_id)
                if activated:
                    probe.reset()
                    row.update(activation.evidence())
                    row["opens_before_target"] = sum(
                        "open_s" in t and (trial.case.onset_s is None or t["open_s"] < trial.case.onset_s)
                        for t in activation.transitions)
                emit(dict(target_clip=target, tv_clip=tv, enrollment_clip=enrollment,
                          target_spans_s=trial.target_spans, **row))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--mode", choices=MODES, required=True)
    parser.add_argument("--helper", type=Path, required=True)
    parser.add_argument("--model", type=Path, required=True)
    parser.add_argument("--corpus", type=Path, required=True, help="LibriSpeech/test-clean only")
    parser.add_argument("--case", help="Run only case names containing this substring")
    args = parser.parse_args()
    if platform.system() != "Darwin" or platform.machine() != "arm64":
        parser.error("The stock Core ML helper requires Apple Silicon macOS")
    run(args, lambda row: print(json.dumps(dict(mode=args.mode, **row)), flush=True))


if __name__ == "__main__":
    main()
