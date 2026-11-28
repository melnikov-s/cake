"""Experimental two-stream separation and target selection; not part of Cake."""

import hashlib

import numpy as np

CONVTASNET_SHA256 = "8d97f012f7b2f22bb79cb0d0983a7ba27a52c1796ee3f63cbf25b4d28630adce"
# Fixed for 16 kHz PCM. Recognize the center 800 ms of each 1600 ms window.
CENTER = 12_800
CONTEXT = 6_400
WINDOW = CENTER + 2 * CONTEXT
RAMP = 80  # 5 ms ramp at each hard block boundary


def rms(pcm):
    return float(np.sqrt(np.mean(pcm.astype(np.float64) ** 2)))


def choose_track(levels, similarity):
    # Do not normalize/compare a tiny residual as if it were a second speaker.
    eligible = sorted((i for i in range(2) if levels[i] >= 0.10 * max(levels)),
                      key=lambda i: similarity[i], reverse=True)
    best = eligible[0]
    confidence = similarity[best]
    if len(eligible) == 1:
        return best if confidence >= 0.56 else None
    margin = confidence - similarity[eligible[1]]
    if (confidence >= 0.56 and margin >= 0.05) or (confidence >= 0.52 and margin >= 0.20):
        return best
    return None


class BlockSeparator:
    def __init__(self, separate, embed):
        self.separate = separate
        self.embed = embed
        self.reference = None
        self.reset_state()

    def reset_state(self):
        self.buffer = np.zeros(WINDOW, dtype=np.float32)
        self.used = CONTEXT  # Zero left context at the beginning; no left padding emitted.
        self.blocks = self.accepted = 0

    def set_enrollment(self, pcm):
        self.reference = self.embed(pcm)
        self.reset_state()

    def clear_enrollment(self):
        self.reference = None
        self.reset_state()

    def push(self, hop):
        # Hops divide both the context and center by design.
        end = self.used + len(hop)
        self.buffer[self.used:end] = hop
        self.used = end
        if self.used < WINDOW:
            return None
        output = self._center()
        self.buffer[:2 * CONTEXT] = self.buffer[CENTER:]
        self.used = 2 * CONTEXT
        return output

    def finish(self):
        # At EOF there can be more than one center remaining (due to lookahead).
        while self.used > CONTEXT:
            length = min(CENTER, self.used - CONTEXT)
            self.buffer[self.used:] = 0
            yield self._center()[:length]
            self.buffer[:2 * CONTEXT] = self.buffer[CENTER:]
            self.used -= CENTER
        self.used = CONTEXT

    def _center(self):
        if self.reference is None:
            raise ValueError("Separator needs an enrollment reference")
        self.blocks += 1
        zeros = np.zeros(CENTER, dtype=np.float32)
        if rms(self.buffer) < 1e-5:
            return zeros
        sources = self.separate(self.buffer)
        if sources.shape != (2, WINDOW) or not np.isfinite(sources).all():
            raise ValueError("Unexpected Conv-TasNet output")

        # SI-SDR training leaves scale arbitrary. Project the sum back to the
        # mixture at a common gain, retaining the relative levels of both tracks.
        combined = sources.sum(axis=0)
        energy = float(combined @ combined)
        if energy <= 0:
            return zeros
        sources *= float(self.buffer @ combined) / energy
        levels = [rms(s) for s in sources]
        if max(levels) < 1e-5:
            return zeros
        similarity = [-1.0, -1.0]
        for i, signal in enumerate(sources):
            if levels[i] >= 0.10 * max(levels):
                active = np.flatnonzero(np.abs(signal) > 0.04 * np.max(np.abs(signal)))
                clip = signal[active[0]:active[-1] + 1]
                clip = clip * (0.04 / rms(clip))  # Speaker scoring only, not output AGC.
                similarity[i] = float(self.embed(clip) @ self.reference)
        best = choose_track(levels, similarity)
        if best is None:
            return zeros
        self.accepted += 1
        result = sources[best, CONTEXT:CONTEXT + CENTER].copy()
        ramp = np.linspace(0, 1, RAMP, dtype=np.float32)
        result[:RAMP] *= ramp
        result[-RAMP:] *= ramp[::-1]
        return result


def load_separator(embedding_path, weights_path):
    with weights_path.open("rb") as file:
        if hashlib.file_digest(file, "sha256").hexdigest() != CONVTASNET_SHA256:
            raise ValueError("Conv-TasNet weight checksum mismatch")

    import onnxruntime as ort
    import torch
    from asteroid import ConvTasNet
    from voicefilter_lite.hparams import HParams
    from voicefilter_lite.streaming import _extract_dvec

    torch.set_num_threads(2)
    torch.set_num_interop_threads(1)
    checkpoint = torch.load(weights_path, weights_only=True, map_location="cpu")
    # This specific model card's training recipe and filterbank are for 16 kHz;
    # the old Asteroid serialization left the constructor's 8000 default here.
    model = ConvTasNet(**dict(checkpoint["model_args"], sample_rate=16_000))
    model.load_state_dict(checkpoint["state_dict"])
    model.eval()

    def separate(pcm):
        with torch.inference_mode():
            return model(torch.from_numpy(pcm)).numpy()

    hp = HParams()
    hp.apply_onnx_dvector_overrides(embedding_path)
    options = ort.SessionOptions()
    options.intra_op_num_threads = 1
    encoder = ort.InferenceSession(str(embedding_path), sess_options=options,
                                   providers=["CPUExecutionProvider"])

    def embed(pcm):
        # The pinned embedder's FFT needs at least this many raw samples.
        length = max(0, hp.dvector_n_fft - len(pcm))
        return _extract_dvec(np.pad(pcm, (0, length)) if length else pcm, hp, encoder)

    return BlockSeparator(separate, embed)
