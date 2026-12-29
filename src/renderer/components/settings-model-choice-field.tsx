import { SettingsRow } from "./settings/settings-row";
import { useState } from "react";
import { observer } from "r-state-tree/react";
import {
  cakeChatModelSettingDefaults,
  type CakeChatModelSetting,
} from "../../contracts/cake-chats/cake-chat-preferences";
import { isRetiredModel, retiredModelName } from "../../contracts/model-presets/retired-model";
import {
  isPiSelection,
  type CakeModelChoice,
} from "../../contracts/model-presets/cake-model-selection";
import type { SettingsStore } from "../stores/SettingsStore";
import { IntegrationChoice } from "./integration-choice";
import { integrationName } from "./settings-model-eligibility";
import { ModelPicker } from "./model-picker";
import { Select } from "./ui/select";

const PRESET_PREFIX = "preset:";

/** Chooses one Cake Chat model setting: Inherit, Default preset, Utility, a preset, or a model. */
export const SettingsModelChoiceField = observer(function SettingsModelChoiceField({
  settings,
  setting,
  label,
  description,
}: {
  settings: SettingsStore;
  setting: CakeChatModelSetting;
  label: string;
  description: string;
}) {
  const store = settings.cakeChat;
  const fallback: CakeModelChoice = cakeChatModelSettingDefaults[setting];
  const stored = store.preferences[setting] ?? fallback;
  const { presets, defaultPresetId: defaultId } = settings.modelPresets;
  const catalog = settings.providers.catalog;
  const presetLabel = (preset: (typeof presets)[number]) => {
    if (isRetiredModel(preset)) return `${preset.name} — ${retiredModelName}`;
    if (isPiSelection(preset) || (!catalog.integrations.loaded && !catalog.integrations.error))
      return preset.name;
    const owner = integrationName(catalog, preset.integration);
    return `${preset.name} — ${owner}${catalog.integrations.unavailable(preset.integration, Boolean(catalog.integrations.error)) ? " (unavailable)" : ""}`;
  };
  const disabled = (preset?: (typeof presets)[number]) =>
    isRetiredModel(preset) || catalog.integrations.unavailable(preset?.integration, true);
  const defaultPreset = presets.find((preset) => preset.id === defaultId);
  const utility = settings.utilityModel.model;
  // "Specific model" needs a picked model before it can be saved.
  const [choosingModel, setChoosingModel] = useState(false);
  const unavailableModel =
    stored.source === "model" && catalog.integrations.unavailable(stored.model.integration, true)
      ? stored.model
      : undefined;
  const specific = stored.source === "model" && !unavailableModel ? stored.model : undefined;
  // Browsing another owner must not save a default or reuse matching IDs from the previous owner.
  const [browsing, setBrowsing] = useState<string>();
  const owner = browsing ?? specific?.integration ?? "pi";
  const plugin = owner !== "pi";
  const selected = (specific?.integration ?? "pi") === owner ? specific : undefined;
  const pluginGroups =
    plugin && catalog.integrations.available(owner) ? catalog.groupsFor(owner) : [];
  const showIntegration = catalog.integrations.hasCustom;
  const ownerLabel = showIntegration ? integrationName(catalog, owner) : undefined;
  const ownerIdentity = showIntegration ? catalog.integrations.identity(owner) : undefined;
  const loadOwner = (id: string) => {
    if (id === "pi") void catalog.coordinator.ensureLoaded();
    else void catalog.ensureLoaded();
  };
  const value = choosingModel
    ? "model"
    : stored.source === "preset"
      ? `${PRESET_PREFIX}${stored.presetId}`
      : unavailableModel
        ? "unavailable-model"
        : stored.source;
  const missingPresetId =
    stored.source === "preset" && !presets.some((preset) => preset.id === stored.presetId)
      ? stored.presetId
      : undefined;
  // One parenthetical per option, e.g. "Utility model (default, gpt-mini)".
  const optionLabel = (name: string, source: CakeModelChoice["source"], detail?: string) => {
    const notes = [source === fallback.source ? "default" : undefined, detail].filter(Boolean);
    return notes.length > 0 ? `${name} (${notes.join(", ")})` : name;
  };

  const choose = (next: string) => {
    setChoosingModel(false);
    if (next.startsWith(PRESET_PREFIX))
      return void store.setModelChoice(setting, {
        source: "preset",
        presetId: next.slice(PRESET_PREFIX.length),
      });
    switch (next) {
      case "default":
      case "inherit":
      case "utility":
        return void store.setModelChoice(setting, { source: next });
      case "model":
        if (!specific) setChoosingModel(true);
        return;
    }
  };

  return (
    <SettingsRow id={`setting-cake-chat-${setting}`} label={label} description={description}>
      {(field) => (
        <span className="flex shrink-0 flex-col items-end gap-2">
          <Select
            {...field}
            aria-label={label}
            value={value}
            onChange={(event) => choose(event.target.value)}
          >
            <option value="inherit">{optionLabel("Inherit chat model", "inherit")}</option>
            <option value="default" disabled={disabled(defaultPreset)}>
              {optionLabel(
                "Default preset",
                "default",
                isRetiredModel(defaultPreset)
                  ? retiredModelName
                  : defaultPreset && presetLabel(defaultPreset),
              )}
            </option>
            <option
              value="utility"
              disabled={isRetiredModel(utility) || (!utility && stored.source !== "utility")}
            >
              {optionLabel(
                "Utility model",
                "utility",
                isRetiredModel(utility) ? retiredModelName : (utility?.modelId ?? "not configured"),
              )}
            </option>
            {presets.length > 0 && (
              <optgroup label="Presets">
                {presets.map((preset) => (
                  <option
                    key={preset.id}
                    value={`${PRESET_PREFIX}${preset.id}`}
                    disabled={disabled(preset)}
                  >
                    {presetLabel(preset)}
                  </option>
                ))}
              </optgroup>
            )}
            {missingPresetId && (
              <option value={`${PRESET_PREFIX}${missingPresetId}`} disabled>
                Deleted preset
              </option>
            )}
            {unavailableModel && (
              <option value="unavailable-model" disabled>
                {!catalog.integrations.loaded && !catalog.integrations.error
                  ? unavailableModel.modelId || "Specific model…"
                  : `${integrationName(catalog, unavailableModel.integration)}, ${unavailableModel.modelId || "Integration default"} (unavailable)`}
              </option>
            )}
            <option value="model">Specific model…</option>
          </Select>
          {value === "model" && (
            <ModelPicker
              ariaLabel={`${label} configuration`}
              placeholder="Choose model"
              groups={() => (plugin ? pluginGroups : catalog.coordinatorModelsByProvider)}
              onOpen={() => {
                if (!catalog.integrations.loaded) void catalog.integrations.load();
                loadOwner(owner);
              }}
              onOpenChange={(open) => {
                if (!open) setBrowsing(undefined);
              }}
              // Browsing an empty catalog does not apply the integration's default.
              integrationOptions={pluginGroups.length > 0}
              ownerLabel={ownerLabel}
              ownerIdentity={ownerIdentity}
              facts={ownerIdentity && `Integration: ${ownerLabel}`}
              integrationChoice={(showModels) =>
                showIntegration && (
                  <IntegrationChoice
                    integrations={catalog.integrations}
                    value={owner}
                    onChange={(next) => {
                      showModels();
                      setBrowsing(next);
                      loadOwner(next);
                    }}
                  />
                )
              }
              error={
                plugin
                  ? (catalog.catalogs.find((info) => info.integration === owner)?.error ??
                    catalog.error?.message)
                  : catalog.coordinator.error?.message
              }
              value={selected}
              currentModelName={
                selected?.modelId || (selected && plugin ? "Integration default" : undefined)
              }
              onSelect={(model) => {
                setChoosingModel(false);
                void store.setModelChoice(setting, {
                  source: "model",
                  model: plugin ? { ...model, integration: owner } : model,
                });
              }}
            />
          )}
        </span>
      )}
    </SettingsRow>
  );
});
