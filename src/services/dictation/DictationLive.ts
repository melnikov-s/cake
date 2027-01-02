import { randomUUID } from "node:crypto";
import {
  changeVocabulary,
  listVocabulary,
  type DictationVocabulary,
} from "../../contracts/dictation/vocabulary";
import { join } from "node:path";
import { rm } from "node:fs/promises";
import { Clock, Effect, Layer, Queue, Schema, Semaphore, Stream, SubscriptionRef } from "effect";
import {
  DICTATION_PREPARATION_TIMEOUT_MS,
  DictationError,
  speakerPreparationMessage,
  isPersonalVoice,
  VoiceEnrollment,
  type DictationAudio,
  type DictationState,
  type SpeechDetectionAudio,
  type VoiceDetectionAudio,
} from "../../contracts/dictation/dictation-data";
import { Dictation } from "./Dictation";
import {
  voiceProfiles,
  publicVoices,
  voiceSamples,
  type VoiceProfile,
  type VoiceProfileEncryption,
} from "./voice-profiles";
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

const validRecording = (base64: string) => {
  const pcm = Buffer.from(base64, "base64");
  if (
    pcm.length < 128_000 ||
    pcm.length > 512_000 ||
    pcm.length % 4 !== 0 ||
    pcm.toString("base64") !== base64
  )
    return false;
  for (let offset = 0; offset < pcm.length; offset += 4) {
    if (!Number.isFinite(pcm.readFloatLE(offset))) return false;
  }
  return true;
};

const selectionError = () =>
  new DictationError({
    code: "speaker-preparation-failed",
    message:
      "Record or select voices in Settings → Voice & Dictation → Allowed voices, then retry.",
  });

const missingModel = () =>
  new DictationError({
    code: "configuration",
    message: "Install Parakeet in Settings → Voice & Dictation first.",
  });

const failure = (error: unknown) =>
  error instanceof DictationError
    ? error
    : new DictationError({
        code: "unknown",
        message: error instanceof Error ? error.message : String(error),
      });

/** Installation, model changes and inference serialize; a warm process lives until disabled or main exits. */
export const makeDictationLive = (
  root: string,
  supported: boolean,
  helperPath: string,
  encryption: VoiceProfileEncryption,
) =>
  Layer.effect(
    Dictation,
    Effect.gen(function* () {
      const managedModelPath = join(root, "model");
      const profiles = voiceProfiles(root, encryption);
      let preparedIds: readonly string[] = [];
      let voicesRevision = 0;
      let allowed: { revision: number; samples: readonly (readonly number[])[] | null } | undefined;
      const matchesSelection = (ids: readonly string[]) =>
        ids.length > 0 &&
        ids.length === preparedIds.length &&
        ids.every((id, index) => id === preparedIds[index]);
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
        preparedIds = [];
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
      const reportLoadFailure = (stage: "vocabulary" | "refresh") => (error: DictationError) =>
        Effect.logWarning("Dictation initialization failed", { stage, code: error.code }).pipe(
          Effect.andThen(patch({ status: "error", message: error.message })),
        );
      yield* native(() => loadVocabulary(root)).pipe(
        Effect.flatMap((loaded) => {
          vocabulary = loaded;
          return patch({
            vocabularyRevision: loaded.revision,
            vocabularyCount: loaded.entries.length,
          });
        }),
        Effect.catch(reportLoadFailure("vocabulary")),
      );
      yield* refresh().pipe(Effect.catch(reportLoadFailure("refresh")));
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
          yield* refresh().pipe(Effect.catch(reportLoadFailure("refresh")));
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

      const prepare = Effect.fn("Dictation.prepare")(function* () {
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
            if (!current.modelPath || !current.engineAvailable) return yield* missingModel();
            yield* patch({ status: "loading", message: "Preparing dictation…" });
            const loadStarted = Date.now();
            yield* Effect.logInfo("Dictation model load started");
            const next = new ParakeetWorker(helperPath, current.modelPath, join(root, "ctc"));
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
      });
      const saveProfiles = Effect.fn("Dictation.saveProfiles")(function* (
        voices: readonly VoiceProfile[],
        selection: readonly string[] | null,
        changedId?: string,
        personalChanged = false,
      ) {
        yield* native(() => profiles.save(voices, selection));
        voicesRevision += 1;
        yield* patch({ voicesRevision });
        // The helper retains the actual embeddings. Drop it on replacement or deletion.
        if (
          (changedId && preparedIds.includes(changedId)) ||
          (personalChanged && preparedIds.includes("me"))
        )
          yield* resetAfterInterruption(false);
        return publicVoices({ voices, selection });
      }, Effect.uninterruptible);

      const recognize = Effect.fn("Dictation.recognize")(function* (
        audio: DictationAudio,
        document: AbortSignal | undefined,
        wordTimes: boolean,
      ) {
        return yield* guarded(
          Effect.gen(function* () {
            const id = audio.speakerRoundId;
            if (id && document?.aborted) return { text: "" };
            if (
              id
                ? !audio.voiceIds || !matchesSelection(audio.voiceIds)
                : audio.voiceIds !== undefined
            )
              return yield* selectionError();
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
                .transcribe(audio, installed && vocabulary ? vocabulary.entries : [], wordTimes)
                .finally(() => signal.removeEventListener("abort", cancel));
            });
            if (activeRound && round === activeRound && activeRound.passedSpeech !== true) {
              activeRound.passedSpeech = result.speakerPassedSpeech;
              if (result.speakerPassedSpeech) yield* reportSpeakerResult(activeRound.id, true);
            }
            return result;
          }),
        );
      });
      const detect = <Verdict>(
        ask: (active: ParakeetWorker) => Promise<Verdict>,
        voiceIds?: readonly string[],
      ) =>
        guarded(
          Effect.gen(function* () {
            const active = worker;
            if (!active)
              return yield* new DictationError({
                code: "engine-not-ready",
                message: "The speech detector is not ready. Enable dictation again to retry.",
              });
            if (voiceIds && !matchesSelection(voiceIds)) return yield* selectionError();
            return yield* native((signal) => {
              const cancel = () => active.close();
              signal.addEventListener("abort", cancel, { once: true });
              return ask(active).finally(() => signal.removeEventListener("abort", cancel));
            });
          }),
        );
      const allowedVoices = Effect.fn("Dictation.allowedVoices")(function* () {
        if (allowed?.revision === voicesRevision) return allowed.samples;
        const revision = voicesRevision;
        const { voices, selection } = yield* native(profiles.load);
        // An older library never said whom it allows. Recordings in it mean not everyone.
        const ids = selection === undefined ? (voices.length ? [] : null) : selection;
        const samples = ids && voiceSamples(voices, ids);
        if (samples === undefined) return yield* selectionError();
        allowed = { revision, samples };
        return samples;
      });
      return Dictation.of({
        allowedVoices,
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
        engine: Effect.fn("Dictation.engine")(function* () {
          yield* requireSupported();
          const { modelPath, vocabularyInstalled } = yield* SubscriptionRef.get(state);
          if (!modelPath) return yield* missingModel();
          return {
            helperPath,
            modelPath,
            vocabularyPath: join(root, "ctc"),
            vocabulary: vocabularyInstalled && vocabulary ? vocabulary.entries : [],
          };
        }),
        claim: Effect.fn("Dictation.claim")((owner) =>
          SubscriptionRef.modify(state, (previous) => {
            const claim = previous.captureClaim + 1;
            return [{ claim }, { ...previous, captureOwner: owner, captureClaim: claim }];
          }),
        ),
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
        prepare,
        listVoices: Effect.fn("Dictation.listVoices")(function* () {
          return publicVoices(yield* lock.withPermits(1)(native(profiles.load)));
        }),
        selectVoices: Effect.fn("Dictation.selectVoices")(function* (selection) {
          return yield* lock.withPermits(1)(
            Effect.gen(function* () {
              const { voices } = yield* native(profiles.load);
              return yield* saveProfiles(voices, selection);
            }),
          );
        }),
        renameVoice: Effect.fn("Dictation.renameVoice")(function* ({
          id,
          name,
          personal,
          selection,
        }) {
          return yield* lock.withPermits(1)(
            Effect.gen(function* () {
              const { voices: current } = yield* native(profiles.load);
              const existing = current.find((voice) => voice.id === id);
              if (!existing) return yield* selectionError();
              const updated = {
                ...existing,
                name: name.trim(),
                ...(personal !== undefined && { personal }),
              };
              return yield* saveProfiles(
                current.map((voice) => (voice.id === id ? updated : voice)),
                selection,
                undefined,
                isPersonalVoice(existing) !== isPersonalVoice(updated),
              );
            }),
          );
        }),
        deleteVoice: Effect.fn("Dictation.deleteVoice")(function* (id, selection) {
          return yield* lock.withPermits(1)(
            Effect.gen(function* () {
              const { voices: current } = yield* native(profiles.load);
              const next = current.filter((voice) => voice.id !== id);
              const removed = current.find((voice) => voice.id === id);
              if (!removed) return yield* selectionError();
              return yield* saveProfiles(next, selection, id, isPersonalVoice(removed));
            }),
          );
        }),
        enrollVoice: Effect.fn("Dictation.enrollVoice")(function* (input) {
          if (!Schema.is(VoiceEnrollment)(input) || !input.samples.every(validRecording))
            return yield* new DictationError({
              code: "configuration",
              message: "Record one voice sample of 2 to 8 seconds.",
            });
          yield* prepare();
          return yield* guarded(
            Effect.gen(function* () {
              const { voices: current } = yield* native(profiles.load);
              const active = worker;
              if (!active)
                return yield* new DictationError({
                  code: "engine-not-ready",
                  message: "The speech model is not ready. Retry voice recording.",
                });
              const { id, name } = input;
              const existing = current.find((voice) => voice.id === id);
              const embedding = yield* native(() => active.enroll(input.samples)).pipe(
                Effect.mapError(
                  () =>
                    new DictationError({
                      code: "configuration",
                      message:
                        "Could not recognize one clear voice. Try recording again in a quiet room.",
                    }),
                ),
              );
              const personal = existing?.personal ?? input.personal;
              const replacement = {
                id,
                name: name.trim(),
                embedding,
                ...(personal !== undefined && { personal }),
              };
              const next = existing
                ? current.map((voice) => (voice.id === id ? replacement : voice))
                : [...current, replacement];
              return yield* saveProfiles(next, input.selection, id, isPersonalVoice(replacement));
            }),
            false,
          );
        }),
        prepareSpeaker: Effect.fn("Dictation.prepareSpeaker")(function* (voiceIds) {
          return yield* guarded(
            Effect.gen(function* () {
              if (!voiceIds.length) return yield* selectionError();
              const { voices } = yield* native(profiles.load);
              const embeddings = voiceSamples(voices, voiceIds);
              if (!embeddings) return yield* selectionError();
              const active = worker;
              if (!active)
                return yield* new DictationError({
                  code: "engine-not-ready",
                  message: "The speech model is not ready. Retry dictation.",
                });
              if (round && !matchesSelection(voiceIds)) {
                const previous = round.id;
                yield* native(() => active.endRound(previous));
                clearRound();
              }
              const result = yield* native(() => active.prepareSpeaker(embeddings)).pipe(
                Effect.mapError((error) => {
                  const timeout = error.code === "engine-timeout";
                  return new DictationError({
                    code: timeout ? "speaker-preparation-timeout" : "speaker-preparation-failed",
                    message: speakerPreparationMessage(timeout),
                  });
                }),
              );
              preparedIds = [...voiceIds];
              return result;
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
          return yield* detect((active) => active.detectSpeech(audio));
        }),
        detectVoices: Effect.fn("Dictation.detectVoices")(function* (audio: VoiceDetectionAudio) {
          return yield* detect((active) => active.detectVoices(audio), audio.voiceIds);
        }),
        endRound: Effect.fn("Dictation.endRound")(function* (id: string) {
          yield* guarded(
            Effect.gen(function* () {
              const active = worker;
              if (!active || round?.id !== id) return;
              yield* native(() => active.endRound(id));
              if (round?.passedSpeech === false) yield* reportSpeakerResult(id, false);
              clearRound();
            }),
          );
        }),
        transcribe: (audio, document) =>
          Effect.map(recognize(audio, document, false), ({ text }) => text),
        transcribeWords: (audio, document) =>
          Effect.map(recognize(audio, document, true), ({ text, words, evidence }) => ({
            text,
            ...(words && { words }),
            ...(evidence && { evidence }),
          })),
      });
    }),
  );
