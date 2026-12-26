import { join } from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { describe, expect, test } from "vitest";
import { LocalSpeechWorker } from "../../src/services/speech/local-speech-worker";
import type { SpeechOutputAudio } from "../../src/contracts/speech/speech-output-data";

const helper = process.env.CAKE_SPEECH_TEST_HELPER;
const models = [
  { engine: "phonon", model: process.env.CAKE_SPEECH_TEST_PHONON_MODEL },
  { engine: "pocket-tts", model: process.env.CAKE_SPEECH_TEST_POCKET_TTS_MODEL },
] as const;

// Explicit opt-in: stage the native helper outside integration's slim output directory.
// See docs/development/local-speech-output.md.
describe.each(models)("$engine", ({ engine, model }) => {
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
          "Hello, this isn’t a cloud service; it’s Cake speaking locally on your Mac.",
          2,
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
          worker.synthesize("Cancel this generated phrase.", 2, cancellation.signal, () =>
            cancellation.abort(),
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
          "A fresh request works after cancellation.",
          1,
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
