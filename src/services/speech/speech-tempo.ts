/**
 * Plays mono speech faster without a higher pitch (WSOLA). Overlapping 30 ms windows are taken from
 * the input at `speed` times the rate they are written, each moved by up to 10 ms to where it best
 * continues the one before. At 1× samples pass through unchanged.
 */
export function makeSpeechTempo(speed: number, sampleRate: number) {
  if (speed === 1)
    return { append: (samples: Float32Array) => samples, finish: () => new Float32Array() };
  const hop = Math.round(sampleRate * 0.015);
  const search = Math.round(sampleRate * 0.01);
  const window = Float32Array.from(
    { length: 2 * hop },
    (_, i) => 0.5 - 0.5 * Math.cos((Math.PI * i) / hop),
  );
  let input = new Float32Array();
  /** The position of `input[0]` in the whole phrase. */
  let offset = 0;
  let frames = 0;
  /** Where the previous window would go on. */
  let next = 0;
  let tail = new Float32Array(hop);

  const best = (target: number) => {
    const from = Math.max(offset, target - search);
    let found = from;
    let highest = -Infinity;
    // Every fourth sample is enough to align pitch periods.
    for (let start = from; start <= target + search; start += 4) {
      let product = 0;
      let energy = 1e-6;
      for (let i = 0; i < hop; i += 4) {
        const sample = input[start - offset + i] ?? 0;
        product += sample * (input[next - offset + i] ?? 0);
        energy += sample * sample;
      }
      const score = product / Math.sqrt(energy);
      if (score > highest) {
        highest = score;
        found = start;
      }
    }
    return found;
  };
  const render = (end: number, last: boolean) => {
    const blocks: Float32Array[] = [];
    for (;;) {
      const target = Math.round(frames * hop * speed);
      if (last ? target >= end : target + search + 2 * hop > end) break;
      const start = frames === 0 ? 0 : best(target);
      const block = new Float32Array(hop);
      const following = new Float32Array(hop);
      for (let i = 0; i < hop; i++) {
        const sample = input[start - offset + i] ?? 0;
        block[i] = (tail[i] ?? 0) + sample * (frames === 0 ? 1 : (window[i] ?? 0));
        following[i] = (input[start - offset + hop + i] ?? 0) * (window[hop + i] ?? 0);
      }
      tail = following;
      next = start + hop;
      frames++;
      blocks.push(block);
      const keep = Math.min(next, Math.round(frames * hop * speed) - search) - offset;
      if (keep > 0) {
        input = input.slice(keep);
        offset += keep;
      }
    }
    if (last) blocks.push(tail);
    return joinSamples(blocks);
  };
  return {
    append(samples: Float32Array) {
      input = joinSamples([input, samples]);
      return render(offset + input.length, false);
    },
    finish: () => render(offset + input.length, true),
  };
}

function joinSamples(parts: readonly Float32Array[]) {
  const joined = new Float32Array(parts.reduce((total, part) => total + part.length, 0));
  let at = 0;
  for (const part of parts) {
    joined.set(part, at);
    at += part.length;
  }
  return joined;
}
