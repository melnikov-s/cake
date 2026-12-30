import type {
  LocalSpeechEngine,
  LocalSpeechState,
} from "../../src/contracts/speech/local-speech-data";
import type { SpeechOutputSettings } from "../../src/contracts/speech/speech-output-data";

const engines = {
  phonon: {
    totalBytes: 134_393_711,
    voice: "en_us_Everly",
    voices: [
      { id: "en_us_Everly", name: "Everly", group: "American", description: "Soft and relaxed" },
      { id: "en_gb_Maeve", name: "Maeve", group: "British", description: "Sparky and efficient" },
      {
        id: "characters_Master Aldric",
        name: "Master Aldric",
        group: "Characters",
        description: "Old British wizard",
      },
    ],
  },
  "pocket-tts": {
    totalBytes: 369_779_063,
    voice: "alba",
    voices: [{ id: "alba", name: "Alba", group: "Pocket TTS", description: "Female, English" }],
  },
};

/** A Mac with macOS 15 or later, unless `engine` says otherwise. Null can't speak. */
export const localSpeechState = ({
  engine = "phonon",
  installed = false,
  ...overrides
}: Partial<Omit<LocalSpeechState, "model">> & {
  engine?: LocalSpeechEngine | null;
  installed?: boolean;
} = {}): LocalSpeechState => ({
  engineAvailable: true,
  speed: 1,
  ...(engine && {
    model: { engine, installed, totalBytes: engines[engine].totalBytes },
    voice: engines[engine].voice,
  }),
  voices: engine ? engines[engine].voices : [],
  installing: false,
  downloadedBytes: 0,
  oldDownloads: [],
  ...overrides,
});

/** What Cake reports when Phonon is the voice. It is installed, unless `localModel` says otherwise. */
export const speechOutputSettings = (
  localModel = localSpeechState({ installed: true }),
): SpeechOutputSettings => ({
  modelId: "phonon-31m-en",
  voice: { id: "en_us_Everly", name: "Everly" },
  speed: localModel.speed,
  localModel,
  voices: { selected: null, voices: [] },
});
