import type {
  SpeechDetectionAudio,
  SpeechDetectionThresholds,
  VoiceDetection,
} from "../../contracts/dictation/dictation-data";
import type { Client, ClientCommandOptions } from "../client/Client";
import { encodePcm, type Microphone, type MicrophoneCapture } from "./microphone";

const FRAME_SAMPLES = 4096;
const MAX_PENDING_SAMPLES = 128_000;

export interface SpeechCapture extends MicrophoneCapture {
  /** How much sound has arrived that `audio` did not get yet, in samples. */
  readonly unheard: number;
  /** Some of it is speech, and nobody knows yet whose. */
  readonly undecided: boolean;
  /** The sound that arrived and that `audio` did not get yet. It won't get it anymore. */
  takeUnheard(): readonly Float32Array[];
}

export class SpeechCaptureBacklogError extends Error {
  constructor(readonly queuedSeconds: number) {
    super("Dictation cannot keep up with microphone audio.");
  }
}

type Detect = (audio: SpeechDetectionAudio) => Promise<VoiceDetection>;

/** Finds the speech of the allowed voices in a microphone, or of everyone. */
export const speechDetector =
  (
    client: Pick<Client["dictation"], "detectSpeech" | "detectVoices">,
    thresholds: SpeechDetectionThresholds,
    voiceIds: readonly string[] | null,
    options?: ClientCommandOptions,
  ): Detect =>
  async (audio) =>
    voiceIds
      ? client.detectVoices({ ...audio, thresholds, voiceIds }, options)
      : {
          verdicts: [await client.detectSpeech({ ...audio, thresholds }, options)],
          others: 0,
          undecided: false,
        };

export interface SpeechCaptureEvents {
  /** One detector frame. With a check of voices it comes once the voice is known. */
  audio(samples: Float32Array, speech: boolean): void | Promise<void>;
  /** Somebody spoke who is not allowed. For `audio` that is no speech. */
  others(samples: number): void;
  /** Sound as it arrives, before anybody judged it. */
  delivered?(samples: Float32Array): void;
  failed(error: unknown): void;
  /** The microphone stopped by itself. */
  ended(): void;
}

/** The microphone of a desktop window, for dictation and voice mode: ordered native detection with
 * bounded, capture-local PCM buffering. Stores still own utterances, send policy and interruption
 * decisions. No audio is persisted.
 */
export async function openSpeechCapture(
  microphone: Microphone,
  detect: Detect,
  events: SpeechCaptureEvents,
  signal: AbortSignal,
  deviceId: string,
): Promise<SpeechCapture> {
  const captureId = crypto.randomUUID();
  let buffered = new Float32Array(0);
  const queue: Float32Array[] = [];
  let queuedSamples = 0;
  let detecting: Float32Array | undefined;
  /** Frames whose voice is not known yet, in order. */
  const waiting: Float32Array[] = [];
  let undecided = false;
  let pending: Promise<void> | undefined;
  let stopped = false;
  let capture: MicrophoneCapture | undefined;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    buffered = new Float32Array(0);
    queue.length = 0;
    queuedSamples = 0;
    waiting.length = 0;
    capture?.stop();
    signal.removeEventListener("abort", stop);
  };
  const pump = () => {
    if (pending || stopped || signal.aborted) return;
    pending = (async () => {
      while (queue.length && !stopped && !signal.aborted) {
        const samples = queue.shift();
        if (!samples) return;
        detecting = samples;
        const detected = await detect({ captureId, pcm: encodePcm([samples]) });
        if (stopped || signal.aborted) return;
        queuedSamples -= samples.length;
        detecting = undefined;
        waiting.push(samples);
        ({ undecided } = detected);
        if (detected.others) events.others(detected.others * samples.length);
        for (const speech of detected.verdicts) {
          const known = waiting.shift();
          if (known) await events.audio(known, speech);
          if (stopped || signal.aborted) return;
        }
      }
    })()
      .catch((error) => {
        if (!stopped && !signal.aborted) {
          stop();
          events.failed(error);
        }
      })
      .finally(() => {
        pending = undefined;
        if (queue.length) pump();
      });
  };
  const enqueue = (samples: Float32Array) => {
    queue.push(samples);
    queuedSamples += samples.length;
    if (queuedSamples > MAX_PENDING_SAMPLES) {
      const error = new SpeechCaptureBacklogError(queuedSamples / 16_000);
      stop();
      events.failed(error);
      return;
    }
    pump();
  };
  signal.addEventListener("abort", stop, { once: true });
  try {
    capture = await microphone.open(
      (samples) => {
        if (stopped || signal.aborted) return;
        events.delivered?.(samples);
        if (stopped || signal.aborted) return;
        const joined = new Float32Array(buffered.length + samples.length);
        joined.set(buffered);
        joined.set(samples, buffered.length);
        let offset = 0;
        while (joined.length - offset >= FRAME_SAMPLES && !stopped) {
          enqueue(joined.slice(offset, offset + FRAME_SAMPLES));
          offset += FRAME_SAMPLES;
        }
        if (!stopped) buffered = joined.slice(offset);
      },
      signal,
      deviceId,
      () => events.ended(),
    );
    if (signal.aborted || stopped) {
      if (stopped) capture.stop();
      else stop();
      signal.throwIfAborted();
      throw new Error("Speech capture stopped during startup");
    }
    return {
      stop,
      get unheard() {
        return waiting.reduce((sum, { length }) => sum + length, queuedSamples + buffered.length);
      },
      get undecided() {
        return undecided;
      },
      takeUnheard() {
        const unheard = [
          ...waiting.splice(0),
          ...(detecting ? [detecting] : []),
          ...queue,
          buffered,
        ];
        stop();
        return unheard.filter(({ length }) => length > 0);
      },
      async finish() {
        await capture?.finish();
        if (!stopped && buffered.length) {
          enqueue(buffered);
          buffered = new Float32Array(0);
        }
        while (pending) await pending;
        // No more sound comes that could tell whose voice it is. Recognition checks it again.
        while (waiting.length && !stopped && !signal.aborted)
          await events.audio(waiting.shift()!, undecided);
        stop();
      },
    };
  } catch (error) {
    stop();
    throw error;
  }
}
