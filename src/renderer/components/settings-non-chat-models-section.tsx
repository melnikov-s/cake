import { SettingsGroup, SettingsSection } from "./settings/settings-section";
import { SettingsRow } from "./settings/settings-row";
import { observer } from "r-state-tree/react";
import type { NonChatModelType } from "../../contracts/models/non-chat-model-data";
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
  const modelValue = (model: (typeof models)[number]) =>
    nonChatModelChoiceValue({ provider: model.provider, modelId: model.id });
  const selected = models.find((model) => modelValue(model) === value);
  const groups = providers.catalog.allModelsByProvider.flatMap((group) => {
    const entries = group.models.filter((model) => "type" in model && model.type === type);
    return entries.length
      ? [{ ...group, models: entries, key: group.id, integration: undefined, account: undefined }]
      : [];
  });
  const label = type === "image" ? "image" : "classifier";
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
                    if (model)
                      void preferences.select(type, {
                        provider: model.provider,
                        modelId: model.id,
                      });
                  }
                }}
              >
                <option value="">No preference — agent chooses</option>
                {preference && !selected && (
                  <option value={value}>
                    {preference.provider}/{preference.modelId} — not in current catalog
                  </option>
                )}
                {models.map((model) => (
                  <option key={modelValue(model)} value={modelValue(model)}>
                    {model.providerName} / {model.name} ({model.id})
                    {model.available
                      ? ""
                      : model.authenticated
                        ? " — unavailable"
                        : " — credentials required"}
                  </option>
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
            This preference is not currently available. Connect its provider or choose another
            model.
          </Callout>
        )}
        <p className="px-0.5 text-xs text-muted-foreground">
          {type === "image"
            ? "Requires native codemode in Execution & resources. Generation may incur provider charges."
            : "Requires native codemode in Execution & resources. Choosing a preference does not enable background classification or Auto routing."}
        </p>
      </SettingsSection>
      <SettingsProvidersSection providers={providers} providerGroups={groups} />
    </div>
  );
});
