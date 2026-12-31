import { observer } from "r-state-tree/react";
import { speechEndPausedMessage } from "../../contracts/dictation/speech-end";
import type { ProviderSettingsStore } from "../stores/ProviderSettingsStore";
import type { SpeechEndModelSettingsStore } from "../stores/SpeechEndModelSettingsStore";
import { ModelPicker } from "./model-picker";
import { SettingsRow } from "./settings/settings-row";
import { SettingsGroup, SettingsSection } from "./settings/settings-section";
import { Callout } from "./ui/callout";

/** Tells a provider's classifiers from its chat models in one list: a model can be both. */
const CLASSIFIERS = "classifier:";

/** Chooses the model that judges in voice mode whether the user has finished talking. */
export const SettingsSpeechEndSection = observer(function SettingsSpeechEndSection({
  store,
  catalog,
}: {
  store: SpeechEndModelSettingsStore;
  catalog: ProviderSettingsStore["catalog"];
}) {
  const { model, problem } = store;
  const groups = () => [
    ...store.classifiersByProvider.map((group) => ({
      id: `${CLASSIFIERS}${group.id}`,
      name: `${group.name} classifiers`,
      models: group.models.map(({ provider, id, name }) => ({
        provider: `${CLASSIFIERS}${provider}`,
        id,
        name,
        availableThinkingLevels: [],
        detail: `Classifier, ${provider}/${id}`,
      })),
    })),
    ...catalog.modelsByProvider.map((group) => ({
      id: group.id,
      name: `${group.name} chat models`,
      models: group.models.map(({ provider, id, name, availableThinkingLevels }) => ({
        provider,
        id,
        name,
        availableThinkingLevels,
        detail: `Chat model, ${provider}/${id}`,
      })),
    })),
  ];
  return (
    <SettingsSection titleId="speech-end-model-title" title="End-of-speech model">
      {problem && <Callout variant="warning">{speechEndPausedMessage(problem)}</Callout>}
      <SettingsGroup>
        <SettingsRow
          label="Model"
          description="Judges at each pause in voice mode whether you have finished. Your words and the end of the last reply go to its provider."
          control="fit"
        >
          <ModelPicker
            ariaLabel="End-of-speech model"
            placeholder="Off"
            allowClear
            clearLabel="Turn off"
            showFastMode={false}
            groups={groups}
            onOpen={() => void catalog.revalidate()}
            currentModelName={store.modelName}
            value={
              model && {
                provider:
                  model.kind === "classifier" ? `${CLASSIFIERS}${model.provider}` : model.provider,
                modelId: model.modelId,
                ...(model.kind === "chat" ? { thinkingLevel: model.thinkingLevel } : null),
              }
            }
            onClear={() => void store.choose(undefined)}
            onSelect={({ provider, modelId, thinkingLevel }) =>
              void store.choose(
                provider.startsWith(CLASSIFIERS)
                  ? { kind: "classifier", provider: provider.slice(CLASSIFIERS.length), modelId }
                  : { kind: "chat", provider, modelId, thinkingLevel },
              )
            }
          />
        </SettingsRow>
      </SettingsGroup>
    </SettingsSection>
  );
});
