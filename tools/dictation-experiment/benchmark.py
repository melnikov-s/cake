#!/usr/bin/env python3
"""Replay public fixtures or explicitly selected local recordings into the stock Cake helper."""

import argparse
import base64
from collections import Counter
from dataclasses import dataclass
import hashlib
import json
from pathlib import Path
import platform
import re
import resource
import selectors
import subprocess
import tempfile
import threading
import time

import numpy as np
import soundfile as sf

from separator import extractor_paths, load_separator, rms

RATE = 16_000
HOP = 160  # 10 ms, also the pinned extractor model's hop size
BATCH = 12_800  # stock raw dictation pump threshold
BACKLOG = 128_000  # stock raw dictation pending limit (exclusive of in-flight request)
ROOT = Path(__file__).resolve().parents[2]
PAIRS = (
    ("6930-75918-0002", "6930-75918-0000", "1320-122617-0022"),
    ("5639-40744-0006", "5639-40744-0008", "7176-88083-0008"),
    ("1089-134686-0000", "1089-134686-0001", "1320-122617-0024"),
)

# Independent references; none are scored utterances.
ENROLLMENTS = {
    "6930-75918-0000": ("6930-75918-0006", "6930-75918-0008", "6930-75918-0010"),
    "5639-40744-0008": ("5639-40744-0007", "5639-40744-0009", "5639-40744-0010"),
    "1089-134686-0001": ("1089-134686-0002", "1089-134686-0003", "1089-134686-0007"),
}


def words(text):
    return re.findall(r"[a-z0-9]+(?:'[a-z0-9]+)*", text.lower().replace("’", "'"))


def aligned_count(reference, hypothesis):
    """Longest common subsequence: in-order exact words, no double counting."""
    previous = [0] * (len(hypothesis) + 1)
    for word in reference:
        row = [0]
        for i, heard in enumerate(hypothesis):
            row.append(previous[i] + 1 if word == heard else max(row[-1], previous[i + 1]))
        previous = row
    return previous[-1]


def score(target, tv, text):
    heard = words(text)
    shared = set(target) & set(tv)
    tv_only = [word for word in tv if word not in shared]
    leak = sum((Counter(tv_only) & Counter(heard)).values())
    return {
        "target_retained": aligned_count(target, heard),
        "target_total": len(target),
        "tv_leaked": leak,
        "tv_attributable": len(tv_only),
        "unattributed_words": sum(word not in target and word not in tv for word in heard),
    }


def first_word_latency(events, target, tv, onset_s):
    # Disjoint first word avoids timing on a common word spoken by the other track.
    # Require that appearance to survive all later replies, including finalization.
    if not target or target[0] in tv:
        return None
    first_ms = None
    for elapsed, text in events:
        if elapsed < onset_s or target[0] not in words(text):
            first_ms = None
        elif first_ms is None:
            first_ms = round((elapsed - onset_s) * 1000, 1)
    return first_ms


def load_clip(corpus, ident):
    speaker, chapter, _ = ident.split("-")
    folder = corpus / speaker / chapter
    audio, rate = sf.read(folder / f"{ident}.flac", dtype="float32")
    if rate != RATE or audio.ndim != 1 or not np.isfinite(audio).all():
        raise ValueError(f"Expected finite mono 16 kHz PCM for {ident}")
    return audio


def load_reference(corpus, ident):
    speaker, chapter, _ = ident.split("-")
    path = corpus / speaker / chapter / f"{speaker}-{chapter}.trans.txt"
    for line in path.read_text().splitlines():
        key, reference = line.split(" ", 1)
        if key == ident:
            return words(reference)
    raise ValueError(f"No reference for {ident}")


def onset_aligned(audio):
    # Discard leading near-silence using the first 10 ms bin >= 1% of peak bin RMS.
    energy = np.mean(audio[:len(audio) // HOP * HOP].reshape(-1, HOP) ** 2, axis=1)
    if not energy.size or not energy.max() > 0:
        raise ValueError("Cannot align silent audio")
    return audio[HOP * np.flatnonzero(energy >= 0.0001 * energy.max())[0]:]


@dataclass
class Case:
    name: str
    pcm: np.ndarray
    target: list[str]
    tv: list[str]
    onset_s: float | None


def make_case(name, target, target_words, tv, tv_words, db=0.0, tv_lead_s=0.0, repeats=1):
    """Combine isolated stems, measuring gain only over the common interval."""
    delay = round(tv_lead_s * RATE)
    a = target * (0.04 / rms(target)) if len(target) else target
    b = tv * (0.04 / rms(tv)) if len(tv) else tv
    if len(a) and len(b):
        overlap = min(len(a), len(b) - delay)
        if overlap <= 0:
            raise ValueError("Mixture requires an overlap interval")
        b = b * (rms(a[:overlap]) / rms(b[delay:delay + overlap]) * 10 ** (-db / 20))
    duration = max(delay + len(a), len(b))
    mix = np.zeros(duration, dtype=np.float32)
    mix[delay:delay + len(a)] += a
    mix[:len(b)] += b
    # Preserve the relative ratio even for the loudest mixture.
    mix *= min(1.0, 0.98 / float(np.max(np.abs(mix))))
    lead = RATE // 5
    tail = RATE * 8 // 5
    pcm = np.pad(np.tile(np.pad(mix, (0, (-len(mix)) % HOP)), repeats), (lead, tail))
    return Case(name, pcm, target_words * repeats, tv_words * repeats,
                (lead + delay) / RATE if len(a) else None)


def cases(corpus, pair):
    _, target_id, tv_id = pair
    original = load_clip(corpus, target_id)
    target = onset_aligned(original)
    tv = onset_aligned(load_clip(corpus, tv_id))
    a = load_reference(corpus, target_id)
    b = load_reference(corpus, tv_id)
    empty = np.empty(0, dtype=np.float32)
    solo = make_case("target-only", target, a, empty, [])
    yield solo
    yield Case("quiet-target-only", solo.pcm * 0.1, a, [], solo.onset_s)
    wrong_first = make_case("tv-only", empty, [], tv, b)
    yield wrong_first
    # Keep half a second between speakers in one continuous round.
    prefix = wrong_first.pcm[:-round(1.3 * RATE)]
    yield Case("wrong-first", np.concatenate([prefix, solo.pcm]), a, b,
               len(prefix) / RATE + solo.onset_s)
    # Short non-target bursts exercise the isolated-word recovery gate. A clipped
    # TV reference has no reliable word boundaries: score any hypothesis instead.
    yield make_case("short-tv-only", empty, [], tv[:4_800], [])
    for db in (6, 0, -6):
        yield make_case(f"overlap-{db:+}dB", target, a, tv, b, db=db)
    yield make_case("tv-leads-1s", target, a, tv, b, tv_lead_s=1)
    if target_id == "6930-75918-0000":
        # Same manually identified 300 ms 'place' crop as Cake's native regression test.
        short = onset_aligned(original[32_000:36_800])
        yield make_case("short-target-only", short, ["place"], empty, [])
        yield make_case("short-overlap-+0dB", short, ["place"], tv, b)
        yield make_case("continuous-overlap-+0dB", target, a, tv, b, repeats=6)


def load_room(path, needs_enrollment, native=False):
    """Read opt-in files from a local manifest without leveling or realigning recordings."""
    def pcm(relative):
        audio, rate = sf.read(path.parent / relative, dtype="float32")
        if rate != RATE or audio.ndim != 1 or not audio.size or not np.isfinite(audio).all():
            raise ValueError("Room files must be nonempty finite mono 16 kHz WAV or FLAC")
        if np.max(np.abs(audio)) > 1:
            raise ValueError("Room PCM is outside [-1, 1]; export as 16-bit PCM")
        return audio

    doc = json.loads(path.read_text())
    enrollment = None
    if native:
        files = doc["samples"]
        if not isinstance(files, list) or not files:
            raise ValueError("Native enrollment needs at least one sample file")
        enrollment = [pcm(file) for file in files]
    elif needs_enrollment:
        enrollment = pcm(doc["enrollment"])
        if not RATE * 2 <= enrollment.size <= RATE * 20 or rms(enrollment) < 1e-5:
            raise ValueError("Choose a separate 2–20 s clean, non-silent enrollment clip")
    selected = []
    names = set()
    for item in doc["cases"]:
        signal = pcm(item["file"])
        name = item["name"]
        if not re.fullmatch(r"[a-zA-Z0-9_-]+", name) or name in names:
            raise ValueError("Room case names must be unique and use only letters, numbers, _ or -")
        names.add(name)
        onset = item.get("onset_s")
        if onset is not None and not 0 <= onset < len(signal) / RATE:
            raise ValueError(f"Invalid onset_s for {name}")
        # Keep the recording as-is; append the same decoder settling tail as the digital set.
        padded = np.pad(signal, (0, (-len(signal)) % HOP + RATE * 8 // 5))
        selected.append(Case(name, padded, words(item.get("target", "")),
                             words(item.get("tv", "")), onset))
    return enrollment, selected


def encoded_pcm(pcm):
    return base64.b64encode(pcm.astype("<f4").tobytes()).decode()


def prepare_voice(helper, samples):
    embeddings = []
    for sample in samples:
        if not 2 * RATE <= len(sample) <= 8 * RATE:
            raise ValueError("Each enrollment sample must be 2–8 s")
        embedding = helper.request("enroll", "embedding", samples=[encoded_pcm(sample)])
        if len(embedding) != 256 or not np.isfinite(embedding).all():
            raise ValueError("Invalid native voice embedding")
        embeddings.append(embedding)
    if helper.request("prepareSpeaker", "speakerPrepared", embeddings=embeddings) is not True:
        raise RuntimeError("Native voice preparation failed")


class Helper:
    def __init__(self, path, model, ctc):
        vad = json.loads((ROOT / "native/dictation/vad-manifest.json").read_text())["model"]
        self.process = subprocess.Popen(
            [path, model, path.parent / vad, ctc], stdin=subprocess.PIPE,
            stdout=subprocess.PIPE, text=True, encoding="utf-8",
        )

    def read(self, expected):
        with selectors.DefaultSelector() as selector:
            selector.register(self.process.stdout, selectors.EVENT_READ)
            if not selector.select(120):
                raise TimeoutError(f"Dictation helper timed out waiting for {expected}")
        line = self.process.stdout.readline()
        reply = json.loads(line) if line else {}
        if "error" in reply or expected not in reply:
            # A mismatched response could contain an embedding or recognized speech.
            raise RuntimeError(f"Missing native reply: {expected}")
        return reply[expected]

    def request(self, operation, expected, **kwargs):
        self.process.stdin.write(json.dumps(dict(operation=operation, **kwargs)) + "\n")
        self.process.stdin.flush()
        return self.read(expected)

    def close(self):
        self.process.stdin.close()
        try:
            self.process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            self.process.kill()
            self.process.wait()
        finally:
            self.process.stdout.close()


class PendingPCM:
    """Independent capture clock; one consumer and at most one native request in flight."""

    def __init__(self):
        self.cv = threading.Condition()
        self.pending = []
        self.high_water_samples = 0
        self.done = False
        self.failure = None

    def put(self, hop):
        with self.cv:
            self.pending.append(hop)
            count = len(self.pending) * HOP
            self.high_water_samples = max(self.high_water_samples, count)
            if count > BACKLOG:
                raise RuntimeError("Native PCM queue exceeded eight seconds")
            self.cv.notify()

    def take(self):
        with self.cv:
            self.cv.wait_for(lambda: len(self.pending) * HOP >= BATCH or self.done)
            if self.failure is not None:
                raise self.failure
            batch, self.pending = self.pending, []
            return batch, self.done

    def finish(self, failure=None):
        with self.cv:
            self.failure = failure
            self.done = True
            self.cv.notify_all()


def percentile_ms(times, p):
    return round(float(np.percentile(times, p)) * 1000, 2) if times else None


def replay(helper, case, run_id, mode, extractor, unpaced=False, *,
           activation=None, inspect_events=None):
    pending = PendingPCM()
    canceled = threading.Event()
    front_lag, pcm_lag, step_times, block_times, native_times, events = [], [], [], [], [], []
    clipped = emitted = 0
    start = time.perf_counter()

    def publish(pcm):
        nonlocal clipped, emitted
        if pcm.ndim != 1 or not pcm.size or pcm.size % HOP or not np.isfinite(pcm).all():
            raise ValueError("Invalid front-end PCM")
        clipped += int(np.count_nonzero(np.abs(pcm) > 1))
        pcm = np.clip(pcm, -1, 1)
        for hop in pcm.reshape(-1, HOP):
            emitted += HOP
            pcm_lag.append(time.perf_counter() - start - emitted / RATE)
            pending.put(hop)

    def capture():
        try:
            for offset in range(0, len(case.pcm), HOP):
                due = start + (offset + HOP) / RATE
                if canceled.wait(max(0, due - time.perf_counter())):
                    return
                hop = case.pcm[offset:offset + HOP]
                if mode == "separator":
                    begin = time.perf_counter()
                    output = extractor.push(hop)
                    if output is not None:
                        block_times.append(time.perf_counter() - begin)
                elif mode == "extractor":
                    begin = time.perf_counter()
                    output = extractor.step(hop)
                    step_times.append(time.perf_counter() - begin)
                    if output.shape != (HOP,):
                        raise ValueError("Invalid extractor hop size")
                elif activation is not None:
                    output = activation.push(hop)
                else:
                    output = hop
                front_lag.append(time.perf_counter() - due)
                if output is not None:
                    publish(output)
                if front_lag[-1] > 8:
                    raise RuntimeError("Capture/front end fell eight seconds behind real time")
            if mode == "separator":
                begin = time.perf_counter()
                for output in extractor.finish():
                    block_times.append(time.perf_counter() - begin)
                    publish(output)
                    begin = time.perf_counter()
            if activation is not None:
                output = activation.finish()
                if output is not None:
                    publish(output)
            if emitted != len(case.pcm):
                raise ValueError("Front end changed the replay sample count")
        except Exception as error:
            pending.finish(error)
        else:
            pending.finish()

    def transcribe(batch, final):
        request = {"utteranceId": run_id, "final": final}
        if mode == "filter":
            request["speakerRoundId"] = run_id
        pcm = np.concatenate(batch) if batch else np.empty(0, dtype=np.float32)
        request["pcm"] = encoded_pcm(pcm)
        begin = time.perf_counter()
        text = helper.request("transcribe", "text", **request)
        end = time.perf_counter()
        if not final:
            native_times.append(end - begin)
        events.append((end - start, text))

    if unpaced:
        if mode not in ("raw", "filter"):
            raise ValueError("Unpaced replay is only available for native modes")
        full = len(case.pcm) // BATCH * BATCH
        for offset in range(0, full, BATCH):
            transcribe([case.pcm[offset:offset + BATCH]], False)
        transcribe([case.pcm[full:]], True)
        return accuracy(case, events)

    thread = threading.Thread(target=capture)
    thread.start()
    try:
        while True:
            batch, finished = pending.take()
            if finished and len(batch) * HOP >= BATCH:
                # Use a distinct final request even if capture finished while the last
                # full batch was in flight. Its reply must not masquerade as a partial.
                transcribe(batch, False)
                batch = []
            transcribe(batch, finished)
            if finished:
                break
    finally:
        canceled.set()
        thread.join()
    text = events[-1][1]
    return {
        **accuracy(case, events),
        **(inspect_events(events) if inspect_events is not None else {}),
        "first_partial_from_start_ms": next((round(t * 1000, 1) for t, value in events[:-1]
                                             if value.strip()), None),
        "first_stable_target_word_ms": (first_word_latency(events, case.target, case.tv, case.onset_s)
                                        if case.onset_s is not None else None),
        "first_stable_target_word_partial_ms": (
            first_word_latency(events[:-1], case.target, case.tv, case.onset_s)
            if case.onset_s is not None and case.target and case.target[0] in words(text) else None
        ),
        "capture_lag_p95_ms": percentile_ms(front_lag, 95),
        "capture_lag_max_ms": percentile_ms(front_lag, 100),
        "extract_hop_p95_ms": percentile_ms(step_times, 95),
        "extract_hop_max_ms": percentile_ms(step_times, 100),
        "separator_block_p95_ms": percentile_ms(block_times, 95),
        "separator_block_max_ms": percentile_ms(block_times, 100),
        "final_after_capture_ms": round((events[-1][0] - len(case.pcm) / RATE) * 1000, 2),
        "separator_accepted_blocks": extractor.accepted if mode == "separator" else None,
        "separator_total_blocks": extractor.blocks if mode == "separator" else None,
        # Compare delay against the deadline of the corresponding *audio*, not the
        # latest input hop. Includes the separator's windowing and compute.
        "pcm_lag_p95_ms": percentile_ms(pcm_lag, 95),
        "pcm_batch_end_lag_p95_ms": percentile_ms(pcm_lag[BATCH // HOP - 1::BATCH // HOP], 95),
        "last_pcm_lag_ms": round(pcm_lag[-1] * 1000, 2),
        "replay_wall_ms": round(events[-1][0] * 1000, 2),
        "native_reply_p95_ms": percentile_ms(native_times, 95),
        "pending_pcm_high_water_ms": pending.high_water_samples * 1000 / RATE,
        "clipped_samples": clipped,
    }


def accuracy(case, events):
    text = events[-1][1]
    return {
        "case": case.name,
        "duration_s": len(case.pcm) / RATE,
        "input_pcm_sha256": hashlib.sha256(case.pcm.astype("<f4").tobytes()).hexdigest(),
        "final": text,
        **score(case.target, case.tv, text),
        "peak_hypothesis_words": max(len(words(value)) for _, value in events),
        "peak_tv_leaked": max(score(case.target, case.tv, value)["tv_leaked"] for _, value in events),
    }


def load_extractor(checkout):
    paths = extractor_paths(checkout, separator=False)
    from voicefilter_lite import StreamingVoiceFilter

    model = StreamingVoiceFilter(mask_model=paths[0], speaker_encoder_model=paths[1])
    if model.hp.sample_rate != RATE or model.hop_length != HOP:
        raise ValueError("Unexpected extractor PCM contract")
    return model


def process_usage():
    def read(who):
        usage = resource.getrusage(who)
        return usage.ru_utime + usage.ru_stime, round(usage.ru_maxrss / 2**20, 1)

    (driver_cpu, driver_rss), (child_cpu, child_rss) = map(
        read, (resource.RUSAGE_SELF, resource.RUSAGE_CHILDREN)
    )
    return dict(driver_cpu_s=round(driver_cpu, 2), driver_peak_rss_mib=driver_rss,
                helper_cpu_s=round(child_cpu, 2), helper_peak_rss_mib=child_rss)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--mode", choices=("raw", "filter", "extractor", "separator"), required=True)
    parser.add_argument("--helper", type=Path, required=True)
    parser.add_argument("--model", type=Path, required=True)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--corpus", type=Path, help="LibriSpeech/test-clean directory")
    source.add_argument("--room-manifest", type=Path, help="Explicitly replay local recordings only")
    parser.add_argument("--extractor-checkout", type=Path)
    parser.add_argument("--separator-weights", type=Path)
    parser.add_argument("--omit-transcript", action="store_true", help="Print scores but not final text")
    parser.add_argument("--enroll-public-voices", action="store_true",
                        help="Opt in to ephemeral enrollment from separate LibriSpeech clips")
    parser.add_argument("--unpaced", action="store_true",
                        help="Native accuracy only; feed 800 ms batches without the replay clock")
    parser.add_argument("--references", type=int, choices=(1, 3), default=1,
                        help="Independent allowed samples per LibriSpeech target in filter mode")
    parser.add_argument("--case", help="Run only cases whose name contains this substring")
    args = parser.parse_args()
    if args.unpaced and args.mode not in ("raw", "filter"):
        parser.error("Unpaced replay is only available for native modes")
    enrolled = args.mode != "raw"
    if args.mode in ("extractor", "separator") and not args.extractor_checkout:
        parser.error("External front ends require --extractor-checkout")
    if enrolled and args.corpus and not args.enroll_public_voices:
        parser.error("Public enrollment requires --enroll-public-voices")
    if args.mode == "separator" and not args.separator_weights:
        parser.error("Separation requires --separator-weights")
    if platform.system() != "Darwin" or platform.machine() != "arm64":
        parser.error("The stock native helper and resource accounting require Apple Silicon macOS")

    def emit(row):
        if args.omit_transcript:
            row.pop("final", None)
        print(json.dumps(dict(mode=args.mode, **row)), flush=True)

    def select(all_cases):
        return [c for c in all_cases if not args.case or args.case in c.name]

    staged = []
    if args.room_manifest:
        enrollment, room_cases = load_room(args.room_manifest, enrolled, native=args.mode == "filter")
        staged.append((enrollment, {"input": "room-replay"}, select(room_cases)))
    else:
        for reference, target, tv in PAIRS:
            selected = select(cases(args.corpus, (reference, target, tv)))
            if selected:
                metadata = dict(target_clip=target, tv_clip=tv)
                if args.mode == "filter":
                    metadata["enrollment_clips"] = ENROLLMENTS[target][:args.references]
                    enrollment = [load_clip(args.corpus, clip) for clip in metadata["enrollment_clips"]]
                else:
                    metadata["enrollment_clip"] = reference if enrolled else None
                    enrollment = load_clip(args.corpus, reference) if enrolled else None
                staged.append((enrollment, metadata, selected))
    if not any(selected for _, _, selected in staged):
        parser.error("No matching cases")
    extractor = None
    with tempfile.TemporaryDirectory(prefix="cake-experiment-ctc-") as tmp:
        start = time.perf_counter()
        helper = Helper(args.helper.resolve(), args.model.resolve(), tmp)
        try:
            if helper.read("ready") is not True:
                raise RuntimeError("Native helper did not warm up")
            emit({"helper_ready_ms": round((time.perf_counter() - start) * 1000)})
            start = time.perf_counter()
            if args.mode == "extractor":
                extractor = load_extractor(args.extractor_checkout.resolve())
            elif args.mode == "separator":
                embedder, = extractor_paths(args.extractor_checkout.resolve(), separator=True)
                extractor = load_separator(embedder, args.separator_weights)
            if extractor:
                emit({"front_end_load_ms": round((time.perf_counter() - start) * 1000)})
            total_s = 0.0
            for enrollment, metadata, selected in staged:
                if enrolled:
                    start = time.perf_counter()
                    if args.mode == "filter":
                        prepare_voice(helper, enrollment)
                    else:
                        extractor.set_enrollment(enrollment)
                    emit(dict(**metadata, enrollment_ms=round((time.perf_counter() - start) * 1000)))
                for case in selected:
                    if extractor:
                        extractor.reset_state()
                    run_id = f"{metadata.get('target_clip', 'room')}:{case.name}"
                    row = replay(helper, case, run_id, args.mode, extractor, args.unpaced)
                    total_s += row["duration_s"]
                    if args.mode == "filter":
                        helper.request("endRound", "roundEnded", speakerRoundId=run_id)
                    emit(dict(**metadata, **row))
        finally:
            if extractor:
                extractor.clear_enrollment()
            helper.close()
    emit(dict(pcm_replayed_s=round(total_s, 2), **process_usage()))


if __name__ == "__main__":
    main()
