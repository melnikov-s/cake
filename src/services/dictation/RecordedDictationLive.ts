import { randomUUID } from "node:crypto";
import {
  Clock,
  Deferred,
  Effect,
  Equal,
  Layer,
  Option,
  Schedule,
  Scope,
  Semaphore,
  Stream,
} from "effect";
import type { DictationState, TimedTranscript } from "../../contracts/dictation/dictation-data";
import { framePackets, unframePackets } from "../../contracts/dictation/opus-packets";
import {
  MAX_APPENDED_PACKETS,
  MAX_RECORDED_PACKETS,
  RECORDED_PACKET_MS,
  RecordedDictationError,
  type AppendRecording,
  type RecordedDictationAvailability,
} from "../../contracts/dictation/recorded-dictation";
import { Dictation, type SpeechEngine } from "./Dictation";
import { ParakeetWorker } from "./local-parakeet";
import { RecordedDictation } from "./RecordedDictation";

/** A page that lost its connection keeps its audio, so forgetting a recording here loses nothing. */
const FORGET_RECORDING_MS = 15 * 60_000;
const MAX_RECORDINGS = 8;
/**
 * Loading the model again usually takes a second, but macOS sometimes needs more than a minute.
 * A loaded one costs little, so it outlasts pages that lose their connection or are put aside.
 */
const CLOSE_ENGINE_MS = 30 * 60_000;
/** The slowest load seen on a working Mac took 69 seconds. */
const LOAD_TIMEOUT_MS = 2 * 60_000;
/** How long a page waits for one answer. Short enough that it can tell a slow Mac from a lost one. */
const FINISH_ANSWER_MS = 3_000;

type SpeechProcess = Pick<
  ParakeetWorker,
  "prepare" | "prepareVocabulary" | "transcribeOpus" | "close"
>;

interface Recording {
  readonly id: string;
  readonly packets: Uint8Array[];
  bytes: number;
  touchedAt: number;
  /** Words are being recognized while the person still talks. */
  streaming: boolean;
  /** The engine failed. Finishing starts over with the kept audio, so stop trying before that. */
  streamFailed: boolean;
  /** The model did not load while the person already waited for the text. */
  loadFailure?: RecordedDictationError;
  result?: Deferred.Deferred<TimedTranscript, RecordedDictationError>;
}

/** The engine recognizes one recording at a time, in order. Another one starts over later. */
interface Progress {
  readonly recording: Recording;
  readonly utteranceId: string;
  readonly vocabulary: SpeechEngine["vocabulary"];
  fed: number;
}

const unavailable = {
  noEngine: "This Cake can't transcribe speech. Open the Cake app on a Mac to dictate.",
  unsupported:
    "Dictation needs Cake on a Mac with Apple silicon and macOS 14 or later. This Mac can't transcribe speech.",
  noHelper:
    "This copy of Cake has no speech engine. Install the full version of Cake on your Mac to dictate.",
  noModel:
    "Your Mac has no speech model yet. In Cake on your Mac, open Settings → Voice & Dictation and download it.",
};

const availability = (state: DictationState): RecordedDictationAvailability => {
  if (!state.supported) return { problem: unavailable.unsupported };
  if (!state.engineAvailable) return { problem: unavailable.noHelper };
  if (!state.modelPath) return { problem: unavailable.noModel };
  return {};
};

const modelTimeout = () =>
  new RecordedDictationError({
    code: "model",
    message: "The speech model on your Mac did not load.",
  });

const engineError = (error: unknown) =>
  new RecordedDictationError({
    code: "engine",
    message: error instanceof Error ? error.message : String(error),
  });

const incomplete = () =>
  new RecordedDictationError({
    code: "incomplete",
    message: "Cake on your Mac no longer has the whole recording.",
  });

export const makeRecordedDictationLive = (
  createWorker = (engine: SpeechEngine): SpeechProcess =>
    new ParakeetWorker(engine.helperPath, engine.modelPath, engine.vocabularyPath),
) =>
  Layer.effect(
    RecordedDictation,
    Effect.gen(function* () {
      const dictation = Option.getOrUndefined(yield* Effect.serviceOption(Dictation));
      const scope = yield* Scope.Scope;
      const recordings = new Map<string, Recording>();
      const engineLock = yield* Semaphore.make(1);
      let worker:
        | { readonly process: ReturnType<typeof createWorker>; readonly modelPath: string }
        | undefined;
      let engineReady = false;
      let progress: Progress | undefined;
      let usedAt = 0;
      /** Pages that may start a recording. */
      let watching = 0;
      /** Loading ahead failed. The next recording tries again and tells the person. */
      let warmingFailed = false;

      const closeEngine = () => {
        worker?.process.close();
        worker = undefined;
        engineReady = false;
        progress = undefined;
      };
      yield* Effect.addFinalizer(() => Effect.sync(closeEngine));

      const openEngine = Effect.fn("RecordedDictation.openEngine")(function* (
        engine: SpeechEngine,
      ) {
        if (worker && worker.modelPath !== engine.modelPath) closeEngine();
        if (worker) {
          // It may have died while it was idle.
          const alive = yield* Effect.promise(() =>
            worker!.process.prepare().then(
              () => true,
              () => false,
            ),
          );
          if (alive) return worker.process;
          closeEngine();
        }
        const startedAt = yield* Clock.currentTimeMillis;
        const process = createWorker(engine);
        worker = { process, modelPath: engine.modelPath };
        yield* Effect.tryPromise({
          try: async () => {
            await process.prepare();
            if (engine.vocabulary.length) await process.prepareVocabulary();
          },
          catch: engineError,
        }).pipe(
          Effect.timeoutOrElse({
            duration: LOAD_TIMEOUT_MS,
            orElse: () => Effect.fail(modelTimeout()),
          }),
        );
        engineReady = true;
        warmingFailed = false;
        yield* Effect.logInfo("Phone dictation engine ready", {
          loadMs: (yield* Clock.currentTimeMillis) - startedAt,
        });
        return process;
      });

      /** Recognizes everything the recording holds, and closes the text if it is complete. */
      const recognize = Effect.fn("RecordedDictation.recognize")(
        function* (recording: Recording, complete: boolean, wordTimes = false) {
          if (!dictation)
            return yield* new RecordedDictationError({
              code: "unavailable",
              message: unavailable.noEngine,
            });
          // The person decides whether to wait that long again.
          if (complete && recording.loadFailure) {
            const failure = recording.loadFailure;
            recording.loadFailure = undefined;
            return yield* failure;
          }
          // While somebody talks, a second recording waits instead of making both start over.
          if (!complete && progress && progress.recording !== recording) return { text: "" };
          const engine = yield* dictation.engine().pipe(Effect.mapError(engineError));
          const process = yield* openEngine(engine);
          if (progress?.recording !== recording)
            progress = {
              recording,
              utteranceId: randomUUID(),
              vocabulary: engine.vocabulary,
              fed: 0,
            };
          const current = progress;
          let heard: TimedTranscript = { text: "" };
          let final = false;
          while (!final && recordings.get(recording.id) === recording) {
            const batch = recording.packets.slice(current.fed, current.fed + MAX_APPENDED_PACKETS);
            final = complete && current.fed + batch.length === recording.packets.length;
            if (!batch.length && !final) break;
            heard = yield* Effect.tryPromise({
              try: () =>
                process.transcribeOpus(
                  {
                    utteranceId: current.utteranceId,
                    opus: Buffer.from(framePackets(batch)).toString("base64"),
                    final,
                  },
                  current.vocabulary,
                  // Every answer replaces the last one, so only the last one needs them.
                  final && wordTimes,
                ),
              catch: engineError,
            });
            current.fed += batch.length;
          }
          if (final || recordings.get(recording.id) !== recording) progress = undefined;
          usedAt = yield* Clock.currentTimeMillis;
          // Forgotten on the way: part of the text must not pass for all of it.
          if (complete && !final) return yield* incomplete();
          return heard;
        },
        (effect) =>
          effect.pipe(
            Effect.tapError((error) =>
              error.code === "engine" || error.code === "model"
                ? Effect.sync(closeEngine)
                : Effect.void,
            ),
          ),
        engineLock.withPermits(1),
      );

      /** Loads the model before anybody needs it. */
      const warm = Effect.gen(function* () {
        if (!dictation || warmingFailed) return;
        yield* dictation.engine().pipe(Effect.mapError(engineError), Effect.flatMap(openEngine));
        usedAt = yield* Clock.currentTimeMillis;
      }).pipe(
        Effect.catch((error) =>
          Effect.gen(function* () {
            closeEngine();
            warmingFailed = true;
            yield* Effect.logWarning("Phone dictation engine failed to load ahead", {
              code: error.code,
            });
          }),
        ),
        // Whoever holds it loads the model already.
        engineLock.withPermitsIfAvailable(1),
        Effect.forkIn(scope),
        Effect.asVoid,
      );
      /** The model was removed or replaced. */
      const retire = engineLock
        .withPermitsIfAvailable(1)(
          Effect.sync(() => {
            closeEngine();
            warmingFailed = false;
          }),
        )
        .pipe(Effect.asVoid);
      const watch = Effect.acquireRelease(
        Effect.sync(() => void (watching += 1)),
        () =>
          Effect.gen(function* () {
            watching -= 1;
            usedAt = yield* Clock.currentTimeMillis;
          }),
      );

      const stream = Effect.fn("RecordedDictation.stream")(function* (recording: Recording) {
        if (recording.streaming || recording.streamFailed || recording.result) return;
        recording.streaming = true;
        yield* recognize(recording, false).pipe(
          Effect.catch((error) =>
            Effect.gen(function* () {
              recording.streamFailed = true;
              if (error.code === "model" && recording.result) recording.loadFailure = error;
              yield* Effect.logWarning("Phone dictation engine failed while recording", {
                recording: recording.id.slice(0, 8),
                code: error.code,
              });
            }),
          ),
          Effect.ensuring(Effect.sync(() => (recording.streaming = false))),
          Effect.forkIn(scope),
        );
      });

      const forget = (recording: Recording) => {
        recordings.delete(recording.id);
        if (progress?.recording === recording) progress = undefined;
      };

      yield* Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        for (const recording of recordings.values()) {
          if (now - recording.touchedAt < FORGET_RECORDING_MS) continue;
          forget(recording);
          yield* Effect.logInfo("Phone dictation abandoned", {
            recording: recording.id.slice(0, 8),
            recordedMs: recording.packets.length * RECORDED_PACKET_MS,
            audioBytes: recording.bytes,
          });
        }
        if (!worker || watching || now - usedAt < CLOSE_ENGINE_MS) return;
        // Not while it loads or recognizes.
        yield* engineLock.withPermitsIfAvailable(1)(Effect.sync(closeEngine));
      }).pipe(Effect.repeat(Schedule.spaced("30 seconds")), Effect.forkScoped);

      /** Adds what is new. Undefined when an earlier part is missing. */
      const receive = Effect.fn("RecordedDictation.receive")(function* ({
        id,
        offset,
        packets,
      }: AppendRecording) {
        const incoming = unframePackets(Buffer.from(packets, "base64"));
        if (
          !incoming ||
          incoming.length > MAX_APPENDED_PACKETS ||
          offset + incoming.length > MAX_RECORDED_PACKETS
        )
          return yield* new RecordedDictationError({
            code: "invalid",
            message: "Cake could not read this recording.",
          });
        const now = yield* Clock.currentTimeMillis;
        let recording = recordings.get(id);
        if (!recording) {
          // Only the start creates one. A later part of a forgotten recording must begin again.
          if (offset > 0) return undefined;
          if (recordings.size >= MAX_RECORDINGS) {
            const oldest = [...recordings.values()].sort(
              (left, right) => left.touchedAt - right.touchedAt,
            )[0];
            if (oldest) forget(oldest);
          }
          recording = {
            id,
            packets: [],
            bytes: 0,
            touchedAt: now,
            streaming: false,
            streamFailed: false,
          };
          recordings.set(id, recording);
        }
        recording.touchedAt = now;
        if (offset <= recording.packets.length && !recording.result)
          for (const packet of incoming.slice(recording.packets.length - offset)) {
            recording.packets.push(packet);
            recording.bytes += packet.length;
          }
        return recording;
      });

      return RecordedDictation.of({
        observeAvailability: () =>
          dictation
            ? Stream.unwrap(
                Effect.as(
                  watch,
                  dictation.observeState().pipe(
                    Stream.map(availability),
                    Stream.changesWith<RecordedDictationAvailability>(Equal.equals),
                    Stream.tap(({ problem }) => (problem ? retire : warm)),
                  ),
                ),
              )
            : Stream.succeed<RecordedDictationAvailability>({ problem: unavailable.noEngine }),
        append: Effect.fn("RecordedDictation.append")(function* (input) {
          const recording = yield* receive(input);
          if (!recording) return { received: 0 };
          yield* stream(recording);
          return { received: recording.packets.length };
        }),
        finish: Effect.fn("RecordedDictation.finish")(function* ({ total, wordTimes, ...input }) {
          const recording = yield* receive(input);
          if (!recording || recording.packets.length !== total) return yield* incomplete();
          if (!recording.result) {
            const result = yield* Deferred.make<TimedTranscript, RecordedDictationError>();
            recording.result = result;
            // A lost connection must not stop the work: the page asks again for the same text.
            yield* recognize(recording, true, wordTimes).pipe(
              // A crashed engine starts over once, with the audio kept here.
              Effect.retry({ times: 1, while: (error) => error.code === "engine" }),
              Effect.onExit((exit) => Deferred.done(result, exit)),
              Effect.forkIn(scope),
            );
          }
          const { result } = recording;
          const heard = yield* Deferred.await(result).pipe(
            // A failure stays until a page learned about it. Asking after that tries again.
            Effect.tapError(() =>
              Effect.sync(() => {
                if (recording.result === result) recording.result = undefined;
              }),
            ),
            Effect.timeoutOption(FINISH_ANSWER_MS),
          );
          if (Option.isSome(heard)) return heard.value;
          return { waitingFor: engineReady ? "words" : "model" };
        }),
        close: Effect.fn("RecordedDictation.close")(function* ({ id, report }) {
          const recording = recordings.get(id);
          if (recording) forget(recording);
          yield* Effect.logInfo("Phone dictation", {
            recording: id.slice(0, 8),
            ...report,
            audioBytes: recording?.bytes,
          });
        }),
      });
    }),
  );
