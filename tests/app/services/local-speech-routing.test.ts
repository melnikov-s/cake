import { it } from "@effect/vitest";
import { describe, expect } from "vitest";
import { Effect, Layer, Queue, Stream, SubscriptionRef } from "effect";
import * as speechOutput from "../../../src/domain/speech/speech-output";
import {
  SpeechOutputError,
  type ElevenLabsSpeechSettings,
  type SpeechOutputSettings,
  type SpeechOutputAudio,
} from "../../../src/contracts/speech/speech-output-data";
import { ElevenLabsSpeech } from "../../../src/services/speech/ElevenLabsSpeech";
import { speakingEngine } from "../../../src/contracts/speech/local-speech-data";
import { LocalSpeech } from "../../../src/services/speech/LocalSpeech";
import { localSpeechState } from "../../helpers/speech-output";

const pcm: SpeechOutputAudio = { encoding: "pcm_s16le", sampleRate: 24_000, pcm: "AAA=" };
const fixture = Effect.fn("SpeechRoutingTest.fixture")(function* () {
  const local = yield* SubscriptionRef.make(localSpeechState({ installed: ["phonon"] }));
  const cloud = yield* SubscriptionRef.make<ElevenLabsSpeechSettings>({
    keyConfigured: true,
    modelId: "eleven_flash_v2_5",
    speed: 1.15,
    voiceId: "saved-cloud-voice",
    voices: [{ id: "saved-cloud-voice", name: "Saved cloud voice" }],
  });
  const calls = {
    cloud: [] as string[],
    local: [] as string[],
    localSpeeds: [] as number[],
    refreshCloud: 0,
  };
  const layer = Layer.merge(
    Layer.succeed(
      LocalSpeech,
      LocalSpeech.of({
        observeState: () => SubscriptionRef.changes(local),
        getState: () => SubscriptionRef.get(local),
        select: (selected) => SubscriptionRef.update(local, (state) => ({ ...state, selected })),
        install: () => Effect.void,
        remove: () => Effect.void,
        setSpeed: (speed) => SubscriptionRef.update(local, (state) => ({ ...state, speed })),
        synthesize: (request) =>
          Stream.unwrap(
            Effect.gen(function* () {
              if (!speakingEngine(yield* SubscriptionRef.get(local)))
                return yield* new SpeechOutputError({
                  kind: "not-configured",
                  message: "Download Phonon first",
                });
              calls.local.push(request.text);
              calls.localSpeeds.push((yield* SubscriptionRef.get(local)).speed);
              return Stream.succeed(pcm);
            }),
          ),
      }),
    ),
    Layer.succeed(
      ElevenLabsSpeech,
      ElevenLabsSpeech.of({
        observeSettings: () => SubscriptionRef.changes(cloud),
        setApiKey: () => Effect.void,
        setVoice: (voiceId) => SubscriptionRef.update(cloud, (state) => ({ ...state, voiceId })),
        setSpeed: (speed) => SubscriptionRef.update(cloud, (state) => ({ ...state, speed })),
        listVoices: () =>
          Effect.sync(() => {
            calls.refreshCloud++;
            return [{ id: "saved-cloud-voice", name: "Saved cloud voice" }];
          }),
        synthesize: (request) =>
          Stream.unwrap(
            Effect.sync(() => {
              calls.cloud.push(request.text);
              return Stream.succeed(pcm);
            }),
          ),
      }),
    ),
  );
  return { local, cloud, calls, layer };
});
const current = () =>
  speechOutput.observeSettings().pipe(
    Stream.take(1),
    Stream.runCollect,
    Effect.map((values) => values[0]),
  );

describe("speech provider routing", () => {
  it.effect(
    "projects local installation facts and preserves saved cloud voice/speed through provider switches",
    () =>
      Effect.gen(function* () {
        const f = yield* fixture();
        yield* Effect.gen(function* () {
          expect(yield* current()).toMatchObject({
            provider: "elevenlabs",
            voiceId: "saved-cloud-voice",
            speed: 1.15,
          });
          yield* speechOutput.setProvider("local");
          expect(yield* current()).toMatchObject({
            provider: "local",
            modelId: "phonon-31m-en",
            voiceId: "en_us_Everly",
            speed: 1,
            localModel: { selected: true },
          });
          expect(yield* speechOutput.listVoices()).toEqual([
            { id: "en_us_Everly", name: "Everly" },
          ]);
          yield* speechOutput.setVoice("en_us_Everly");
          yield* speechOutput.setSpeed(2);
          expect(yield* current()).toMatchObject({ provider: "local", speed: 2 });
          yield* speechOutput.setProvider("elevenlabs");
          expect(yield* current()).toMatchObject({
            provider: "elevenlabs",
            voiceId: "saved-cloud-voice",
            speed: 1.15,
          });
          yield* speechOutput.setSpeed(1.1);
          yield* speechOutput.setProvider("local");
          expect(yield* current()).toMatchObject({ provider: "local", speed: 2 });
          expect((yield* SubscriptionRef.get(f.cloud)).speed).toBe(1.1);
          expect(f.calls.refreshCloud).toBe(0);
        }).pipe(Effect.provide(f.layer));
      }),
  );

  it.effect("names the engine that speaks: the best installed one, or the one to download", () =>
    Effect.gen(function* () {
      const f = yield* fixture();
      yield* Effect.gen(function* () {
        const pocket = { modelId: "pocket-tts-coreml", voiceId: "alba" };
        const phonon = { modelId: "phonon-31m-en", voiceId: "en_us_Everly" };
        for (const [state, expected] of [
          [{ installed: ["pocket-tts"] }, pocket],
          [{ installed: ["phonon", "pocket-tts"] }, phonon],
          [{ installed: [] }, phonon],
          [{ installed: [], engines: ["pocket-tts"] }, pocket],
        ] as const) {
          yield* SubscriptionRef.set(f.local, localSpeechState({ ...state, selected: true }));
          expect(yield* current()).toMatchObject({ provider: "local", ...expected });
          expect(yield* speechOutput.listVoices()).toMatchObject([{ id: expected.voiceId }]);
        }
        const other = yield* speechOutput.setVoice("en_us_Everly").pipe(Effect.result);
        expect(other).toMatchObject({ failure: { message: "Pocket TTS has one voice, Alba." } });
        // Settings copied to a Mac without local speech must not turn into cloud requests.
        yield* SubscriptionRef.set(f.local, localSpeechState({ engines: [], selected: true }));
        expect(yield* current()).toMatchObject({ provider: "local" });
      }).pipe(Effect.provide(f.layer));
    }),
  );

  it.effect("uses only the selected provider and never falls back to a billed cloud request", () =>
    Effect.gen(function* () {
      const f = yield* fixture();
      yield* Effect.gen(function* () {
        yield* speechOutput.setProvider("local");
        expect(
          yield* speechOutput.synthesize({ text: "Local reply." }).pipe(Stream.runCollect),
        ).toEqual([pcm]);
        expect(f.calls.localSpeeds).toEqual([1]);
        yield* speechOutput.setSpeed(2);
        yield* speechOutput.synthesize({ text: "Faster local reply." }).pipe(Stream.runDrain);
        expect(f.calls.localSpeeds).toEqual([1, 2]);
        yield* SubscriptionRef.update(f.local, (state) => ({
          ...localSpeechState({ selected: state.selected, speed: state.speed }),
        }));
        const failure = yield* speechOutput
          .synthesize({ text: "Unready local reply." })
          .pipe(Stream.runCollect, Effect.result);
        expect(failure._tag).toBe("Failure");
        expect(f.calls.cloud).toEqual([]);
        expect(f.calls.local).toEqual(["Local reply.", "Faster local reply."]);
        yield* speechOutput.setProvider("elevenlabs");
        yield* speechOutput.synthesize({ text: "Cloud reply." }).pipe(Stream.runDrain);
        expect(f.calls.cloud).toEqual(["Cloud reply."]);
      }).pipe(Effect.provide(f.layer));
    }),
  );

  it.effect(
    "keeps one settings observer current through installation progress and completion",
    () =>
      Effect.gen(function* () {
        const f = yield* fixture();
        yield* Effect.gen(function* () {
          yield* speechOutput.setProvider("local");
          const snapshots = yield* Queue.unbounded<SpeechOutputSettings>();
          yield* speechOutput.observeSettings().pipe(
            Stream.runForEach((value) => Queue.offer(snapshots, value)),
            Effect.forkScoped,
          );
          expect(yield* Queue.take(snapshots)).toMatchObject({ localModel: { installing: false } });
          yield* SubscriptionRef.update(f.local, (state) => ({
            ...state,
            models: localSpeechState().models,
            installing: true,
            downloadedBytes: 10_000_000,
          }));
          expect(yield* Queue.take(snapshots)).toMatchObject({
            provider: "local",
            localModel: { installing: true, downloadedBytes: 10_000_000 },
          });
          yield* SubscriptionRef.update(f.local, (state) => ({
            ...state,
            models: localSpeechState({ installed: ["phonon"] }).models,
            installing: false,
          }));
          expect(yield* Queue.take(snapshots)).toMatchObject({
            provider: "local",
            localModel: { models: [{ installed: true }, {}], installing: false },
          });
        }).pipe(Effect.provide(f.layer));
      }),
  );
});
