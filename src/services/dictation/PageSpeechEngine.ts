import {
  Clock,
  Context,
  Effect,
  Equal,
  Layer,
  Option,
  Schedule,
  Scope,
  Semaphore,
  Stream,
} from "effect";
import type { DictationAudio, DictationState } from "../../contracts/dictation/dictation-data";
import {
  RecordedDictationError,
  type RecordedDictationAvailability,
} from "../../contracts/dictation/recorded-dictation";
import { Dictation, type SpeechEngine } from "./Dictation";
import {
  defaultSpeechInputPreferences,
  speechRecognitionSettings,
} from "../../utils/speech-input-settings";
import { ParakeetWorker } from "./local-parakeet";

/**
 * Loading the model again usually takes a second, but macOS sometimes needs more than a minute.
 * A loaded one costs little, so it outlasts pages that lose their connection or are put aside.
 */
const CLOSE_ENGINE_MS = 30 * 60_000;
/** The slowest load seen on a working Mac took 69 seconds. */
const LOAD_TIMEOUT_MS = 2 * 60_000;

export type SpeechProcess = Pick<
  ParakeetWorker,
  | "prepare"
  | "prepareVocabulary"
  | "decode"
  | "detectSpeech"
  | "detectVoices"
  | "prepareSpeaker"
  | "transcribe"
  | "close"
>;

/** The samples of the voices that the user allows, or null for everyone. */
export type AllowedVoices = readonly (readonly number[])[] | null;

interface OpenEngine {
  readonly process: SpeechProcess;
  readonly vocabulary: SpeechEngine["vocabulary"];
  /**
   * Prepares the process for the voices that the user allows now. Returns their samples, the same
   * array until something changes, or null for everyone. Fails rather than listening to everyone.
   */
  readonly allowedVoices: () => Effect.Effect<AllowedVoices, RecordedDictationError>;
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

export const engineError = (error: unknown) =>
  error instanceof RecordedDictationError
    ? error
    : new RecordedDictationError({
        code: "engine",
        message: error instanceof Error ? error.message : String(error),
      });

/** What the user set for all speech. It never leaves the Mac. */
export type PageRecognition = Required<Pick<DictationAudio, "settings" | "discardFilters">>;

/** What the process recognizes, compared by identity. */
export interface FedSpeech {
  /** The samples it was given so far. */
  readonly fed: number;
}

/**
 * The one speech process for pages of the browser app, for recordings and for voice mode. Desktop
 * dictation and voice mode have their own, so they never share state with it.
 */
export class PageSpeechEngine extends Context.Service<
  PageSpeechEngine,
  {
    /** Whoever watches may speak soon, so the model loads and stays loaded meanwhile. */
    readonly observeAvailability: () => Stream.Stream<RecordedDictationAvailability>;
    readonly ready: () => boolean;
    /** How the desktop app is set to recognize speech. */
    readonly recognition: () => PageRecognition;
    readonly setRecognition: (recognition: PageRecognition) => void;
    /** What the process recognizes now. It keeps one utterance; another one makes it forget. */
    readonly owner: () => FedSpeech | undefined;
    readonly setOwner: (owner: FedSpeech | undefined) => void;
    /** Runs alone. A failure of the process closes it, so the next one starts a new process. */
    readonly use: <Value, Requirements>(
      run: (
        open: () => Effect.Effect<OpenEngine, RecordedDictationError>,
      ) => Effect.Effect<Value, RecordedDictationError, Requirements>,
    ) => Effect.Effect<Value, RecordedDictationError, Requirements>;
  }
>()("cake/services/dictation/PageSpeechEngine") {}

export const makePageSpeechEngineLive = (
  createWorker = (engine: SpeechEngine): SpeechProcess =>
    new ParakeetWorker(engine.helperPath, engine.modelPath, engine.vocabularyPath),
) =>
  Layer.effect(
    PageSpeechEngine,
    Effect.gen(function* () {
      // Without a desktop host there is no speech engine, and it says so.
      const dictation = Option.getOrUndefined(yield* Effect.serviceOption(Dictation));
      const scope = yield* Scope.Scope;
      const lock = yield* Semaphore.make(1);
      let worker:
        | {
            readonly process: SpeechProcess;
            readonly modelPath: string;
            voices?: readonly (readonly number[])[];
          }
        | undefined;
      let ready = false;
      let owner: FedSpeech | undefined;
      let usedAt = 0;
      let recognition: PageRecognition = {
        settings: speechRecognitionSettings(defaultSpeechInputPreferences),
        discardFilters: [],
      };
      /** Pages that may start to listen. */
      let watching = 0;
      /** Loading ahead failed. The next use tries again and tells the person. */
      let warmingFailed = false;

      const close = () => {
        worker?.process.close();
        worker = undefined;
        ready = false;
        owner = undefined;
      };
      yield* Effect.addFinalizer(() => Effect.sync(close));

      const open = Effect.fn("PageSpeechEngine.open")(function* () {
        if (!dictation)
          return yield* new RecordedDictationError({
            code: "unavailable",
            message: unavailable.noEngine,
          });
        const engine = yield* dictation.engine().pipe(Effect.mapError(engineError));
        const { vocabulary } = engine;
        const allowedVoices = Effect.fn("PageSpeechEngine.allowedVoices")(function* () {
          const voices = yield* dictation.allowedVoices().pipe(
            Effect.mapError(
              ({ message }) =>
                new RecordedDictationError({
                  code: "unavailable",
                  message: `Cake on your Mac can't check whose voice it hears. ${message}`,
                }),
            ),
          );
          const current = worker;
          if (voices && current && current.voices !== voices) {
            yield* Effect.tryPromise({
              try: () => current.process.prepareSpeaker(voices),
              catch: () =>
                new RecordedDictationError({
                  code: "engine",
                  message: "Cake on your Mac could not prepare the check of allowed voices.",
                }),
            });
            current.voices = voices;
          }
          return voices;
        });
        if (worker && worker.modelPath !== engine.modelPath) close();
        if (worker) {
          // It may have died while it was idle.
          const alive = yield* Effect.promise(() =>
            worker!.process.prepare().then(
              () => true,
              () => false,
            ),
          );
          if (alive) return { process: worker.process, vocabulary, allowedVoices };
          close();
        }
        const startedAt = yield* Clock.currentTimeMillis;
        const process = createWorker(engine);
        worker = { process, modelPath: engine.modelPath };
        yield* Effect.tryPromise({
          try: async () => {
            await process.prepare();
            if (vocabulary.length) await process.prepareVocabulary();
          },
          catch: engineError,
        }).pipe(
          Effect.timeoutOrElse({
            duration: LOAD_TIMEOUT_MS,
            orElse: () =>
              Effect.fail(
                new RecordedDictationError({
                  code: "model",
                  message: "The speech model on your Mac did not load.",
                }),
              ),
          }),
        );
        ready = true;
        warmingFailed = false;
        yield* Effect.logInfo("Phone dictation engine ready", {
          loadMs: (yield* Clock.currentTimeMillis) - startedAt,
        });
        return { process, vocabulary, allowedVoices };
      });

      const touch = Effect.map(Clock.currentTimeMillis, (now) => void (usedAt = now));
      /** Loads the model before anybody needs it. */
      const warm = Effect.suspend(() =>
        dictation && !warmingFailed ? Effect.andThen(open(), touch) : Effect.void,
      ).pipe(
        Effect.catch((error) =>
          Effect.gen(function* () {
            close();
            warmingFailed = true;
            yield* Effect.logWarning("Phone dictation engine failed to load ahead", {
              code: error.code,
            });
          }),
        ),
        // Whoever holds it loads the model already.
        lock.withPermitsIfAvailable(1),
        Effect.forkIn(scope),
        Effect.asVoid,
      );
      /** The model was removed or replaced. */
      const retire = lock
        .withPermitsIfAvailable(1)(
          Effect.sync(() => {
            close();
            warmingFailed = false;
          }),
        )
        .pipe(Effect.asVoid);
      const watch = Effect.acquireRelease(
        Effect.sync(() => void (watching += 1)),
        () =>
          Effect.andThen(
            Effect.sync(() => void (watching -= 1)),
            touch,
          ),
      );

      yield* Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        if (!worker || watching || now - usedAt < CLOSE_ENGINE_MS) return;
        // Not while it loads or recognizes.
        yield* lock.withPermitsIfAvailable(1)(Effect.sync(close));
      }).pipe(Effect.repeat(Schedule.spaced("30 seconds")), Effect.forkScoped);

      return PageSpeechEngine.of({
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
        ready: () => ready,
        recognition: () => recognition,
        setRecognition: (next) => void (recognition = next),
        owner: () => owner,
        setOwner: (next) => void (owner = next),
        use: (run) =>
          run(open).pipe(
            Effect.tap(touch),
            Effect.tapError((error) =>
              error.code === "engine" || error.code === "model" ? Effect.sync(close) : Effect.void,
            ),
            lock.withPermits(1),
          ),
      });
    }),
  );
