import { Schema } from "effect";
import { SpeechOutputSpeed } from "./speech-output-speed";

export const LocalSpeechEngine = Schema.Literals(["phonon", "pocket-tts"]);
export type LocalSpeechEngine = typeof LocalSpeechEngine.Type;

/** Each engine ships with one voice. */
export const localSpeechEngines = {
  phonon: {
    name: "Phonon",
    modelId: "phonon-31m-en",
    voice: { id: "en_us_Everly", name: "Everly" },
  },
  "pocket-tts": {
    name: "Pocket TTS",
    modelId: "pocket-tts-coreml",
    voice: { id: "alba", name: "Alba" },
  },
} as const satisfies Record<
  LocalSpeechEngine,
  { name: string; modelId: string; voice: { id: string; name: string } }
>;

/** Native desktop authority; model bytes and installation selection live in desktop-private storage.
 * Download progress and availability are process-lifetime facts, not renderer preferences.
 */
export const LocalSpeechState = Schema.Struct({
  engineAvailable: Schema.Boolean,
  selected: Schema.Boolean,
  speed: SpeechOutputSpeed,
  /** The engines this Mac can run, best first. The first installed one speaks; downloads get the
   * first. Empty where local speech is unsupported. */
  models: Schema.Array(
    Schema.Struct({
      engine: LocalSpeechEngine,
      installed: Schema.Boolean,
      totalBytes: Schema.Number.check(Schema.isGreaterThanOrEqualTo(0)),
    }),
  ),
  /** The first model is being downloaded or, with all bytes there, loaded for the first time. */
  installing: Schema.Boolean,
  downloadedBytes: Schema.Number.check(Schema.isGreaterThanOrEqualTo(0)),
  message: Schema.optionalKey(Schema.String),
});
export interface LocalSpeechState extends Schema.Schema.Type<typeof LocalSpeechState> {}

/** The engine that speaks now, if one is installed. */
export const speakingEngine = (state: LocalSpeechState): LocalSpeechEngine | undefined =>
  state.models.find((model) => model.installed)?.engine;

export const SpeechOutputProvider = Schema.Literals(["elevenlabs", "local"]);
export type SpeechOutputProvider = Schema.Schema.Type<typeof SpeechOutputProvider>;
