import { it } from "@effect/vitest";
import { describe, expect } from "vitest";
import { Effect, Layer, Queue, Stream, SubscriptionRef } from "effect";
import * as speechOutput from "../../../src/domain/speech/speech-output";
import type { SpeechOutputSettings } from "../../../src/contracts/speech/speech-output-data";
import { LocalSpeech } from "../../../src/services/speech/LocalSpeech";
import { localSpeechState } from "../../helpers/speech-output";
import { defaultVoiceOnly } from "../../helpers/speech-voices";

const fixture = Effect.fn("SpeechOutputTest.fixture")(function* () {
  const local = yield* SubscriptionRef.make(localSpeechState({ installed: ["phonon"] }));
  const layer = Layer.merge(
    defaultVoiceOnly,
    Layer.succeed(
      LocalSpeech,
      LocalSpeech.of({
        state: () => SubscriptionRef.get(local),
        observeState: () => SubscriptionRef.changes(local),
        install: () => Effect.void,
        remove: () => Effect.void,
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
  it.effect("names the engine that speaks: the best installed one, or the one to download", () =>
    Effect.gen(function* () {
      const f = yield* fixture();
      yield* Effect.gen(function* () {
        const pocket = { modelId: "pocket-tts-coreml", voice: { id: "alba", name: "Alba" } };
        const phonon = { modelId: "phonon-31m-en", voice: { id: "en_us_Everly", name: "Everly" } };
        for (const [state, expected] of [
          [{ installed: ["pocket-tts"] }, pocket],
          [{ installed: ["phonon", "pocket-tts"] }, phonon],
          [{ installed: [] }, phonon],
          [{ installed: [], engines: ["pocket-tts"] }, pocket],
        ] as const) {
          yield* SubscriptionRef.set(f.local, localSpeechState(state));
          expect(yield* current()).toMatchObject(expected);
        }
        // A computer without local speech must not name a voice that it cannot use.
        const none = localSpeechState({ engines: [] });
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
            models: localSpeechState().models,
            installing: true,
            downloadedBytes: 10_000_000,
          }));
          expect(yield* Queue.take(snapshots)).toMatchObject({
            localModel: { installing: true, downloadedBytes: 10_000_000 },
          });
          yield* SubscriptionRef.update(f.local, (state) => ({
            ...state,
            models: localSpeechState({ installed: ["phonon"] }).models,
            installing: false,
          }));
          expect(yield* Queue.take(snapshots)).toMatchObject({
            speed: 2,
            localModel: { models: [{ installed: true }, {}], installing: false },
          });
        }).pipe(Effect.provide(f.layer));
      }),
  );
});
