import type { SpeechRecognitionSettings } from "../../contracts/dictation/dictation-data";

/** One frame of the detector. */
const FRAME_SAMPLES = 4_096;
/** How much new sound makes it worth reading everything again, about three times in two seconds. */
const BATCH_SAMPLES = 3 * FRAME_SAMPLES;

/** Whether to recognize an open utterance now. Its first words show as soon as they can. */
export const readyToRecognize = (samples: number, text: string) =>
  samples >= (text.trim() ? BATCH_SAMPLES : FRAME_SAMPLES);

/** Notices that somebody starts to talk, and keeps the sound from just before that. */
export class SpeechStart<Sound extends { readonly length: number }> {
  private kept: Sound[] = [];
  private speechSamples = 0;

  constructor(
    private readonly settings: Pick<SpeechRecognitionSettings, "prerollMs" | "minimumSpeechMs">,
  ) {}

  /** The beginning of the utterance, once there is enough speech for one. */
  add(sound: Sound, speech: boolean): readonly Sound[] | undefined {
    const { prerollMs, minimumSpeechMs } = this.settings;
    const limit = Math.max(
      prerollMs * 16,
      Math.ceil((minimumSpeechMs * 16) / FRAME_SAMPLES) * FRAME_SAMPLES,
    );
    this.kept.push(sound);
    while (this.kept.length > 1 && samplesIn(this.kept) > limit) this.kept.shift();
    this.speechSamples = speech ? this.speechSamples + sound.length : 0;
    if (this.speechSamples < minimumSpeechMs * 16) return undefined;
    return this.take();
  }
  /** The sound of somebody who began to talk just when the listening ended. */
  rest(): readonly Sound[] | undefined {
    return this.speechSamples ? this.take() : undefined;
  }
  private take() {
    this.speechSamples = 0;
    return this.kept.splice(0);
  }
}
export const samplesIn = (sound: readonly { readonly length: number }[]) =>
  sound.reduce((sum, { length }) => sum + length, 0);
