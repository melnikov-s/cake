import type {
  SpeechRecognitionSettings,
  SpokenWord,
  TimedTranscript,
} from "../../contracts/dictation/dictation-data";
import { retimeWords } from "../screen-capture/capture-narration";
import type { HeardSound } from "./hearing";
import { readyToRecognize, samplesIn, SpeechStart } from "./speech-start";

/** The pause that ends a stretch of speech, as in the recognizer. */
export const PAUSE_SAMPLES = 1.5 * 16_000;

/** Speech between two pauses. */
interface Stretch<Sound> {
  readonly id: string;
  readonly first: Sound;
  /** What was not recognized yet. */
  sound: Sound[];
  samples: number;
  quietSamples: number;
  finished: boolean;
  text: string;
}
export interface Said {
  readonly text: string;
  /** Missing if the engine could not time some of them, or if nobody asked. */
  readonly words: readonly SpokenWord[] | undefined;
}
const nothing: Said = { text: "", words: [] };
const join = (...parts: readonly Said[]): Said => ({
  text: parts
    .map(({ text }) => text)
    .filter(Boolean)
    .join(" "),
  words: parts.every(({ words }) => words) ? parts.flatMap(({ words }) => words!) : undefined,
});
const revise = (said: Said, text: string): Said =>
  text === said.text
    ? said
    : { text, words: text ? said.words && retimeWords(said.words, text) : [] };

/**
 * Turns what was heard into one text, for speech that nobody answers: dictation and recordings. It
 * cuts at pauses, as voice mode does, and the words before a pause can still change after it.
 */
export class Stretches<Sound extends { readonly length: number } = HeardSound> {
  /** Without their final words, in order. Only the last one can still be open. */
  private stretches: Stretch<Sound>[] = [];
  private readonly start: SpeechStart<Sound>;
  /** What the recognizer no longer has, so it can't change any more. */
  private sealed: Said;
  /** What it may still revise. */
  private open = nothing;
  /** The newest finished stretch that had words. */
  private continues: string | undefined;

  constructor(
    private readonly props: {
      settings(): Pick<SpeechRecognitionSettings, "prerollMs" | "minimumSpeechMs">;
      recognize(request: {
        readonly utteranceId: string;
        readonly continues?: string;
        readonly resumable: true;
        readonly sound: readonly Sound[];
        readonly final: boolean;
      }): Promise<TimedTranscript>;
      /** Whether the words of this stretch are not meant for the text. */
      command?(stretch: Readonly<Stretch<Sound>>): boolean;
      /** Where a sound begins, in samples. Without it no word gets a time. */
      place?(sound: Sound): number;
      /** Cuts also without a pause after about this many samples. */
      readonly longest?: number;
      /** What another recognizer already made of the sound before. */
      readonly before?: Said;
    },
  ) {
    this.start = new SpeechStart(props.settings);
    this.sealed = props.before ?? nothing;
  }

  /** Everything that the finished stretches say. */
  get said() {
    return join(this.sealed, this.open);
  }
  /** Somebody is being heard, or their words are still missing. */
  get active() {
    return this.stretches.length > 0;
  }
  /** The one that somebody is in. */
  get current(): Readonly<Stretch<Sound>> | undefined {
    const last = this.stretches.at(-1);
    return last?.finished ? undefined : last;
  }
  /** Somebody is talking, maybe not long enough yet to count. */
  get speaking() {
    return this.current !== undefined || this.start.begun;
  }
  /** Samples that still have to be recognized. */
  get unrecognized() {
    return this.stretches.reduce((sum, { sound }) => sum + samplesIn(sound), 0);
  }
  /** The oldest sound that is needed again if the recognizer has to start over. */
  get needed(): Sound | undefined {
    return this.stretches[0]?.first ?? this.start.oldest;
  }

  /** One frame of the detector. */
  hear(sound: Sound, speech: boolean) {
    const { current: stretch } = this;
    if (!stretch) {
      const beginning = this.start.add(sound, speech);
      if (beginning) this.begin(beginning.sound);
      return;
    }
    const open = this.stretches.at(-1)!;
    open.sound.push(sound);
    open.samples += sound.length;
    open.quietSamples = speech ? 0 : open.quietSamples + sound.length;
    const { longest = Infinity } = this.props;
    open.finished =
      open.quietSamples >= PAUSE_SAMPLES || open.samples >= (speech ? longest * 1.2 : longest);
  }
  /** Nothing more is heard. */
  finish() {
    const open = this.stretches.at(-1);
    if (open && !open.finished) open.finished = true;
    else {
      const beginning = this.start.rest();
      if (beginning) this.begin(beginning.sound, true);
    }
  }
  /** Drops the sound that has no final words yet. */
  drop() {
    this.stretches = [];
    this.start.clear();
  }
  /** Begins another text. */
  clear() {
    this.drop();
    this.sealed = this.open = nothing;
    this.continues = undefined;
  }

  /** Recognizes more of the oldest stretch. Undefined if there is too little new sound. */
  async next() {
    for (;;) {
      const stretch = this.stretches[0];
      if (!stretch) return undefined;
      const final = stretch.finished;
      if (!final && !readyToRecognize(samplesIn(stretch.sound), !stretch.text)) return undefined;
      const heard = await this.props
        .recognize({
          utteranceId: stretch.id,
          ...(this.continues && { continues: this.continues }),
          resumable: true,
          sound: stretch.sound.splice(0),
          final,
        })
        .catch((error: unknown) => {
          if (this.stretches[0] === stretch) throw error;
        });
      // Something dropped it meanwhile.
      if (!heard || this.stretches[0] !== stretch) continue;
      return this.hears(stretch, heard, final);
    }
  }

  private begin(sound: readonly Sound[], finished = false) {
    this.stretches.push({
      id: crypto.randomUUID(),
      first: sound[0]!,
      sound: [...sound],
      samples: samplesIn(sound),
      quietSamples: 0,
      finished,
      text: "",
    });
  }
  private hears(stretch: Stretch<Sound>, heard: TimedTranscript, final: boolean) {
    stretch.text = heard.text.trim();
    const command = final && (this.props.command?.(stretch) ?? false);
    if (final) this.stretches.shift();
    // Without words of its own it was a noise, which says nothing about the words before it.
    if (!stretch.text || command) return { stretch, final, command, said: this.said };
    // Without an earlier text the recognizer began anew, so what it said before stays as it is.
    const [sealed, before] =
      heard.earlier === undefined
        ? [this.said, nothing]
        : [this.sealed, revise(this.open, heard.earlier.trim())];
    const open = join(before, { text: stretch.text, words: this.placed(stretch, heard.words) });
    if (final) {
      this.sealed = sealed;
      this.open = open;
      this.continues = stretch.id;
    }
    return { stretch, final, command, said: join(sealed, open) };
  }
  /** The engine counts from the beginning of the stretch. */
  private placed({ first }: Stretch<Sound>, words: TimedTranscript["words"]) {
    const start = this.props.place?.(first);
    if (start === undefined) return undefined;
    return words?.map(({ text, startMs, endMs }) => ({
      text,
      startMs: start / 16 + startMs,
      endMs: start / 16 + endMs,
    }));
  }
}
