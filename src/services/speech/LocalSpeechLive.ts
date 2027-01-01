import { access, constants, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Effect, Layer, Queue, Schema, Semaphore, Stream, SubscriptionRef } from "effect";
import {
  localSpeechEngines,
  type LocalSpeechEngine,
  type LocalSpeechState,
} from "../../contracts/speech/local-speech-data";
import {
  SpeechOutputError,
  SpeechOutputRequest,
  type SpeechOutputAudio,
} from "../../contracts/speech/speech-output-data";
import { SpeechOutputSpeed } from "../../contracts/speech/speech-output-speed";
import { LocalSpeech } from "./LocalSpeech";
import {
  fetchPhononVoice,
  findOldSpeechDownloads,
  installLocalSpeech,
  localSpeechBytes,
  localSpeechInstalled,
  localSpeechModelDirectory,
  removeLocalSpeech,
  removeOldSpeechDownloads,
} from "./local-speech-model";
import phononVoices from "./phonon-voices.json";
import { LocalSpeechWorker } from "./local-speech-worker";
import { phraseSound } from "./phrase-sound";

// Older files also hold `selected`: whether this voice or a cloud voice spoke. It is ignored now.
// The oldest ones have no speed and load at 1×.
const preferences = Schema.fromJsonString(
  Schema.Struct({
    speed: Schema.optionalKey(SpeechOutputSpeed),
    voice: Schema.optionalKey(Schema.String),
  }),
);
const engineVoices = {
  phonon: phononVoices.voices.map(({ id, name, group, description }) => ({
    id,
    name,
    group,
    description,
  })),
  "pocket-tts": [{ id: "alba", name: "Alba", group: "Pocket TTS", description: "Female, English" }],
} satisfies Record<LocalSpeechEngine, LocalSpeechState["voices"]>;
const failure = (error: unknown) =>
  new SpeechOutputError({
    kind: "provider",
    message:
      error instanceof Error ? error.message : "Local speech failed. Re-enter voice mode to retry.",
  });

/** Acquisition only inspects local data. No subprocess or download until an explicit operation.
 * Main owns warm inference for its Scope. `engine` is the one this Mac speaks with.
 * Changes to model files serialize, and so do inference and changes of voice and speed.
 */
export const makeLocalSpeechLive = (
  root: string,
  engine: LocalSpeechEngine | undefined,
  helperPath: string,
) =>
  Layer.effect(
    LocalSpeech,
    Effect.gen(function* () {
      const voices = engine ? engineVoices[engine] : [];
      const defaultVoice = engine && localSpeechEngines[engine].defaultVoice;
      // These preferences predate Phonon, so they stay beside the first engine's model.
      const settingsPath = join(root, "pocket-tts", "settings.json");
      const state = yield* SubscriptionRef.make<LocalSpeechState>({
        engineAvailable: false,
        speed: 1,
        ...(engine && {
          model: { engine, installed: false, totalBytes: localSpeechBytes(engine) },
          voice: localSpeechEngines[engine].defaultVoice,
        }),
        voices,
        installing: false,
        downloadedBytes: 0,
        oldDownloads: [],
      });
      const lock = yield* Semaphore.make(1);
      const modelLock = yield* Semaphore.make(1);
      let worker: LocalSpeechWorker | undefined;
      const stop = () => {
        worker?.close();
        worker = undefined;
      };
      yield* Effect.addFinalizer(() => Effect.sync(stop));
      const native = <A>(run: (signal: AbortSignal) => Promise<A>) =>
        Effect.tryPromise({ try: run, catch: failure });
      const patch = (value: Partial<LocalSpeechState>) =>
        SubscriptionRef.update(state, (previous) => {
          const next = { ...previous, ...value };
          // optionalKey is omission, not a present undefined value, at the RPC boundary.
          if (next.message === undefined) delete next.message;
          return next;
        });
      const available = async () => {
        try {
          await access(helperPath, constants.X_OK);
          await access(join(dirname(helperPath), `${engine}-manifest.json`), constants.R_OK);
          if (engine === "phonon")
            await access(join(dirname(helperPath), "phonon-voices.json"), constants.R_OK);
          return true;
        } catch (error) {
          if (
            error instanceof Error &&
            "code" in error &&
            (error.code === "ENOENT" || error.code === "EACCES")
          )
            return false;
          throw error;
        }
      };
      const refresh = Effect.fn("LocalSpeech.refresh")(function* () {
        const engineAvailable = engine !== undefined && (yield* native(available));
        const model = engine && {
          engine,
          installed: yield* native(() => localSpeechInstalled(root, engine)),
          totalBytes: localSpeechBytes(engine),
        };
        const oldDownloads = yield* native(() => findOldSpeechDownloads(root, engine));
        yield* patch({
          engineAvailable,
          ...(model && { model }),
          oldDownloads,
          installing: false,
          message: undefined,
        });
      });
      const loadPreferences = Effect.fn("LocalSpeech.loadPreferences")(function* () {
        const raw = yield* native(async () => {
          try {
            return await readFile(settingsPath, "utf8");
          } catch (error) {
            if (error instanceof Error && "code" in error && error.code === "ENOENT")
              return undefined;
            throw error;
          }
        });
        if (raw !== undefined) {
          const saved = yield* Schema.decodeUnknownEffect(preferences)(raw).pipe(
            Effect.mapError(
              () =>
                new SpeechOutputError({
                  kind: "storage",
                  message: "Could not read local speech settings.",
                }),
            ),
          );
          const voice = voices.find(({ id }) => id === saved.voice)?.id ?? defaultVoice;
          yield* patch({ speed: saved.speed ?? 1, ...(voice && { voice }) });
        }
      });
      yield* refresh().pipe(Effect.catch((error) => patch({ message: error.message })));
      yield* loadPreferences().pipe(Effect.catch((error) => patch({ message: error.message })));
      const requireEngine = Effect.fn("LocalSpeech.requireEngine")(function* () {
        if (!engine)
          return yield* new SpeechOutputError({
            kind: "not-configured",
            message: "Local speech requires Apple Silicon and macOS 14 or later.",
          });
        if (!(yield* native(available)))
          return yield* new SpeechOutputError({
            kind: "not-configured",
            message:
              "Cake's bundled local speech engine is missing. Rebuild, update or reinstall Cake.",
          });
        return engine;
      });
      const progress = yield* Queue.unbounded<number>();
      yield* Stream.fromQueue(progress).pipe(
        Stream.runForEach((downloadedBytes) =>
          SubscriptionRef.update(state, (previous) =>
            previous.installing ? { ...previous, downloadedBytes } : previous,
          ),
        ),
        Effect.forkScoped,
      );
      const ready = async (next: LocalSpeechWorker, signal: AbortSignal) => {
        const cancel = () => next.close();
        signal.addEventListener("abort", cancel, { once: true });
        try {
          signal.throwIfAborted();
          await next.ready;
        } finally {
          signal.removeEventListener("abort", cancel);
        }
      };
      /** Pocket TTS has its one voice in the model. */
      const fetchVoice = (voice: string) =>
        engine === "phonon"
          ? native((signal) => fetchPhononVoice(root, voice, signal))
          : Effect.void;
      const install = Effect.fn("LocalSpeech.install")(function* () {
        const engine = yield* requireEngine();
        if (yield* native(() => localSpeechInstalled(root, engine))) return yield* refresh();
        yield* patch({ installing: true, downloadedBytes: 0, message: undefined });
        const load = async (directory: string, signal: AbortSignal) => {
          const trial = new LocalSpeechWorker(helperPath, engine, directory);
          try {
            await ready(trial, signal);
          } catch (cause) {
            throw new Error(
              `${localSpeechEngines[engine].name} was downloaded but could not start on this Mac. Try the download again.`,
              { cause },
            );
          } finally {
            trial.close();
          }
        };
        // Wait for imperative download cleanup before releasing the installation lock.
        // Effect.tryPromise alone interrupts waiting, not the underlying filesystem work.
        yield* Effect.acquireUseRelease(
          Effect.sync(() => {
            const controller = new AbortController();
            return {
              controller,
              done: installLocalSpeech(root, engine, {
                signal: controller.signal,
                progress: (bytes) => Queue.offerUnsafe(progress, bytes),
                load,
              }),
            };
          }),
          (download) => native(() => download.done),
          (download) =>
            Effect.promise(async () => {
              download.controller.abort();
              await download.done.catch(() => undefined);
            }),
        ).pipe(
          Effect.onInterrupt(() => refresh()),
          Effect.catch((error) =>
            Effect.gen(function* () {
              yield* refresh();
              yield* patch({ message: error.message });
              return yield* error;
            }),
          ),
        );
        yield* refresh();
        yield* patch({ downloadedBytes: localSpeechBytes(engine) });
        const { voice } = yield* SubscriptionRef.get(state);
        if (voice) yield* fetchVoice(voice);
      }, modelLock.withPermit);
      const save = Effect.fn("LocalSpeech.save")(function* (
        change: Pick<Partial<LocalSpeechState>, "speed" | "voice">,
      ) {
        const { speed, voice } = { ...(yield* SubscriptionRef.get(state)), ...change };
        yield* native(async () => {
          await mkdir(dirname(settingsPath), { recursive: true, mode: 0o700 });
          await writeFile(
            `${settingsPath}.tmp`,
            JSON.stringify({ speed, ...(voice !== defaultVoice && { voice }) }),
            { mode: 0o600 },
          );
          await rename(`${settingsPath}.tmp`, settingsPath);
        }).pipe(Effect.andThen(patch(change)), Effect.uninterruptible);
      });
      const setSpeed = Effect.fn("LocalSpeech.setSpeed")(function* (speed: number) {
        yield* Schema.decodeUnknownEffect(SpeechOutputSpeed)(speed).pipe(Effect.mapError(failure));
        yield* save({ speed });
      }, lock.withPermit);
      const selectVoice = Effect.fn("LocalSpeech.selectVoice")(function* (id: string | null) {
        const voice = id ?? defaultVoice;
        if (!voice) return;
        if (id !== null && !voices.some((candidate) => candidate.id === id))
          return yield* failure(new Error(`There is no voice ${id}.`));
        if ((yield* SubscriptionRef.get(state)).model?.installed) yield* fetchVoice(voice);
        yield* save({ voice });
      }, lock.withPermit);
      const remove = Effect.fn("LocalSpeech.remove")(
        function* () {
          if (!engine) return;
          stop();
          yield* native(() => removeLocalSpeech(root, engine)).pipe(
            Effect.andThen(refresh()),
            Effect.uninterruptible,
          );
        },
        lock.withPermit,
        modelLock.withPermit,
      );
      const removeOldDownloads = Effect.fn("LocalSpeech.removeOldDownloads")(function* () {
        yield* native(() => removeOldSpeechDownloads(root, engine)).pipe(
          Effect.andThen(refresh()),
          Effect.uninterruptible,
        );
      }, modelLock.withPermit);
      const synthesize = (request: SpeechOutputRequest) =>
        Stream.callback<SpeechOutputAudio, SpeechOutputError>(
          Effect.fn("LocalSpeech.synthesize")(
            function* (queue) {
              yield* Effect.acquireRelease(lock.take(1), () => lock.release(1));
              const engine = yield* requireEngine();
              yield* Schema.decodeUnknownEffect(SpeechOutputRequest)(request).pipe(
                Effect.mapError(failure),
              );
              const current = yield* SubscriptionRef.get(state);
              if (!current.model?.installed)
                return yield* new SpeechOutputError({
                  kind: "not-configured",
                  message: `Download ${localSpeechEngines[engine].name} in Settings → Speech output first.`,
                });
              const voice =
                request.voice ?? current.voice ?? localSpeechEngines[engine].defaultVoice;
              yield* fetchVoice(voice);
              const sound = phraseSound({ speed: current.speed, sampleRate: 24_000 });
              yield* Effect.gen(function* () {
                if (!worker) {
                  const next = new LocalSpeechWorker(
                    helperPath,
                    engine,
                    localSpeechModelDirectory(root, engine),
                  );
                  worker = next;
                  yield* native((signal) => ready(next, signal));
                }
                const active = worker;
                yield* native((signal) =>
                  active.synthesize(
                    { text: request.text, voice, speed: current.speed },
                    signal,
                    (audio) => Queue.offerAllUnsafe(queue, sound.push(audio)),
                  ),
                );
                // Only this part: the end of the stream interrupts this fiber too, and so does a
                // request that gives up while another one is speaking.
              }).pipe(Effect.onInterrupt(() => Effect.sync(stop)));
              Queue.offerAllUnsafe(queue, sound.finish());
              Queue.endUnsafe(queue);
            },
            (effect, queue) =>
              effect.pipe(
                Effect.catch((error) =>
                  Effect.gen(function* () {
                    stop();
                    yield* Queue.fail(queue, error);
                  }),
                ),
              ),
          ),
        );
      return LocalSpeech.of({
        state: () => SubscriptionRef.get(state),
        observeState: () => SubscriptionRef.changes(state),
        setSpeed,
        selectVoice,
        install,
        remove,
        removeOldDownloads,
        synthesize,
      });
    }),
  );
