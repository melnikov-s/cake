import base64
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import numpy as np
import soundfile as sf

from benchmark import (
    BACKLOG,
    Case,
    BATCH,
    HOP,
    RATE,
    PendingPCM,
    first_word_latency,
    load_room,
    make_case,
    prepare_voice,
    onset_aligned,
    replay,
    rms,
    score,
    words,
)


from separator import CENTER, CONTEXT, RAMP, BlockSeparator, choose_track


class BenchmarkTests(unittest.TestCase):
    def test_scores_in_order_with_conservative_tv_attribution(self):
        result = score(words("go now go"), words("go fast fast"), "Fast? Now go fast fast.")
        self.assertEqual(result, dict(target_retained=2, target_total=3, tv_leaked=2,
                                      tv_attributable=2, unattributed_words=0))
        self.assertEqual(score([], words("Stop!"), "STOP. Or don't!")["unattributed_words"], 2)

    def test_onset_ignores_retracted_appearances_and_shared_words(self):
        events = [(0.1, "Concord"), (0.4, "Concord"), (0.6, "record"),
                  (0.9, "Concord"), (1.0, "Concord returned")]
        self.assertEqual(first_word_latency(events, ["concord"], [], 0.2), 700)
        self.assertIsNone(first_word_latency(events, ["concord"], ["concord"], 0.2))
        self.assertIsNone(first_word_latency(events[:-2], ["concord"], [], 0.2))

    def test_mixture_uses_the_requested_gain_and_preserves_onsets(self):
        # Alternating nonzero samples make the stems independently measurable in the mix.
        target = onset_aligned(np.r_[np.zeros(HOP), np.tile([0.1, 0], HOP)].astype(np.float32))
        tv = np.tile([0, 0.6], HOP * 2).astype(np.float32)
        case = make_case("gain", target, ["go"], tv, ["stop"], db=-6, tv_lead_s=HOP / RATE)
        onset = round(case.onset_s * RATE)
        mixture = case.pcm[onset:onset + len(target)]
        self.assertEqual(onset, RATE // 5 + HOP)
        self.assertEqual(len(target), 2 * HOP)
        self.assertAlmostEqual(rms(mixture[::2]) / rms(mixture[1::2]), 10 ** (-6 / 20), places=6)
        self.assertTrue(np.all(case.pcm[:RATE // 5] == 0))
        self.assertTrue(np.all(case.pcm[-RATE:] == 0))
        self.assertEqual(len(case.pcm) % HOP, 0)

    def test_pending_pcm_drains_in_order_and_bounds_backlog(self):
        pcm = PendingPCM()
        hops = list(range(BATCH // HOP))
        for hop in hops:
            pcm.put(hop)
        self.assertEqual(pcm.take(), (hops, False))
        pcm.put("tail")
        pcm.finish()
        self.assertEqual(pcm.take(), (["tail"], True))
        self.assertEqual(pcm.high_water_samples, BATCH)
        stalled = PendingPCM()
        for _ in range(BACKLOG // HOP):
            stalled.put(None)
        with self.assertRaisesRegex(RuntimeError, "eight seconds"):
            stalled.put(None)

    def test_prepare_enrolls_each_reference_separately_and_selects_all(self):
        calls = []

        class Helper:
            def request(self, operation, expected, **kwargs):
                calls.append((operation, expected, kwargs))
                return [len(calls)] * 256 if operation == "enroll" else True

        samples = [np.full(32000, level, dtype="<f4") for level in (0.1, 0.2, 0.3)]
        prepare_voice(Helper(), samples)
        self.assertEqual(calls[:-1], [
            ("enroll", "embedding", {"samples": [base64.b64encode(s.tobytes()).decode()]})
            for s in samples
        ])
        self.assertEqual(calls[-1], ("prepareSpeaker", "speakerPrepared",
                                    {"embeddings": [[i] * 256 for i in (1, 2, 3)]}))

    def test_native_replay_routes_pcm_and_finalizes_each_arm(self):
        class Helper:
            def __init__(self):
                self.requests = []

            def request(self, operation, expected, **request):
                self.requests.append(request)
                return "Go!"

        class Extractor:
            def step(self, hop):
                return hop / 2

        original = np.linspace(-0.8, 0.8, HOP * 5, dtype=np.float32)
        case = Case("routing", original, ["go"], [], 0)
        for mode in ("raw", "filter", "extractor"):
            with self.subTest(mode=mode), patch("benchmark.BATCH", HOP * 2):
                helper = Helper()
                row = replay(helper, case, "case-id", mode, Extractor() if mode == "extractor" else None)
                self.assertEqual(row["target_retained"], 1)
                self.assertEqual(row["first_partial_from_start_ms"], row["first_stable_target_word_partial_ms"])
                self.assertGreater(len(helper.requests), 1)
                self.assertEqual(sum(req["final"] for req in helper.requests), 1)
                self.assertTrue(helper.requests[-1]["final"])
                self.assertTrue(all(req.get("speakerRoundId") == ("case-id" if mode == "filter" else None)
                                    for req in helper.requests))
                wire = b"".join(base64.b64decode(req["pcm"]) for req in helper.requests)
                np.testing.assert_array_equal(np.frombuffer(wire, dtype="<f4"),
                                              original / 2 if mode == "extractor" else original)

    def test_unpaced_native_replay_scores_partial_leaks_but_not_latency(self):
        calls = []

        class Helper:
            def request(self, operation, expected, **kwargs):
                calls.append(kwargs)
                return "go" if kwargs["final"] else "stop"

        signal = np.zeros(BATCH * 2, dtype=np.float32)
        result = replay(Helper(), Case("fast", signal, ["go"], ["stop"], 0),
                        "test", "filter", None, unpaced=True)
        self.assertEqual([c["final"] for c in calls], [False, False, True])
        self.assertEqual(calls[-1]["pcm"], "")
        self.assertEqual(result["peak_tv_leaked"], 1)
        self.assertEqual(result["tv_leaked"], 0)
        self.assertEqual(result["target_retained"], 1)
        self.assertNotIn("first_stable_target_word_ms", result)

    def test_room_replay_preserves_pcm_and_skips_enrollment_for_stock(self):
        samples = np.linspace(-0.125, 0.125, HOP + 1, dtype=np.float32)
        with tempfile.TemporaryDirectory() as tmp:
            manifest = Path(tmp) / "trial.json"
            recording = manifest.with_name("room.wav")
            sf.write(recording, samples, RATE, subtype="FLOAT")
            manifest.write_text(json.dumps({"enrollment": "not-present.wav", "cases": [
                {"name": "test", "file": recording.name, "target": "Quiet words!"},
            ]}))
            enrollment, (case,) = load_room(manifest, needs_enrollment=False)
            self.assertIsNone(enrollment)
            self.assertIsNone(case.onset_s)
            self.assertEqual(case.target, ["quiet", "words"])
            np.testing.assert_array_equal(case.pcm[:len(samples)], samples)
            np.testing.assert_array_equal(case.pcm[len(samples):], 0)
            self.assertEqual(len(case.pcm), 2 * HOP + 8 * RATE // 5)
            sf.write(recording, samples, 48_000, subtype="FLOAT")
            with self.assertRaisesRegex(ValueError, "mono 16 kHz"):
                load_room(manifest, needs_enrollment=False)

    def test_separator_lookahead_and_flush_reach_native_in_order(self):
        class Helper:
            def __init__(self):
                self.requests = []

            def request(self, operation, expected, **request):
                self.requests.append(request)
                return ""

        # Smaller clock quanta make both regular publication and the trailing
        # two centers at EOF observable without sleeping for seconds.
        model = BlockSeparator(lambda x: np.stack([x * 100, x * 0]),
                               lambda _: np.array([1.0]), center=8 * HOP,
                               left=2 * HOP, right=2 * HOP)
        model.set_enrollment(np.ones(2 * HOP, dtype=np.float32))
        original = np.linspace(0.1, 0.3, 19 * HOP, dtype=np.float32)
        helper = Helper()
        with patch("benchmark.BATCH", HOP * 8):
            row = replay(helper, Case("room", original, [], [], None), "test", "separator", model)
        self.assertEqual(row["separator_accepted_blocks"], 3)
        self.assertIsNone(row["first_stable_target_word_partial_ms"])
        self.assertIsNone(row["first_partial_from_start_ms"])
        self.assertEqual([r["final"] for r in helper.requests], [False, False, True])
        wire = b"".join(base64.b64decode(req["pcm"]) for req in helper.requests)
        out = np.frombuffer(wire, dtype="<f4")
        self.assertEqual(len(out), len(original))
        idx = np.array([HOP, 9 * HOP, 17 * HOP])
        np.testing.assert_allclose(out[idx], original[idx], rtol=1e-6)

    def test_frontend_failure_reaches_waiting_consumer(self):
        pcm = PendingPCM()
        pcm.finish(ValueError("not PCM"))
        with self.assertRaisesRegex(ValueError, "not PCM"):
            pcm.take()


class SeparatorTests(unittest.TestCase):
    def test_selection_fails_closed_on_weak_ambiguous_or_residual_tracks(self):
        self.assertIsNone(choose_track([1.0, 0.01], [0.4, 0.99]))
        self.assertIsNone(choose_track([1.0, 0.8], [0.64, 0.62]))
        self.assertIsNone(choose_track([0.3, 1.0], [0.51, 0.2]))
        self.assertEqual(choose_track([0.3, 1.0], [0.54, 0.2]), 0)
        self.assertEqual(choose_track([1.0, 0.6], [0.5, 0.65]), 1)

    def test_rejected_block_supplies_silence_not_unfiltered_audio(self):
        marker = np.array([1.0, 0.0])
        model = BlockSeparator(lambda x: np.stack([x, x * 0]),
                               lambda x: marker if np.all(x == 1) else np.array([0.0, 1.0]))
        model.set_enrollment(np.ones(CENTER, dtype=np.float32))
        for _ in range(CENTER // HOP):
            self.assertIsNone(model.push(np.full(HOP, 0.125, dtype=np.float32)))
        out, = model.finish()
        np.testing.assert_array_equal(out, np.zeros(CENTER, dtype=np.float32))
        self.assertEqual((model.accepted, model.blocks), (0, 1))

    def test_lookahead_reset_and_eof_for_different_durations(self):
        model = BlockSeparator(lambda x: np.stack([x * 100, x * 0]),
                               lambda _: np.array([1.0]))
        model.set_enrollment(np.ones(2 * CENTER, dtype=np.float32))
        for size in (HOP, CENTER, CENTER + CONTEXT - HOP, CENTER + CONTEXT,
                     CENTER * 3 - HOP):
            with self.subTest(size=size):
                model.reset_state()
                original = np.linspace(0.1, 0.3, size, dtype=np.float32)
                blocks = []
                for i, hop in enumerate(original.reshape(-1, HOP), 1):
                    out = model.push(hop)
                    if out is not None:
                        self.assertEqual(i * HOP, (len(blocks) + 1) * CENTER + CONTEXT)
                        blocks.append(out)
                blocks.extend(model.finish())
                wrapped = np.concatenate(blocks)
                self.assertEqual(len(wrapped), size)
                np.testing.assert_allclose(wrapped[RAMP:size][:CENTER - 2 * RAMP],
                                           original[RAMP:size][:CENTER - 2 * RAMP], rtol=1e-6)
                self.assertEqual(list(model.finish()), [])
        model.clear_enrollment()
        model.push(np.ones(HOP, dtype=np.float32))
        with self.assertRaisesRegex(ValueError, "enrollment reference"):
            list(model.finish())


if __name__ == "__main__":
    unittest.main()
