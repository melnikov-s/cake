import { createContext } from "r-state-tree";
import type { ModelPresetSettingsStore } from "../ModelPresetSettingsStore";

/** The default presets for new sessions, which a chat's model picker can change. */
export const PresetDefaultsContext = createContext<() => ModelPresetSettingsStore>();
