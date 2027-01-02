import type {
  DictationAudio,
  SpeechDetectionThresholds,
  TimedTranscript,
  VoiceDetection,
} from "../../contracts/dictation/dictation-data";
import type { Client, ClientCommandOptions } from "../client/Client";
import { encodePcm, type Microphone, type MicrophoneCapture } from "../dictation/microphone";
import { openSpeechCapture, speechDetector } from "../dictation/speech-capture";
import type { DictationStore } from "../stores/DictationStore";

/** Sound that is on its way to the Mac or there already, by its place in the stream. */
export interface StreamedSound {
  /** The microphone it comes from. */
  readonly source: unknown;
  readonly from: number;
  readonly length: number;
}
/** What a device heard: samples in a desktop window, a place in the stream in the browser app. */
export type HeardSound = Float32Array | StreamedSound;

export interface HearingEvents {
  /** Raw samples for the local peak measurement, before compression or detection. */
  delivered(samples: Float32Array): void;
  /** One detector frame. */
  audio(sound: HeardSound, speech: boolean): void;
  /** Somebody spoke whom the user did not allow. For `audio` that is no speech. */
  others(samples: number): void;
  /** Sound reached the page, before anybody judged it. */
  heard(samples: number, arrival: number): void;
  /** Loudness from 0 to 1. */
  level(level: number): void;
  failed(error: unknown): void;
  /** The microphone stopped by itself. */
  ended(): void;
}
export interface OpenHearing extends MicrophoneCapture {
  /** How much sound has arrived that `audio` did not get yet, in samples. */
  readonly unheard: number;
  /**
   * Ends the listening. Returns the sound that arrived and that `audio` did not get. With `rest` a
   * device may keep its microphone on and deaf until the next `open`, if its speaker needs that.
   */
  takeUnheard(rest?: boolean): readonly HeardSound[];
  /** Some of that sound is speech, and nobody knows yet whose. */
  readonly undecided: boolean;
  /** The `Hearing.voices` that it listens to. */
  readonly voices?: string;
}
export interface HearingRequest extends Pick<
  Required<DictationAudio>,
  "utteranceId" | "final" | "settings" | "discardFilters"
> {
  /** Decode all the sound so far before asking the end-of-speech model. */
  readonly flush?: boolean;
  /** See `DictationAudio`. Voice mode answers each utterance, so it never goes on from an earlier one. */
  readonly continues?: string;
  readonly resumable?: boolean;
  /** What is new since the last request for this utterance. */
  readonly sound: readonly HeardSound[];
  readonly wordTimes: boolean;
}

/** The ears of dictation and voice mode. Their rules are the same whoever listens. */
export interface Hearing {
  /** Gets ready to listen. It comes first of all, still in the user's tap. */
  prepare(options?: ClientCommandOptions): Promise<void>;
  open(
    events: HearingEvents,
    thresholds: SpeechDetectionThresholds,
    signal: AbortSignal,
  ): Promise<OpenHearing>;
  recognize(request: HearingRequest, options?: ClientCommandOptions): Promise<TimedTranscript>;
  release(): Promise<void>;
  /** Nothing more is recognized from what was heard so far, so the engine can drop it. */
  forget?(): void;
  /** Closes the microphone also if it rests. Without this, none ever does. */
  closeMicrophone?(): void;
  /**
   * Names the allowed voices of this window. An open microphone keeps those it began with, so voice
   * mode opens it again when this changes. Missing where the Mac follows the setting by itself.
   */
  readonly voices?: () => string;
  /** More unrecognized sound than this means that recognition cannot keep up. */
  readonly backlogSamples: number;
}

/** What the engine was prepared for. Without `voiceIds` it hears everyone. */
type Recognition = Awaited<ReturnType<DictationStore["prepareRecognition"]>>;
interface Prepared {
  readonly voices: string;
  readonly filter: Omit<Recognition, "settings">;
}

/** The ears of a desktop window. It can also judge sound that was kept since it was heard. */
export interface DesktopHearing extends Hearing {
  /** Starts a detector for the allowed voices. */
  detector(
    thresholds: SpeechDetectionThresholds,
  ): (samples: Float32Array) => Promise<VoiceDetection>;
}

/** A desktop window has the microphone, and the speech engine is on the same computer. */
export const desktopHearing = ({
  recognition,
  microphone,
  deviceId,
  prepare: prepareRecognition,
  allowedVoices,
}: {
  recognition: Pick<
    Client["dictation"],
    "release" | "transcribe" | "endRound" | "detectSpeech" | "detectVoices"
  >;
  microphone: Microphone;
  deviceId(): string;
  /** The model and the allowed voices, for dictation, recordings and voice mode alike. */
  prepare(signal?: AbortSignal): Promise<Recognition>;
  /** The latest setting. Null is everyone. */
  allowedVoices(): readonly string[] | null;
}): DesktopHearing => {
  const voices = () => JSON.stringify(allowedVoices());
  let prepared: Prepared;
  /** The engine holds sound of it. */
  let round: string | undefined;

  const prepare: Hearing["prepare"] = async (options) => {
    const { settings: _, ...filter } = await prepareRecognition(options?.signal);
    prepared = { voices: JSON.stringify(filter.voiceIds ?? null), filter };
  };
  return {
    backlogSamples: 128_000,
    voices,
    prepare,
    async open(events, thresholds, signal) {
      while (prepared.voices !== voices()) {
        await prepare({ signal });
        signal.throwIfAborted();
      }
      const { filter, voices: opened } = prepared;
      const level = levelMeter((value) => events.level(value));
      const capture = await openSpeechCapture(
        microphone,
        // An answer that comes late is discarded. Cancelling it would stop the shared engine.
        speechDetector(recognition, thresholds, filter.voiceIds ?? null),
        {
          audio: (samples, speech) => events.audio(samples, speech),
          others: (samples) => events.others(samples),
          failed: (error) => events.failed(error),
          ended: () => events.ended(),
          delivered(samples) {
            events.delivered(samples);
            events.heard(samples.length, performance.now());
            level(samples);
          },
        },
        signal,
        deviceId(),
      );
      return Object.assign(capture, { voices: opened });
    },
    detector(thresholds) {
      const detect = speechDetector(recognition, thresholds, prepared.filter.voiceIds ?? null);
      const captureId = crypto.randomUUID();
      return (samples) => detect({ captureId, pcm: encodePcm([samples]) });
    },
    release: () => recognition.release(),
    forget() {
      if (!round) return;
      // The warm engine stays, and nobody waits for it.
      void recognition.endRound({ speakerRoundId: round }).catch(() => undefined);
      round = undefined;
    },
    async recognize(
      { utteranceId, sound, final, flush, continues, resumable, settings, discardFilters },
      options,
    ) {
      const pcm = encodePcm(sound.filter((part) => part instanceof Float32Array));
      round = prepared.filter.speakerRoundId;
      return recognition.transcribe(
        {
          utteranceId,
          pcm,
          final,
          ...(flush && { flush }),
          ...(continues && { continues }),
          ...(resumable && { resumable }),
          settings,
          discardFilters,
          ...prepared.filter,
        },
        options,
      );
    },
  };
};

/** Sound arrives every 8 ms. About 20 times a second is enough to draw it. */
export function levelMeter(publish: (level: number) => void) {
  let energy = 0;
  let samples = 0;
  return (sound: Float32Array) => {
    for (const sample of sound)
      energy += Number.isFinite(sample) ? Math.min(1, sample * sample) : 0;
    samples += sound.length;
    if (samples < 800) return;
    publish(Math.min(1, Math.sqrt(energy / samples) * 8));
    energy = 0;
    samples = 0;
  };
}
