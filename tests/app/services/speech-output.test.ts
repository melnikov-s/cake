import { it } from "@effect/vitest";
import { describe, expect } from "vitest";
import { Effect, Layer, Queue, Stream, SubscriptionRef } from "effect";
import * as speechOutput from "../../../src/domain/speech/speech-output";
import type { SpeechOutputSettings } from "../../../src/contracts/speech/speech-output-data";
import { LocalSpeech } from "../../../src/services/speech/LocalSpeech";
import { localSpeechState } from "../../helpers/speech-output";
import { defaultVoiceOnly } from "../../helpers/speech-voices";

const fixture = Effect.fn("SpeechOutputTest.fixture")(function* () {
  const local = yield* SubscriptionRef.make(localSpeechState({ installed: true }));
  const layer = Layer.merge(
    defaultVoiceOnly,
    Layer.succeed(
      LocalSpeech,
      LocalSpeech.of({
        state: () => SubscriptionRef.get(local),
        observeState: () => SubscriptionRef.changes(local),
        install: () => Effect.void,
        selectVoice: () => Effect.void,
        remove: () => Effect.void,
        removeOldDownloads: () => Effect.void,
        setSpeed: (speed) => SubscriptionRef.update(local, (state) => ({ ...state, speed })),
        synthesize: () => Stream.empty,
      }),
    ),
  );
  return { local, layer };
});
const current = () =>
  speechOutput.observeSettings().pipe(
    Stream.take(1),
    Stream.runCollect,
    Effect.map((values) => values[0]),
  );

describe("speech output settings", () => {
  it.effect("names the voice that speaks, or will after the download", () =>
    Effect.gen(function* () {
      const f = yield* fixture();
      yield* Effect.gen(function* () {
        const pocket = { modelId: "pocket-tts-coreml", voice: { id: "alba", name: "Alba" } };
        const phonon = { modelId: "phonon-31m-en", voice: { id: "en_us_Everly", name: "Everly" } };
        for (const [state, expected] of [
          [{ installed: true }, phonon],
          [{ installed: false }, phonon],
          [{ voice: "en_gb_Maeve" }, { ...phonon, voice: { id: "en_gb_Maeve", name: "Maeve" } }],
          [{ engine: "pocket-tts" }, pocket],
        ] as const) {
          yield* SubscriptionRef.set(f.local, localSpeechState(state));
          expect(yield* current()).toMatchObject(expected);
        }
        // A computer without local speech must not name a voice that it cannot use.
        const none = localSpeechState({ engine: null });
        yield* SubscriptionRef.set(f.local, none);
        expect(yield* current()).toEqual({
          speed: 1,
          localModel: none,
          voices: { selected: null, voices: [] },
        });
      }).pipe(Effect.provide(f.layer));
    }),
  );

  it.effect(
    "keeps one settings observer current through speed changes, installation progress and completion",
    () =>
      Effect.gen(function* () {
        const f = yield* fixture();
        yield* Effect.gen(function* () {
          const snapshots = yield* Queue.unbounded<SpeechOutputSettings>();
          yield* speechOutput.observeSettings().pipe(
            Stream.runForEach((value) => Queue.offer(snapshots, value)),
            Effect.forkScoped,
          );
          expect(yield* Queue.take(snapshots)).toMatchObject({
            speed: 1,
            localModel: { installing: false },
          });
          yield* speechOutput.setSpeed(2);
          expect(yield* Queue.take(snapshots)).toMatchObject({ speed: 2 });
          yield* SubscriptionRef.update(f.local, (state) => ({
            ...state,
            installing: true,
            downloadedBytes: 10_000_000,
          }));
          expect(yield* Queue.take(snapshots)).toMatchObject({
            localModel: { installing: true, downloadedBytes: 10_000_000 },
          });
          yield* SubscriptionRef.update(f.local, (state) => ({
            ...state,
            installing: false,
          }));
          expect(yield* Queue.take(snapshots)).toMatchObject({
            speed: 2,
            localModel: { installing: false },
          });
        }).pipe(Effect.provide(f.layer));
      }),
  );
});
