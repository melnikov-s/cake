from contextlib import redirect_stdout
import io
import json
from pathlib import Path
import tempfile
import unittest

import numpy as np
import soundfile as sf

from benchmark import RATE
from room_benchmark import measure, summarize
from room_fixtures import RoomTrial, active_rms, impulse_response, trials


def corpus(root):
    """Two readers of modulated noise. Only levels and positions are tested, never speech."""
    rng = np.random.default_rng(1)
    for speaker in ("1", "2"):
        folder = root / speaker / "9"
        folder.mkdir(parents=True)
        lines = []
        for index in range(6):
            audio = rng.standard_normal(RATE * 6) * .05 * (1 + np.sin(np.arange(RATE * 6) / 900))
            name = f"{speaker}-9-{index:04}"
            sf.write(folder / f"{name}.flac", audio, RATE)
            lines.append(f"{name} " + " ".join(f"S{speaker}U{index}W{word}" for word in range(6)))
        (folder / f"{speaker}-9.trans.txt").write_text("\n".join(lines))


class RoomTests(unittest.TestCase):
    def test_trials_repeat_and_place_the_voices(self):
        with tempfile.TemporaryDirectory() as scratch:
            corpus(Path(scratch))
            first = trials(Path(scratch), "1", ["2"])
            again = trials(Path(scratch), "1", ["2"])
        self.assertEqual(len(first), 18)
        for a, b in zip(first, again):
            np.testing.assert_array_equal(a.pcm, b.pcm)
        by_name = {trial.name: trial for trial in first}
        self.assertEqual(by_name["other-only-10dB"].target, [])
        self.assertEqual(by_name["alone-pauses"].background, [])
        quiet, loud = (active_rms(by_name[f"other-only{db}dB"].pcm) for db in (-20, 0))
        self.assertAlmostEqual(20 * np.log10(loud / quiet), 20, delta=.6)
        stop = by_name["after-stop0dB"]
        gap = stop.pcm[round((stop.end_s + .05) * RATE):round((stop.end_s + .25) * RATE)]
        later = stop.pcm[round((stop.end_s + 1) * RATE):round((stop.end_s + 3) * RATE)]
        self.assertGreater(active_rms(later), 10 * active_rms(gap))
        turns = by_name["between-sentences-5dB"]
        self.assertLess(turns.onset_s, 6)
        self.assertLess(active_rms(turns.pcm[round(5.15 * RATE):round(5.35 * RATE)]),
                        .1 * active_rms(turns.pcm[:5 * RATE]))

    def test_echo_arrives_after_the_direct_sound(self):
        response = impulse_response(np.random.default_rng(3), .6, .4)
        self.assertEqual(np.argmax(np.abs(response)), 8)
        self.assertGreater(np.abs(response[RATE // 20:RATE // 5]).max(), 1e-3)

    def test_measure_counts_the_users_and_foreign_words(self):
        trial = RoomTrial("x", "quieter", "1", np.zeros(1), ["move", "the", "lamp"],
                          ["the", "news", "tonight"], onset_s=1.0, end_s=2.0)
        got = measure(trial, [(1.5, "Move"), (2.0, "News"), (2.5, "Move the"),
                              (4.0, "Move the news lamp.")])
        self.assertEqual(got, dict(kept=3, spoken=3, edits=1, foreign=1, foreign_peak=1,
                                   most_words=4, first_word_s=1.5))
        self.assertIsNone(measure(trial, [(1.5, "Move"), (3.0, "")])["first_word_s"])

    def test_summary_refuses_different_inputs(self):
        row = dict(kind="alone", speaker="1", case="x", input_pcm_sha256="a", kept=1, spoken=2,
                   foreign=0, foreign_peak=0, most_words=1, first_word_s=.5)
        usage = dict(summary=True, helper_cpu_s=1, audio_s=10, helper_peak_rss_mib=20)
        with tempfile.TemporaryDirectory() as scratch:
            paths = [Path(scratch) / name for name in ("a", "b", "c")]
            for path, digest in zip(paths, ("a", "a", "b")):
                path.write_text("\n".join(map(json.dumps, (row | dict(input_pcm_sha256=digest), usage))))
            with redirect_stdout(io.StringIO()) as printed:
                summarize([f"one={paths[0]}", f"two={paths[1]}"])
            self.assertIn("| x | 1/2 (+0) | 1/2 (+0) |", printed.getvalue())
            with self.assertRaises(ValueError):
                summarize([f"one={paths[0]}", f"two={paths[2]}"])


if __name__ == "__main__":
    unittest.main()
