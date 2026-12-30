import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "@effect/vitest";
import { Effect, Layer, Stream } from "effect";
import { expect } from "vitest";
import type { SpeechOutputAudio } from "../../src/contracts/speech/speech-output-data";
import * as speechOutput from "../../src/domain/speech/speech-output";
import { nativeHelpers } from "../../src/services/diagnostics/native-helpers";
import { LocalSpeech } from "../../src/services/speech/LocalSpeech";
import { SpeechVoices } from "../../src/services/speech/SpeechVoices";
import { makeSpeechVoicesLive } from "../../src/services/speech/SpeechVoicesLive";
import { zonos3Voice } from "../../src/services/speech/zonos3/zonos3-voice";
import { localSpeechState } from "../helpers/speech-output";

/** The `zonos3` directory that `pnpm build:zonos3 <directory>` makes. */
const server = process.env.CAKE_ZONOS3_TEST_SERVER;
/** Where to save what it says, as a WAV file. */
const output = process.env.CAKE_ZONOS3_TEST_OUTPUT;

const wav = (audio: readonly SpeechOutputAudio[]) => {
  const pcm = Buffer.concat(audio.map((part) => Buffer.from(part.pcm, "base64")));
  const rate = audio[0]?.sampleRate ?? 0;
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
};

/** Downloads 1.1 GB, so it only runs on request. It plays nothing. */
it.live.skipIf(!server)(
  "downloads ZONOS3, speaks with it, stops at once and releases it",
  () =>
    Effect.gen(function* () {
      const root = yield* Effect.acquireRelease(
        Effect.promise(() => mkdtemp(join(tmpdir(), "cake-zonos3-"))),
        (path) => Effect.promise(() => rm(path, { recursive: true, force: true })),
      );
      const local = Layer.succeed(
        LocalSpeech,
        LocalSpeech.of({
          state: () => Effect.succeed(localSpeechState()),
          observeState: () => Stream.make(localSpeechState()),
          setSpeed: () => Effect.void,
          install: () => Effect.void,
          remove: () => Effect.void,
          synthesize: () => Stream.die(new Error("The default voice must not speak")),
        }),
      );
      const voicesLive = makeSpeechVoicesLive(
        root,
        [zonos3Voice(server ?? "", 1_000)],
        Stream.empty,
      );
      const say = Effect.fnUntraced(function* (text: string) {
        const started = performance.now();
        let first = 0;
        const audio = yield* speechOutput.synthesize({ text }).pipe(
          Stream.tap(() => Effect.sync(() => (first ||= performance.now() - started))),
          Stream.runCollect,
        );
        return { audio, first, total: performance.now() - started };
      });
      yield* Effect.gen(function* () {
        const voices = yield* SpeechVoices;
        const voice = "cake.zonos3/savannah";
        yield* voices.select(voice);
        expect((yield* Effect.flip(say("Too early."))).message).toContain("Download ZONOS3-Mini");
        yield* voices.download(voice);
        expect(nativeHelpers()).toEqual([]);

        yield* say("Hello.");
        const { audio, first, total } = yield* say(
          "Hi, this is the new voice in Cake. It starts to speak before the whole sentence is ready, and it stops as soon as you interrupt.",
        );
        const wave = wav(audio);
        const duration = (wave.length - 44) / 2 / 44_100;
        console.info(JSON.stringify({ first, total, duration, chunks: audio.length }));
        if (output) yield* Effect.promise(() => writeFile(output, wave));
        expect(duration).toBeGreaterThan(4);
        expect(first).toBeLessThan(total / 2);

        // An interruption keeps the server, and the next phrase does not wait for the old one.
        yield* speechOutput
          .synthesize({
            text: "This long sentence is interrupted right after its first sound. ".repeat(10),
          })
          .pipe(Stream.take(1), Stream.runDrain);
        const [helper] = nativeHelpers();
        const next = yield* say("Yes?");
        console.info(JSON.stringify({ afterInterruption: next.first }));
        expect(nativeHelpers()).toEqual([helper]);

        yield* Effect.promise(() => expect.poll(nativeHelpers, { timeout: 5_000 }).toEqual([]));
        yield* voices.remove(voice);
        expect((yield* voices.state()).voices[0]?.installed).toBe(false);
      }).pipe(Effect.provide(Layer.merge(local, voicesLive)));
    }),
  900_000,
);
