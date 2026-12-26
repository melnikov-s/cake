import { access, constants, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Effect, Layer, Queue, Schema, Semaphore, Stream, SubscriptionRef } from "effect";
import {
  localSpeechEngines,
  speakingEngine,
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
  installLocalSpeech,
  localSpeechBytes,
  localSpeechInstalled,
  localSpeechModelDirectory,
  removeLocalSpeech,
} from "./local-speech-model";
import { LocalSpeechWorker } from "./local-speech-worker";

// Selected-only persisted records predate provider-specific speed; they load at 1×.
const preferences = Schema.fromJsonString(
  Schema.Struct({
    selected: Schema.Boolean,
    speed: Schema.optionalKey(SpeechOutputSpeed),
  }),
);
const failure = (error: unknown) =>
  new SpeechOutputError({
    kind: "provider",
    message:
      error instanceof Error ? error.message : "Local speech failed. Re-enter voice mode to retry.",
  });

/** Acquisition only inspects local data. No subprocess or download until an explicit operation.
 * Main owns warm inference for its Scope. `engines` are the ones this Mac can run, best first.
 * Changes to model files serialize, and so do inference and selection. A download therefore never
 * holds up the voice that is already installed.
 */
export const makeLocalSpeechLive = (
  root: string,
  engines: readonly LocalSpeechEngine[],
  helperPath: string,
) =>
  Layer.effect(
    LocalSpeech,
    Effect.gen(function* () {
      const preferred = engines[0];
      // These preferences predate Phonon, so they stay beside the first engine's model.
      const settingsPath = join(root, "pocket-tts", "settings.json");
      const state = yield* SubscriptionRef.make<LocalSpeechState>({
        engineAvailable: false,
        selected: false,
        speed: 1,
        models: engines.map((engine) => ({
          engine,
          installed: false,
          totalBytes: localSpeechBytes(engine),
        })),
        installing: false,
        downloadedBytes: 0,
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
          for (const engine of engines)
            await access(join(dirname(helperPath), `${engine}-manifest.json`), constants.R_OK);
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
        const engineAvailable = preferred !== undefined && (yield* native(available));
        const models = yield* native(() =>
          Promise.all(
            engines.map(async (engine) => ({
              engine,
              installed: await localSpeechInstalled(root, engine),
              totalBytes: localSpeechBytes(engine),
            })),
          ),
        );
        yield* patch({ engineAvailable, models, installing: false, message: undefined });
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
          yield* patch({ selected: saved.selected, speed: saved.speed ?? 1 });
        }
      });
      yield* refresh().pipe(Effect.catch((error) => patch({ message: error.message })));
      yield* loadPreferences().pipe(Effect.catch((error) => patch({ message: error.message })));
      const requireEngine = Effect.fn("LocalSpeech.requireEngine")(function* () {
        if (!preferred)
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
        return preferred;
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
        // The next phrase starts the new engine. Free the old one's memory after its last phrase.
        yield* Effect.sync(() => {
          if (worker?.engine !== engine) stop();
        }).pipe(lock.withPermit);
      }, modelLock.withPermit);
      const savePreferences = Effect.fn("LocalSpeech.savePreferences")(function* (next: {
        selected: boolean;
        speed: number;
      }) {
        yield* native(async () => {
          await mkdir(dirname(settingsPath), { recursive: true, mode: 0o700 });
          await writeFile(`${settingsPath}.tmp`, JSON.stringify(next), { mode: 0o600 });
          await rename(`${settingsPath}.tmp`, settingsPath);
        }).pipe(Effect.andThen(patch(next)), Effect.uninterruptible);
      });
      const select = Effect.fn("LocalSpeech.select")(function* (selected: boolean) {
        if (selected) yield* requireEngine();
        const current = yield* SubscriptionRef.get(state);
        yield* savePreferences({ selected, speed: current.speed });
        if (!selected) stop();
      }, lock.withPermit);
      const setSpeed = Effect.fn("LocalSpeech.setSpeed")(function* (speed: number) {
        yield* Schema.decodeUnknownEffect(SpeechOutputSpeed)(speed).pipe(Effect.mapError(failure));
        const current = yield* SubscriptionRef.get(state);
        yield* savePreferences({ selected: current.selected, speed });
      }, lock.withPermit);
      const remove = Effect.fn("LocalSpeech.remove")(
        function* (engine: LocalSpeechEngine) {
          if (worker?.engine === engine) stop();
          yield* native(() => removeLocalSpeech(root, engine)).pipe(
            Effect.andThen(refresh()),
            Effect.uninterruptible,
          );
        },
        lock.withPermit,
        modelLock.withPermit,
      );
      const synthesize = (request: SpeechOutputRequest) =>
        Stream.callback<SpeechOutputAudio, SpeechOutputError>(
          Effect.fn("LocalSpeech.synthesize")(
            function* (queue) {
              yield* Effect.acquireRelease(lock.take(1), () => lock.release(1));
              const best = yield* requireEngine();
              yield* Schema.decodeUnknownEffect(SpeechOutputRequest)(request).pipe(
                Effect.mapError(failure),
              );
              const current = yield* SubscriptionRef.get(state);
              const engine = speakingEngine(current);
              if (!engine)
                return yield* new SpeechOutputError({
                  kind: "not-configured",
                  message: `Download ${localSpeechEngines[best].name} in Settings → Speech output first.`,
                });
              if (worker?.engine !== engine) {
                stop();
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
                active.synthesize(request.text, current.speed, signal, (audio) =>
                  Queue.offerUnsafe(queue, audio),
                ),
              );
              Queue.endUnsafe(queue);
            },
            (effect, queue) =>
              effect.pipe(
                Effect.onInterrupt(() => Effect.sync(stop)),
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
        observeState: () => SubscriptionRef.changes(state),
        getState: () => SubscriptionRef.get(state),
        select,
        setSpeed,
        install,
        remove,
        synthesize,
      });
    }),
  );
