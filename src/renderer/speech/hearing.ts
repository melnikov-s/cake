import type {
  SpeechDetectionThresholds,
  SpeechRecognitionSettings,
  TimedTranscript,
} from "../../contracts/dictation/dictation-data";
import type { Client, ClientCommandOptions } from "../client/Client";
import { encodePcm, type Microphone, type MicrophoneCapture } from "../dictation/microphone";
import { openSpeechCapture } from "../dictation/speech-capture";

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
}
interface HearingRequest {
  readonly utteranceId: string;
  /** What is new since the last request for this utterance. */
  readonly sound: readonly HeardSound[];
  readonly final: boolean;
  /** Decode all the sound so far before asking the end-of-speech model. */
  readonly flush?: boolean;
  readonly settings: SpeechRecognitionSettings;
  readonly wordTimes: boolean;
}

/** The ears of voice mode. The rules of a conversation are the same for all of them. */
export interface Hearing {
  /** Gets ready to listen. Voice mode calls it first of all, still in the user's tap. */
  prepare(options?: ClientCommandOptions): Promise<void>;
  open(
    events: HearingEvents,
    thresholds: SpeechDetectionThresholds,
    signal: AbortSignal,
  ): Promise<OpenHearing>;
  recognize(request: HearingRequest, options?: ClientCommandOptions): Promise<TimedTranscript>;
  release(): Promise<void>;
  /** Closes the microphone also if it rests. Without this, none ever does. */
  closeMicrophone?(): void;
  /** More unrecognized sound than this means that recognition cannot keep up. */
  readonly backlogSamples: number;
}

/** A desktop window has the microphone, and the speech engine is on the same computer. */
export const desktopHearing = ({
  recognition,
  microphone,
  deviceId,
}: {
  recognition: Pick<
    Client["dictation"],
    "prepare" | "release" | "transcribeWords" | "detectSpeech"
  >;
  microphone: Microphone;
  deviceId(): string;
}): Hearing => ({
  backlogSamples: 128_000,
  prepare: (options) => recognition.prepare(options),
  release: () => recognition.release(),
  open: (events, thresholds, signal) =>
    openSpeechCapture(
      microphone,
      // An answer that comes late is discarded. Cancelling it would stop the shared engine.
      (audio) => recognition.detectSpeech({ ...audio, thresholds }),
      (samples, speech) => events.audio(samples, speech),
      (error) => events.failed(error),
      signal,
      deviceId(),
      () => events.ended(),
      (samples) => {
        events.delivered(samples);
        events.heard(samples.length, performance.now());
        const energy = samples.reduce((sum, sample) => sum + sample * sample, 0);
        events.level(Math.min(1, Math.sqrt(energy / samples.length) * 8));
      },
    ),
  async recognize({ utteranceId, sound, final, flush, settings }, options) {
    const pcm = encodePcm(sound.filter((part) => part instanceof Float32Array));
    return recognition.transcribeWords(
      { utteranceId, pcm, final, ...(flush && { flush }), settings, evidence: true },
      options,
    );
  },
});
