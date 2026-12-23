import { IntegrationOptions } from "./integration-options";
import { isRetiredModel, retiredModelName } from "../../contracts/model-presets/retired-model";
import type { PresetContext } from "../../contracts/model-presets/preset-context";
import { isPiSelection } from "../../contracts/model-presets/cake-model-selection";
import type { IntegrationIdentity } from "../../contracts/integrations/icons";
import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { observer } from "r-state-tree/react";
import { cn } from "@/lib/utils";
import { modelSearchTerms, rankModelMatches } from "@/lib/model-picker-search";
import type {
  ChatConfiguration,
  ModelOption,
  ModelPreset,
  ThinkingLevel,
  UtilityModel,
} from "../../contracts/conversations/session-contract";
import type { ModelOption as RuntimeModelOption } from "../models/ModelOption";
import { FastModeToggle } from "./fast-mode-toggle";
import { ChevronDownIcon, SearchIcon } from "./ui/icons";
import { IntegrationIcon } from "./ui/integration-icon";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";
import { Input } from "./ui/input";
import { Button } from "./ui/button";
import { IconButton } from "./ui/icon-button";
import { IconSizeProvider } from "./ui/icon-size";
import { NavItem } from "./ui/nav-item";
import { PresetDefaultButton, PresetDefaultMenu } from "./preset-default-menu";
import type { ModelPresetSettingsStore } from "../stores/ModelPresetSettingsStore";
import { Badge } from "./ui/badge";
import { Callout } from "./ui/callout";
import { SegmentedControlGroup, SegmentedControlButton } from "./ui/segmented-control";
import { TooltipBubble, useTooltip } from "./ui/tooltip";

type PickerCatalogModel = Pick<
  ModelOption,
  "id" | "provider" | "name" | "availableThinkingLevels" | "fastMode" | "options" | "integration"
> & {
  /** Replaces the model ID under the name. */
  detail?: string;
};
type PickerModel = PickerCatalogModel | RuntimeModelOption;

interface ModelGroup {
  id: string;
  name: string;
  /** Set when one integration owns the whole group, in a picker that offers several. */
  integration?: string;
  identity?: IntegrationIdentity;
  /** Why the integration has no models to offer. */
  problem?: string;
  models: readonly PickerModel[];
}

interface ModelIdentity {
  integration?: string;
  provider: string;
  modelId: string;
}

interface ModelConfigurationValue extends ModelIdentity {
  options?: ChatConfiguration["options"];
  preset?: PresetContext;
  thinkingLevel?: ThinkingLevel;
  fastMode?: boolean;
}

export interface ModelPickerProps {
  /** External anchor for inline references; uses the same picker without a toolbar trigger. */
  anchorRef?: RefObject<HTMLElement | null>;
  open?: boolean;
  preview?: boolean;
  focusOnOpen?: boolean;
  restoreFocus?(): void;
  onOpenChange?(open: boolean): void;
  /** Reactive catalog source, read only while the picker is open. */
  groups(): readonly ModelGroup[];
  /** Current identity's display name, independent of the full availability catalog. */
  currentModelName?: string;
  onOpen?(): void;
  value?: ModelConfigurationValue;
  presets?: readonly ModelPreset[];
  activePreset?: ModelPreset;
  /** Lets each preset be made the default for new sessions. */
  presetDefaults?: ModelPresetSettingsStore;
  /** Listed as "Utility" after the presets; selecting it applies this configuration via onSelect. */
  utilityModel?: UtilityModel;
  /** An integration's name, and what IntegrationIcon shows for it once that is known. Pass it
   * when the groups belong to several, so that each model's own integration decides its settings
   * and is part of the choice. */
  owner?(integration: string): { readonly name: string; readonly identity?: IntegrationIdentity };
  /** More groups are on their way. */
  loading?: boolean;
  integrationOptions?: boolean;
  configureOptions?: boolean;
  /** Integration-level option fields, edited while the integration's default model is selected. */
  catalogOptions?(): ModelOption["options"];
  onSelect(value: {
    integration?: string;
    options?: ChatConfiguration["options"];
    preset?: PresetContext;
    provider: string;
    modelId: string;
    thinkingLevel: ThinkingLevel;
    fastMode: boolean;
  }): void;
  onSelectPreset?(preset: ModelPreset): void;
  onClear?(): void;
  allowClear?: boolean;
  showFastMode?: boolean;
  openPresetSettings?(): void;
  placeholder?: string;
  ariaLabel?: string;
  className?: string;
  error?: string;
  ownerLabel?: string;
  /** What the button says about reasoning effort for an integration's session. */
  effort?: string;
  /** The button's facts in full, for when there is no room for them. */
  facts?: string;
  integrationChoice?(showModels: () => void): ReactNode;
  triggerTrailing?: ReactNode;
}

type ConfigurationView = "current" | "models" | "configure";

/** One row of the preset group: a saved preset or the trailing utility model choice. */
interface PresetEntry {
  key: string;
  name: string;
  integration?: string;
  provider: string;
  modelId: string;
  thinkingLevel: ThinkingLevel;
  fastMode: boolean;
  active: boolean;
  preset?: ModelPreset;
}

/** The model chip frame, shared by the picker trigger and the read-only ModelSummary. */
export const modelChipClassName =
  "inline-flex h-7 max-w-[320px] min-w-0 items-center gap-1.5 rounded-[7px] border border-transparent bg-transparent px-2 text-xs font-medium text-foreground transition-colors hover:bg-foreground/[0.06]";

export function reasoningLabel(level?: ThinkingLevel) {
  if (!level || level === "off") return "Off";
  return `${level.charAt(0).toUpperCase()}${level.slice(1)}`;
}

function modelKey(provider: string, modelId: string) {
  return `${provider}/${modelId}`;
}

function pickerModelId(model: PickerModel) {
  return "modelId" in model ? model.modelId : model.id;
}

function pickerIntegration(model: PickerModel) {
  return "integration" in model && !isPiSelection(model) ? model.integration : undefined;
}

function findPickerModel(groups: readonly ModelGroup[], identity?: ModelIdentity, owner?: string) {
  // Integrations can use the same model IDs as Pi, and their default model has none.
  if (owner)
    return groups
      .find((group) => group.integration === owner)
      ?.models.find(
        (model) =>
          model.provider === identity?.provider && pickerModelId(model) === identity.modelId,
      );
  if (!identity?.provider || !identity.modelId) return undefined;
  return groups
    .find((group) => !group.integration && group.id === identity.provider)
    ?.models.find((model) => pickerModelId(model) === identity.modelId);
}

const emptyGroups: readonly ModelGroup[] = [];

export const ModelPicker = observer(function ModelPicker({
  groups,
  anchorRef,
  open: controlledOpen,
  preview = false,
  focusOnOpen = true,
  restoreFocus,
  onOpenChange,
  currentModelName,
  onOpen,
  value,
  presets = [],
  activePreset,
  presetDefaults,
  utilityModel,
  onSelect,
  onSelectPreset,
  onClear,
  allowClear = false,
  showFastMode = true,
  openPresetSettings,
  placeholder = "Choose model",
  ariaLabel = "Model configuration",
  className,
  error,
  triggerTrailing,
  ownerLabel,
  effort,
  facts,
  integrationChoice,
  owner: ownerInfo,
  loading = false,
  integrationOptions,
  configureOptions: configurePickerOptions,
  catalogOptions,
}: ModelPickerProps) {
  const [internalOpen, setInternalOpen] = useState(false);
  const open = controlledOpen ?? internalOpen;
  const setOpen = (next: boolean) => {
    setInternalOpen(next);
    onOpenChange?.(next);
  };
  const [requestedView, setView] = useState<ConfigurationView>(value ? "current" : "models");
  const [query, setQuery] = useState("");
  const [draftIdentity, setDraftIdentity] = useState<ModelIdentity>();
  const [draftThinkingLevel, setDraftThinkingLevel] = useState<ThinkingLevel>();
  const [draftFastMode, setDraftFastMode] = useState(false);
  const [draftOptions, setDraftOptions] = useState<ChatConfiguration["options"]>();
  // Unapplied option edits in the current view; undefined until the user changes one.
  const [editedOptions, setEditedOptions] = useState<ChatConfiguration["options"]>();
  const [defaultMenu, setDefaultMenu] = useState<{ entry: PresetEntry; anchor: HTMLElement }>();
  const searchRef = useRef<HTMLInputElement>(null);
  const configureBackRef = useRef<HTMLButtonElement>(null);

  /** The integration that a choice must keep; undefined for Pi and in a single-owner picker. */
  const ownerOf = (value?: { readonly integration?: string }) =>
    ownerInfo && !isPiSelection(value) ? value?.integration : undefined;
  const runsOnPlugin = (value?: { readonly integration?: string }) =>
    ownerInfo ? !isPiSelection(value) : Boolean(integrationOptions);
  const ownerPart = (value?: { readonly integration?: string }) => {
    const integration = ownerOf(value);
    return integration ? { integration } : null;
  };
  /** One line that tells models with the same name apart. */
  const describe = (value: ModelIdentity, detail?: string) => {
    const owner = ownerOf(value);
    const text =
      detail ?? (value.modelId ? modelKey(value.provider, value.modelId) : "Integration default");
    const info = owner && ownerInfo?.(owner);
    if (!info) return text;
    return (
      <>
        {info.identity && (
          <IntegrationIcon
            integration={info.identity}
            decorative
            className="mr-1 size-3.5 align-text-bottom"
          />
        )}
        {`${info.name} · ${text}`}
      </>
    );
  };
  const configureOptions = configurePickerOptions || Boolean(ownerInfo);

  const visibleGroups = open ? groups() : emptyGroups;
  const configuration: ModelConfigurationValue | undefined =
    value ??
    (activePreset
      ? {
          provider: activePreset.provider,
          modelId: activePreset.modelId,
          thinkingLevel: activePreset.thinkingLevel,
          fastMode: activePreset.fastMode,
        }
      : undefined);
  const selectedModel = findPickerModel(visibleGroups, configuration, ownerOf(configuration));
  const currentPlugin = runsOnPlugin(configuration);
  // Resolve against the live list instead of holding a model that could be removed.
  const draftModel =
    requestedView === "configure"
      ? findPickerModel(visibleGroups, draftIdentity, ownerOf(draftIdentity))
      : undefined;
  const draftPlugin = runsOnPlugin(draftIdentity);
  const hasValue = Boolean(configuration?.provider && configuration.modelId);
  // An empty identity delegates the model to the integration; its options remain editable.
  const integrationDefault = Boolean(
    configureOptions &&
    (catalogOptions || ownerOf(configuration)) &&
    configuration &&
    !configuration.provider &&
    !configuration.modelId,
  );
  const hasCurrent = hasValue || integrationDefault;
  const view =
    (requestedView === "configure" && !draftModel) || (requestedView === "current" && !hasCurrent)
      ? "models"
      : requestedView;
  const currentFields =
    open && configureOptions && view === "current"
      ? integrationDefault && catalogOptions
        ? catalogOptions()
        : selectedModel && "options" in selectedModel
          ? selectedModel.options
          : undefined
      : undefined;
  const draftLevels = draftPlugin ? undefined : draftModel?.availableThinkingLevels;
  const draftLevel =
    draftThinkingLevel &&
    (draftThinkingLevel === "off" || draftLevels?.includes(draftThinkingLevel))
      ? draftThinkingLevel
      : undefined;
  const draftNeedsThinkingLevel = Boolean(draftLevels?.length && !draftLevel);

  // Utility matches by settings because applying it leaves the chat without a preset identity.
  const utilityActive = Boolean(
    utilityModel &&
    !activePreset &&
    !configuration?.preset &&
    !ownerOf(configuration) &&
    configuration?.provider === utilityModel.provider &&
    configuration.modelId === utilityModel.modelId &&
    (configuration.thinkingLevel ?? "off") === utilityModel.thinkingLevel &&
    !configuration.fastMode,
  );

  const presetEntry = (preset: ModelPreset): PresetEntry => ({
    key: preset.id,
    name: preset.name,
    ...(preset.integration ? { integration: preset.integration } : null),
    provider: preset.provider,
    modelId: preset.modelId,
    thinkingLevel: preset.thinkingLevel,
    fastMode: preset.fastMode,
    active: activePreset?.id === preset.id,
    preset,
  });
  const currentEntry = activePreset && presetEntry(activePreset);

  const searchTerms = useMemo(() => modelSearchTerms(query), [query]);
  const searching = searchTerms.length > 0;
  const filteredPresets = useMemo((): PresetEntry[] => {
    if (!open || view !== "models") return [];
    const entries = presets.map(presetEntry);
    if (utilityModel)
      entries.push({
        key: "utility",
        name: "Utility",
        provider: utilityModel.provider,
        modelId: utilityModel.modelId,
        thinkingLevel: utilityModel.thinkingLevel,
        fastMode: false,
        active: utilityActive,
      });
    const available =
      integrationOptions && !ownerInfo
        ? entries
        : entries.filter((entry) => !isRetiredModel(entry));
    return searchTerms.length
      ? rankModelMatches(available, searchTerms, (entry) => ({
          names: [entry.name, entry.modelId],
          qualifiers: [
            entry.provider,
            entry.thinkingLevel,
            ...(ownerInfo && entry.integration
              ? [entry.integration, ownerInfo(entry.integration).name]
              : []),
          ],
        }))
      : available;
  }, [
    open,
    view,
    presets,
    activePreset?.id,
    utilityModel,
    utilityActive,
    searchTerms,
    integrationOptions,
    ownerInfo,
  ]);

  let filteredGroups = open && view === "models" ? visibleGroups : emptyGroups;
  if (searching && filteredGroups.length) {
    // Read runtime labels and IDs in the observer: they can change without a new group reference.
    const candidates = visibleGroups.flatMap((group) =>
      group.models.map((model) => ({ model, group })),
    );
    const matches = rankModelMatches(candidates, searchTerms, ({ model, group }) => ({
      names: [model.name, pickerModelId(model)],
      qualifiers: [group.name, model.provider, group.integration ?? ""],
    }));
    const problems = rankModelMatches(
      visibleGroups.filter((group) => group.problem),
      searchTerms,
      ({ name, integration }) => ({ names: [name], qualifiers: [integration ?? ""] }),
    );
    filteredGroups = [
      ...(matches.length
        ? [{ id: "search-results", name: "Models", models: matches.map(({ model }) => model) }]
        : emptyGroups),
      ...problems,
    ];
  }

  const activeName =
    (!integrationOptions && isRetiredModel(configuration) ? retiredModelName : undefined) ??
    // An integration's button names the model itself; its preset is among the facts.
    (integrationOptions ? undefined : activePreset?.name) ??
    currentModelName ??
    selectedModel?.name ??
    (configuration?.modelId ? configuration.modelId : placeholder);
  const displayThinking = integrationOptions ? undefined : configuration?.thinkingLevel;
  const displayFast = !integrationOptions && Boolean(configuration?.fastMode);
  const thinkingText =
    hasValue && displayThinking && displayThinking !== "off"
      ? reasoningLabel(displayThinking)
      : undefined;

  const { anchor: factsAnchor, hide: hideFacts, show: showFacts } = useTooltip(Boolean(facts));

  const previousView = useRef(view);
  useEffect(() => {
    const viewChanged = previousView.current !== view;
    previousView.current = view;
    // On pointer activation, the pressed control takes native focus. Later
    // view changes still focus the appropriate control.
    if (!open || preview || (!focusOnOpen && !viewChanged)) return;
    // The portal is initially hidden while PopoverContent positions it. Focus
    // after that layout commits, including keyboard opens directly into search.
    const frame = requestAnimationFrame(() => {
      const target =
        view === "models"
          ? searchRef.current
          : view === "configure"
            ? configureBackRef.current
            : null;
      if (target && document.activeElement !== target) target.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [focusOnOpen, open, preview, view]);

  const reset = () => {
    setDefaultMenu(undefined);
    setView(hasCurrent ? "current" : "models");
    setEditedOptions(undefined);
    setQuery("");
    setDraftIdentity(undefined);
    setDraftThinkingLevel(undefined);
    setDraftFastMode(false);
  };

  const close = () => {
    setOpen(false);
    reset();
    restoreFocus?.();
  };

  const selectPreset = (entry: PresetEntry) => {
    const { preset } = entry;
    if (preset && onSelectPreset) onSelectPreset(preset);
    else
      onSelect({
        provider: entry.provider,
        modelId: entry.modelId,
        thinkingLevel: entry.thinkingLevel,
        fastMode: entry.fastMode,
        ...(preset
          ? {
              preset: {
                id: preset.id,
                ...(preset.promptFile === undefined ? null : { promptFile: preset.promptFile }),
              },
            }
          : null),
      });
  };

  const defaultButton = (entry: PresetEntry) =>
    presetDefaults &&
    entry.preset && (
      <PresetDefaultButton
        preset={entry.preset}
        defaults={presetDefaults}
        open={defaultMenu?.entry.key === entry.key}
        onOpen={(anchor) =>
          setDefaultMenu((menu) => (menu?.entry.key === entry.key ? undefined : { entry, anchor }))
        }
      />
    );

  const showModels = () => {
    setDefaultMenu(undefined);
    setView("models");
    setQuery("");
  };

  const configureModel = (model: PickerModel) => {
    const { provider } = model;
    const modelId = pickerModelId(model);
    const identity = { integration: pickerIntegration(model), provider, modelId };
    const isCurrent =
      configuration?.provider === provider &&
      configuration.modelId === modelId &&
      ownerOf(configuration) === ownerOf(identity);
    const levels = runsOnPlugin(identity) ? undefined : model.availableThinkingLevels;
    const supportedCurrentLevel =
      isCurrent && configuration?.thinkingLevel && levels?.includes(configuration.thinkingLevel)
        ? configuration.thinkingLevel
        : undefined;
    setDraftIdentity({ ...ownerPart(identity), provider, modelId });
    setDraftOptions(isCurrent ? configuration.options : undefined);
    setDraftThinkingLevel(supportedCurrentLevel ?? (levels?.length === 1 ? levels[0] : "off"));
    setDraftFastMode(Boolean(isCurrent && model.fastMode && configuration?.fastMode));
    setView("configure");
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) reset();
        else {
          onOpen?.();
          setView(hasCurrent ? "current" : "models");
        }
      }}
    >
      {!anchorRef && (
        <PopoverTrigger
          variant="ghost"
          size="sm"
          className={cn(
            modelChipClassName,
            "hover:bg-muted/70 hover:text-foreground transition-colors",
            // Room for all three facts wherever the composer has it.
            effort && "max-w-[min(26rem,100%)]",
            className,
          )}
          data-cake-hint-key="m"
          aria-label={ariaLabel}
          aria-description={facts ?? ownerLabel}
          onMouseEnter={(event) => {
            if (!open) showFacts(event.currentTarget);
          }}
          onMouseLeave={hideFacts}
          onMouseDown={hideFacts}
          onFocus={(event) => {
            if (!open && event.currentTarget.matches(":focus-visible"))
              showFacts(event.currentTarget);
          }}
          onBlur={hideFacts}
        >
          <span className="flex min-w-0 items-center gap-1">
            {ownerLabel && (
              <span
                className={cn(
                  "max-w-32 truncate text-muted-foreground",
                  effort ? "min-w-0" : "shrink-0",
                )}
              >
                {ownerLabel}
              </span>
            )}
            {ownerLabel && (
              <span aria-hidden="true" className="text-muted-foreground">
                ·
              </span>
            )}
            <span
              className={cn(
                "truncate font-semibold text-foreground",
                // The model's name gives way first. Anything less than nearly all of the
                // shrinking would cut a letter off the other two as well.
                effort && "min-w-6 shrink-[99999]",
              )}
            >
              {activeName}
            </span>
            {effort && <span className="min-w-0 truncate text-muted-foreground">· {effort}</span>}
            {thinkingText && (
              <span className="shrink-0 text-muted-foreground max-[520px]:hidden">
                · {thinkingText}
              </span>
            )}
            {showFastMode && displayFast && (
              <span className="shrink-0 text-muted-foreground max-[580px]:hidden">· Fast</span>
            )}
          </span>
          <div className="flex shrink-0 items-center gap-1 text-muted-foreground">
            {triggerTrailing}
            <IconSizeProvider size="inline">
              <ChevronDownIcon />
            </IconSizeProvider>
          </div>
        </PopoverTrigger>
      )}
      {factsAnchor && facts && !open && (
        <TooltipBubble
          label={facts}
          anchor={factsAnchor}
          placement="above"
          wrap
          className="whitespace-pre-line"
        />
      )}
      <PopoverContent
        anchorRef={anchorRef}
        preview={preview}
        focusOnOpen={focusOnOpen}
        restoreFocus={restoreFocus}
        side="top"
        align="start"
        className={cn(
          "w-[360px] max-w-[calc(100vw-24px)] overflow-hidden rounded-2xl border border-border bg-card p-0 shadow-2xl",
          defaultMenu && "overflow-visible",
        )}
        aria-label={ariaLabel}
        data-slot="model-picker"
        onKeyDown={(event) => {
          if (
            event.key !== "Tab" ||
            event.ctrlKey ||
            event.metaKey ||
            event.altKey ||
            event.nativeEvent.isComposing ||
            event.defaultPrevented
          )
            return;
          const controls = event.currentTarget.querySelectorAll<HTMLElement>(
            'input:not(:disabled), select:not(:disabled), button:not(:disabled):not([tabindex="-1"])',
          );
          const first = controls[0];
          const last = controls[controls.length - 1];
          const next = event.shiftKey
            ? event.target === first
              ? last
              : undefined
            : event.target === last
              ? first
              : undefined;
          if (next) {
            event.preventDefault();
            next.focus();
          }
        }}
      >
        <div
          // A short view makes room for the integration list, which would otherwise be cut off.
          className="p-3.5 space-y-3 has-[[data-slot=model-integration-filter]]:min-h-56"
          key={view}
        >
          {view !== "configure" && integrationChoice?.(showModels)}
          {view === "current" && hasCurrent && configuration && (
            <>
              <header className="mb-3 flex items-start justify-between gap-2">
                <span className="min-w-0 flex-1">
                  <strong className="block truncate text-sm font-semibold text-foreground">
                    {selectedModel?.name ?? currentModelName ?? activeName}
                  </strong>
                  <small
                    className={cn(
                      "block truncate text-xs text-muted-foreground",
                      hasValue && "font-mono",
                    )}
                  >
                    {describe(configuration)}
                  </small>
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  type="button"
                  onClick={showModels}
                  className="h-auto p-0 text-xs text-accent hover:underline hover:bg-transparent flex items-center gap-0.5"
                >
                  <span>Change model</span>
                  <span aria-hidden="true">›</span>
                </Button>
              </header>
              {!currentPlugin &&
                selectedModel &&
                (selectedModel.availableThinkingLevels?.length ?? 0) > 0 && (
                  <section className="mt-3 grid gap-1.5" aria-label="Reasoning effort">
                    <span>
                      <strong className="block text-xs font-medium text-foreground">
                        Reasoning
                      </strong>
                      <small className="block text-xs text-muted-foreground">
                        Choose how much time this model spends thinking.
                      </small>
                    </span>
                    <SegmentedControlGroup
                      size="sm"
                      className="w-full flex"
                      aria-label="Reasoning level"
                    >
                      {selectedModel.availableThinkingLevels?.map((level) => (
                        <SegmentedControlButton
                          type="button"
                          size="sm"
                          className="flex-1"
                          active={(configuration?.thinkingLevel ?? "off") === level}
                          key={level}
                          onClick={() => {
                            close();
                            onSelect({
                              ...(configuration?.options
                                ? { options: configuration.options }
                                : null),
                              provider: configuration!.provider,
                              modelId: configuration!.modelId,
                              ...(configuration?.preset ? { preset: configuration.preset } : null),
                              thinkingLevel: level,
                              fastMode: Boolean(configuration?.fastMode),
                            });
                          }}
                        >
                          {reasoningLabel(level)}
                        </SegmentedControlButton>
                      ))}
                    </SegmentedControlGroup>
                  </section>
                )}
              {!currentPlugin && showFastMode && selectedModel?.fastMode && (
                <section
                  className="mt-3 flex items-center justify-between gap-2"
                  aria-label="Fast mode setting"
                >
                  <span>
                    <strong className="block text-xs font-medium text-foreground">Fast mode</strong>
                    <small className="block text-xs text-muted-foreground">
                      Use priority processing for this model.
                    </small>
                  </span>
                  <FastModeToggle
                    enabled={Boolean(configuration?.fastMode)}
                    onToggle={(enabled) => {
                      onSelect({
                        ...(configuration?.options ? { options: configuration.options } : null),
                        provider: configuration!.provider,
                        modelId: configuration!.modelId,
                        thinkingLevel: configuration?.thinkingLevel ?? "off",
                        fastMode: enabled,
                        ...(configuration?.preset ? { preset: configuration.preset } : null),
                      });
                    }}
                  />
                </section>
              )}
              {currentEntry && presetDefaults && (
                <section
                  className="mt-3 flex items-center justify-between gap-2"
                  aria-label="Default for new sessions"
                >
                  <span className="min-w-0">
                    <strong className="block text-xs font-medium text-foreground">
                      New sessions
                    </strong>
                    <small className="block truncate text-xs text-muted-foreground">
                      {currentEntry.name}
                    </small>
                  </span>
                  {defaultButton(currentEntry)}
                </section>
              )}
              {Boolean(currentFields?.length) && (
                <>
                  <section
                    className="mt-3 grid max-h-48 gap-2 overflow-auto"
                    aria-label="Integration options"
                  >
                    <IntegrationOptions
                      fields={currentFields}
                      options={editedOptions ?? configuration.options}
                      onChange={setEditedOptions}
                    />
                  </section>
                  <footer className="mt-3 flex justify-end gap-2 border-t border-border pt-2.5">
                    <Button variant="ghost" size="sm" onClick={close}>
                      Cancel
                    </Button>
                    <Button
                      size="sm"
                      disabled={!editedOptions}
                      onClick={() => {
                        const options = editedOptions;
                        close();
                        onSelect({
                          ...ownerPart(configuration),
                          ...(options ? { options } : null),
                          provider: configuration.provider,
                          modelId: configuration.modelId,
                          ...(configuration.preset ? { preset: configuration.preset } : null),
                          thinkingLevel: configuration.thinkingLevel ?? "off",
                          fastMode: Boolean(configuration.fastMode),
                        });
                      }}
                    >
                      Apply
                    </Button>
                  </footer>
                </>
              )}
              {allowClear && onClear && (
                <footer className="mt-3 flex justify-end border-t border-border pt-2">
                  <Button
                    variant="ghost"
                    size="sm"
                    className="text-xs text-muted-foreground hover:text-foreground"
                    onClick={() => {
                      close();
                      onClear();
                    }}
                  >
                    Clear selection
                  </Button>
                </footer>
              )}
            </>
          )}

          {view === "models" && (
            <>
              <header className="flex items-center justify-between px-0.5">
                <strong className="text-xs font-semibold text-foreground">Choose model</strong>
                {preview && (
                  <span className="text-xs text-muted-foreground">Press Tab to search</span>
                )}
              </header>
              <div className="relative">
                <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground">
                  <SearchIcon size={13} />
                </span>
                <Input
                  ref={searchRef}
                  autoFocus={!preview && focusOnOpen}
                  className="h-8 pl-8 pr-3 text-xs bg-muted/40 border-border focus:border-accent/60"
                  aria-label="Search presets and models"
                  placeholder="Search presets and models…"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                />
              </div>
              <div className="max-h-60 space-y-3 overflow-y-auto pr-1 text-xs">
                {filteredPresets.length > 0 && (
                  <section aria-label="Model presets" className="space-y-1">
                    <h3 className="px-2 py-1 text-xs font-medium text-muted-foreground">Presets</h3>
                    {filteredPresets.map((entry) => (
                      <NavItem
                        key={entry.key}
                        active={entry.active}
                        label={
                          <span className="flex items-center gap-1.5 font-semibold">
                            {entry.active && (
                              <span
                                className="size-1.5 rounded-full bg-accent"
                                aria-hidden="true"
                              />
                            )}
                            {entry.name}
                          </span>
                        }
                        description={
                          presetDefaults ? (
                            <span className="block truncate">
                              {!runsOnPlugin(entry) &&
                                `${reasoningLabel(entry.thinkingLevel)}${entry.fastMode ? " · Fast" : ""} · `}
                              {describe(entry)}
                            </span>
                          ) : (
                            describe(entry)
                          )
                        }
                        onClick={() => {
                          close();
                          selectPreset(entry);
                        }}
                        trailing={
                          defaultButton(entry) ??
                          (!presetDefaults && !runsOnPlugin(entry) && (
                            <div className="flex shrink-0 items-center gap-1 font-mono text-xs">
                              <Badge variant="outline" className="text-xs font-medium">
                                {reasoningLabel(entry.thinkingLevel)}
                              </Badge>
                              {entry.fastMode && (
                                <Badge variant="accent" className="text-xs font-semibold">
                                  Fast
                                </Badge>
                              )}
                            </div>
                          ))
                        }
                      />
                    ))}
                  </section>
                )}
                {filteredGroups.map((group) => (
                  <section
                    aria-label={group.name}
                    key={group.id}
                    className="space-y-1 pt-1.5 border-t border-border first:border-t-0 first:pt-0"
                  >
                    <h3 className="flex items-center gap-1.5 px-2 py-1 text-xs font-medium text-muted-foreground">
                      {group.identity && (
                        <IntegrationIcon integration={group.identity} decorative />
                      )}
                      <span className="min-w-0 truncate">{group.name}</span>
                    </h3>
                    {group.problem && (
                      <p className="break-words px-2 pb-1 text-muted-foreground">{group.problem}</p>
                    )}
                    {group.models.map((model) => {
                      const modelId = pickerModelId(model);
                      const integration = pickerIntegration(model);
                      const detail = "detail" in model ? model.detail : undefined;
                      const key = modelKey(model.provider, modelId);
                      return (
                        <NavItem
                          key={searching || group.integration ? `${integration} ${key}` : modelId}
                          label={model.name}
                          description={
                            searching
                              ? describe({ integration, provider: model.provider, modelId }, detail)
                              : (detail ?? (group.integration ? key : modelId))
                          }
                          onClick={() => configureModel(model)}
                          trailing={
                            <span aria-hidden="true" className="text-muted-foreground">
                              ›
                            </span>
                          }
                        />
                      );
                    })}
                  </section>
                ))}
                {loading && (
                  <p className="px-2 py-1 text-muted-foreground" role="status">
                    Loading integrations…
                  </p>
                )}
                {!loading && filteredPresets.length === 0 && filteredGroups.length === 0 && (
                  <p className="p-3 text-center text-xs text-muted-foreground">
                    {integrationOptions && !query && !error
                      ? "Using the integration default"
                      : "No matching models"}
                  </p>
                )}
              </div>
              {openPresetSettings && (
                <div className="pt-2 border-t border-border">
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-auto w-full justify-between text-xs text-accent hover:underline hover:bg-transparent px-1 py-1"
                    type="button"
                    onClick={() => {
                      close();
                      openPresetSettings();
                    }}
                  >
                    <span>Manage model presets in Settings</span>
                    <span aria-hidden="true">→</span>
                  </Button>
                </div>
              )}
              {allowClear && onClear && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="mt-1 h-auto w-full text-center text-xs text-muted-foreground hover:underline hover:bg-transparent"
                  type="button"
                  onClick={() => {
                    close();
                    onClear();
                  }}
                >
                  Clear model
                </Button>
              )}
            </>
          )}

          {view === "configure" && draftModel && draftIdentity && (
            <>
              <header className="mb-2.5 flex items-center gap-2">
                <IconButton
                  ref={configureBackRef}
                  tooltip="Back to models"
                  className="size-6"
                  onClick={showModels}
                >
                  <span aria-hidden="true">‹</span>
                </IconButton>
                <span className="min-w-0 flex-1">
                  <strong className="block truncate text-xs font-semibold text-foreground">
                    {draftModel.name}
                  </strong>
                  <small
                    className={cn(
                      "block truncate text-xs text-muted-foreground",
                      draftIdentity.modelId && "font-mono",
                    )}
                  >
                    {ownerOf(draftIdentity)
                      ? describe(
                          draftIdentity,
                          "detail" in draftModel ? draftModel.detail : undefined,
                        )
                      : draftIdentity.modelId}
                  </small>
                </span>
              </header>
              {!!draftLevels?.length && (
                <section className="mt-3 grid gap-1.5" aria-label="Reasoning level">
                  <span>
                    <strong className="block text-xs font-medium text-foreground">Reasoning</strong>
                    <small className="block text-xs text-muted-foreground">
                      Available levels are provided by this model.
                    </small>
                  </span>
                  <SegmentedControlGroup size="sm" className="w-full flex">
                    {draftLevels.map((level) => (
                      <SegmentedControlButton
                        type="button"
                        size="sm"
                        className="flex-1"
                        active={draftLevel === level}
                        key={level}
                        onClick={() => setDraftThinkingLevel(level)}
                      >
                        {reasoningLabel(level)}
                      </SegmentedControlButton>
                    ))}
                  </SegmentedControlGroup>
                </section>
              )}
              {!draftPlugin && showFastMode && draftModel.fastMode && (
                <section
                  className="mt-3 flex items-center justify-between gap-2"
                  aria-label="Fast mode setting"
                >
                  <span>
                    <strong className="block text-xs font-medium text-foreground">Fast mode</strong>
                    <small className="block text-xs text-muted-foreground">
                      Use priority processing for this model.
                    </small>
                  </span>
                  <FastModeToggle enabled={draftFastMode} onToggle={setDraftFastMode} />
                </section>
              )}
              {configureOptions &&
                "options" in draftModel &&
                Boolean(draftModel.options?.length) && (
                  <div className="grid max-h-48 gap-2 overflow-auto">
                    <IntegrationOptions
                      fields={draftModel.options}
                      options={draftOptions}
                      onChange={setDraftOptions}
                    />
                  </div>
                )}
              {draftNeedsThinkingLevel && (
                <Callout variant="warning" className="mt-2 p-2">
                  Choose a reasoning level to continue.
                </Callout>
              )}
              <footer className="mt-3 flex justify-end gap-2 border-t border-border pt-2.5">
                <Button variant="ghost" size="sm" onClick={close}>
                  Cancel
                </Button>
                <Button
                  size="sm"
                  disabled={draftNeedsThinkingLevel}
                  onClick={() => {
                    close();
                    onSelect({
                      ...draftIdentity,
                      ...(configureOptions && draftOptions ? { options: draftOptions } : null),
                      thinkingLevel: draftLevel ?? "off",
                      fastMode: draftModel.fastMode ? draftFastMode : false,
                    });
                  }}
                >
                  Apply
                </Button>
              </footer>
            </>
          )}
          {error && !filteredGroups.some((group) => group.problem === error) && (
            <p className="mt-2 text-xs text-destructive" role="alert">
              {error}
            </p>
          )}
        </div>
        {defaultMenu?.entry.preset && presetDefaults && (
          <PresetDefaultMenu
            key={defaultMenu.entry.key}
            preset={defaultMenu.entry.preset}
            defaults={presetDefaults}
            anchor={defaultMenu.anchor}
            onUse={() => {
              const { entry } = defaultMenu;
              close();
              if (!entry.active) selectPreset(entry);
            }}
            onClose={() => setDefaultMenu(undefined)}
          />
        )}
      </PopoverContent>
    </Popover>
  );
});
