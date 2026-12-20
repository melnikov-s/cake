import { useState } from "react";
import { observer } from "r-state-tree/react";
import {
  cakeChatModelSettingDefaults,
  type CakeChatModelSetting,
} from "../../contracts/cake-chats/cake-chat-preferences";
import { isRetiredModel, retiredModelName } from "../../contracts/model-presets/retired-model";
import type { CakeModelChoice } from "../../contracts/model-presets/cake-model-selection";
import type { SettingsStore } from "../stores/SettingsStore";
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
  const presets = settings.modelPresets.piPresets;
  const defaultId =
    setting === "summarizationModel"
      ? settings.modelPresets.coordinatorCatalog.defaultPresetId
      : settings.modelPresets.defaultPresetId;
  const defaultPreset = presets.find((preset) => preset.id === defaultId);
  const utility = settings.utilityModel.model;
  // "Specific model" needs a picked model before it can be saved.
  const [choosingModel, setChoosingModel] = useState(false);
  const value = choosingModel
    ? "model"
    : stored.source === "preset"
      ? `${PRESET_PREFIX}${stored.presetId}`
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
        if (stored.source !== "model") setChoosingModel(true);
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
          <option value="default" disabled={isRetiredModel(defaultPreset)}>
            {optionLabel(
              "Default preset",
              "default",
              isRetiredModel(defaultPreset) ? retiredModelName : defaultPreset?.name,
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
                  disabled={isRetiredModel(preset)}
                >
                  {isRetiredModel(preset) ? `${preset.name} — ${retiredModelName}` : preset.name}
                </option>
              ))}
            </optgroup>
          )}
          {missingPresetId && (
            <option value={`${PRESET_PREFIX}${missingPresetId}`}>Deleted preset</option>
          )}
          <option value="model">Specific model…</option>
        </Select>
        {value === "model" && (
          <ModelPicker
            ariaLabel={`${label} configuration`}
            placeholder="Choose model"
            groups={() => settings.providers.catalog.coordinatorModelsByProvider}
            onOpen={() => void settings.providers.catalog.coordinator.ensureLoaded()}
            error={settings.providers.catalog.coordinator.error?.message}
            value={stored.source === "model" ? stored.model : undefined}
            currentModelName={stored.source === "model" ? stored.model.modelId : undefined}
            onSelect={(model) => {
              setChoosingModel(false);
              void store.setModelChoice(setting, { source: "model", model });
            }}
          />
        )}
      </span>
    </div>
  );
});
