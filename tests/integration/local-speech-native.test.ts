import { join } from "node:path";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { Effect, Layer, Option, Stream } from "effect";
import { describe, expect, test } from "vitest";
import * as speechOutput from "../../src/domain/speech/speech-output";
import { LocalSpeech } from "../../src/services/speech/LocalSpeech";
import { makeLocalSpeechLive } from "../../src/services/speech/LocalSpeechLive";
import { makeSpeechVoicesLive } from "../../src/services/speech/SpeechVoicesLive";
import { LocalSpeechWorker } from "../../src/services/speech/local-speech-worker";
import type { SpeechOutputAudio } from "../../src/contracts/speech/speech-output-data";

const helper = process.env.CAKE_SPEECH_TEST_HELPER;
const models = [
  { engine: "phonon", voice: "en_us_Everly", model: process.env.CAKE_SPEECH_TEST_PHONON_MODEL },
  { engine: "pocket-tts", voice: "alba", model: process.env.CAKE_SPEECH_TEST_POCKET_TTS_MODEL },
] as const;

// Explicit opt-in: stage the native helper outside integration's slim output directory.
// See docs/development/local-speech-output.md.
describe.each(models)("$engine", ({ engine, voice, model }) => {
  test.skipIf(process.platform !== "darwin" || process.arch !== "arm64" || !model)(
    "loads offline, streams non-silent PCM, and supports cancellation/reload",
    async () => {
      if (!model) throw new Error("Set the engine's model directory");
      if (!helper)
        throw new Error("Set CAKE_SPEECH_TEST_HELPER to a native helper staged outside out/.");
      const worker = new LocalSpeechWorker(helper, engine, model);
      const frames: SpeechOutputAudio[] = [];
      try {
        await worker.ready;
        await worker.synthesize(
          {
            text: "Hello, this isn’t a cloud service; it’s Cake speaking locally on your Mac.",
            voice,
            speed: 2,
          },
          new AbortController().signal,
          (frame) => frames.push(frame),
        );
        expect(frames.length).toBeGreaterThan(1);
        const buffers = frames.map((frame) => {
          expect(frame.encoding).toBe("pcm_s16le");
          expect(frame.sampleRate).toBe(24_000);
          const bytes = Buffer.from(frame.pcm, "base64");
          expect(bytes.length % 2).toBe(0);
          expect(bytes.length).toBeLessThanOrEqual(65_536);
          return bytes;
        });
        const pcm = Buffer.concat(buffers);
        expect(pcm.length).toBeGreaterThan(2_400);
        expect(pcm.some((byte) => byte !== 0)).toBe(true);
        const cancellation = new AbortController();
        await expect(
          worker.synthesize(
            { text: "Cancel this generated phrase.", voice, speed: 2 },
            cancellation.signal,
            () => cancellation.abort(),
          ),
        ).rejects.toThrow();
      } finally {
        worker.close();
      }
      const fresh = new LocalSpeechWorker(helper, engine, model);
      try {
        await fresh.ready;
        let samples = 0;
        await fresh.synthesize(
          { text: "A fresh request works after cancellation.", voice, speed: 1 },
          new AbortController().signal,
          (frame) => {
            const bytes = Buffer.from(frame.pcm, "base64");
            // 1× output must retain the native 80ms frame boundary, not wait for
            // a phrase-sized array and then split it into 16K-sample chunks.
            expect(bytes.length).toBe(1_920 * 2);
            samples += bytes.length / 2;
          },
        );
        expect(samples).toBeGreaterThan(1_200);
      } finally {
        fresh.close();
      }
    },
    180_000,
  );

  test.skipIf(process.platform !== "darwin" || process.arch !== "arm64" || !model)(
    "an incomplete Core ML installation fails before entering FluidAudio download paths",
    async () => {
      if (!helper)
        throw new Error("Set CAKE_SPEECH_TEST_HELPER to a native helper staged outside out/.");
      const empty = await mkdtemp(join(tmpdir(), "cake-local-speech-incomplete-"));
      const worker = new LocalSpeechWorker(helper, engine, empty);
      try {
        await expect(worker.ready).rejects.toThrow("local speech engine stopped");
      } finally {
        worker.close();
        await rm(empty, { recursive: true, force: true });
      }
    },
  );
});

const output = process.env.CAKE_SPEECH_TEST_OUTPUT;

/** Downloads Phonon (134 MB) as Settings does, and saves what each voice says. */
test.skipIf(!helper || !output)(
  "an installed Phonon speaks with the chosen voice from the next phrase on",
  async () => {
    if (!helper || !output) return;
    const root = await mkdtemp(join(tmpdir(), "cake-phonon-voices-"));
    await mkdir(output, { recursive: true });
    const layer = Layer.merge(
      makeLocalSpeechLive(root, "phonon", helper),
      makeSpeechVoicesLive(root, Stream.empty),
    );
    const save = Effect.fn(function* (text: string, preview?: string) {
      const started = performance.now();
      const audio = yield* Stream.runCollect(
        speechOutput.synthesize({ text, ...(preview && { voice: preview }) }),
      );
      const { voice } = Option.getOrThrow(yield* Stream.runHead(speechOutput.observeSettings()));
      const name = preview ?? voice?.id ?? "none";
      const pcm = Buffer.concat(audio.map((part) => Buffer.from(part.pcm, "base64")));
      const samples = new Int16Array(pcm.buffer, pcm.byteOffset, pcm.length / 2);
      expect(samples.some((sample) => Math.abs(sample) > 1_000)).toBe(true);
      const header = Buffer.alloc(44);
      header.write("RIFF", 0);
      header.writeUInt32LE(36 + pcm.length, 4);
      header.write("WAVEfmt ", 8);
      header.writeUInt32LE(16, 16);
      header.writeUInt16LE(1, 20);
      header.writeUInt16LE(1, 22);
      header.writeUInt32LE(24_000, 24);
      header.writeUInt32LE(48_000, 28);
      header.writeUInt16LE(2, 32);
      header.writeUInt16LE(16, 34);
      header.write("data", 36);
      header.writeUInt32LE(pcm.length, 40);
      yield* Effect.promise(() =>
        writeFile(join(output, `${name}.wav`), Buffer.concat([header, pcm])),
      );
      console.log(
        // test-time: measurement — Measure synthesis wall time for the native speech model.
        `${name}: ${(samples.length / 24_000).toFixed(2)} s of audio in ${Math.round(performance.now() - started)} ms`,
      );
    });
    try {
      await Effect.runPromise(
        Effect.gen(function* () {
          yield* (yield* LocalSpeech).install();
          yield* save("Two of the three checks passed. The last one is still running.");
          yield* speechOutput.selectVoice("en_gb_Maeve");
          yield* save("Two of the three checks passed. The last one is still running.");
          yield* save(
            "Hello, I'm Master Aldric, and this is how I read your replies.",
            "characters_Master Aldric",
          );
        }).pipe(Effect.provide(layer)),
      );
      const voices = await readdir(join(root, "phonon", "model", "phonon-31m-en", "voices"));
      expect(voices.sort()).toEqual([
        "characters_Master Aldric.safetensors",
        "en_gb_Maeve.safetensors",
        "en_us_Everly.safetensors",
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
  600_000,
);
