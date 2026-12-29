const SAMPLES_PER_MS = 16;
const BLOCK_SAMPLES = 1_600;
/** A stalled page delivers its backlog well within this time. */
const SETTLE_BLOCKS = 20;

/**
 * Tells when a recorded sample was spoken, on the clock of the pointer events. Packets arrive
 * late but never early, so the least delayed one nearby is the closest to the truth. A gap in the
 * recording delays every later packet, which moves only the samples after it.
 */
export class AudioClock {
  private samples = 0;
  /** For each block, the smallest difference between arrival and audio time, in milliseconds. */
  private readonly delays: number[] = [];

  /** `arrival` is when the last of these samples reached the page. */
  add(count: number, arrival: number) {
    this.samples += count;
    const block = Math.floor((this.samples - 1) / BLOCK_SAMPLES);
    const delay = arrival - this.samples / SAMPLES_PER_MS;
    for (let index = this.delays.length; index <= block; index++) this.delays[index] = delay;
    this.delays[block] = Math.min(this.delays[block]!, delay);
  }

  timeAt(milliseconds: number) {
    const block = Math.min(
      this.delays.length - 1,
      Math.max(0, Math.floor((milliseconds * SAMPLES_PER_MS) / BLOCK_SAMPLES)),
    );
    if (block < 0) return milliseconds;
    return milliseconds + Math.min(...this.delays.slice(block, block + SETTLE_BLOCKS));
  }
}
