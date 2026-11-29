import unittest

import numpy as np

from live_separator import ENROLL_SAMPLES, LiveSeparator
from separator import BlockSeparator


def split(pcm):
    return np.stack((pcm, np.zeros_like(pcm)))


def fake_separator():
    return BlockSeparator(split, lambda pcm: np.ones(1, dtype=np.float32),
                          center=800, left=320, right=320)


class LiveSeparatorTests(unittest.TestCase):
    def test_calibration_audio_is_not_forwarded_and_silence_does_not_enroll(self):
        frontend = LiveSeparator(fake_separator())
        output, enrolled = frontend.process(np.zeros(ENROLL_SAMPLES), final=False)
        self.assertEqual(len(output), 0)
        self.assertFalse(enrolled)
        self.assertIsNone(frontend.separator.reference)

        samples = np.full(ENROLL_SAMPLES, 0.03, dtype=np.float32)
        # Split through a frame, like a device packet that doesn't align with the model hop.
        self.assertFalse(frontend.process(samples[:541], final=False)[1])
        output, enrolled = frontend.process(samples[541:], final=False)
        self.assertTrue(enrolled)
        self.assertEqual(len(output), 0)
        self.assertEqual(len(frontend.enrollment), 0)

    def test_reset_discards_unfinished_calibration_and_span_audio_not_enrolled_voice(self):
        frontend = LiveSeparator(fake_separator())
        samples = np.full(ENROLL_SAMPLES, 0.03, dtype=np.float32)
        self.assertFalse(frontend.process(samples[:16000], final=False)[1])
        frontend.reset()
        self.assertFalse(frontend.process(samples[16000:], final=True)[1])
        self.assertTrue(frontend.process(samples, final=False)[1])
        self.assertEqual(len(frontend.process(samples[:655], final=False)[0]), 0)
        frontend.reset()
        # Finalization flushes just the new span, including a partial model window.
        output, enrolled = frontend.process(samples[:301], final=True)
        self.assertFalse(enrolled)
        self.assertEqual(len(output), 301)
        self.assertGreater(float(output.max()), 0)
        self.assertEqual(len(frontend.process(samples[:123], final=True)[0]), 123)

    def test_recovers_a_short_isolated_match_without_passing_an_equal_strength_mix(self):
        pcm = np.pad(np.full(4_800, 0.03, dtype=np.float32), (3_200, 11_200))
        for isolate in (True, False):
            with self.subTest(isolate=isolate):
                separate = split if isolate else lambda x: np.stack((x * 0.5, x * 0.5))
                separator = BlockSeparator(separate, lambda x: np.array([0.55 if len(x) > 4_800 else 0.3]),
                                           recover_short=True)
                separator.reference = np.array([1.0])
                (first,) = separator.feed(pcm)
                self.assertEqual(bool(np.count_nonzero(first)), isolate)

    def test_irregular_batches_and_final_flush_preserve_timeline(self):
        separator = fake_separator()
        samples = np.full(3201, 0.01, dtype=np.float32)
        separator.set_enrollment(samples)
        frontend = LiveSeparator(separator)
        chunks = [frontend.process(samples[i:i + 573], final=False)[0]
                  for i in range(0, len(samples), 573)]
        chunks.append(frontend.process(samples[:0], final=True)[0])
        self.assertEqual(sum(map(len, chunks)), len(samples))
        self.assertEqual(len(frontend.process(samples[:0], final=True)[0]), 0)
