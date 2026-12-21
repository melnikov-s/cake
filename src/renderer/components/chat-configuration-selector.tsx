import { Schema } from "effect";
import { useEffect } from "react";
import { observer } from "r-state-tree/react";
import type {
  ChatConfiguration,
  ModelOption,
} from "../../contracts/conversations/session-contract";
import type { ChatConfigurationStore } from "../stores/ChatConfigurationStore";
import { IntegrationChoice } from "./integration-choice";
import { ModelPicker, modelChipClassName } from "./model-picker";
import { TooltipBubble, useTooltip } from "./ui/tooltip";

type OptionFields = ModelOption["options"];

/** Option fields for a model, or for the integration's default when no identity is given. */
function integrationOptionFields(
  configuration: ChatConfigurationStore,
  identity?: { provider: string; modelId: string },
): OptionFields {
  const { catalog, integration } = configuration;
  const info = catalog.catalogs.find((entry) => entry.integration === integration);
  const models = catalog.models.filter((model) => model.integration === integration);
  const target =
    identity?.provider && identity.modelId ? identity : (info?.defaults ?? models[0]?.defaults);
  const model = models.find(
    (entry) => entry.provider === target?.provider && entry.id === target?.modelId,
  );
  return model?.options?.length ? model.options : info?.options;
}

type OptionValue = Schema.Schema.Type<typeof Schema.Json>;

function optionText(value: OptionValue) {
  if (value === true) return "On";
  if (value === false) return "Off";
  return Schema.is(Schema.String)(value) ? value : JSON.stringify(value);
}

/** Bound options in field order, labelled when the catalog describes them. */
function boundOptions(options: ChatConfiguration["options"], fields: OptionFields) {
  if (!options) return [];
  const order = fields?.map((field) => field.id) ?? [];
  const ids = [...new Set([...order.filter((id) => id in options), ...Object.keys(options)])];
  return ids.flatMap((id) => {
    const value = options[id];
    if (value == null) return [];
    const label = fields?.find((field) => field.id === id)?.label ?? id;
    const text = optionText(value);
    return [
      {
        id,
        detail: `${label}: ${text}`,
        short: value === true ? label : value === false ? `${label} off` : text,
      },
    ];
  });
}

const inlineOptionLimit = 2;
const inlineOptionLength = 20;

/** Fixed configuration chip; bound options stay visible because they cannot be changed here. */
const ReadOnlyConfigurationChip = observer(function ReadOnlyConfigurationChip({
  configuration,
}: {
  configuration: ChatConfigurationStore;
}) {
  const session = configuration.session;
  const model = session?.model;
  const options = boundOptions(
    session?.options,
    session?.options
      ? integrationOptionFields(
          configuration,
          model && { provider: model.provider, modelId: model.modelId },
        )
      : undefined,
  );
  const details = options.map((option) => option.detail).join("\n");
  const inline =
    options.length <= inlineOptionLimit &&
    options.every((option) => option.short.length <= inlineOptionLength);
  const { anchor, hide, show } = useTooltip(options.length > 0);
  return (
    <span
      className={modelChipClassName}
      tabIndex={options.length ? 0 : undefined}
      aria-description={details || undefined}
      onMouseEnter={(event) => show(event.currentTarget)}
      onMouseLeave={hide}
      onFocus={(event) => {
        if (event.currentTarget.matches(":focus-visible")) show(event.currentTarget);
      }}
      onBlur={hide}
    >
      <span className="truncate text-muted-foreground">{configuration.ownerLabel}</span>
      {model && <span className="truncate">· {model.name}</span>}
      {inline
        ? options.map((option) => (
            <span
              key={option.id}
              data-slot="bound-option"
              className="truncate text-muted-foreground max-[520px]:hidden"
            >
              · {option.short}
            </span>
          ))
        : options.length > 0 && (
            <span data-slot="bound-option" className="shrink-0 text-muted-foreground">
              · {options.length} options
            </span>
          )}
      {anchor && (
        <TooltipBubble
          label={details}
          anchor={anchor}
          placement="above"
          wrap
          className="whitespace-pre-line"
        />
      )}
    </span>
  );
});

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
  if (!configuration.canConfigure)
    return <ReadOnlyConfigurationChip configuration={configuration} />;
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
      catalogOptions={plugin ? () => integrationOptionFields(configuration) : undefined}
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
