"""Offline open-on-match gate using the stock protocol-6 speaker decision."""

from collections import deque
import time

import numpy as np

from benchmark import HOP, RATE, encoded_pcm, percentile_ms

# Match the windows of the native filter up to 833809bfc: 800 ms centers, 400 ms right context. The first
# request supplies 1200 ms, subsequent requests exactly one center each.
CENTER = 12_800
LOOKAHEAD = 6_400
PREROLL = 3_200
VAD_FRAME = 4_096
PAUSE_FRAMES = 3
ABSENCE_WINDOWS = 2


class NativeProbe:
    def __init__(self, helper, run_id):
        self.helper = helper
        self.run_id = run_id
        self.epoch = 0
        self.probed = False

    @property
    def round_id(self):
        return f"{self.run_id}:probe:{self.epoch}"

    def match(self, pcm):
        # The approved waveform and its transcript are never routed to the raw
        # recognizer. The helper emits one boolean for the one eligible center.
        result = self.helper.request("transcribe", "speakerPassedSpeech", pcm=encoded_pcm(pcm),
                                     speakerRoundId=self.round_id, utteranceId=self.round_id,
                                     final=False)
        if not isinstance(result, bool):
            raise ValueError("Expected a native speaker decision")
        self.probed = True
        return result

    def speech(self, pcm):
        result = self.helper.request("detectSpeech", "speech", captureId=self.round_id,
                                     pcm=encoded_pcm(pcm))
        if not isinstance(result, bool):
            raise ValueError("Expected a native speech decision")
        return result

    def reset(self):
        if self.probed:
            self.helper.request("endRound", "roundEnded", speakerRoundId=self.round_id)
        self.epoch += 1
        self.probed = False


class Activation:
    """Emit a same-length timeline: rejected time is zero, released PCM is the input."""

    def __init__(self, probe, policy):
        if policy not in ("pause", "absence"):
            raise ValueError("Unknown reset policy")
        self.probe = probe
        self.policy = policy
        self.open = False
        self.seen = 0
        self.held = deque()
        self.blocks = []
        self.block_hops = (CENTER + LOOKAHEAD) // HOP
        self.misses = 0
        self.vad = np.empty(0, dtype=np.float32)
        self.transitions = []
        self.probe_times = []
        self.vad_times = []
        self.passed_samples = 0

    def _release(self, hops, original):
        if hops == 0:
            return None
        if original:
            self.passed_samples += hops * HOP
            return np.concatenate([self.held.popleft() for _ in range(hops)])
        for _ in range(hops):
            self.held.popleft()
        return np.zeros(hops * HOP, dtype=np.float32)

    def _reset(self):
        self.open = False
        self.transitions.append({"reset_s": self.seen / RATE})
        self.probe.reset()
        self.misses = 0
        self.vad = np.empty(0, dtype=np.float32)
        self.block_hops = (CENTER + LOOKAHEAD) // HOP

    def push(self, hop):
        self.seen += HOP
        if self.open and self.policy == "pause":
            self.vad = np.concatenate((self.vad, hop))
            if len(self.vad) >= VAD_FRAME:
                start = time.perf_counter()
                speech = self.probe.speech(self.vad[:VAD_FRAME])
                self.vad_times.append(time.perf_counter() - start)
                self.vad = self.vad[VAD_FRAME:]
                self.misses = 0 if speech else self.misses + 1
                if self.misses == PAUSE_FRAMES:
                    self._reset()
            self.passed_samples += HOP
            return hop

        self.blocks.append(hop)
        if not self.open:
            self.held.append(hop)
        if len(self.blocks) < self.block_hops:
            if self.open:
                self.passed_samples += HOP
                return hop
            return None

        start = time.perf_counter()
        matched = self.probe.match(np.concatenate(self.blocks))
        self.probe_times.append(time.perf_counter() - start)
        self.blocks.clear()
        self.block_hops = CENTER // HOP
        if self.open:
            self.misses = 0 if matched else self.misses + 1
            if self.misses == ABSENCE_WINDOWS:
                self._reset()
            self.passed_samples += HOP
            return hop
        if matched:
            self.open = True
            self.transitions.append({"open_s": self.seen / RATE,
                                     "raw_from_s": (self.seen - len(self.held) * HOP) / RATE})
            return self._release(len(self.held), original=True)
        # Keep lookahead plus the preceding 200 ms for backfill on a future match.
        return self._release(len(self.held) - (LOOKAHEAD + PREROLL) // HOP, original=False)

    def finish(self):
        # Don't open at EOF on an incomplete verifier window. The fixture includes
        # a capture-paced settling tail, just like the baseline replay.
        return self._release(len(self.held), original=False)

    def evidence(self):
        return dict(transitions=self.transitions, raw_passed_s=self.passed_samples / RATE,
                    probe_count=len(self.probe_times), vad_count=len(self.vad_times),
                    probe_p95_ms=percentile_ms(self.probe_times, 95),
                    vad_p95_ms=percentile_ms(self.vad_times, 95))
