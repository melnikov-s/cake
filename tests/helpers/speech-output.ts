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

/** What Cake reports when Phonon is the voice. It is installed, unless `localModel` says otherwise. */
export const speechOutputSettings = (
  localModel = localSpeechState({ installed: ["phonon"] }),
): SpeechOutputSettings => ({
  modelId: "phonon-31m-en",
  voice: { id: "en_us_Everly", name: "Everly" },
  speed: localModel.speed,
  localModel,
  voices: { selected: null, voices: [] },
});
