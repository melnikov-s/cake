import { observer } from "r-state-tree/react";
import type { ProviderSettingsStore } from "../stores/ProviderSettingsStore";
import type { UtilityModelSettingsStore } from "../stores/UtilityModelSettingsStore";
import { ModelPicker } from "./model-picker";
import { SettingsRow } from "./settings/settings-row";
import { SettingsGroup, SettingsSection } from "./settings/settings-section";

/** Chooses one of the models that Cake itself uses for small tasks. */
export const SettingsUtilityModelSection = observer(function SettingsUtilityModelSection({
  titleId,
  title,
  description,
  placeholder,
  store,
  catalog,
}: {
  titleId: string;
  title: string;
  description: string;
  placeholder: string;
  store: UtilityModelSettingsStore;
  catalog: ProviderSettingsStore["catalog"];
}) {
  const { model } = store;
  const groups = catalog.modelsByProvider;
  return (
    <SettingsSection titleId={titleId} title={title}>
      <SettingsGroup>
        <SettingsRow label="Model & effort" description={description} control="fit">
          <ModelPicker
            ariaLabel={title}
            placeholder={placeholder}
            allowClear
            showFastMode={false}
            groups={() => groups}
            onOpen={() => void catalog.revalidate()}
            currentModelName={
              groups
                .find((group) => group.id === model?.provider)
                ?.models.find((item) => item.id === model?.modelId)?.name
            }
            value={model && { ...model }}
            onClear={() => void store.clear()}
            onSelect={({ provider, modelId, thinkingLevel }) => {
              void store.select(`${provider}/${modelId}`, thinkingLevel);
            }}
          />
        </SettingsRow>
      </SettingsGroup>
    </SettingsSection>
  );
});
