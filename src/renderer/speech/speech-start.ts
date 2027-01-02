import { observable } from "r-state-tree";
import type { SpeechRecognitionSettings } from "../../contracts/dictation/dictation-data";

/** One frame of the detector. */
const FRAME_SAMPLES = 4_096;
/** How much new sound makes it worth reading everything again, about four times in three seconds. */
const BATCH_SAMPLES = 3 * FRAME_SAMPLES;

/** Whether to recognize an open utterance now. `early`: a single word is worth showing. */
export const readyToRecognize = (samples: number, early: boolean) =>
  samples >= (early ? FRAME_SAMPLES : BATCH_SAMPLES);

export const samplesIn = (sound: readonly { readonly length: number }[]) =>
  sound.reduce((sum, { length }) => sum + length, 0);

interface Beginning<Sound> {
  readonly sound: readonly Sound[];
  /** How much of its end is speech. */
  readonly speechSamples: number;
}

/** Notices that somebody starts to talk, and keeps the sound from just before that. */
export class SpeechStart<Sound extends { readonly length: number }> {
  private kept: readonly Sound[] = [];
  private readonly speech = observable({ samples: 0 });

  constructor(
    private readonly settings: () => Pick<
      SpeechRecognitionSettings,
      "prerollMs" | "minimumSpeechMs"
    >,
  ) {}

  /** Somebody talks, but not long enough yet to count. */
  get begun() {
    return this.speech.samples > 0;
  }
  get oldest(): Sound | undefined {
    return this.kept[0];
  }
  /** The beginning of the utterance, once there is enough speech for one. */
  add(sound: Sound, speech: boolean): Beginning<Sound> | undefined {
    const { prerollMs, minimumSpeechMs } = this.settings();
    this.keep([sound]);
    const limit = Math.max(
      prerollMs * 16,
      Math.ceil((minimumSpeechMs * 16) / FRAME_SAMPLES) * FRAME_SAMPLES,
    );
    while (this.kept.length > 1 && samplesIn(this.kept) > limit) this.kept = this.kept.slice(1);
    this.speech.samples = speech ? this.speech.samples + sound.length : 0;
    return this.speech.samples >= minimumSpeechMs * 16 ? this.take() : undefined;
  }
  /** The sound of somebody who began to talk just when the listening ended. */
  rest(): Beginning<Sound> | undefined {
    return this.begun ? this.take() : undefined;
  }
  /** Sound from before the speech that comes next. */
  keep(sound: readonly Sound[]) {
    this.kept = [...this.kept, ...sound];
  }
  clear() {
    this.kept = [];
    this.speech.samples = 0;
  }
  private take(): Beginning<Sound> {
    const beginning = { sound: this.kept, speechSamples: this.speech.samples };
    this.clear();
    return beginning;
  }
}
