#!/usr/bin/env python3
"""Local, opt-in dictation front end. Only bounded NDJSON over the parent's pipes."""

import base64
import json
from pathlib import Path
import sys

import numpy as np

from separator import extractor_paths, load_separator, rms

MAX_SAMPLES = 160_000
ENROLL_FRAME = 320  # 20 ms
ENROLL_SAMPLES = 32_000


def load_live_separator(embedder, weights):
    return load_separator(embedder, weights, recover_short=True)


class LiveSeparator:
    def __init__(self, separator):
        self.separator = separator
        self.reset()

    def reset(self):
        # Cancel or finalize a span without discarding an already established reference.
        self.enrollment = np.empty(0, dtype=np.float32)
        self.remainder = np.empty(0, dtype=np.float32)
        self.separator.reset_state()

    def process(self, pcm, *, final):
        enrolled = False
        if self.separator.reference is None:
            pcm = np.concatenate((self.remainder, pcm))
            offset = 0
            while offset + ENROLL_FRAME <= len(pcm):
                frame = pcm[offset:offset + ENROLL_FRAME]
                offset += ENROLL_FRAME
                if rms(frame) >= 0.003:
                    self.enrollment = np.concatenate((self.enrollment, frame))
                if len(self.enrollment) == ENROLL_SAMPLES:
                    self.separator.set_enrollment(self.enrollment * (0.04 / rms(self.enrollment)))
                    self.reset()
                    enrolled = True
                    break
            pcm = pcm[offset:]
            if not enrolled:
                self.remainder = pcm.copy()
                pcm = np.empty(0, dtype=np.float32)
        # Calibration audio is never dictated. Do not forward unverified input when the
        # voice is ambiguous; the separator emits silence for those blocks instead.
        blocks = list(self.separator.feed(pcm))
        if final:
            blocks.extend(self.separator.finish())
            self.reset()
        output = np.concatenate(blocks) if blocks else np.empty(0, dtype=np.float32)
        if len(output) > MAX_SAMPLES or not np.isfinite(output).all():
            raise ValueError("Invalid output PCM")
        return np.clip(output, -1, 1), enrolled


def reply(value):
    print(json.dumps(value, separators=(",", ":")), flush=True)


def main():
    # The first real mel/ONNX call may be materially slower (imports, library caches).
    # Warm both predictions before the mic opens, without selecting a speaker.
    directory = Path(__file__).resolve().parent
    embedder, = extractor_paths(directory / "ovfl", separator=True)
    model = load_live_separator(embedder, directory / "convtasnet.bin")
    probe = (0.02 * np.sin(np.arange(model.window) * 0.1)).astype(np.float32)
    if (not np.isfinite(model.separate(probe)).all()
            or not np.isfinite(model.embed(probe)).all()):
        raise ValueError("Invalid warmup prediction")
    trial = LiveSeparator(model)
    reply({"ready": True})
    while line := sys.stdin.buffer.readline(854_100):
        if not line.endswith(b"\n"):
            raise ValueError("Invalid request length")
        request = json.loads(line)
        if request["operation"] == "reset":
            trial.reset()
            reply({"reset": True})
            continue
        if request["operation"] != "process":
            raise ValueError("Invalid operation")
        pcm = np.frombuffer(base64.b64decode(request["pcm"], validate=True), dtype="<f4")
        if len(pcm) > MAX_SAMPLES or not np.isfinite(pcm).all() or np.any(np.abs(pcm) > 1):
            raise ValueError("Invalid input PCM")
        if request["fresh"]:
            trial.reset()
        output, enrolled = trial.process(pcm, final=request["final"])
        encoded = base64.b64encode(output.astype("<f4", copy=False)).decode("ascii")
        reply({"pcm": encoded, "enrolled": enrolled})


if __name__ == "__main__":
    try:
        main()
    except Exception:
        # No paths, PCM, embeddings, or interpreter error messages cross into Cake logs.
        raise SystemExit(1) from None
