const NOTES = [
  { hertz: 587, at: 0 },
  { hertz: 880, at: 0.11 },
];
const NOTE_SECONDS = 0.22;
const LOUDNESS = 0.06;

/** Two soft rising notes: Cake waits for the rest of a sentence. Pure tones, so no speech to a detector. */
export function playWaitingSound(): void {
  // Its own output, because the voice closes and reopens the one it uses.
  const context = new AudioContext();
  let last: OscillatorNode | undefined;
  for (const { hertz, at } of NOTES) {
    const start = context.currentTime + 0.02 + at;
    const gain = context.createGain();
    gain.gain.setValueAtTime(0, start);
    gain.gain.linearRampToValueAtTime(LOUDNESS, start + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + NOTE_SECONDS);
    const note = context.createOscillator();
    note.frequency.value = hertz;
    note.connect(gain).connect(context.destination);
    note.start(start);
    note.stop(start + NOTE_SECONDS);
    last = note;
  }
  last?.addEventListener("ended", () => void context.close().catch(() => {}));
}
