import { Schema } from "effect";
import { LocalSpeechState } from "./local-speech-data";
import { SpeechOutputSpeed } from "./speech-output-speed";

const Bytes = Schema.Number.check(Schema.isGreaterThanOrEqualTo(0));

/** Voices from integrations. Cake's own are in `localModel`. */
export const SpeechVoicesState = Schema.Struct({
  /** The user's choice among `voices`. Null is Cake's own voice, `localModel.voice`. A choice
   * that is not in `voices` stays until the user changes it, and nothing speaks instead. */
  selected: Schema.NullOr(Schema.String),
  voices: Schema.Array(
    Schema.Struct({
      /** `<integration>/<voice>` */
      id: Schema.String,
      name: Schema.String,
      integration: Schema.String,
      language: Schema.optionalKey(Schema.String),
      /** False until the user has downloaded it. */
      installed: Schema.Boolean,
      /** Only for voices that need a download. */
      totalBytes: Schema.optionalKey(Bytes),
      unavailable: Schema.optionalKey(Schema.String),
    }),
  ),
  downloading: Schema.optionalKey(Schema.Struct({ voice: Schema.String, downloadedBytes: Bytes })),
  message: Schema.optionalKey(Schema.String),
});
export interface SpeechVoicesState extends Schema.Schema.Type<typeof SpeechVoicesState> {}

/** Why the chosen voice can't speak now, or undefined if it can or is Cake's own. */
export const chosenVoiceProblem = ({ selected, voices }: SpeechVoicesState) => {
  if (selected === null) return undefined;
  const voice = voices.find(({ id }) => id === selected);
  if (!voice)
    return "The chosen voice is not available. Choose another one in Settings → Voice & Dictation.";
  if (voice.unavailable) return voice.unavailable;
  return voice.installed
    ? undefined
    : `Download ${voice.integration} in Settings → Voice & Dictation first.`;
};

/** What speaks now, or will after a download. This computer has no voice without a `modelId`. */
export const SpeechOutputSettings = Schema.Struct({
  /** Cake's own model, or the ID of a voice from `voices`. */
  modelId: Schema.optionalKey(Schema.String),
  voice: Schema.optionalKey(Schema.Struct({ id: Schema.String, name: Schema.String })),
  speed: SpeechOutputSpeed,
  localModel: LocalSpeechState,
  voices: SpeechVoicesState,
});
export interface SpeechOutputSettings extends Schema.Schema.Type<typeof SpeechOutputSettings> {}

/** One bounded plain-language phrase. No microphone audio. */
export const SpeechOutputRequest = Schema.Struct({
  text: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(2_000)),
  /** Only to hear a voice before choosing it. */
  voice: Schema.optionalKey(Schema.String),
});
export interface SpeechOutputRequest extends Schema.Schema.Type<typeof SpeechOutputRequest> {}

/** Ordered, bounded, mono signed 16-bit little-endian PCM. Never persisted.
 * Main aligns chunks to complete samples; renderer validates decoded size before scheduling.
 */
export const SpeechOutputAudio = Schema.Struct({
  encoding: Schema.Literal("pcm_s16le"),
  sampleRate: Schema.Int.check(Schema.isBetween({ minimum: 8_000, maximum: 96_000 })),
  pcm: Schema.String.check(
    Schema.isMinLength(4),
    Schema.isMaxLength(87_384),
    Schema.isPattern(/^[A-Za-z0-9+/]*={0,2}$/),
  ),
});
export interface SpeechOutputAudio extends Schema.Schema.Type<typeof SpeechOutputAudio> {}

export class SpeechOutputError extends Schema.TaggedError<SpeechOutputError>()(
  "SpeechOutputError",
  {
    kind: Schema.Literals(["not-configured", "provider", "storage"]),
    message: Schema.String,
  },
) {}
