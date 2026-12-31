const NOTE_SECONDS = 0.22;
const SECOND_AT = 0.11;
const ATTACK = 0.015;
const LOUDNESS = 0.06;

/** Two soft rising tones. Keep the waveform available for testing against the microphone detector. */
export function waitingSound(sampleRate: number): Float32Array {
  const samples = new Float32Array(Math.ceil((SECOND_AT + NOTE_SECONDS) * sampleRate));
  for (const [frequency, start] of [
    [587, 0],
    [880, SECOND_AT],
  ] as const) {
    for (let i = Math.ceil(start * sampleRate); i < samples.length; i++) {
      const t = i / sampleRate - start;
      if (t >= NOTE_SECONDS) break;
      const gain = t < ATTACK ? t / ATTACK : Math.exp(-32 * (t - ATTACK));
      samples[i] = samples[i]! + LOUDNESS * gain * Math.sin(2 * Math.PI * frequency * t);
    }
  }
  return samples;
}
