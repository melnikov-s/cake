"""Public voices in a simulated room: a near user, a voice from a far loudspeaker, one microphone.

Everything is derived from LibriSpeech test-clean or dev-clean and a seed per speaker, so every run and every
arm hears the same samples. The echo is a shoebox image-source model, not a recorded room.
"""

from dataclasses import dataclass, field
import zlib

import numpy as np
from scipy.signal import butter, fftconvolve, sosfilt
import soundfile as sf

from benchmark import RATE, load_clip, load_reference

SPEED_OF_SOUND = 343.0
USER_RMS = 0.03
FLOOR_DB = -42  # steady microphone and room noise, relative to the user's active level
ECHO_TAIL = RATE // 4
# The speakers of the earlier experiments were used for tuning before, so they stay there.
EARLIER = {"6930", "5639", "1089", "1320", "7176"}


@dataclass
class RoomTrial:
    name: str
    kind: str  # alone, quieter, equal, between, after or other
    speaker: str
    pcm: np.ndarray
    target: list[str]
    background: list[str]
    onset_s: float | None = None
    end_s: float | None = None
    # The enrollment check can refuse a sample. Then the next one is used, as a user would.
    enrollments: list[np.ndarray] = field(default_factory=list, repr=False)


def seeded(*key):
    return np.random.default_rng(zlib.crc32("|".join(key).encode()))


def voices(corpus):
    """20 speakers of test-clean for choosing thresholds, its other 20 for checking a candidate,
    and 20 of dev-clean, which no decision was based on, for the final comparison."""
    speakers = sorted((path.name for path in corpus.iterdir() if path.is_dir()), key=int)
    if corpus.name == "dev-clean":
        np.random.default_rng(7).shuffle(speakers)
        return {"held": speakers[:20]}
    rest = [name for name in speakers if name not in EARLIER]
    np.random.default_rng(7).shuffle(rest)
    return {"tune": [name for name in speakers if name in EARLIER] + rest[:15], "check": rest[15:]}


def impulse_response(rng, distance, decay_s, seconds=0.5):
    """Echo of a random furnished-size room, from a source `distance` metres from the laptop."""
    for _ in range(500):
        room = np.array([rng.uniform(3.8, 6), rng.uniform(3.2, 5), rng.uniform(2.4, 2.8)])
        mic = np.array([room[0] * rng.uniform(.15, .4), room[1] * rng.uniform(.2, .6),
                        rng.uniform(.75, .95)])
        angle, rise = rng.uniform(0, 2 * np.pi), rng.uniform(.15, .4)
        flat = np.sqrt(max(distance ** 2 - rise ** 2, .01))
        source = mic + np.array([np.cos(angle) * flat, np.sin(angle) * flat, rise])
        if np.all(source > .2) and np.all(source < room - .2):
            break
    else:
        raise ValueError("No position in the room at this distance")
    surface = 2 * (room[0] * room[1] + room[0] * room[2] + room[1] * room[2])
    reflection = np.sqrt(np.exp(-0.161 * room.prod() / (surface * decay_s)))
    length = int(seconds * RATE)
    reach = np.ceil(seconds * SPEED_OF_SOUND / (2 * room)).astype(int) + 1
    grid = np.stack(np.meshgrid(*[np.arange(-k, k + 1) for k in reach], indexing="ij"), -1)
    grid = grid.reshape(-1, 3)
    response = np.zeros(length + 1)
    for mirror in np.ndindex(2, 2, 2):
        mirror = np.array(mirror)
        away = np.linalg.norm((1 - 2 * mirror) * source + 2 * grid * room - mic, axis=1)
        bounces = (np.abs(grid - mirror) + np.abs(grid)).sum(1)
        # Slightly irregular walls. Exact mirrors would ring.
        delay = away / SPEED_OF_SOUND * RATE
        delay *= 1 + rng.uniform(-.0006, .0006, len(away)) * (bounces > 0)
        index = delay.astype(int)
        near = index < length
        gain, part = reflection ** bounces / (4 * np.pi * away), delay - index
        np.add.at(response, index[near], (gain * (1 - part))[near])
        np.add.at(response, index[near] + 1, (gain * part)[near])
    response = sosfilt(butter(2, 60, "high", fs=RATE, output="sos"), response[:length])
    direct = np.argmax(np.abs(response))
    return response[max(0, direct - 8):] / np.abs(response[direct])


def active_rms(audio):
    power = (audio[:len(audio) // 320 * 320].reshape(-1, 320) ** 2).mean(1)
    return np.sqrt(power[power > power.max() * 1e-3].mean())


def level(audio, rms):
    return audio * (rms / active_rms(audio))


def trimmed(audio):
    power = (audio[:len(audio) // 160 * 160].reshape(-1, 160) ** 2).mean(1)
    loud = np.flatnonzero(power >= 1e-4 * power.max())
    return audio[160 * loud[0]:160 * (loud[-1] + 1)]


def trials(corpus, speaker, competitors):
    """18 inputs for one enrolled speaker."""
    rng = seeded(speaker, *competitors)
    lengths = {}

    def clips(name, shortest, longest):
        for path in sorted((corpus / name).glob("*/*.flac")):
            lengths[path.stem] = sf.info(path).frames / RATE
        return [k for k in sorted(lengths) if k.startswith(f"{name}-")
                and shortest <= lengths[k] <= longest]

    def clip(name):
        return trimmed(load_clip(corpus, name).astype(np.float64))

    samples = clips(speaker, 5, 8)
    enrolled = samples[int(rng.integers(len(samples)))]
    scored = [k for k in clips(speaker, 2.2, 7)
              if k != enrolled and len(load_reference(corpus, k)) >= 5]
    rng.shuffle(scored)
    scored = scored[:3]
    decay = rng.uniform(.25, .55)
    near = impulse_response(rng, rng.uniform(.45, .75), decay)
    enrolling = impulse_response(rng, rng.uniform(.4, .7), decay)
    far = impulse_response(rng, rng.uniform(2, 3), decay)

    def in_room(audio, response):
        return fftconvolve(audio, response)[:len(audio) + ECHO_TAIL]

    def noise(samples, source=rng):
        hiss = sosfilt(butter(1, 1500, "low", fs=RATE, output="sos"), source.standard_normal(samples))
        return hiss / np.sqrt((hiss ** 2).mean()) * USER_RMS * 10 ** (FLOOR_DB / 20)

    def enrollment(name, source):
        audio = level(in_room(clip(name), enrolling), USER_RMS)[:8 * RATE]
        return (audio + noise(len(audio), source)).astype(np.float32)

    enrollments = [enrollment(enrolled, rng)]
    spare = [k for k in samples if k != enrolled and k not in scored][:3]
    enrollments += [enrollment(k, seeded("spare", k)) for k in spare]
    text = [load_reference(corpus, k) for k in scored]
    dry = [(level(clip(k), USER_RMS), t) for k, t in zip(scored, text)]
    wet = [(level(in_room(clip(k), near), USER_RMS), t) for k, t in zip(scored, text)]
    pools = [clips(name, 2.5, 9) for name in competitors]
    for pool in pools:
        rng.shuffle(pool)
    played = 0

    def background(seconds, room=True):
        """One reader, or two taking turns, through a small loudspeaker."""
        nonlocal played
        parts, spoken = [], []
        while sum(map(len, parts)) < seconds * RATE:
            pool = pools[played % len(pools)]
            name = pool[played // len(pools) % len(pool)]
            played += 1
            audio = clip(name)
            parts += [audio / active_rms(audio), np.zeros(int(rng.uniform(.1, .35) * RATE))]
            spoken += load_reference(corpus, name)
        audio = np.concatenate(parts)
        if room:
            speaker_box = butter(2, [140, 6500], "band", fs=RATE, output="sos")
            audio = in_room(sosfilt(speaker_box, audio), far)
        return level(audio, USER_RMS), spoken

    found = []

    def add(name, kind, turns, gaps, *, other=None, db=0, lead=.4, tail=1.6, other_from=0.,
            room=True, gain=1.):
        position, spans, target = int(lead * RATE), [], []
        for (audio, spoken), gap in zip(turns, gaps):
            position += int(gap * RATE)
            spans.append((position, audio))
            position += len(audio)
            target += spoken
        samples = position + int(tail * RATE)
        mix = noise(samples) if room else np.zeros(samples)
        for start, audio in spans:
            mix[start:start + len(audio)] += audio
        spoken = []
        if other is not None:
            audio, spoken = other
            start = int(other_from * RATE)
            part = audio[:samples - start]
            mix[start:start + len(part)] += part * 10 ** (db / 20)
        mix *= gain
        mix *= min(1, .95 / np.abs(mix).max())
        pcm = np.pad(mix, (0, -len(mix) % 160)).astype(np.float32)
        found.append(RoomTrial(
            name, kind, speaker, pcm, target, spoken, spans[0][0] / RATE if spans else None,
            (spans[-1][0] + len(spans[-1][1])) / RATE if spans else None, enrollments))

    def seconds(turns, gaps):
        return 8 + sum(len(audio) for audio, _ in turns) / RATE + sum(gaps)

    add("alone-dry", "alone", [dry[0]], [0], room=False)
    add("alone-room", "alone", [wet[1]], [0])
    add("alone-pauses", "alone", wet, [0, 1, 3])
    quiet = wet[2][0].copy()
    begin, finish = int(.5 * RATE), int(1.2 * RATE)
    quiet[:begin] *= 10 ** (np.linspace(-16, 0, begin) / 20)
    quiet[-finish:] *= 10 ** (np.linspace(0, -18, finish) / 20)
    add("alone-quiet-edges", "alone", [(quiet, text[2])], [0], gain=.35)
    for step in (4, 3, 2, 1):
        turns, gaps = [wet[step % 3], wet[(step + 1) % 3]], [0, .9]
        add(f"behind-{5 * step}dB", "quieter", turns, gaps, other=background(seconds(turns, gaps)),
            db=-5 * step, lead=2, tail=6)
    turns, gaps = [wet[0], wet[2]], [0, 4]
    add("behind-10dB-long-pause", "quieter", turns, gaps,
        other=background(seconds(turns, gaps)), db=-10, lead=2, tail=6)
    for index in (0, 1):
        add(f"equal-dry-{index + 1}", "equal", [dry[index]], [0],
            other=background(len(dry[index][0]) / RATE, room=False), lead=.2, other_from=.2, room=False)
    add("equal-room", "equal", [wet[2]], [0], other=background(len(wet[2][0]) / RATE + 7),
        lead=1.5, tail=5)
    for turn, db in ((wet[0], -10), (wet[1], 0)):
        add(f"after-stop{db}dB", "after", [turn], [0], other=background(9), db=db, tail=9.3,
            other_from=.7 + len(turn[0]) / RATE)
    for db in (-20, -10, 0):
        add(f"other-only{db}dB", "other", [], [], other=background(13), db=db, tail=13)
    # The other voice speaks before the user and between two sentences, never at the same time.
    audio, spoken = background(5)
    turns, gaps = [wet[1], wet[0]], [0, 6.4]
    start = 6 + len(wet[1][0]) / RATE
    part = audio[:int(4.8 * RATE)]
    quiet = np.zeros(int(start * RATE) - len(part))
    add("between-sentences-5dB", "between", turns, gaps, db=-5, lead=5.4, tail=1.6, other_from=.3,
        other=(np.concatenate([part, quiet, part]), 2 * spoken))
    return found


def suite(corpus, split, count=None):
    names = voices(corpus).get(split)
    if not names:
        raise ValueError(f"{corpus.name} has no split {split}")
    for index, speaker in enumerate(names[:count]):
        # Odd speakers compete with one reader, even ones with a conversation of two.
        steps = (3,) if index % 2 else (5, 8)
        yield from trials(corpus, speaker, [names[(index + step) % len(names)] for step in steps])
