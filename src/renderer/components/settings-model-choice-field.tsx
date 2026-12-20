import { useState } from "react";
import { observer } from "r-state-tree/react";
import {
  cakeChatModelSettingDefaults,
  type CakeChatModelSetting,
} from "../../contracts/cake-chats/cake-chat-preferences";
import { isRetiredModel, retiredModelName } from "../../contracts/model-presets/retired-model";
import {
  isCoordinatorSelection,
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
  inline = false,
}: {
  settings: SettingsStore;
  setting: CakeChatModelSetting;
  label: string;
  description: string;
  /** Compact label + select for banners; the description stays available as a tooltip. */
  inline?: boolean;
}) {
  const store = settings.cakeChat;
  const fallback: CakeModelChoice = cakeChatModelSettingDefaults[setting];
  const stored = store.preferences[setting] ?? fallback;
  const summary = setting === "summarizationModel";
  const { presets, defaultPresetId: defaultId } = summary
    ? settings.modelPresets.coordinatorCatalog
    : settings.modelPresets;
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
    stored.source === "model" &&
    (summary
      ? !isCoordinatorSelection(stored.model, settings.modelPresets)
      : catalog.integrations.unavailable(stored.model.integration, true))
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
  const showIntegration = !summary && catalog.integrations.hasCustom;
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
    <div
      className={
        inline
          ? "flex min-w-0 flex-wrap items-center gap-2 text-xs"
          : "flex items-center justify-between gap-4 px-3.5 py-2.5 text-sm max-[620px]:flex-col max-[620px]:items-stretch"
      }
      title={inline ? description : undefined}
    >
      {inline ? (
        <span className="font-medium text-foreground">{label}</span>
      ) : (
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <strong className="text-xs font-medium text-foreground">{label}</strong>
          <small className="text-xs text-muted-foreground">{description}</small>
        </span>
      )}
      <span
        className={
          inline
            ? "flex min-w-0 flex-wrap items-center gap-2"
            : "flex shrink-0 flex-col items-end gap-2"
        }
      >
        <Select
          aria-label={label}
          className={
            inline
              ? "h-7 w-72 max-w-full rounded-sm bg-background text-xs"
              : "h-8 w-64 rounded-sm text-xs max-[620px]:w-full"
          }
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
              {settings.modelPresets.presets.some((preset) => preset.id === missingPresetId)
                ? "Preset unavailable for permanent chats"
                : "Deleted preset"}
            </option>
          )}
          {unavailableModel && (
            <option value="unavailable-model" disabled>
              {summary
                ? "Model unavailable for permanent chats"
                : !catalog.integrations.loaded && !catalog.integrations.error
                  ? unavailableModel.modelId || "Specific model…"
                  : `${integrationName(catalog, unavailableModel.integration)} · ${unavailableModel.modelId || "Integration default"} (unavailable)`}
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
              if (!summary && !catalog.integrations.loaded) void catalog.integrations.load();
              loadOwner(owner);
            }}
            onOpenChange={(open) => {
              if (!open) setBrowsing(undefined);
            }}
            // Browsing an empty catalog does not apply the integration's default.
            integrationOptions={pluginGroups.length > 0}
            configureOptions={plugin}
            ownerLabel={showIntegration ? integrationName(catalog, owner) : undefined}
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
    </div>
  );
});
