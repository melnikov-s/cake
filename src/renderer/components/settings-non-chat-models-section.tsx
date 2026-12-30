import { SettingsGroup, SettingsSection } from "./settings/settings-section";
import { SettingsRow } from "./settings/settings-row";
import { observer } from "r-state-tree/react";
import type {
  NonChatModelReference,
  NonChatModelType,
} from "../../contracts/models/non-chat-model-data";
import type { NonChatModelSettingsStore } from "../stores/NonChatModelSettingsStore";
import type { ProviderSettingsStore } from "../stores/ProviderSettingsStore";
import { SettingsProvidersSection } from "./settings-providers-section";
import { nonChatModelChoiceValue } from "../lib/non-chat-model-choice";
import { Select } from "./ui/select";
import { Callout } from "./ui/callout";

export const SettingsNonChatModelsSection = observer(function SettingsNonChatModelsSection({
  type,
  preferences,
  providers,
}: {
  type: NonChatModelType;
  preferences: NonChatModelSettingsStore;
  providers: ProviderSettingsStore;
}) {
  const models = providers.catalog.nonChatModels.filter((model) => model.type === type);
  const preference = preferences.preferences[type];
  const value = preference ? nonChatModelChoiceValue(preference) : "";
  const reference = (model: (typeof models)[number]): NonChatModelReference => ({
    ...(model.integration ? { integration: model.integration } : null),
    provider: model.provider,
    modelId: model.id,
  });
  const modelValue = (model: (typeof models)[number]) => nonChatModelChoiceValue(reference(model));
  const selected = models.find((model) => modelValue(model) === value);
  const groups = providers.catalog.allModelsByProvider.flatMap((group) => {
    const entries = group.models.filter((model) => "type" in model && model.type === type);
    return entries.length
      ? [{ ...group, models: entries, key: group.id, integration: undefined, account: undefined }]
      : [];
  });
  const label = type === "image" ? "image" : "classifier";
  const owners = Map.groupBy(models, (model) => model.integrationName ?? "Pi");
  const { integrations } = providers.catalog;
  const owner = preference?.integration;
  // One that is off offers no models, so the choice stays but can't be used.
  const missing = !preference
    ? undefined
    : integrations.turnedOff(owner)
      ? `${integrations.nameOf(owner!)} is turned off`
      : "not in current catalog";
  return (
    <div className="grid gap-5">
      <SettingsSection titleId={`setting-${type}-preference`} title="Default">
        <SettingsGroup>
          <SettingsRow
            label={`Preferred ${label} model`}
            description="Used when an agent does not name a model."
          >
            {(field) => (
              <Select
                {...field}
                aria-label={`Preferred ${label} model`}
                value={value}
                disabled={providers.catalog.loading}
                onChange={(event) => {
                  if (event.target.value === "") void preferences.select(type, null);
                  else {
                    const model = models.find(
                      (candidate) => modelValue(candidate) === event.target.value,
                    );
                    if (model) void preferences.select(type, reference(model));
                  }
                }}
              >
                <option value="">
                  {type === "image"
                    ? "No preference — Pi, agent chooses the model"
                    : "No preference — agent chooses"}
                </option>
                {preference && !selected && (
                  <option value={value}>
                    {preference.provider}/{preference.modelId} — {missing}
                  </option>
                )}
                {[...owners].map(([name, owned]) => (
                  <optgroup key={name} label={name}>
                    {owned.map((model) => (
                      <option key={modelValue(model)} value={modelValue(model)}>
                        {model.integration
                          ? `${name} / ${model.name}`
                          : `${model.providerName} / ${model.name} (${model.id})`}
                        {model.available
                          ? ""
                          : model.authenticated || model.integration
                            ? " — unavailable"
                            : " — credentials required"}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </Select>
            )}
          </SettingsRow>
        </SettingsGroup>
        {preferences.saving && (
          <p className="px-0.5 text-xs text-muted-foreground" role="status">
            Saving preference…
          </p>
        )}
        {preference && !selected?.available && (
          <Callout variant="warning">
            {selected?.unavailable ??
              (integrations.turnedOff(owner)
                ? `${integrations.unavailableReason(owner!)} Or choose another model.`
                : "This preference is not currently available. Connect its provider or choose another model.")}
          </Callout>
        )}
        <p className="px-0.5 text-xs text-muted-foreground">
          {type === "image"
            ? (selected?.terms ?? "Pi’s models bill each image.")
            : "Requires native codemode in Execution & resources. Choosing a preference does not enable background classification or Auto routing."}
        </p>
      </SettingsSection>
      <SettingsProvidersSection providers={providers} providerGroups={groups} />
    </div>
  );
});
