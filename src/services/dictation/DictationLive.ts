import { randomUUID } from "node:crypto";
import {
  changeVocabulary,
  listVocabulary,
  type DictationVocabulary,
} from "../../contracts/dictation/vocabulary";
import { join } from "node:path";
import { rm } from "node:fs/promises";
import {
  Clock,
  Config,
  Effect,
  Layer,
  Option,
  Queue,
  Semaphore,
  Stream,
  SubscriptionRef,
} from "effect";
import {
  DICTATION_PREPARATION_TIMEOUT_MS,
  DictationError,
  speakerPreparationMessage,
  type DictationAudio,
  type DictationState,
  type SpeechDetectionAudio,
} from "../../contracts/dictation/dictation-data";
import { Dictation } from "./Dictation";
import {
  helperAvailable,
  installParakeet,
  installVocabularyModel,
  loadVocabulary,
  saveVocabulary,
  vocabularyModelInstalled,
  loadModelPath,
  ParakeetWorker,
  saveModelPath,
  validateModel,
  type InstallProgress,
} from "./local-parakeet";

const failure = (error: unknown) =>
  error instanceof DictationError
    ? error
    : new DictationError({
        code: "unknown",
        message: error instanceof Error ? error.message : String(error),
      });

/** Installation, model changes and inference serialize; a warm process lives until disabled or main exits. */
export const makeDictationLive = (root: string, supported: boolean, helperPath: string) =>
  Layer.effect(
    Dictation,
    Effect.gen(function* () {
      const managedModelPath = join(root, "model");
      const separatorDirectory = Option.getOrUndefined(
        yield* Config.option(Config.String("CAKE_DICTATION_TRIAL")).pipe(
          Effect.orElseSucceed(Option.none),
        ),
      );
      const reportSeparator = (status: "ready" | "fallback" | "enrolled" | undefined) =>
        status === "fallback"
          ? Effect.logWarning(
              "Dictation TV trial unavailable; using the stock first-speaker filter",
            )
          : status
            ? Effect.logInfo("Dictation TV trial", { status })
            : Effect.void;
      const state = yield* SubscriptionRef.make<DictationState>({
        supported,
        status: "missing",
        managedModelPath,
        engineAvailable: false,
        vocabularyRevision: 0,
        vocabularyCount: 0,
        vocabularyInstalled: false,
        downloadedBytes: 0,
        totalBytes: 0,
        muted: false,
        captureClaim: 0,
      });
      const lock = yield* Semaphore.make(1);
      let worker: ParakeetWorker | undefined;
      let vocabularyPrepared = false;
      let vocabulary: DictationVocabulary | undefined;
      let round: { id: string; detach: () => void; passedSpeech?: boolean } | undefined;
      const reportSpeakerResult = (id: string, passedSpeech: boolean) =>
        Effect.logInfo("Dictation speaker filter result", {
          speakerRound: id.slice(0, 8),
          passedSpeech,
        });
      const clearRound = () => {
        round?.detach();
        round = undefined;
      };
      const stop = () => {
        clearRound();
        worker?.close();
        worker = undefined;
        vocabularyPrepared = false;
      };
      yield* Effect.addFinalizer(() => Effect.sync(stop));
      const patch = (value: Partial<DictationState>) =>
        SubscriptionRef.update(state, (previous) => ({ ...previous, ...value }));
      const native = <A>(run: (signal: AbortSignal) => Promise<A>) =>
        Effect.tryPromise({ try: run, catch: failure });
      const refresh = Effect.fn("Dictation.refresh")(function* () {
        const modelPath = yield* native(() => loadModelPath(root));
        const engineAvailable = yield* native(() => helperAvailable(helperPath));
        yield* patch({
          modelPath,
          engineAvailable,
          vocabularyInstalled: yield* native(() => vocabularyModelInstalled(root)),
          status: modelPath && engineAvailable ? "installed" : "missing",
          message: undefined,
          downloadedBytes: 0,
          totalBytes: 0,
        });
      });
      yield* native(() => loadVocabulary(root)).pipe(
        Effect.flatMap((loaded) => {
          vocabulary = loaded;
          return patch({
            vocabularyRevision: loaded.revision,
            vocabularyCount: loaded.entries.length,
          });
        }),
        Effect.catch((error) => patch({ status: "error", message: error.message })),
      );
      yield* refresh().pipe(
        Effect.catch((error) => patch({ status: "error", message: error.message })),
      );
      const requireSupported = Effect.fn("Dictation.requireSupported")(function* () {
        if (!supported)
          return yield* new DictationError({
            code: "configuration",
            message: "Local Parakeet dictation requires Apple Silicon and macOS 14 or later.",
          });
        if (!(yield* native(() => helperAvailable(helperPath))))
          return yield* new DictationError({
            code: "configuration",
            message: "Cake's bundled speech engine is missing. Reinstall or update Cake.",
          });
      });
      const resetAfterInterruption = Effect.fn("Dictation.resetAfterInterruption")(function* (
        refreshState: boolean,
      ) {
        stop();
        if (refreshState) {
          yield* refresh().pipe(
            Effect.catch((error) => patch({ status: "error", message: error.message })),
          );
          return;
        }
        // Preparation changes no model files. Release its lock without more filesystem I/O.
        const current = yield* SubscriptionRef.get(state);
        yield* patch({
          status: current.modelPath && current.engineAvailable ? "installed" : "missing",
          message: undefined,
          downloadedBytes: 0,
          totalBytes: 0,
        });
      });
      const guarded = <A>(operation: Effect.Effect<A, DictationError>, refreshOnInterrupt = true) =>
        operation.pipe(
          Effect.onInterrupt(() => resetAfterInterruption(refreshOnInterrupt)),
          Effect.catch((error) =>
            Effect.gen(function* () {
              stop();
              yield* Effect.logWarning("Dictation operation failed", { code: error.code });
              yield* patch({ status: "error", message: error.message });
              return yield* error;
            }),
          ),
          lock.withPermits(1),
        );
      const progress = yield* Queue.unbounded<InstallProgress>();
      yield* Stream.fromQueue(progress).pipe(
        Stream.runForEach((value) =>
          SubscriptionRef.update(state, (previous) =>
            previous.status === "installing" ? { ...previous, ...value } : previous,
          ),
        ),
        Effect.forkScoped,
      );

      return Dictation.of({
        listVocabulary: Effect.fn("Dictation.listVocabulary")(function* (input) {
          if (!vocabulary)
            return yield* new DictationError({
              code: "configuration",
              message: "Vocabulary could not be loaded; edits are disabled.",
            });
          return listVocabulary(vocabulary, input);
        }),
        changeVocabulary: Effect.fn("Dictation.changeVocabulary")(function* (change) {
          return yield* lock.withPermits(1)(
            Effect.gen(function* () {
              const current = vocabulary;
              if (!current)
                return yield* new DictationError({
                  code: "configuration",
                  message: "Vocabulary could not be loaded; edits are disabled.",
                });
              const next = yield* Effect.try({
                try: () => changeVocabulary(current, change, randomUUID()),
                catch: failure,
              });
              // Publish the revision and observation together with the atomic file write.
              yield* Effect.uninterruptible(
                Effect.gen(function* () {
                  yield* native(() => saveVocabulary(root, next));
                  vocabulary = next;
                  yield* patch({
                    vocabularyRevision: next.revision,
                    vocabularyCount: next.entries.length,
                  });
                }),
              );
              return { revision: next.revision };
            }),
          );
        }),
        installVocabulary: Effect.fn("Dictation.installVocabulary")(function* () {
          yield* guarded(
            Effect.gen(function* () {
              yield* requireSupported();
              stop();
              yield* patch({
                status: "installing",
                message: "Preparing vocabulary encoder (103 MB)…",
                downloadedBytes: 0,
                totalBytes: 102802455,
              });
              yield* native((signal) =>
                installVocabularyModel(root, signal, (value) => Queue.offerUnsafe(progress, value)),
              );
              yield* refresh();
            }),
          );
        }),
        observeState: () => SubscriptionRef.changes(state),
        claim: (owner) =>
          SubscriptionRef.modify(state, (previous) => {
            const claim = previous.captureClaim + 1;
            return [{ claim }, { ...previous, captureOwner: owner, captureClaim: claim }];
          }),
        setMuted: (muted) => patch({ muted }),
        install: Effect.fn("Dictation.install")(function* () {
          yield* guarded(
            Effect.gen(function* () {
              yield* requireSupported();
              stop();
              yield* patch({
                status: "installing",
                message: "Preparing installation…",
                downloadedBytes: 0,
                totalBytes: 0,
              });
              yield* native((signal) =>
                installParakeet(root, signal, (value) => Queue.offerUnsafe(progress, value)),
              );
              yield* native(() => saveModelPath(root, managedModelPath));
              yield* refresh();
            }),
          );
        }),
        setModelPath: Effect.fn("Dictation.setModelPath")(function* (path: string) {
          yield* guarded(
            Effect.gen(function* () {
              yield* requireSupported();
              yield* native(() => validateModel(path));
              stop();
              yield* native(() => saveModelPath(root, path));
              yield* refresh();
            }),
          );
        }),
        remove: Effect.fn("Dictation.remove")(function* () {
          yield* guarded(
            Effect.gen(function* () {
              stop();
              // Never delete a user-selected model folder, only Cake's private installation.
              yield* native(() =>
                Promise.all([
                  rm(managedModelPath, { recursive: true, force: true }),
                  rm(join(root, "ctc"), { recursive: true, force: true }),
                  rm(join(root, "settings.json"), { force: true }),
                ]),
              );
              yield* refresh();
            }),
          );
        }),
        prepare: Effect.fn("Dictation.prepare")(function* () {
          const requestedAt = yield* Clock.currentTimeMillis;
          yield* guarded(
            Effect.gen(function* () {
              const acquiredAt = yield* Clock.currentTimeMillis;
              const current = yield* SubscriptionRef.get(state);
              if (worker) {
                const active = worker;
                yield* native(() => active.prepare());
                if (
                  !vocabularyPrepared &&
                  current.vocabularyCount > 0 &&
                  current.vocabularyInstalled
                ) {
                  yield* native(() => active.prepareVocabulary());
                  vocabularyPrepared = true;
                }
                const finishedAt = yield* Clock.currentTimeMillis;
                if (finishedAt - requestedAt >= 1000)
                  yield* Effect.logInfo("Dictation warm preparation delayed", {
                    queueMs: acquiredAt - requestedAt,
                    prepareMs: finishedAt - acquiredAt,
                    workerReused: true,
                  });
                return;
              }
              // A healthy warm worker needs neither another executable filesystem probe nor
              // another vocabulary preparation command on every focus/capture generation.
              yield* requireSupported();
              if (!current.modelPath || !current.engineAvailable)
                return yield* new DictationError({
                  code: "configuration",
                  message: "Install Parakeet in Settings → Voice & Dictation first.",
                });
              yield* patch({ status: "loading", message: "Preparing dictation…" });
              const loadStarted = Date.now();
              yield* Effect.logInfo("Dictation model load started");
              const next = new ParakeetWorker(
                helperPath,
                current.modelPath,
                join(root, "ctc"),
                separatorDirectory,
              );
              worker = next;
              yield* native(async (signal) => {
                const cancel = () => next.close();
                signal.addEventListener("abort", cancel, { once: true });
                try {
                  await next.prepare();
                  if (current.vocabularyCount > 0 && current.vocabularyInstalled)
                    await next.prepareVocabulary();
                } finally {
                  signal.removeEventListener("abort", cancel);
                }
              });
              vocabularyPrepared = current.vocabularyCount > 0 && current.vocabularyInstalled;
              yield* patch({ status: "ready", message: undefined });
              yield* Effect.logInfo("Dictation engine ready", {
                loadMs: Date.now() - loadStarted,
              });
            }).pipe(
              Effect.timeoutOrElse({
                duration: DICTATION_PREPARATION_TIMEOUT_MS,
                orElse: () =>
                  Effect.fail(
                    new DictationError({
                      code: "engine-timeout",
                      message: "Dictation preparation timed out. Retry dictation.",
                    }),
                  ),
              }),
            ),
            false,
          );
        }),
        prepareSpeaker: Effect.fn("Dictation.prepareSpeaker")(function* () {
          return yield* guarded(
            Effect.gen(function* () {
              const active = worker;
              if (!active)
                return yield* new DictationError({
                  code: "engine-not-ready",
                  message: "The speech model is not ready. Retry dictation.",
                });
              const { reused, separator, separationTrial } = yield* native(() =>
                active.prepareSpeaker(),
              ).pipe(
                Effect.mapError((error) => {
                  const timeout = error.code === "engine-timeout";
                  return new DictationError({
                    code: timeout ? "speaker-preparation-timeout" : "speaker-preparation-failed",
                    message: speakerPreparationMessage(timeout),
                  });
                }),
              );
              yield* reportSeparator(separator);
              return { reused, ...(separationTrial && { separationTrial }) };
            }),
            false,
          );
        }),
        release: Effect.fn("Dictation.release")(function* () {
          // Kill immediately, including a loading/in-flight worker; do not wait behind inference.
          stop();
          yield* lock.withPermits(1)(refresh());
        }),
        detectSpeech: Effect.fn("Dictation.detectSpeech")(function* (audio: SpeechDetectionAudio) {
          return yield* guarded(
            Effect.gen(function* () {
              const active = worker;
              if (!active)
                return yield* new DictationError({
                  code: "engine-not-ready",
                  message: "The speech detector is not ready. Enable dictation again to retry.",
                });
              return yield* native((signal) => {
                const cancel = () => active.close();
                signal.addEventListener("abort", cancel, { once: true });
                return active
                  .detectSpeech(audio)
                  .finally(() => signal.removeEventListener("abort", cancel));
              });
            }),
          );
        }),
        endRound: Effect.fn("Dictation.endRound")(function* (id: string) {
          yield* guarded(
            Effect.gen(function* () {
              const active = worker;
              if (!active || round?.id !== id) return;
              yield* reportSeparator(yield* native(() => active.endRound(id)));
              if (round?.passedSpeech === false) yield* reportSpeakerResult(id, false);
              clearRound();
            }),
          );
        }),
        transcribe: Effect.fn("Dictation.transcribe")(function* (
          audio: DictationAudio,
          document?: AbortSignal,
        ) {
          return yield* guarded(
            Effect.gen(function* () {
              const id = audio.speakerRoundId;
              if (id && document?.aborted) return "";
              const active = worker;
              if (!active)
                return yield* new DictationError({
                  code: "engine-not-ready",
                  message: "The speech model is not ready. Enable dictation again to retry.",
                });
              if (round?.id !== id) {
                if (round?.passedSpeech === false) yield* reportSpeakerResult(round.id, false);
                clearRound();
                if (id) {
                  // Normal stops reset only this round and keep the worker warm. A lost
                  // renderer cannot send that command; terminate its worker immediately.
                  const abandon = () => stop();
                  document?.addEventListener("abort", abandon, { once: true });
                  round = { id, detach: () => document?.removeEventListener("abort", abandon) };
                }
              }
              const activeRound = round;
              const installed = (yield* SubscriptionRef.get(state)).vocabularyInstalled;
              const result = yield* native((signal) => {
                const cancel = () => active.close();
                signal.addEventListener("abort", cancel, { once: true });
                return active
                  .transcribe(audio, installed && vocabulary ? vocabulary.entries : [])
                  .finally(() => signal.removeEventListener("abort", cancel));
              });
              yield* reportSeparator(result.separator);
              if (activeRound && round === activeRound && activeRound.passedSpeech !== true) {
                activeRound.passedSpeech = result.speakerPassedSpeech;
                if (result.speakerPassedSpeech) yield* reportSpeakerResult(activeRound.id, true);
              }
              return result.text;
            }),
          );
        }),
      });
    }),
  );
