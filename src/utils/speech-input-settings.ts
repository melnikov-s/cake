import { Option, Schema } from "effect";
import {
  DictationDiscardFilter,
  DictationDiscardFilters,
} from "../contracts/dictation/discard-filters";
const readDiscardFilters = Schema.decodeUnknownOption(DictationDiscardFilters);
const readDiscardFilter = Schema.decodeUnknownOption(DictationDiscardFilter);
export function validDiscardFilter(filter: DictationDiscardFilter): boolean {
  return Option.isSome(readDiscardFilter(filter));
}
import {
  DictationVoiceIds,
  type SpeechRecognitionSettings,
} from "../contracts/dictation/dictation-data";

// Preference snapshot decoding stays outside ordinary renderer Stores.
const readVoiceIds = Schema.decodeUnknownOption(Schema.NullOr(DictationVoiceIds));
const readNumber = Schema.decodeUnknownOption(Schema.Finite);
const readBoolean = Schema.decodeUnknownOption(Schema.Boolean);
const readString = Schema.decodeUnknownOption(Schema.String);

export const speechInputControls = [
  {
    key: "speechStartThreshold",
    scope: "Dictation and voice mode",
    group: "Detection",
    label: "Speech detection sensitivity",
    min: 0.1,
    max: 0.95,
    step: 0.05,
    unit: "percent",
    description: "Raise it in noisy places. Lower it if quiet speech is missed.",
  },
  {
    key: "speechContinueThreshold",
    scope: "Dictation and voice mode",
    group: "Detection",
    label: "Speech continuation threshold",
    min: 0.05,
    max: 0.95,
    step: 0.05,
    unit: "percent",
    description:
      "A lower value keeps words together across short gaps. It cannot exceed the detection sensitivity.",
  },
  {
    key: "minimumSpeechMs",
    scope: "Dictation and voice mode",
    group: "Detection",
    label: "Minimum speech duration",
    min: 100,
    max: 1000,
    step: 50,
    unit: "ms",
    description: "A longer value ignores brief noises but may miss short replies.",
  },
  {
    key: "prerollMs",
    scope: "Dictation and voice mode",
    group: "Detection",
    label: "Audio lookback",
    min: 0,
    max: 1000,
    step: 50,
    unit: "ms",
    description: "Audio kept from before speech starts, so the first word is not cut off.",
  },
  {
    key: "sendPauseSeconds",
    scope: "Voice mode only",
    group: "Automatic send",
    label: "Pause before automatic send",
    min: 1,
    max: 10,
    step: 0.25,
    unit: "seconds",
    description: "Quiet time after recognized speech before Cake sends it.",
  },
  {
    key: "unfinishedWaitSeconds",
    scope: "Voice mode only",
    group: "Automatic send",
    label: "Longest wait for unfinished speech",
    min: 2,
    max: 30,
    step: 0.5,
    unit: "seconds",
    description:
      "Used only with an end-of-speech model (Settings → Models). Cake sends after this much quiet even if you don’t seem finished.",
  },
  {
    key: "countdownDelaySeconds",
    scope: "Voice mode only",
    group: "Automatic send",
    label: "Countdown display delay",
    min: 0,
    max: 5,
    step: 0.25,
    unit: "seconds",
    description:
      "How long a pause lasts before the countdown ring appears. It must be shorter than the pause before sending.",
  },
  {
    key: "maximumUtteranceSeconds",
    scope: "Dictation and voice mode",
    group: "Detection",
    label: "Maximum utterance length",
    min: 5,
    max: 60,
    step: 1,
    unit: "seconds",
    description:
      "Dictation continues in a new segment after this. Voice mode stops and waits for you to send.",
  },
  {
    key: "interruptionWords",
    scope: "Voice mode only",
    group: "Interruptions",
    label: "Words required to interrupt",
    min: 2,
    max: 10,
    step: 1,
    unit: "words",
    description: "More words make it less likely that a short acknowledgment stops a reply.",
  },
  {
    key: "interruptionWindowMs",
    scope: "Voice mode only",
    group: "Interruptions",
    label: "Interruption recognition window",
    min: 500,
    max: 8000,
    step: 250,
    unit: "ms",
    description: "Time to recognize those words. Unconfirmed speech is discarded.",
  },
] as const;

export type SpeechInputNumericSetting = (typeof speechInputControls)[number]["key"];
export type SpeechInputPreferences = Record<SpeechInputNumericSetting, number> & {
  shortCommands: boolean;
  dictationVoiceIds: readonly string[] | null;
  dictationVoiceSend: boolean;
  dictationSendPhrase: string;
  dictationDiscardFilters: ReadonlyArray<DictationDiscardFilter>;
};
export const defaultSpeechInputPreferences: SpeechInputPreferences = {
  speechStartThreshold: 0.6,
  speechContinueThreshold: 0.4,
  minimumSpeechMs: 200,
  prerollMs: 600,
  sendPauseSeconds: 3,
  unfinishedWaitSeconds: 5,
  countdownDelaySeconds: 1,
  maximumUtteranceSeconds: 30,
  interruptionWords: 4,
  interruptionWindowMs: 3000,
  shortCommands: true,
  dictationVoiceIds: null,
  dictationVoiceSend: false,
  dictationSendPhrase: "send it",
  dictationDiscardFilters: [],
};

/** Normalize window preferences without importing transport/Effect into Stores.
 * Bounds also protect restored snapshots; coupled dials remain internally valid. */
export function normalizeSpeechInputPreferences(
  input?: Partial<SpeechInputPreferences> & { dictationFirstSpeaker?: boolean },
): SpeechInputPreferences {
  const result = { ...defaultSpeechInputPreferences };
  for (const control of speechInputControls) {
    const value = Option.getOrElse(readNumber(input?.[control.key]), () => result[control.key]);
    const rounded = Math.round(value / control.step) * control.step;
    result[control.key] = Math.max(control.min, Math.min(control.max, Number(rounded.toFixed(3))));
  }
  result.shortCommands = Option.getOrElse(
    readBoolean(input?.shortCommands),
    () => result.shortCommands,
  );
  // Only fresh preferences have an implicit Everyone default. Missing or
  // malformed fields in restored preferences (including a legacy opt-in)
  // stay blocked unless the encrypted library supplies an explicit policy.
  result.dictationVoiceIds =
    input === undefined ? null : Option.getOrElse(readVoiceIds(input?.dictationVoiceIds), () => []);
  result.dictationVoiceSend = input?.dictationVoiceSend === true;
  result.dictationSendPhrase = Option.getOrElse(
    readString(input?.dictationSendPhrase),
    () => result.dictationSendPhrase,
  );
  result.dictationDiscardFilters = Option.getOrElse(
    readDiscardFilters(input?.dictationDiscardFilters),
    () => [],
  );
  result.speechContinueThreshold = Math.min(
    result.speechContinueThreshold,
    result.speechStartThreshold,
  );
  result.countdownDelaySeconds = Math.min(
    result.countdownDelaySeconds,
    result.sendPauseSeconds - 0.25,
  );
  return result;
}

/** Only shared recognition controls cross to native ASR; voice-only policy stays in the renderer. */
export function speechRecognitionSettings(
  preferences: SpeechInputPreferences,
): SpeechRecognitionSettings {
  return {
    thresholds: {
      start: preferences.speechStartThreshold,
      continuation: preferences.speechContinueThreshold,
    },
    minimumSpeechMs: preferences.minimumSpeechMs,
    prerollMs: preferences.prerollMs,
    maximumUtteranceSeconds: preferences.maximumUtteranceSeconds,
  };
}

export function formatSpeechInputSetting(key: SpeechInputNumericSetting, value: number): string {
  const control = speechInputControls.find((item) => item.key === key)!;
  if (control.unit === "percent") return `${Math.round(value * 100)}%`;
  if (control.unit === "ms") return `${value} ms`;
  if (control.unit === "words") return `${value} words`;
  return `${Number(value.toFixed(2))} s`;
}
