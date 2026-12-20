import { useEffect } from "react";
import { observer } from "r-state-tree/react";
import type { ChatConfigurationStore } from "../stores/ChatConfigurationStore";
import { IntegrationChoice } from "./integration-choice";
import { ModelPicker, modelChipClassName } from "./model-picker";

export const ChatConfigurationSelector = observer(function ChatConfigurationSelector({
  configuration,
  className,
}: {
  configuration: ChatConfigurationStore;
  className?: string;
}) {
  const owner = configuration.ownerLabel;
  const session = configuration.session;
  const integration = configuration.integration;
  const plugin = integration !== "pi";
  const selectedModel = session?.model;
  const checkDraftOwner =
    configuration.needsModelSelection || (plugin && configuration.canSelectIntegration);
  useEffect(() => {
    if (checkDraftOwner && !configuration.catalog.integrations.loaded)
      void configuration.catalog.integrations.load();
  }, [checkDraftOwner, configuration, integration]);
  const status = configuration.integrationStatus;
  if (!configuration.canConfigure) {
    return (
      <span className={modelChipClassName}>
        <span className="truncate text-muted-foreground">{owner}</span>
        {selectedModel && <span className="truncate">· {selectedModel.name}</span>}
      </span>
    );
  }
  const sessionConfiguration = selectedModel
    ? {
        options: session?.options,
        provider: selectedModel.provider,
        modelId: selectedModel.modelId,
        thinkingLevel: session?.thinkingLevel,
        fastMode: configuration.fastMode,
        preset: session?.preset,
      }
    : undefined;
  const effectiveConfiguration = configuration.needsModelSelection
    ? undefined
    : configuration.deferred
      ? (configuration.effectiveConfiguration ?? sessionConfiguration)
      : sessionConfiguration;

  return (
    <ModelPicker
      className={className}
      integrationOptions={plugin}
      configureOptions={plugin}
      ownerLabel={owner}
      integrationChoice={(showModels) =>
        configuration.showIntegrationChoice ? (
          <IntegrationChoice
            integrations={configuration.catalog.integrations}
            value={configuration.pickerIntegration}
            onChange={(next) => {
              showModels();
              void configuration.selectIntegration(next);
            }}
          />
        ) : owner ? (
          <div className="flex items-center justify-between gap-3 text-xs">
            <span className="shrink-0 text-muted-foreground">Session integration</span>
            <strong className="truncate font-medium">{owner}</strong>
          </div>
        ) : null
      }
      placeholder={status ?? (plugin ? "Default model" : undefined)}
      groups={() => configuration.connectedModelsByProvider}
      currentModelName={
        status ??
        (effectiveConfiguration?.provider === selectedModel?.provider &&
        effectiveConfiguration?.modelId === selectedModel?.modelId
          ? selectedModel?.name
          : configuration.deferredModelName)
      }
      onOpen={() => configuration.openModelPicker()}
      presets={configuration.presets}
      activePreset={configuration.activePreset}
      utilityModel={configuration.utilityModel}
      value={status ? undefined : effectiveConfiguration}
      error={configuration.pickerError}
      openPresetSettings={
        configuration.canOpenPresetSettings ? () => configuration.openPresetSettings() : undefined
      }
      onSelect={(next) => {
        if (plugin) {
          void configuration.selectConfiguration({ ...next, integration });
        } else if (
          selectedModel &&
          next.provider === selectedModel.provider &&
          next.modelId === selectedModel.modelId &&
          next.fastMode === configuration.fastMode &&
          next.preset?.id === session?.preset?.id &&
          next.thinkingLevel !== session?.thinkingLevel
        ) {
          void configuration.selectThinkingLevel(next.thinkingLevel);
        } else if (
          selectedModel &&
          next.provider === selectedModel.provider &&
          next.modelId === selectedModel.modelId &&
          next.thinkingLevel === session?.thinkingLevel &&
          next.preset?.id === session?.preset?.id &&
          next.fastMode !== configuration.fastMode
        ) {
          void configuration.selectFastMode(next.fastMode);
        } else {
          void configuration.selectConfiguration(next);
        }
      }}
      onSelectPreset={(preset) => void configuration.selectPreset(preset)}
    />
  );
});
