"""Experimental two-stream separation and target selection for local replay and trial."""

import hashlib
import subprocess
import sys

import numpy as np

UPSTREAM = "bfb557cb27f4ccd5ed8860a107aba9a0345d27ae"
WEIGHTS = {
    "voicefilter_lite.int8.onnx": "9c7a3b9a585b79cf6c976b5fdf0a38de7437074a839e9ea95a70057632b464b7",
    "embedder.int8.onnx": "c4d17ba220a33d7f27866c78f573372f4ae2dd57b405cdacdaf4483ecc374812",
}
CONVTASNET_SHA256 = "8d97f012f7b2f22bb79cb0d0983a7ba27a52c1796ee3f63cbf25b4d28630adce"
# Fixed for 16 kHz PCM. Recognize the center 800 ms of each 1600 ms window.
CENTER = 12_800
CONTEXT = 6_400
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
    def __init__(self, separate, embed, *, center=CENTER, left=CONTEXT, right=CONTEXT,
                 recover_short=False):
        self.separate = separate
        self.embed = embed
        self.center = center
        self.left = left
        self.context = left + right
        self.window = center + self.context
        self.recover_short = recover_short
        self.reference = None
        self.reset_state()

    def reset_state(self):
        self.buffer = np.zeros(self.window, dtype=np.float32)
        self.used = self.left  # Zero left context at the beginning; no left padding emitted.
        self.blocks = self.accepted = 0

    def set_enrollment(self, pcm):
        self.reference = self.embed(pcm)
        self.reset_state()

    def clear_enrollment(self):
        self.reference = None
        self.reset_state()

    def push(self, hop):
        end = self.used + len(hop)
        self.buffer[self.used:end] = hop
        self.used = end
        if self.used < self.window:
            return None
        output = self._center()
        self.buffer[:self.context] = self.buffer[self.center:]
        self.used = self.context
        return output

    def feed(self, pcm):
        while len(pcm):
            count = min(len(pcm), self.window - self.used)
            output = self.push(pcm[:count])
            if output is not None:
                yield output
            pcm = pcm[count:]

    def finish(self):
        # At EOF there can be more than one center remaining (due to lookahead).
        while self.used > self.left:
            length = min(self.center, self.used - self.left)
            self.buffer[self.used:] = 0
            yield self._center()[:length]
            self.buffer[:self.context] = self.buffer[self.center:]
            self.used -= self.center
        self.used = self.left

    def _center(self):
        if self.reference is None:
            raise ValueError("Separator needs an enrollment reference")
        self.blocks += 1
        zeros = np.zeros(self.center, dtype=np.float32)
        if rms(self.buffer) < 1e-5:
            return zeros
        sources = self.separate(self.buffer)
        if sources.shape != (2, self.window) or not np.isfinite(sources).all():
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
        if best is None and self.recover_short:
            best = self._short_track(sources, levels)
        if best is None:
            return zeros
        self.accepted += 1
        result = sources[best, self.left:self.left + self.center].copy()
        ramp = np.linspace(0, 1, RAMP, dtype=np.float32)
        result[:RAMP] *= ramp
        result[-RAMP:] *= ramp[::-1]
        return result

    def _short_track(self, sources, levels):
        # Padding the embedder's mel features with zeros biases very short clips.
        # Repeat real waveforms only for isolated 250–550 ms bursts with a single
        # meaningful separated source. Don't relax the gate for overlapping speech,
        # fragments with no observed onset/end, or output left context alone.
        best = int(np.argmax(levels))
        if levels[1 - best] >= 0.10 * levels[best]:
            return None
        peak = np.max(np.abs(self.buffer))
        active = np.flatnonzero(np.abs(self.buffer) > 0.08 * peak)
        start, end = active[0], active[-1] + 1
        if not (self.left <= start < end <= self.left + self.center
                and start >= 1600 and end <= self.window - 1600
                and 4_000 <= end - start <= 8_800):
            return None
        clip = sources[best, start:end]
        level = rms(clip)
        if level < 1e-5:
            return None
        repeated = np.resize(clip, 2 * CENTER) * (0.04 / level)
        return best if float(self.embed(repeated) @ self.reference) >= 0.54 else None


def extractor_paths(checkout, separator):
    head = subprocess.check_output(["git", "-C", checkout, "rev-parse", "HEAD"], text=True).strip()
    clean = subprocess.check_output(["git", "-C", checkout, "status", "--porcelain"], text=True)
    if head != UPSTREAM or clean:
        raise ValueError(f"Use a clean open-voicefilter-lite checkout at {UPSTREAM}")
    weights = list(WEIGHTS.items())
    if separator:
        weights = weights[1:]  # Separator only uses the existing d-vector checkpoints.
    paths = [checkout / "models" / name for name, _ in weights]
    for path, (_, expected) in zip(paths, weights):
        with path.open("rb") as file:
            if hashlib.file_digest(file, "sha256").hexdigest() != expected:
                raise ValueError(f"ONNX checksum mismatch: {path.name}")
    sys.path.insert(0, str(checkout / "packages/open-voicefilter-lite/src"))
    return paths



def load_separator(embedding_path, weights_path, *, threads=2, **windows):
    with weights_path.open("rb") as file:
        if hashlib.file_digest(file, "sha256").hexdigest() != CONVTASNET_SHA256:
            raise ValueError("Conv-TasNet weight checksum mismatch")

    import onnxruntime as ort
    import torch
    from asteroid import ConvTasNet
    from voicefilter_lite.hparams import HParams
    from voicefilter_lite.streaming import _extract_dvec

    torch.set_num_threads(threads)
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

    return BlockSeparator(separate, embed, **windows)
