import { Schema } from "effect";

export const SettingsPageId = Schema.Literals([
  "cake-chat",
  "mcp",
  "widget-packages",
  "models",
  "integrations",
  "providers",
  "images",
  "classifiers",
  "agent",
  "runtime",
  "network",
  "labels",
  "prompts",
  "appearance",
  "hotkeys",
  "voice",
  "screen-capture",
  "resources",
  "browser",
]);
export type SettingsPageId = typeof SettingsPageId.Type;

/** Stable agent-facing setting identities, independent of labels and DOM structure.
 * Add further destinations alongside their UI and tool contracts, not arbitrary selectors. */
export const settingsDestinations = {
  "dictation.enabled": { page: "voice", targetId: "dictation-title" },
  "prompts.postProcessOnSend": { page: "prompts", targetId: "setting-post-process-prompts" },
  "dictation.textProcessingMode": { page: "voice", targetId: "setting-text-processing" },
  "dictation.cleanupMinimumCharacters": {
    page: "voice",
    targetId: "setting-cleanup-minimum-characters",
  },
  "dictation.voices": { page: "voice", targetId: "setting-dictation-voices" },
  "dictation.voiceSubmit": { page: "voice", targetId: "setting-dictation-voice-submit" },
  "dictation.submitPhrase": { page: "voice", targetId: "setting-dictation-voice-submit" },
  "dictation.discardFilters": { page: "voice", targetId: "setting-dictation-discard-filters" },
  "dictation.vocabulary": { page: "voice", targetId: "setting-dictation-vocabulary" },
  "speechInput.detection": { page: "voice", targetId: "voice-speechStartThreshold" },
  "speechInput.interruptions": { page: "voice", targetId: "setting-voice-interruptions" },
  "speechInput.advanced": { page: "voice", targetId: "advanced-voice-title" },
  "resources.alerts": { page: "resources", targetId: "setting-resource-alerts" },
  "resources.memory": { page: "resources", targetId: "memory-use-title" },
  "resources.cpu": { page: "resources", targetId: "cpu-use-title" },
  "resources.incidents": { page: "resources", targetId: "resource-incidents-title" },
  "resources.diskWrites": { page: "resources", targetId: "disk-writes-title" },
  "resources.network": { page: "resources", targetId: "network-use-title" },
  "resources.helpers": { page: "resources", targetId: "helper-processes-title" },
  "resources.freezes": { page: "resources", targetId: "freezes-title" },
} as const satisfies Record<string, { page: SettingsPageId; targetId: string }>;

export const SettingsOpenInput = Schema.Union([
  Schema.Struct({ page: SettingsPageId }),
  Schema.Struct({
    setting: Schema.Literals(
      // SAFETY: keys come only from the closed, locally declared destination map above.
      Object.keys(settingsDestinations) as Array<keyof typeof settingsDestinations>,
    ),
  }),
]);
