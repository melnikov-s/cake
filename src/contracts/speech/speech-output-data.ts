import { Schema } from "effect";
import { LocalSpeechState } from "./local-speech-data";
import { SpeechOutputSpeed } from "./speech-output-speed";

/** What speaks now, or will after a download. This computer has no voice without a `modelId`. */
export const SpeechOutputSettings = Schema.Struct({
  modelId: Schema.optionalKey(Schema.Literals(["phonon-31m-en", "pocket-tts-coreml"])),
  voice: Schema.optionalKey(Schema.Struct({ id: Schema.String, name: Schema.String })),
  speed: SpeechOutputSpeed,
  localModel: LocalSpeechState,
});
export interface SpeechOutputSettings extends Schema.Schema.Type<typeof SpeechOutputSettings> {}

/** One bounded plain-language phrase. No voice override or microphone audio. */
export const SpeechOutputRequest = Schema.Struct({
  text: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(2_000)),
});
export interface SpeechOutputRequest extends Schema.Schema.Type<typeof SpeechOutputRequest> {}

/** Ordered, bounded, mono signed 16-bit little-endian PCM. Never persisted.
 * Main aligns chunks to complete samples; renderer validates decoded size before scheduling.
 */
export const SpeechOutputAudio = Schema.Struct({
  encoding: Schema.Literal("pcm_s16le"),
  sampleRate: Schema.Literal(24_000),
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
