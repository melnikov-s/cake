#!/usr/bin/env python3
"""Verify matching activation trials and aggregate the JSONL from all four arms."""

import argparse
from collections import defaultdict
import hashlib
import json
from pathlib import Path
from statistics import median


MODES = ("raw", "filter", "pause", "absence")


def compare(rows):
    trials = {mode: {} for mode in MODES}
    for row in rows:
        if "case" not in row:
            continue
        key = row["target_clip"], row["case"]
        arm = trials[row["mode"]]
        if key in arm:
            raise ValueError(f"Duplicate trial in {row['mode']}: {key}")
        arm[key] = row
    hashes = {key: row["input_pcm_sha256"] for key, row in trials["raw"].items()}
    if not hashes or any({key: row["input_pcm_sha256"] for key, row in arm.items()} != hashes
                         for arm in trials.values()):
        raise ValueError("Arms must contain the same nonempty set of trials and input PCM hashes")
    manifest = "".join(f"{clip} {case} {sha}\n" for (clip, case), sha in sorted(hashes.items()))
    return dict(trials_per_arm=len(hashes), input_manifest_sha256=hashlib.sha256(manifest.encode()).hexdigest()), trials


def aggregate(rows):
    stable = [r["first_stable_target_word_partial_ms"] for r in rows
              if r["first_stable_target_word_partial_ms"] is not None]
    phase = defaultdict(lambda: dict(final=0, peak=0, attributable=0))
    for row in rows:
        for label, counts in row["phase_leak"].items():
            for key, value in counts.items():
                phase[label][key] += value
    totals = ("target_retained", "target_total", "target_deletions", "target_substitutions",
              "hypothesis_insertions", "final_words", "clipped_samples")
    return {
        "trials": len(rows),
        "duration_s": round(sum(r["duration_s"] for r in rows), 3),
        **{field: sum(r[field] for r in rows) for field in totals},
        "scorable_first_words": sum(r["first_target_word_retained"] is not None for r in rows),
        "first_word_retained": sum(r["first_target_word_retained"] is True for r in rows),
        "stable_partial_count": len(stable),
        "stable_partial_median_ms": round(median(stable), 1) if stable else None,
        "trials_with_hypothesis_before_target": sum(r["peak_words_before_target"] > 0 for r in rows),
        "trials_with_final_text": sum(r["final_words"] > 0 for r in rows),
        "gate_opens_before_target": (sum(r["opens_before_target"] for r in rows)
                                     if "opens_before_target" in rows[0] else None),
        "phase_leak": dict(phase),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("results", nargs="+", type=Path)
    args = parser.parse_args()
    manifest, trials = compare(json.loads(line) for path in args.results for line in path.read_text().splitlines())
    print(json.dumps(manifest))
    for mode, arm in trials.items():
        groups = defaultdict(list)
        for (_, case), row in arm.items():
            groups[case].append(row)
        target_bearing = [row for row in arm.values() if row["target_total"]]
        if target_bearing:
            groups["target-bearing"] = target_bearing
        groups["all"] = list(arm.values())
        for case, rows in groups.items():
            print(json.dumps(dict(mode=mode, case=case, **aggregate(rows))))


if __name__ == "__main__":
    main()
