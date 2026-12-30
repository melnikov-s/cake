import { Schema } from "effect";
import { SpeechOutputSpeed } from "./speech-output-speed";

export type LocalSpeechEngine = "phonon" | "pocket-tts";

export const localSpeechEngines = {
  phonon: {
    name: "Phonon",
    modelId: "phonon-31m-en",
    defaultVoice: "en_us_Everly",
  },
  "pocket-tts": {
    name: "Pocket TTS",
    modelId: "pocket-tts-coreml",
    defaultVoice: "alba",
  },
} as const satisfies Record<
  LocalSpeechEngine,
  { name: string; modelId: string; defaultVoice: string }
>;

const Bytes = Schema.Number.check(Schema.isGreaterThanOrEqualTo(0));

/** Native desktop authority; model bytes, voice and speaking speed live in desktop-private storage.
 * Download progress and availability are process-lifetime facts, not renderer preferences.
 */
export const LocalSpeechState = Schema.Struct({
  engineAvailable: Schema.Boolean,
  speed: SpeechOutputSpeed,
  /** The one engine that this Mac speaks with. Missing where local speech is unsupported. */
  model: Schema.optionalKey(
    Schema.Struct({
      engine: Schema.Literals(["phonon", "pocket-tts"]),
      installed: Schema.Boolean,
      totalBytes: Bytes,
    }),
  ),
  /** The chosen one of `voices`. */
  voice: Schema.optionalKey(Schema.String),
  /** The model's voices. Phonon has many: Cake downloads each small file when it is first used. */
  voices: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      name: Schema.String,
      group: Schema.String,
      description: Schema.String,
    }),
  ),
  /** The model is being downloaded or, with all bytes there, loaded for the first time. */
  installing: Schema.Boolean,
  downloadedBytes: Bytes,
  /** Models of engines that Cake no longer speaks with on this Mac. */
  oldDownloads: Schema.Array(Schema.Struct({ name: Schema.String, bytes: Bytes })),
  message: Schema.optionalKey(Schema.String),
});
export interface LocalSpeechState extends Schema.Schema.Type<typeof LocalSpeechState> {}
