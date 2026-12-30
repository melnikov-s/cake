import type { UtilityModel } from "../../contracts/application/application-data";
import type { ModelCatalogStore } from "./ModelCatalogStore";
import type { ModelPresetSettingsStore } from "./ModelPresetSettingsStore";

/** What a setting that chooses a model offers. */
export interface ModelChoiceOptions {
  readonly presets: ModelPresetSettingsStore;
  readonly catalog: ModelCatalogStore;
  readonly utility: UtilityModel | undefined;
}
