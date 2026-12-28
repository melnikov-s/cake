import { useEffect } from "react";
import { observer } from "r-state-tree/react";
import type {
  ChatConfiguration,
  ModelOption,
} from "../../contracts/conversations/session-contract";
import { isSecretOption } from "../../contracts/models/model-options";
import { effortSummary, optionText } from "../lib/model-settings";
import { useIntegrationIdentity } from "../lib/use-integration-identity";
import type { ChatConfigurationStore } from "../stores/ChatConfigurationStore";
import { ModelIntegrationFilter } from "./model-integration-filter";
import { ModelPicker, modelChipClassName, modelChipIconClassName } from "./model-picker";
import { Button } from "./ui/button";
import { IntegrationIcon } from "./ui/integration-icon";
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

/** Bound options in field order, labelled when the catalog describes them. */
function boundOptions(options: ChatConfiguration["options"], fields: OptionFields) {
  if (!options) return [];
  const order = fields?.map((field) => field.id) ?? [];
  const ids = [...new Set([...order.filter((id) => id in options), ...Object.keys(options)])];
  return ids.flatMap((id) => {
    const value = options[id];
    if (value == null || isSecretOption(id, fields)) return [];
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

function effortOf(
  configuration: ChatConfigurationStore,
  options: ChatConfiguration["options"],
  identity?: { provider: string; modelId: string },
) {
  return effortSummary(
    integrationOptionFields(configuration, identity),
    options,
    configuration.deferred ? undefined : configuration.session?.effectiveOptions,
  );
}

/** What the chip shows for the agent it names; undefined for Pi, and until its name is known. */
function useAgentIdentity(configuration: ChatConfigurationStore) {
  return useIntegrationIdentity(
    configuration.catalog.integrations,
    configuration.agentLabel ? configuration.integration : undefined,
  );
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
  const agent = configuration.agentLabel;
  const agentIdentity = useAgentIdentity(configuration);
  const model = session?.model;
  const identity = model && { provider: model.provider, modelId: model.modelId };
  const effort = effortOf(configuration, session?.options, identity);
  const options = boundOptions(
    session?.options,
    session?.options ? integrationOptionFields(configuration, identity) : undefined,
  ).filter(({ id }) => id !== effort?.id);
  const details = [
    ...(agent && agentIdentity ? [`Integration: ${agent}`] : []),
    ...(effort ? [`${effort.label}: ${effort.text}`] : []),
    ...options.map((option) => option.detail),
  ].join("\n");
  const inline =
    options.length <= inlineOptionLimit &&
    options.every((option) => option.short.length <= inlineOptionLength);
  const { anchor, hide, show } = useTooltip(details !== "");
  return (
    <span
      className={modelChipClassName}
      tabIndex={details ? 0 : undefined}
      aria-description={details || undefined}
      onMouseEnter={(event) => show(event.currentTarget)}
      onMouseLeave={hide}
      onFocus={(event) => {
        if (event.currentTarget.matches(":focus-visible")) show(event.currentTarget);
      }}
      onBlur={hide}
    >
      {agent && agentIdentity && (
        <IntegrationIcon
          integration={{ ...agentIdentity, name: agent }}
          className={modelChipIconClassName}
        />
      )}
      {model && <span className="truncate">{model.name}</span>}
      {effort && <span className="truncate text-muted-foreground">{effort.text}</span>}
      {inline
        ? options.map((option) => (
            <span
              key={option.id}
              data-slot="bound-option"
              className="truncate text-muted-foreground max-[520px]:hidden"
            >
              {option.short}
            </span>
          ))
        : options.length > 0 && (
            <span data-slot="bound-option" className="shrink-0 text-muted-foreground">
              {options.length} options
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
  const browser = configuration.showIntegrationChoice ? configuration.browser : undefined;
  const selectedModel = session?.model;
  const checkDraftOwner =
    configuration.needsModelSelection || (plugin && configuration.canSelectIntegration);
  useEffect(() => {
    if (checkDraftOwner && !configuration.catalog.integrations.loaded)
      void configuration.catalog.integrations.load();
  }, [checkDraftOwner, configuration, integration]);
  const status = configuration.integrationStatus;
  const sessionConfiguration = configuration.currentConfiguration;
  const agent = configuration.agentLabel;
  const agentIdentity = useAgentIdentity(configuration);
  const effectiveConfiguration = configuration.needsModelSelection
    ? undefined
    : configuration.deferred
      ? (configuration.effectiveConfiguration ?? sessionConfiguration)
      : sessionConfiguration;
  const effort =
    plugin && !status && effectiveConfiguration
      ? effortOf(configuration, effectiveConfiguration.options, effectiveConfiguration)
      : undefined;
  // Unless the agent says so itself, only the catalog knows of an effort setting left alone.
  const checkEffort =
    plugin && !status && !effort && Boolean(effectiveConfiguration) && !session?.effectiveOptions;
  useEffect(() => {
    if (checkEffort) void configuration.catalog.ensureLoaded();
  }, [checkEffort, configuration]);
  if (configuration.choosingHandoff) {
    const targets = configuration.browser;
    return (
      <ModelPicker
        key="handoff"
        open
        onOpenChange={(open) => {
          if (!open) configuration.cancelHandoff();
        }}
        className={className}
        placeholder="Hand off…"
        ariaLabel="Choose a handoff model"
        integrationChoice={() => (
          <strong className="text-xs">Hand off to another integration</strong>
        )}
        owner={targets.ownerOf}
        loading={targets.loading}
        groups={() =>
          targets.groups.filter((group) =>
            configuration.isHandoffTarget("integration" in group ? group.integration : "pi"),
          )
        }
        presets={targets.presets.filter((preset) =>
          configuration.isHandoffTarget(preset.integration),
        )}
        error={configuration.catalog.error?.message}
        onSelect={(next) => configuration.requestHandoff(next)}
        onSelectPreset={({ id, name: _name, promptFile, ...next }) =>
          configuration.requestHandoff({
            ...next,
            preset: { id, ...(promptFile ? { promptFile } : null) },
          })
        }
      />
    );
  }
  const handoff = configuration.offersHandoff && (
    <Button
      size="sm"
      variant="ghost"
      className="shrink-0 text-xs text-accent"
      onClick={() => configuration.chooseHandoff()}
    >
      Hand off…
    </Button>
  );
  if (!configuration.canConfigure)
    return (
      <>
        <ReadOnlyConfigurationChip configuration={configuration} />
        {handoff}
      </>
    );
  const modelName =
    status ??
    (effectiveConfiguration?.provider === selectedModel?.provider &&
    effectiveConfiguration?.modelId === selectedModel?.modelId &&
    selectedModel?.name !== selectedModel?.modelId
      ? selectedModel?.name
      : (configuration.catalogModelName(effectiveConfiguration) ??
        (configuration.deferred ? undefined : selectedModel?.name)));
  const facts = [
    `Integration: ${agent}`,
    `Model: ${modelName ?? (effectiveConfiguration?.modelId || "Default model")}`,
    ...(effort ? [`${effort.label}: ${effort.text}`] : []),
    ...(configuration.activePreset ? [`Preset: ${configuration.activePreset.name}`] : []),
  ].join("\n");

  return (
    <ModelPicker
      className={className}
      integrationOptions={plugin}
      catalogOptions={plugin ? () => integrationOptionFields(configuration) : undefined}
      ownerLabel={agentIdentity && agent}
      ownerIdentity={agentIdentity}
      effort={effort?.text}
      facts={agent ? facts : undefined}
      integrationChoice={(showModels) =>
        browser ? (
          <ModelIntegrationFilter
            browser={browser}
            onChange={(next) => {
              showModels();
              browser.show(next);
            }}
          />
        ) : owner ? (
          <div className="flex items-center justify-between gap-3 text-xs">
            <span className="shrink-0 text-muted-foreground">Session integration</span>
            <strong className="truncate font-medium">{owner}</strong>
            {handoff}
          </div>
        ) : null
      }
      placeholder={status ?? (plugin ? "Default model" : undefined)}
      owner={browser?.ownerOf}
      loading={browser?.loading}
      groups={() => browser?.groups ?? configuration.connectedModelsByProvider}
      currentModelName={modelName}
      onOpen={() => configuration.openModelPicker()}
      presets={browser?.presets ?? configuration.presets}
      activePreset={configuration.activePreset}
      presetDefaults={configuration.presetDefaults}
      utilityModel={
        browser
          ? browser.offersUtilityModel
            ? configuration.configuredUtilityModel
            : undefined
          : configuration.utilityModel
      }
      value={status ? undefined : effectiveConfiguration}
      error={configuration.pickerError ?? configuration.presetDefaults?.error}
      openPresetSettings={
        configuration.canOpenPresetSettings ? () => configuration.openPresetSettings() : undefined
      }
      onSelect={(next) => {
        if (browser) {
          void configuration.selectConfiguration(next);
        } else if (plugin) {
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
