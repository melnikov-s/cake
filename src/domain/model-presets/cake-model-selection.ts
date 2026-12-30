import { Predicate } from "effect";
import { isRetiredModel, retiredModelMessage } from "../../contracts/model-presets/retired-model";
import {
  cakeDefaultModelConfiguration,
  modelPresetConfiguration,
  missingCakeDefaultModel,
} from "../../contracts/model-presets/cake-model-selection";
import type {
  CakeModelSelection,
  ExplicitCakeModelSelection,
  ModelReferenceSelection,
  CakeModelLaunch,
  CakeModelPresetCatalog,
  CakeModelChoice,
} from "../../contracts/model-presets/cake-model-selection";
import type { ApplicationState } from "../../contracts/application/application-data";
import { defaultPresetOrder } from "../../contracts/model-presets/default-presets";
import { cakeChatModelSettingDefaults } from "../../contracts/cake-chats/cake-chat-preferences";

/** Snapshots the application's model configuration for execution-time resolution. */
export const cakeModelCatalog = (
  state: Pick<
    ApplicationState,
    | "modelPresets"
    | "defaultModelPresetId"
    | "temporaryModelDefaults"
    | "utilityModel"
    | "cakeChatPreferences"
  >,
  now = Date.now(),
): CakeModelPresetCatalog => {
  const order = defaultPresetOrder(
    {
      defaultPresetId: state.defaultModelPresetId,
      temporaryDefaults: state.temporaryModelDefaults,
    },
    now,
  );
  return {
    presets: state.modelPresets.map((preset) => ({ ...preset })),
    defaultPresetId: order[0],
    ...(order.length > 1 ? { defaultPresetOrder: order } : null),
    utilityModel: state.utilityModel,
    subagentDefaultModel: state.cakeChatPreferences?.subagentDefaultModel,
  };
};

const DEFAULT: CakeModelChoice = { source: "default" };

/** Why this choice cannot be saved. What it names can still become unavailable afterwards. */
export const modelChoiceProblem = (
  choice: CakeModelChoice,
  state: Pick<ApplicationState, "modelPresets" | "defaultModelPresetId" | "utilityModel">,
): string | undefined => {
  const preset = (id: string | undefined) => state.modelPresets.find((entry) => entry.id === id);
  switch (choice.source) {
    case "inherit":
      return undefined;
    case "model":
      return isRetiredModel(choice.model) ? retiredModelMessage : undefined;
    case "utility":
      return isRetiredModel(state.utilityModel) ? retiredModelMessage : undefined;
    case "default":
      return isRetiredModel(preset(state.defaultModelPresetId)) ? retiredModelMessage : undefined;
    case "preset": {
      const chosen = preset(choice.presetId);
      if (!chosen) return `Unknown preset ${choice.presetId}; use an ID from settings.models.get.`;
      return isRetiredModel(chosen) ? retiredModelMessage : undefined;
    }
  }
};

function requireActiveSelection(selection: ExplicitCakeModelSelection) {
  if (isRetiredModel(selection)) throw new Error(retiredModelMessage);
  return selection;
}

/** Drops what a reference only displays, and puts back the credentials that its text left out. */
function referencedSelection(
  {
    presetName: _preset,
    integrationName: _name,
    withheldOptions,
    ...exact
  }: ModelReferenceSelection,
  catalog: CakeModelPresetCatalog,
): ExplicitCakeModelSelection {
  if (!withheldOptions?.length) return exact;
  const preset = catalog.presets.find((entry) => entry.id === exact.preset?.id);
  const saved = preset?.integration === exact.integration ? (preset?.options ?? {}) : {};
  // Running without the credential could use another account, so this is never optional.
  const missing = withheldOptions.filter((id) => !(id in saved));
  if (missing.length)
    throw new Error(
      `This model reference relies on ${missing.join(", ")} from a preset that has since changed or been removed. Choose the model again.`,
    );
  const restored = Object.fromEntries(withheldOptions.map((id) => [id, saved[id] ?? null]));
  return { ...exact, options: { ...exact.options, ...restored } };
}

/**
 * Resolves one snapshot of Cake-owned preset configuration at operation execution time.
 *
 * An explicit selection is always honored exactly. An omitted selection on a `session` launch
 * uses the configured default preset, falling back to `caller` (the calling session's current
 * settings) only when no default preset is configured. On a `subagent` launch it follows the
 * catalog's Subagent default model setting (see {@link CakeModelChoice}), which only Cake
 * Chat composition requests; Project Session subagents resolve as `session` launches.
 */
export function resolveCakeModelSelection(
  selection: CakeModelSelection | undefined,
  catalog: CakeModelPresetCatalog,
  caller?: ExplicitCakeModelSelection,
  launch: CakeModelLaunch = "session",
): ExplicitCakeModelSelection {
  if (selection === undefined)
    return resolveCakeModelChoice(
      launch === "subagent"
        ? (catalog.subagentDefaultModel ?? cakeChatModelSettingDefaults.subagentDefaultModel)
        : DEFAULT,
      catalog,
      caller,
    );
  if (!Predicate.isString(selection))
    return requireActiveSelection(referencedSelection(selection, catalog));

  const matches = catalog.presets.filter((preset) => preset.name === selection);
  if (matches.length === 0)
    throw new Error(
      `Unknown model preset "${selection}". Call models.list to see configured presets.`,
    );
  if (matches.length > 1)
    throw new Error(`Model preset name "${selection}" is ambiguous. Rename the duplicate presets.`);
  return requireActiveSelection(modelPresetConfiguration(matches[0]!));
}

/**
 * Resolves one Cake Chat model choice. Default and Inherit fall back to each other when their
 * primary source is unavailable; a missing utility model or deleted preset fails instead of
 * substituting another model.
 */
export function resolveCakeModelChoice(
  source: CakeModelChoice,
  catalog: CakeModelPresetCatalog,
  caller: ExplicitCakeModelSelection | undefined,
  /** Where the user changes this choice. */
  place = "Settings → Cake Chat",
): ExplicitCakeModelSelection {
  const findPreset = (id: string | undefined) => catalog.presets.find((preset) => preset.id === id);
  switch (source.source) {
    case "model":
      return requireActiveSelection({ ...source.model });
    case "utility": {
      const utility = catalog.utilityModel;
      if (!utility)
        throw new Error(
          "The chosen model is the utility model, but no utility model is configured. Configure one in Settings or choose another model.",
        );
      return requireActiveSelection({ ...utility, fastMode: false });
    }
    case "preset": {
      const preset = findPreset(source.presetId);
      if (!preset)
        throw new Error(
          `The chosen model preset no longer exists. Choose another model in ${place}.`,
        );
      return requireActiveSelection(modelPresetConfiguration(preset));
    }
    case "default":
    case "inherit": {
      const defaultConfiguration = cakeDefaultModelConfiguration(catalog);
      const callerConfiguration = caller ? { ...caller } : undefined;
      const resolved =
        source.source === "inherit"
          ? (callerConfiguration ?? defaultConfiguration)
          : (defaultConfiguration ?? callerConfiguration);
      if (!resolved) throw new Error(missingCakeDefaultModel);
      return requireActiveSelection(resolved);
    }
  }
}
