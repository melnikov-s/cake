import { randomUUID } from "node:crypto";
import { Clock, Deferred, Effect, Layer, Option, Schedule, Scope } from "effect";
import type {
  SpeechRecognitionSettings,
  TimedTranscript,
} from "../../contracts/dictation/dictation-data";
import { framePackets, unframePackets } from "../../contracts/dictation/opus-packets";
import {
  MAX_APPENDED_PACKETS,
  MAX_RECORDED_PACKETS,
  RECORDED_PACKET_MS,
  RecordedDictationError,
  type AppendRecording,
} from "../../contracts/dictation/recorded-dictation";
import type { SpeechEngine } from "./Dictation";
import { engineError, PageSpeechEngine, type AllowedVoices } from "./PageSpeechEngine";
import { RecordedDictation } from "./RecordedDictation";

/** A page that lost its connection keeps its audio, so forgetting a recording here loses nothing. */
const FORGET_RECORDING_MS = 15 * 60_000;
const MAX_RECORDINGS = 8;
/** How long a page waits for one answer. Short enough that it can tell a slow Mac from a lost one. */
const FINISH_ANSWER_MS = 3_000;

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
  readonly settings: SpeechRecognitionSettings;
  readonly voices: AllowedVoices;
  fed: number;
}

const incomplete = () =>
  new RecordedDictationError({
    code: "incomplete",
    message: "Cake on your Mac no longer has the whole recording.",
  });

export const RecordedDictationLive = Layer.effect(
  RecordedDictation,
  Effect.gen(function* () {
    const engine = yield* PageSpeechEngine;
    const scope = yield* Scope.Scope;
    const recordings = new Map<string, Recording>();
    let current: Progress | undefined;
    /** Nothing once the process forgot it, for example because voice mode used it since. */
    const progressNow = () => (current && engine.owner() === current ? current : undefined);
    const setProgress = (next: Progress | undefined) => {
      if (!next && !progressNow()) return;
      current = next;
      engine.setOwner(next);
    };

    /** Recognizes everything the recording holds, and closes the text if it is complete. */
    const recognize = (recording: Recording, complete: boolean, wordTimes = false) =>
      engine.use(
        Effect.fn("RecordedDictation.recognize")(function* (open) {
          // The person decides whether to wait that long again.
          if (complete && recording.loadFailure) {
            const failure = recording.loadFailure;
            recording.loadFailure = undefined;
            return yield* failure;
          }
          // While somebody talks, a second recording waits instead of making both start over.
          if (!complete && engine.owner() && progressNow()?.recording !== recording)
            return { text: "" };
          const { process, vocabulary, allowedVoices } = yield* open();
          const voices = yield* allowedVoices();
          let progress = progressNow();
          if (progress?.recording !== recording || progress.voices !== voices) {
            const settings = engine.recognition();
            progress = {
              recording,
              utteranceId: randomUUID(),
              vocabulary,
              settings,
              voices,
              fed: 0,
            };
            setProgress(progress);
          }
          let heard: TimedTranscript = { text: "" };
          let final = false;
          while (!final && recordings.get(recording.id) === recording) {
            const batch = recording.packets.slice(
              progress.fed,
              progress.fed + MAX_APPENDED_PACKETS,
            );
            final = complete && progress.fed + batch.length === recording.packets.length;
            if (!batch.length && !final) break;
            const { utteranceId, vocabulary: words, settings } = progress;
            heard = yield* Effect.tryPromise({
              try: () =>
                process.transcribe(
                  {
                    utteranceId,
                    opus: Buffer.from(framePackets(batch)).toString("base64"),
                    final,
                    settings,
                    ...(voices && { speakerRoundId: utteranceId }),
                  },
                  words,
                  // Every answer replaces the last one, so only the last one needs them.
                  final && wordTimes,
                ),
              catch: engineError,
            });
            progress.fed += batch.length;
          }
          if (final || recordings.get(recording.id) !== recording) setProgress(undefined);
          // Forgotten on the way: part of the text must not pass for all of it.
          if (complete && !final) return yield* incomplete();
          const { text, words } = heard;
          return { text, ...(words && { words }) };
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
      if (progressNow()?.recording === recording) setProgress(undefined);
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
      observeAvailability: engine.observeAvailability,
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
        return { waitingFor: engine.ready() ? "words" : "model" };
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
