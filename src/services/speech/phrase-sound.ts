import type { SpeechOutputAudio } from "../../contracts/speech/speech-output-data";

/** −54 dBFS. The silence of most voices peaks at 5, and that of the noisiest ones at about 50. What is
 * softer than this at the edge of a word lasts less than the silence that is kept. */
const SILENCE_PEAK = 64;
const KEPT_BEFORE_SECONDS = 0.05;
const KEPT_AFTER_SECONDS = 0.18;
/** What a phrase begins with, so that a busy Mac or a slow network does not cut its first words. The
 * engine makes this in about 30 ms, which is less than the silence that is left out before it. */
const FIRST_SOUND_SECONDS = 0.3;
const BYTES_PER_SAMPLE = 2;
/** Playback refuses more at once. */
const MAX_BYTES = 32_768;

/**
 * What Cake passes on of a phrase while the engine makes it.
 *
 * Shortens the silence that a voice puts around each phrase, so that phrases in a row sound like one
 * speaker. Pauses inside a phrase stay as they are: what goes beyond the kept silence waits here
 * until there is sound again or the phrase ends.
 */
export function phraseSound({
  speed,
  sampleRate,
}: {
  readonly speed: number;
  readonly sampleRate: number;
}) {
  let held = Buffer.alloc(0);
  let heard = false;
  let begun = false;
  let first: Buffer[] = [];
  /** Bytes of silence that were passed on since the last sound. */
  let quiet = 0;
  const bytes = (seconds: number) => Math.round((seconds / speed) * sampleRate) * BYTES_PER_SAMPLE;
  const keptBefore = bytes(KEPT_BEFORE_SECONDS);
  const keptAfter = bytes(KEPT_AFTER_SECONDS);

  const split = (pcm: Buffer): SpeechOutputAudio[] =>
    Array.from({ length: Math.ceil(pcm.length / MAX_BYTES) }, (_, index) => ({
      encoding: "pcm_s16le",
      sampleRate,
      pcm: pcm.subarray(index * MAX_BYTES, (index + 1) * MAX_BYTES).toString("base64"),
    }));

  const send = (pcm: Buffer, last = false) => {
    if (begun) return split(pcm);
    first.push(pcm);
    const all = Buffer.concat(first);
    if (!last && all.length < FIRST_SOUND_SECONDS * sampleRate * BYTES_PER_SAMPLE) return [];
    begun = true;
    first = [];
    return split(all);
  };

  return {
    push({ pcm }: SpeechOutputAudio): SpeechOutputAudio[] {
      const added = Buffer.from(pcm, "base64");
      const sound = soundIn(added);
      let audio = Buffer.concat([held, added]);
      let end: number;
      if (sound) {
        const from = held.length + sound.from;
        const to = held.length + sound.to;
        const start = heard ? 0 : Math.max(0, from - keptBefore);
        end = Math.min(audio.length, to + keptAfter);
        quiet = end - to;
        heard = true;
        held = audio.subarray(end);
        audio = audio.subarray(start, end);
      } else {
        end = heard ? Math.min(audio.length, Math.max(0, keptAfter - quiet)) : 0;
        quiet += end;
        held = audio.subarray(end);
        audio = audio.subarray(0, end);
      }
      return send(audio);
    },
    /** A phrase that is all silence comes out whole: whether it is an error is not decided here. */
    finish: (): SpeechOutputAudio[] => send(heard ? Buffer.alloc(0) : held, true),
  };
}

/** The bytes from the first to after the last sample that is not silence. */
function soundIn(pcm: Buffer) {
  const samples = pcm.length / BYTES_PER_SAMPLE;
  const loud = (index: number) =>
    Math.abs(pcm.readInt16LE(index * BYTES_PER_SAMPLE)) > SILENCE_PEAK;
  let from = 0;
  while (from < samples && !loud(from)) from++;
  if (from === samples) return undefined;
  let to = samples;
  while (!loud(to - 1)) to--;
  return { from: from * BYTES_PER_SAMPLE, to: to * BYTES_PER_SAMPLE };
}
