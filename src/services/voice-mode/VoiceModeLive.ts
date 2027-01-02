import { createHash, randomUUID } from "node:crypto";
import {
  Clock,
  Deferred,
  Effect,
  Exit,
  Layer,
  Option,
  PubSub,
  Schedule,
  Scope,
  Stream,
  SubscriptionRef,
  type Take,
} from "effect";
import type { TimedTranscript } from "../../contracts/dictation/dictation-data";
import { framePackets, unframePackets } from "../../contracts/dictation/opus-packets";
import {
  MAX_APPENDED_PACKETS,
  RecordedDictationError,
} from "../../contracts/dictation/recorded-dictation";
import {
  DETECTOR_FRAME_SAMPLES,
  KEPT_SOUND_SAMPLES,
  STREAM_STEP_SAMPLES,
  type ListenInput,
  type VoiceModeSettings,
} from "../../contracts/speech/voice-mode-data";
import type {
  SpeechOutputAudio,
  SpeechOutputError,
} from "../../contracts/speech/speech-output-data";
import {
  normalizeSpeechInputPreferences,
  speechRecognitionSettings,
} from "../../utils/speech-input-settings";
import {
  engineError,
  PageSpeechEngine,
  type AllowedVoices,
  type SpeechProcess,
} from "../dictation/PageSpeechEngine";
import { VoiceMode } from "./VoiceMode";

const PACKET_SAMPLES = 320;
/** Ten seconds, the most the native engine takes at once. */
const RECOGNIZED_AT_ONCE = 160_000;
const BYTES_PER_SAMPLE = 4;
/** Loading the model can take a minute. A page hears this often that it still does. */
const MODEL_ANSWER = "3 seconds";
/** A page that comes back later sends its sound again. */
const FORGET_SOUND_MS = 2 * 60_000;
/** Longer than a page takes to connect again. After that nobody waits for the rest of a phrase. */
const ABANDON_PHRASE = "15 seconds";
/** The next message goes out when the page has the last one. With one piece in each, a slow network
 * would be slower than the speech. This many stay below the size that connections keep in memory. */
const PIECES_AT_ONCE = 10;

/** The microphone that is open, and closed ones whose last words are still missing. */
const MAX_SOUNDS = 4;

/** One run of the detector over a sound. It starts over for other voices or a new process. */
interface Detector {
  readonly id: string;
  readonly voices: AllowedVoices;
  readonly process: SpeechProcess;
  /** Frames from `judgedFrom` on that it was given. Their verdicts can come later. */
  given: number;
  undecided: boolean;
}

interface Utterance {
  readonly id: string;
  /** The process forgets an utterance when it hears another one. Then this one starts over. */
  readonly engineId: string;
  fed: number;
  readonly voices: AllowedVoices;
}

/** One open microphone. */
interface Sound {
  readonly id: string;
  /** Decoded samples from `pcmFrom` on. */
  pcm: Buffer;
  pcmFrom: number;
  received: number;
  /** One verdict for each detector frame from `judgedFrom` on. */
  readonly speech: boolean[];
  readonly judgedFrom: number;
  detector?: Detector;
  /** Frames with only the speech of somebody who is not allowed. */
  others: number;
  touchedAt: number;
  utterance?: Utterance;
  /** Finished ones that the process may still have, as in `CakeDictation`. */
  resumable: readonly Utterance[];
  /** The last request for words, for a page that did not get the answer. */
  recognized?: {
    readonly key: string;
    readonly result: Deferred.Deferred<TimedTranscript, RecordedDictationError>;
  };
}

interface Phrase {
  readonly audio: PubSub.PubSub<Take.Take<SpeechOutputAudio, SpeechOutputError>>;
  readonly scope: Scope.Closeable;
  listeners: number;
}

const invalid = () =>
  new RecordedDictationError({ code: "invalid", message: "Cake could not read this sound." });
const incomplete = () =>
  new RecordedDictationError({
    code: "incomplete",
    message: "Cake on your Mac no longer has all of this sound.",
  });

/** Tells two lists of voices apart without telling anything about them. */
const voicesName = (voices: NonNullable<AllowedVoices>) =>
  createHash("sha256").update(JSON.stringify(voices)).digest("hex").slice(0, 16);

export const VoiceModeLive = Layer.effect(
  VoiceMode,
  Effect.gen(function* () {
    const engine = yield* PageSpeechEngine;
    const scope = yield* Scope.Scope;
    const settings = yield* SubscriptionRef.make<VoiceModeSettings | undefined>(undefined);
    const sounds = new Map<string, Sound>();
    const phrases = new Map<string, Phrase>();

    let named: { readonly voices: NonNullable<AllowedVoices>; readonly name: string } | undefined;
    const nameOf = (voices: NonNullable<AllowedVoices>) => {
      if (named?.voices !== voices) named = { voices, name: voicesName(voices) };
      return named.name;
    };

    let loading: Deferred.Deferred<void, RecordedDictationError> | undefined;
    /** False if the model still loads. A failure stays until a page has heard of it. */
    const modelReady = Effect.gen(function* () {
      if (engine.ready()) return true;
      const current = loading ?? (yield* Deferred.make<void, RecordedDictationError>());
      if (loading !== current) {
        loading = current;
        yield* engine
          .use((open) => Effect.asVoid(open()))
          .pipe(
            Effect.tap(Effect.sync(() => (loading = undefined))),
            Effect.onExit((exit) => Deferred.done(current, exit)),
            Effect.forkIn(scope),
          );
      }
      const loaded = yield* Deferred.await(current).pipe(
        Effect.tapError(() =>
          Effect.sync(() => {
            if (loading === current) loading = undefined;
          }),
        ),
        Effect.timeoutOption(MODEL_ANSWER),
      );
      return Option.isSome(loaded);
    });

    const forget = (sound: Sound) => {
      sounds.delete(sound.id);
      if (sound.utterance && engine.owner() === sound.utterance) engine.setOwner(undefined);
    };
    yield* Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      for (const sound of sounds.values())
        if (now - sound.touchedAt >= FORGET_SOUND_MS) forget(sound);
    }).pipe(Effect.repeat(Schedule.spaced("30 seconds")), Effect.forkScoped);

    const pcmOf = ({ pcm, pcmFrom }: Sound, from: number, to: number) =>
      pcm
        .subarray((from - pcmFrom) * BYTES_PER_SAMPLE, (to - pcmFrom) * BYTES_PER_SAMPLE)
        .toString("base64");
    const decodedTo = ({ pcm, pcmFrom }: Sound) => pcmFrom + pcm.length / BYTES_PER_SAMPLE;

    const listen = Effect.fn("VoiceMode.listen")(function* (input: ListenInput) {
      const packets = unframePackets(Buffer.from(input.packets, "base64"));
      if (!packets || packets.length > MAX_APPENDED_PACKETS || input.offset % PACKET_SAMPLES)
        return yield* invalid();
      if (!(yield* modelReady))
        return {
          received: input.offset,
          from: input.judged,
          speech: [],
          waitingFor: "model" as const,
        };
      const now = yield* Clock.currentTimeMillis;
      let current = sounds.get(input.id);
      if (!current) {
        // Cake restarted, or this microphone was forgotten. The page still has the last minute.
        if (input.offset % STREAM_STEP_SAMPLES)
          return {
            received: input.offset - (input.offset % STREAM_STEP_SAMPLES),
            from: input.judged,
            speech: [],
          };
        for (const other of [...sounds.values()].slice(0, 1 - MAX_SOUNDS)) forget(other);
        current = {
          id: input.id,
          pcm: Buffer.alloc(0),
          pcmFrom: input.offset,
          received: input.offset,
          speech: [],
          judgedFrom: input.offset,
          others: 0,
          touchedAt: now,
          resumable: [],
        };
        sounds.set(input.id, current);
      }
      const sound = current;
      sound.touchedAt = now;
      yield* engine
        .use(
          Effect.fnUntraced(function* (open) {
            const { thresholds } = input;
            if (sounds.get(sound.id) !== sound || input.offset > sound.received) return;
            const fresh = packets.slice((sound.received - input.offset) / PACKET_SAMPLES);
            const { process, allowedVoices } = yield* open();
            const attempt = <Value>(run: () => Promise<Value>) =>
              Effect.tryPromise({ try: run, catch: engineError });
            if (fresh.length) {
              const decoded = yield* attempt(() =>
                process.decode({
                  streamId: sound.id,
                  opus: Buffer.from(framePackets(fresh)).toString("base64"),
                }),
              );
              sound.pcm = Buffer.concat([sound.pcm, Buffer.from(decoded, "base64")]);
              sound.received += fresh.length * PACKET_SAMPLES;
              const excess = sound.pcm.length / BYTES_PER_SAMPLE - KEPT_SOUND_SAMPLES;
              if (excess > 0) {
                sound.pcm = Buffer.from(sound.pcm.subarray(excess * BYTES_PER_SAMPLE));
                sound.pcmFrom += excess;
              }
            }
            if (!thresholds) return;
            const voices = yield* allowedVoices();
            let { detector } = sound;
            if (detector?.process !== process || detector.voices !== voices)
              detector = sound.detector = {
                id: randomUUID(),
                voices,
                process,
                given: sound.speech.length,
                undecided: false,
              };
            for (;;) {
              const from = sound.judgedFrom + detector.given * DETECTOR_FRAME_SAMPLES;
              const to = from + DETECTOR_FRAME_SAMPLES;
              if (to > decodedTo(sound) || from < sound.pcmFrom) break;
              const frame = { captureId: detector.id, pcm: pcmOf(sound, from, to), thresholds };
              if (voices) {
                const heard = yield* attempt(() => process.detectVoices(frame));
                sound.speech.push(...heard.verdicts);
                sound.others += heard.others;
                detector.undecided = heard.undecided;
              } else sound.speech.push(yield* attempt(() => process.detectSpeech(frame)));
              detector.given += 1;
            }
          }),
        )
        .pipe(
          // A crashed process starts over once, with the sound kept here.
          Effect.retry({ times: 1, while: (error) => error.code === "engine" }),
        );
      const from = Math.max(input.judged, sound.judgedFrom);
      return {
        received: sound.received,
        from,
        speech: sound.speech.slice((from - sound.judgedFrom) / DETECTOR_FRAME_SAMPLES),
        ...(sound.others > 0 && { others: sound.others }),
        ...(sound.detector?.undecided && { undecided: true }),
        ...(sound.detector?.voices && { voices: nameOf(sound.detector.voices) }),
      };
    });

    const words = (
      current: Sound,
      input: Parameters<VoiceMode["Service"]["recognize"]>[0],
    ): Effect.Effect<TimedTranscript, RecordedDictationError> =>
      engine.use(
        Effect.fnUntraced(function* (open) {
          const { process, vocabulary, allowedVoices } = yield* open();
          const voices = yield* allowedVoices();
          let { utterance } = current;
          if (
            utterance?.id !== input.utteranceId ||
            utterance.voices !== voices ||
            engine.owner() !== utterance
          ) {
            utterance = { id: input.utteranceId, engineId: randomUUID(), fed: input.start, voices };
            current.utterance = utterance;
            engine.setOwner(utterance);
          }
          const recognition = engine.recognition();
          const before = current.resumable.find(
            ({ id, voices: heard }) => id === input.continues && heard === voices,
          );
          const to = Math.min(input.to, decodedTo(current));
          let heard: TimedTranscript = { text: "" };
          let final = false;
          do {
            const from = utterance.fed;
            if (from < current.pcmFrom) return yield* incomplete();
            const end = Math.max(from, Math.min(to, from + RECOGNIZED_AT_ONCE));
            final = input.final && end >= to;
            const { engineId } = utterance;
            heard = yield* Effect.tryPromise({
              try: () =>
                process.transcribe(
                  {
                    utteranceId: engineId,
                    pcm: pcmOf(current, from, end),
                    final,
                    ...(input.flush && end >= to && !final ? { flush: true } : null),
                    ...(before && { continues: before.engineId }),
                    ...(input.resumable && { resumable: true }),
                    ...recognition,
                    // Everybody else becomes silence, as in dictation.
                    ...(voices && { speakerRoundId: nameOf(voices) }),
                  },
                  vocabulary,
                  input.wordTimes && end >= to,
                ),
              catch: engineError,
            });
            utterance.fed = end;
          } while (utterance.fed < to);
          if (final) {
            engine.setOwner(undefined);
            current.utterance = undefined;
            current.resumable = input.resumable ? [...(before ? [before] : []), utterance] : [];
          }
          return {
            text: heard.text,
            ...(heard.earlier !== undefined && { earlier: heard.earlier }),
            ...(heard.words && { words: heard.words }),
            ...(heard.evidence && { evidence: heard.evidence }),
            ...(heard.discarded && { discarded: true }),
          };
        }),
      );

    const close = Effect.fnUntraced(function* (id: string) {
      const phrase = phrases.get(id);
      if (!phrase) return;
      phrases.delete(id);
      yield* Scope.close(phrase.scope, Exit.void);
    });

    return VoiceMode.of({
      observeAvailability: engine.observeAvailability,
      observeSettings: () => SubscriptionRef.changes(settings),
      setSettings: ({ discardFilters, ...next }) =>
        Effect.suspend(() => {
          engine.setRecognition({
            settings: speechRecognitionSettings(normalizeSpeechInputPreferences(next.tuning)),
            discardFilters,
          });
          return SubscriptionRef.set(settings, next);
        }),
      listen,
      recognize: Effect.fn("VoiceMode.recognize")(function* (input) {
        const current = sounds.get(input.id);
        if (!current || input.to > current.received || input.start > input.to)
          return yield* incomplete();
        current.touchedAt = yield* Clock.currentTimeMillis;
        const key = `${input.utteranceId}:${input.to}:${input.final}:${!!input.flush}`;
        if (current.recognized?.key !== key) {
          const result = yield* Deferred.make<TimedTranscript, RecordedDictationError>();
          current.recognized = { key, result };
          // A lost connection must not stop the work: the page asks again for the same words.
          yield* words(current, input).pipe(
            // A crashed process starts over once, with the sound kept here.
            Effect.retry({ times: 1, while: (error) => error.code === "engine" }),
            Effect.tapError(() =>
              Effect.sync(() => {
                current.recognized = undefined;
                current.utterance = undefined;
              }),
            ),
            Effect.onExit((exit) => Deferred.done(result, exit)),
            Effect.forkIn(scope),
          );
        }
        return yield* Deferred.await(current.recognized!.result);
      }),
      speak: ({ id, from }, synthesize) =>
        Stream.unwrap(
          Effect.gen(function* () {
            // One voice speaks at a time, so what nobody listens to any more is over.
            for (const [other, { listeners }] of phrases)
              if (other !== id && !listeners) yield* close(other);
            let phrase = phrases.get(id);
            if (!phrase) {
              const audio = yield* PubSub.unbounded<
                Take.Take<SpeechOutputAudio, SpeechOutputError>
              >({
                replay: Number.MAX_SAFE_INTEGER,
              });
              phrase = { audio, scope: yield* Scope.fork(scope), listeners: 0 };
              phrases.set(id, phrase);
              yield* synthesize.pipe(
                Stream.runForEachArray((chunks) => PubSub.publish(audio, chunks)),
                Effect.exit,
                Effect.flatMap((exit) => PubSub.publish(audio, exit)),
                Effect.forkIn(phrase.scope),
              );
            }
            const current = phrase;
            yield* Effect.acquireRelease(
              Effect.sync(() => void (current.listeners += 1)),
              () =>
                Effect.gen(function* () {
                  current.listeners -= 1;
                  yield* Effect.sleep(ABANDON_PHRASE).pipe(
                    Effect.andThen(
                      Effect.suspend(() =>
                        current.listeners || phrases.get(id) !== current ? Effect.void : close(id),
                      ),
                    ),
                    Effect.forkIn(scope),
                  );
                }),
            );
            return Stream.fromPubSubTake(current.audio).pipe(
              Stream.drop(from),
              Stream.buffer({ capacity: PIECES_AT_ONCE }),
            );
          }),
        ),
    });
  }),
);
