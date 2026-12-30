import { useState } from "react";
import { observer } from "r-state-tree/react";
import { isRetiredModel, retiredModelName } from "../../contracts/model-presets/retired-model";
import {
  isPiSelection,
  type CakeModelChoice,
  type ExplicitCakeModelSelection,
} from "../../contracts/model-presets/cake-model-selection";
import type { ModelChoiceOptions } from "../stores/model-choice-options";
import { IntegrationChoice } from "./integration-choice";
import { integrationName } from "./settings-model-eligibility";
import { ModelPicker } from "./model-picker";
import { SettingsRow } from "./settings/settings-row";
import { Select } from "./ui/select";

const PRESET_PREFIX = "preset:";
const INHERITED = "inherited";

/** Chooses a model setting: Inherit, Default preset, Utility, a preset, or a model. */
export const SettingsModelChoiceField = observer(function SettingsModelChoiceField({
  id,
  options: { presets: presetSettings, catalog, utility },
  value: chosen,
  fallback,
  inherited,
  inheritsChat = false,
  label,
  description,
  disabled: fieldDisabled,
  onChange,
}: {
  id: string;
  options: ModelChoiceOptions;
  value: CakeModelChoice | undefined;
  /** What applies without a choice. */
  fallback: CakeModelChoice;
  /** The setting that `fallback` comes from. The user can return to it. */
  inherited?: string;
  /** Offers the model of the chat that uses this setting. */
  inheritsChat?: boolean;
  label: string;
  description: string;
  disabled?: boolean;
  /** Undefined returns to the inherited setting. */
  onChange: (choice: CakeModelChoice | undefined) => void;
}) {
  const stored = chosen ?? fallback;
  const inherits = inherited !== undefined && !chosen;
  const { presets, defaultPresetId: defaultId } = presetSettings;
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
  // "Specific model" needs a picked model before it can be saved.
  const [choosingModel, setChoosingModel] = useState(false);
  const unavailableModel =
    chosen?.source === "model" && catalog.integrations.unavailable(chosen.model.integration, true)
      ? chosen.model
      : undefined;
  const specific = chosen?.source === "model" && !unavailableModel ? chosen.model : undefined;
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
    : inherits
      ? INHERITED
      : stored.source === "preset"
        ? `${PRESET_PREFIX}${stored.presetId}`
        : unavailableModel
          ? "unavailable-model"
          : stored.source;
  const missingPresetId =
    chosen?.source === "preset" && !presets.some((preset) => preset.id === chosen.presetId)
      ? chosen.presetId
      : undefined;
  // One parenthetical per option, e.g. "Utility model (default, gpt-mini)".
  const optionLabel = (name: string, source: CakeModelChoice["source"], detail?: string) => {
    const isDefault = inherited === undefined && source === fallback.source;
    const notes = [isDefault ? "default" : undefined, detail].filter(Boolean);
    return notes.length > 0 ? `${name} (${notes.join(", ")})` : name;
  };

  const defaultDetail = isRetiredModel(defaultPreset)
    ? retiredModelName
    : defaultPreset && presetLabel(defaultPreset);
  const utilityDetail = isRetiredModel(utility)
    ? retiredModelName
    : (utility?.modelId ?? "not configured");
  const modelLabel = ({ integration, modelId }: ExplicitCakeModelSelection) =>
    isPiSelection({ integration })
      ? modelId
      : `${integrationName(catalog, integration)}, ${modelId || "Integration default"}`;
  // Short enough to be read in the closed control: only what runs in the end.
  const inheritedDetail = () => {
    switch (fallback.source) {
      case "inherit":
        return "Inherit chat model";
      case "default":
        return defaultDetail ?? "Default preset";
      case "utility":
        return utility?.modelId ?? "Utility model";
      case "preset": {
        const preset = presets.find((entry) => entry.id === fallback.presetId);
        return preset ? presetLabel(preset) : "Deleted preset";
      }
      case "model":
        return `${modelLabel(fallback.model)}${catalog.integrations.unavailable(fallback.model.integration) ? ", unavailable" : ""}`;
    }
  };

  const choose = (next: string) => {
    setChoosingModel(false);
    if (next === INHERITED) return onChange(undefined);
    if (next.startsWith(PRESET_PREFIX))
      return onChange({ source: "preset", presetId: next.slice(PRESET_PREFIX.length) });
    switch (next) {
      case "default":
      case "inherit":
      case "utility":
        return onChange({ source: next });
      case "model":
        if (!specific) setChoosingModel(true);
        return;
    }
  };

  return (
    <SettingsRow id={id} label={label} description={description}>
      {(field) => (
        <span className="flex min-w-0 max-w-full flex-col items-end gap-2">
          <Select
            {...field}
            aria-label={label}
            value={value}
            disabled={fieldDisabled}
            onChange={(event) => choose(event.target.value)}
          >
            {inherited !== undefined && (
              <option value={INHERITED}>{`${inherited} (${inheritedDetail()})`}</option>
            )}
            {inheritsChat && (
              <option value="inherit">{optionLabel("Inherit chat model", "inherit")}</option>
            )}
            <option value="default" disabled={disabled(defaultPreset)}>
              {optionLabel("Default preset", "default", defaultDetail)}
            </option>
            <option
              value="utility"
              disabled={isRetiredModel(utility) || (!utility && chosen?.source !== "utility")}
            >
              {optionLabel("Utility model", "utility", utilityDetail)}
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
                  : `${modelLabel(unavailableModel)} (unavailable)`}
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
                onChange({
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
