import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Effect, Layer, Queue, Schema, Semaphore, Stream, SubscriptionRef } from "effect";
import {
  chosenVoiceProblem,
  SpeechOutputError,
  type SpeechOutputAudio,
  type SpeechVoicesState,
} from "../../contracts/speech/speech-output-data";
import type { CakeVoiceIntegration, IntegrationSpeechAudio } from "../../integration-sdk";
import type { VoiceSource } from "../integrations/IntegrationRegistry";
import { SpeechVoices } from "./SpeechVoices";
import { makeSpeechTempo } from "./speech-tempo";

const choice = Schema.fromJsonString(Schema.Struct({ voice: Schema.NullOr(Schema.String) }));
const failure = (error: unknown) =>
  new SpeechOutputError({
    kind: "provider",
    message: error instanceof Error ? error.message : String(error),
  });
const fail = (message: string) => new SpeechOutputError({ kind: "not-configured", message });

/** One message holds at most 65,536 bytes of PCM. */
const CHUNK_SAMPLES = 16_384;

const floats = (samples: IntegrationSpeechAudio["samples"]) =>
  samples instanceof Int16Array ? Float32Array.from(samples, (sample) => sample / 32_768) : samples;

function encode(
  samples: Float32Array,
  sampleRate: number,
  emit: (audio: SpeechOutputAudio) => void,
) {
  for (let from = 0; from < samples.length; from += CHUNK_SAMPLES) {
    const part = samples.subarray(from, from + CHUNK_SAMPLES);
    const pcm = Buffer.alloc(part.length * 2);
    part.forEach((sample, index) => {
      if (!Number.isFinite(sample)) throw new Error("The voice returned invalid audio.");
      pcm.writeInt16LE(Math.round(Math.max(-1, Math.min(1, sample)) * 32_767), index * 2);
    });
    emit({ encoding: "pcm_s16le", sampleRate, pcm: pcm.toString("base64") });
  }
}

/** `bundled` ship with Cake. `installed` are the user's integrations, now and after each change. */
export const makeSpeechVoicesLive = (
  root: string,
  bundled: readonly CakeVoiceIntegration[],
  installed: Stream.Stream<readonly VoiceSource[]>,
) =>
  Layer.effect(
    SpeechVoices,
    Effect.gen(function* () {
      const file = join(root, "voice.json");
      const native = <A>(run: (signal: AbortSignal) => Promise<A>) =>
        Effect.tryPromise({ try: run, catch: failure });
      const state = yield* SubscriptionRef.make<SpeechVoicesState>({ selected: null, voices: [] });
      const patch = ({ message, ...value }: Partial<SpeechVoicesState>) =>
        SubscriptionRef.update(state, ({ message: _message, ...previous }) => ({
          ...previous,
          ...value,
          ...(message ? { message } : null),
        }));
      const ready: VoiceSource[] = [];
      for (const integration of bundled) {
        const { id, name, voices } = integration;
        yield* native(async () => integration.initialize?.({ dataDir: join(root, id) })).pipe(
          Effect.andThen(Effect.sync(() => ready.push({ id, name, voices }))),
          Effect.catch((error) => Effect.logError(`Voice ${id} could not start`, error)),
        );
        yield* Effect.addFinalizer(() =>
          Effect.promise(async () => integration.dispose?.()).pipe(Effect.ignore),
        );
      }
      let sources: readonly VoiceSource[] = ready;
      const listing = yield* Semaphore.make(1);
      const changes = yield* Semaphore.make(1);

      const refresh = Effect.fn("SpeechVoices.refresh")(function* () {
        const errors: string[] = [];
        const voices = yield* Effect.forEach(sources, (source) =>
          native(() => source.voices.list()).pipe(
            Effect.map((listed) =>
              listed.map(({ id, name, language, unavailable, download }) => ({
                id: `${source.id}/${id}`,
                name,
                integration: source.name,
                ...(language ? { language } : null),
                ...(unavailable ? { unavailable } : null),
                installed: download?.installed ?? true,
                ...(download ? { totalBytes: download.bytes } : null),
              })),
            ),
            Effect.catch((error) => {
              errors.push(`${source.name}: ${error.message}`);
              return Effect.succeed([]);
            }),
          ),
        );
        yield* patch({ voices: voices.flat(), message: errors.join(" ") });
      }, listing.withPermit);

      const find = Effect.fn("SpeechVoices.find")(function* (voice: string) {
        const source = sources.find(({ id }) => voice.startsWith(`${id}/`));
        const known = (yield* SubscriptionRef.get(state)).voices.some(({ id }) => id === voice);
        if (!source || !known) return yield* fail(`There is no voice ${voice}.`);
        return { ...source, voice: voice.slice(source.id.length + 1) };
      });

      yield* native(() => readFile(file, "utf8")).pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(choice)),
        Effect.flatMap(({ voice }) => patch({ selected: voice })),
        // No choice yet, or an unreadable one: Cake's default voice.
        Effect.ignore,
      );
      yield* refresh();
      yield* installed.pipe(
        Stream.runForEach((next) => {
          sources = [...ready, ...next];
          return refresh();
        }),
        Effect.forkScoped,
      );

      const select = Effect.fn("SpeechVoices.select")(function* (voice: string | null) {
        if (voice !== null) yield* find(voice);
        yield* native(async () => {
          await mkdir(root, { recursive: true, mode: 0o700 });
          await writeFile(`${file}.tmp`, JSON.stringify({ voice }), { mode: 0o600 });
          await rename(`${file}.tmp`, file);
        }).pipe(Effect.andThen(patch({ selected: voice })), Effect.uninterruptible);
      });

      const settled = Effect.gen(function* () {
        yield* SubscriptionRef.update(
          state,
          ({ downloading: _downloading, ...previous }): SpeechVoicesState => previous,
        );
        yield* refresh();
      });
      const download = Effect.fn("SpeechVoices.download")(
        function* (id: string) {
          const { voice, voices, name } = yield* find(id);
          const start = voices.download?.bind(voices);
          if (!start) return yield* fail(`${name} needs no download.`);
          const progress = yield* Queue.unbounded<number>();
          yield* patch({ downloading: { voice: id, downloadedBytes: 0 } });
          yield* Stream.fromQueue(progress).pipe(
            Stream.runForEach((downloadedBytes) =>
              patch({ downloading: { voice: id, downloadedBytes } }),
            ),
            Effect.forkScoped,
          );
          // Interruption waits until the integration has cleaned up, so that a retry finds nothing left.
          yield* Effect.acquireUseRelease(
            Effect.sync(() => {
              const controller = new AbortController();
              return {
                controller,
                done: start({
                  voice,
                  signal: controller.signal,
                  progress: (bytes) => Queue.offerUnsafe(progress, bytes),
                }),
              };
            }),
            ({ done }) => native(() => done),
            ({ controller, done }) =>
              Effect.promise(async () => {
                controller.abort();
                await done.catch(() => undefined);
              }),
          );
        },
        Effect.scoped,
        Effect.ensuring(settled),
        changes.withPermit,
      );

      const remove = Effect.fn("SpeechVoices.remove")(function* (id: string) {
        const { voice, voices, name } = yield* find(id);
        const start = voices.remove?.bind(voices);
        if (!start) return yield* fail(`${name} has nothing to remove.`);
        yield* native(() => start({ voice })).pipe(
          Effect.ensuring(refresh()),
          Effect.uninterruptible,
        );
      }, changes.withPermit);

      const synthesize: SpeechVoices["Service"]["synthesize"] = (id, { text }, speed) =>
        Stream.callback<SpeechOutputAudio, SpeechOutputError>(
          Effect.fn("SpeechVoices.synthesize")(
            function* (queue) {
              const current = yield* SubscriptionRef.get(state);
              const problem = chosenVoiceProblem({ ...current, selected: id });
              if (problem) return yield* fail(problem);
              const { voice, voices, name } = yield* find(id);
              // Interruption aborts `signal` and does not wait for the integration.
              yield* native(async (signal) => {
                let tempo: ReturnType<typeof makeSpeechTempo> | undefined;
                let rate = 0;
                const emit = (samples: Float32Array) =>
                  encode(samples, rate, (audio) => Queue.offerUnsafe(queue, audio));
                for await (const { samples, sampleRate } of voices.speak({ voice, text, signal })) {
                  signal.throwIfAborted();
                  if (!samples.length) continue;
                  if (tempo && sampleRate !== rate)
                    throw new Error(`${name} changed its sample rate.`);
                  rate = sampleRate;
                  tempo ??= makeSpeechTempo(speed, sampleRate);
                  emit(tempo.append(floats(samples)));
                }
                signal.throwIfAborted();
                if (!tempo) throw new Error(`${name} returned no audio.`);
                emit(tempo.finish());
              });
              Queue.endUnsafe(queue);
            },
            (effect, queue) => effect.pipe(Effect.catch((error) => Queue.fail(queue, error))),
          ),
        );

      return SpeechVoices.of({
        state: () => SubscriptionRef.get(state),
        observeState: () => SubscriptionRef.changes(state),
        select,
        download,
        remove,
        synthesize,
      });
    }),
  );
