import { expect, it } from "vitest";
import { phraseSound } from "../../../src/services/speech/phrase-sound";

const RATE = 24_000;
const ms = (milliseconds: number) => (milliseconds * RATE) / 1000;
const part = (milliseconds: number, level: number) => new Int16Array(ms(milliseconds)).fill(level);
const join = (...parts: Int16Array[]) => Int16Array.from(parts.flatMap((samples) => [...samples]));
/** As the engine sends it: in pieces of 80 ms. */
const pieces = (samples: Int16Array) =>
  Array.from({ length: Math.ceil(samples.length / 1_920) }, (_, index) => ({
    encoding: "pcm_s16le" as const,
    sampleRate: RATE,
    pcm: Buffer.from(samples.slice(index * 1_920, (index + 1) * 1_920).buffer).toString("base64"),
  }));
const decode = (pcm: string) => {
  const bytes = Uint8Array.from(Buffer.from(pcm, "base64"));
  return new Int16Array(bytes.buffer);
};
function shorten(samples: Int16Array, speed = 1) {
  const sound = phraseSound({ speed, sampleRate: RATE });
  const sent = pieces(samples).map((piece) => sound.push(piece));
  const all = [...sent.flat(), ...sound.finish()];
  return { sent, all, samples: join(...all.map(({ pcm }) => decode(pcm))) };
}
const noise = (milliseconds: number) => part(milliseconds, 3);

it("keeps 50 ms before a phrase and 180 ms after it", () => {
  const word = part(300, 2_000);
  const { samples } = shorten(join(noise(130), word, noise(640)));
  expect(samples).toEqual(join(noise(130).slice(ms(80)), word, noise(640).slice(0, ms(180))));
});

it("keeps a soft beginning and a soft ending whole", () => {
  const word = join(part(70, 70), part(200, 4_000), part(90, 70));
  // Even softer than that, where the word fades into the silence.
  const faded = join(part(40, 40), word, part(120, 40));
  const { samples } = shorten(join(noise(100), faded, noise(600)));
  expect(samples).toEqual(join(noise(10), faded, noise(60)));
});

it("keeps every pause inside a phrase, and sends no more than playback takes at once", () => {
  const phrase = join(part(95, 2_000), noise(150), part(95, 2_000), noise(3_000), part(95, -2_000));
  const { all, samples } = shorten(phrase);
  expect(samples).toEqual(phrase);
  for (const { pcm } of all) expect(Buffer.byteLength(pcm, "base64")).toBeLessThanOrEqual(32_768);
});

it("begins with enough sound to bridge a delay, then passes each piece on as it arrives", () => {
  const { sent } = shorten(join(noise(160), part(800, 2_000)));
  const lengths = sent.map((parts) => parts.map(({ pcm }) => decode(pcm).length));
  // 50 ms of silence and four pieces are the first 0.3 s.
  expect(lengths.slice(0, 7)).toEqual([[], [], [], [], [], [ms(50 + 4 * 80)], [1_920]]);
  for (const parts of lengths.slice(6)) expect(parts).toEqual([1_920]);
});

it("passes a phrase on that is shorter than that", () => {
  const word = part(60, 2_000);
  expect(shorten(join(noise(80), word)).samples).toEqual(join(noise(50), word));
});

it("returns a phrase without any sound unchanged", () => {
  expect(shorten(noise(1_000)).samples).toEqual(noise(1_000));
});
