import base64
from itertools import chain
import unittest
from unittest.mock import patch

import numpy as np

from activation import ABSENCE_WINDOWS, CENTER, LOOKAHEAD, PAUSE_FRAMES, PREROLL, VAD_FRAME
from activation import Activation, NativeProbe
from activation_benchmark import MODES, Trial, edit_counts, measure
from benchmark import Case, HOP, RATE, replay
from summarize_activation import compare


class Probe:
    def __init__(self, matches, speech=()):
        self.matches = iter(matches)
        self.talking = iter(speech)
        self.windows = []
        self.vad = []
        self.resets = 0

    def match(self, pcm):
        self.windows.append(pcm.copy())
        return next(self.matches)

    def speech(self, pcm):
        self.vad.append(pcm.copy())
        return next(self.talking)

    def reset(self):
        self.resets += 1


def drive(activation, original):
    output = [activation.push(hop) for hop in original.reshape(-1, HOP)]
    return np.concatenate([block for block in chain(output, [activation.finish()]) if block is not None])


class ActivationTests(unittest.TestCase):
    def test_rejection_never_reaches_recognizer_and_match_backfills_original_across_seam(self):
        probe = Probe([False, True], [True])
        gate = Activation(probe, "pause")
        match_at = CENTER * 2 + LOOKAHEAD
        original = np.linspace(-0.25, 0.8, match_at + HOP * 26, dtype=np.float32)
        wire = drive(gate, original)
        start = CENTER - PREROLL
        np.testing.assert_array_equal(wire[:start], 0)
        np.testing.assert_array_equal(wire[start:], original[start:])
        np.testing.assert_array_equal(probe.windows[0], original[:CENTER + LOOKAHEAD])
        np.testing.assert_array_equal(probe.windows[1], original[CENTER + LOOKAHEAD:match_at])
        self.assertEqual(gate.transitions, [{"open_s": match_at / RATE, "raw_from_s": start / RATE}])
        self.assertEqual(len(probe.vad[0]), VAD_FRAME)
        self.assertEqual(probe.resets, 0)

    def test_pause_reset_requires_consecutive_silero_nonspeech_then_a_fresh_match(self):
        probe = Probe([True, True], [False, False, True] + [False] * PAUSE_FRAMES)
        gate = Activation(probe, "pause")
        first = CENTER + LOOKAHEAD
        reset = first + (6 * VAD_FRAME + HOP - 1) // HOP * HOP
        original = np.linspace(0.01, 0.8, reset + first, dtype=np.float32)
        wire = drive(gate, original)
        np.testing.assert_array_equal(wire, original)
        self.assertEqual(gate.transitions[1:], [{"reset_s": reset / RATE},
                                                {"open_s": len(original) / RATE, "raw_from_s": reset / RATE}])
        np.testing.assert_array_equal(probe.windows[1], original[reset:])
        self.assertEqual(probe.resets, 1)

    def test_absence_resets_on_two_rejects_even_if_audio_continues(self):
        probe = Probe([True, False, True] + [False] * ABSENCE_WINDOWS)
        gate = Activation(probe, "absence")
        reset = CENTER + LOOKAHEAD + (2 + ABSENCE_WINDOWS) * CENTER
        original = np.ones(reset + CENTER, dtype=np.float32) * 0.1
        wire = drive(gate, original)
        np.testing.assert_array_equal(wire[:reset], original[:reset])
        np.testing.assert_array_equal(wire[reset:], 0)
        self.assertEqual(gate.transitions[-1], {"reset_s": reset / RATE})
        self.assertEqual(probe.resets, 1)
        self.assertEqual(probe.vad, [])

    def test_incomplete_window_at_eof_cannot_unlock(self):
        probe = Probe([])
        gate = Activation(probe, "pause")
        wire = drive(gate, np.full(CENTER, 0.6, dtype=np.float32))
        np.testing.assert_array_equal(wire, np.zeros(CENTER, dtype=np.float32))
        self.assertEqual(gate.transitions, [])

    def test_native_probe_only_reads_the_speaker_bit_and_resets_round_id(self):
        calls = []

        class Helper:
            def request(self, operation, expected, **kwargs):
                calls.append((operation, expected, kwargs))
                return expected != "speakerPassedSpeech"

        probe = NativeProbe(Helper(), "case")
        pcm = np.zeros(HOP, dtype=np.float32)
        self.assertIs(probe.match(pcm), False)
        self.assertIs(probe.speech(pcm), True)
        probe.reset()
        probe.match(pcm)
        self.assertEqual([(op, expected) for op, expected, _ in calls], [
            ("transcribe", "speakerPassedSpeech"), ("detectSpeech", "speech"),
            ("endRound", "roundEnded"), ("transcribe", "speakerPassedSpeech")])
        self.assertEqual(calls[1][2]["captureId"], calls[2][2]["speakerRoundId"])
        self.assertNotEqual(calls[2][2]["speakerRoundId"], calls[3][2]["speakerRoundId"])
        self.assertFalse(calls[0][2]["final"])

    def test_activated_replay_uses_raw_decoder_with_identity_preserved_after_opening(self):
        class Helper:
            def __init__(self):
                self.requests = []

            def request(self, operation, expected, **kwargs):
                self.requests.append(kwargs)
                return "Go!"

        original = np.linspace(-0.3, 0.8, 10 * HOP, dtype=np.float32)
        helper = Helper()
        with patch("activation.CENTER", 3 * HOP), patch("activation.LOOKAHEAD", 2 * HOP), \
                patch("activation.PREROLL", HOP), patch("benchmark.BATCH", 3 * HOP):
            activation = Activation(Probe([False, True]), "pause")
            trial = Trial(Case("test", original, ["go"], [], 0))
            row = replay(helper, trial.case, "test", "raw", None, activation=activation,
                         inspect_events=lambda events: measure(trial, events))
        wire = b"".join(base64.b64decode(req["pcm"]) for req in helper.requests)
        heard = np.frombuffer(wire, dtype="<f4")
        np.testing.assert_array_equal(heard[:2 * HOP], 0)
        np.testing.assert_array_equal(heard[2 * HOP:], original[2 * HOP:])
        self.assertTrue(all("speakerRoundId" not in req for req in helper.requests))
        self.assertTrue(helper.requests[-1]["final"])
        self.assertEqual(row["target_retained"], 1)
        self.assertTrue(row["first_target_word_retained"])

    def test_phase_leak_excludes_shared_words_and_preserves_retracted_exposure(self):
        case = Case("phases", np.empty(0), ["go", "home"],
                    ["go", "shared", "before", "shared", "after"], 1.2)
        trial = Trial(case, phase_words={"before": ["go", "shared", "before"],
                                        "after": ["shared", "after"]})
        result = measure(trial, [(0.8, "before go shared"), (2.5, "go home after")])
        self.assertEqual(result["phase_leak"], {"before": {"final": 0, "peak": 1, "attributable": 1},
                                                "after": {"final": 1, "peak": 1, "attributable": 1}})
        self.assertEqual(result["peak_words_before_target"], 3)
        self.assertIsNone(result["first_target_word_retained"])
        self.assertEqual(edit_counts(["go", "right", "back", "now"], ["go", "left", "now"]),
                         dict(target_deletions=1, target_substitutions=1, hypothesis_insertions=0))

    def test_comparison_rejects_incomplete_duplicate_and_mismatched_trials(self):
        rows = [dict(mode=mode, case="test", target_clip="a", input_pcm_sha256="same")
                for mode in MODES]
        self.assertEqual(compare(rows)[0]["trials_per_arm"], 1)
        with self.assertRaisesRegex(ValueError, "same nonempty set"):
            compare(rows[:-1])
        with self.assertRaisesRegex(ValueError, "Duplicate"):
            compare(rows + [rows[0]])
        rows[-1]["input_pcm_sha256"] = "different"
        with self.assertRaisesRegex(ValueError, "input PCM hashes"):
            compare(rows)


if __name__ == "__main__":
    unittest.main()
