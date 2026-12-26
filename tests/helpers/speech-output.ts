import type {
  LocalSpeechEngine,
  LocalSpeechState,
} from "../../src/contracts/speech/local-speech-data";
import type { SpeechOutputSettings } from "../../src/contracts/speech/speech-output-data";

/** A Mac with macOS 15 or later, unless `engines` says otherwise. */
export const localSpeechState = ({
  engines = ["phonon", "pocket-tts"],
  installed = [],
  ...overrides
}: Partial<Omit<LocalSpeechState, "models">> & {
  engines?: readonly LocalSpeechEngine[];
  installed?: readonly LocalSpeechEngine[];
} = {}): LocalSpeechState => ({
  engineAvailable: true,
  selected: false,
  speed: 1,
  models: engines.map((engine) => ({
    engine,
    installed: installed.includes(engine),
    totalBytes: engine === "phonon" ? 134_393_711 : 369_779_063,
  })),
  installing: false,
  downloadedBytes: 0,
  ...overrides,
});

export const speechOutputSettings = (
  overrides: Partial<SpeechOutputSettings> = {},
): SpeechOutputSettings => ({
  provider: "elevenlabs",
  keyConfigured: false,
  modelId: "eleven_flash_v2_5",
  speed: 1,
  voices: [],
  localModel: localSpeechState({ selected: overrides.provider === "local" }),
  ...overrides,
});
