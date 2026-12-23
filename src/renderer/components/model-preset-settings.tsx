import { useEffect, useState, type FormEvent } from "react";
import { observer } from "r-state-tree/react";
import type { ModelPreset } from "../../contracts/conversations/session-contract";
import type { ModelPresetCreateInput } from "../../contracts/model-presets/model-preset-data";
import { isRetiredModel, retiredModelName } from "../../contracts/model-presets/retired-model";
import { modelPresetDragType } from "../lib/model-preset-drag";
import { cn } from "../lib/utils";
import { integrationName, modelEligibility } from "./settings-model-eligibility";
import { IntegrationChoice } from "./integration-choice";
import { IntegrationOptions } from "./integration-options";
import { ModelPicker, reasoningLabel } from "./model-picker";
import { presetDefaultLabel } from "../lib/preset-default-label";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { IconButton } from "./ui/icon-button";
import { GripIcon } from "./ui/icons";
import { Input } from "./ui/input";
import { Textarea } from "./ui/textarea";
import { ErrorNotice } from "./error-notice";
import { Callout } from "./ui/callout";
import type {
  ModelPresetResolutionStatus,
  ModelPresetSettingsStore,
} from "../stores/ModelPresetSettingsStore";

const emptyDraft = (): ModelPresetCreateInput => ({
  name: "",
  provider: "",
  modelId: "",
  thinkingLevel: "off",
  fastMode: false,
});

const unresolvedLabel = (status: ModelPresetResolutionStatus) => {
  if (status === "unknown") return "Model unavailable";
  if (status === "unauthenticated") return "Authentication required";
  if (status === "unavailable") return "Model unavailable";
  if (status === "unsupported-thinking-level") return "Thinking level unavailable";
  if (status === "unsupported-fast-mode") return "Fast mode unavailable";
  return undefined;
};

/** A default on another integration covers sessions only. Say what everything else uses. */
const IntegrationDefaultScope = observer(function IntegrationDefaultScope({
  settings,
}: {
  settings: ModelPresetSettingsStore;
}) {
  const preset = settings.integrationDefault;
  if (!preset) return null;
  const { catalog, coordinatorCatalog } = settings;
  const checking = !catalog.integrations.loaded || (catalog.loading && !catalog.models.length);
  const unusable = !checking && settings.resolutionStatus(preset) !== "available";
  const fallback = coordinatorCatalog.presets.find(
    (candidate) => candidate.id === coordinatorCatalog.defaultPresetId,
  );
  return (
    <Callout variant={unusable ? "warning" : "default"} role="status">
      {unusable && (
        <span>
          “{preset.name}” can’t be used right now. New sessions will ask for a model; Cake won’t
          switch to another one.
        </span>
      )}
      <span>
        “{preset.name}” runs new sessions and their subagents on{" "}
        {integrationName(catalog, preset.integration)}. Global Chat, Project Chats and Side Chats
        always run on Pi:{" "}
        {fallback
          ? `without a Pi model of their own, they use “${fallback.name}”.`
          : "add a Pi preset for them, or choose a Pi model in each chat."}{" "}
        Automations and project icons need a Pi model too.
      </span>
    </Callout>
  );
});

export const ModelPresetSettings = observer(function ModelPresetSettings({
  settings,
}: {
  settings: ModelPresetSettingsStore;
}) {
  const [editingId, setEditingId] = useState<string | "new" | undefined>();
  const [draft, setDraft] = useState(emptyDraft);
  const integration = draft.integration ?? "pi";
  const groups = settings.catalog.groupsFor(integration);
  const plugin = integration !== "pi";
  const { integrations } = settings.catalog;
  const hasCustom = integrations.hasCustom;
  const missingOwner = (owner?: string) =>
    integrations.unavailable(owner, Boolean(integrations.error));
  const permanentDefault = settings.coordinatorCatalog.defaultPresetId;
  const models = groups.flatMap((group) => group.models);
  const selected = models.find(
    (model) => model.provider === draft.provider && model.id === draft.modelId,
  );
  const catalog = settings.catalog.catalogs.find((info) => info.integration === integration);
  const defaults = catalog?.defaults ?? models[0]?.defaults;
  const optionModel =
    selected ??
    (!draft.modelId &&
      models.find(
        (model) => model.provider === defaults?.provider && model.id === defaults?.modelId,
      ));
  const fields = (optionModel && optionModel.options) || catalog?.options;
  const canSave = Boolean(
    draft.name.trim() &&
    (plugin || (draft.provider && draft.modelId)) &&
    !settings.saving &&
    !settings.catalog.integrations.unavailable(integration, true),
  );
  const [draggedId, setDraggedId] = useState<string>();
  const [dropTargetId, setDropTargetId] = useState<string>();

  useEffect(() => {
    if (!settings.sectionRequestRevision) return;
    requestAnimationFrame(() =>
      document.getElementById("model-presets-title")?.scrollIntoView({ behavior: "smooth" }),
    );
  }, [settings.sectionRequestRevision]);

  const begin = async (preset?: ModelPreset) => {
    if (preset) {
      const contents = preset.promptFile ? await settings.readPrompt(preset.id) : { prompt: "" };
      if (!contents) return;
      setDraft({ ...preset, ...(preset.promptFile ? { prompt: contents.prompt } : null) });
    } else setDraft(emptyDraft());
    setEditingId(preset?.id ?? "new");
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!canSave) return;
    const value = { ...draft, name: draft.name.trim() };
    if (editingId === "new") void settings.createPreset(value);
    else if (editingId) void settings.updatePreset({ ...value, id: editingId });
    setEditingId(undefined);
  };

  return (
    <section className="grid gap-1.5" aria-labelledby="model-presets-title">
      <header className="flex items-center justify-between gap-3 px-0.5">
        <h2 id="model-presets-title" className="text-xs font-semibold text-foreground">
          Model Presets
        </h2>
        <div className="flex items-center gap-1.5">
          <Button
            variant="outline"
            size="sm"
            type="button"
            className="rounded-sm"
            onClick={() => begin()}
          >
            New preset
          </Button>
        </div>
      </header>
      {settings.catalog.error && (
        <ErrorNotice title="Could not load models" {...settings.catalog.error} />
      )}
      <div className="divide-y divide-border/60 rounded-lg border border-border/80 bg-card/50">
        {settings.presets.length === 0 && !editingId && (
          <p className="px-3.5 py-2.5 text-xs text-muted-foreground">
            {hasCustom
              ? "Your first preset becomes the default for new sessions."
              : "Your first preset becomes the default model for new chats and sessions."}
          </p>
        )}
        {settings.presets.map((preset) => {
          const status = settings.resolutionStatus(preset);
          const retired = (preset.integration ?? "pi") === "pi" && isRetiredModel(preset);
          const missing = missingOwner(preset.integration);
          const disabled =
            retired || settings.catalog.integrations.unavailable(preset.integration, true);
          const unavailable = missing
            ? `Integration unavailable: ${preset.integration}`
            : retired
              ? retiredModelName
              : unresolvedLabel(status);
          const isGoTo = settings.goToPresetId === preset.id;
          const defaultStatus = settings.defaultStatus(preset.id);
          const isDefault = isGoTo && settings.activeTemporaryDefaults.length === 0;
          return (
            <article
              key={preset.id}
              data-preset-id={preset.id}
              className={cn(
                "flex items-center justify-between gap-4 px-3.5 py-2.5 transition-[opacity,background-color]",
                draggedId === preset.id && "opacity-45",
                dropTargetId === preset.id && "bg-accent/10",
              )}
              onDragEnter={(event) => {
                if (
                  event.dataTransfer.types.includes(modelPresetDragType) &&
                  draggedId !== preset.id
                )
                  setDropTargetId(preset.id);
              }}
              onDragOver={(event) => {
                if (!event.dataTransfer.types.includes(modelPresetDragType)) return;
                event.preventDefault();
                event.dataTransfer.dropEffect = "move";
              }}
              onDrop={(event) => {
                event.preventDefault();
                const sourceId = event.dataTransfer.getData(modelPresetDragType);
                if (sourceId) void settings.reorderPreset(sourceId, preset.id);
                setDraggedId(undefined);
                setDropTargetId(undefined);
              }}
            >
              <div className="flex min-w-0 items-center gap-2.5">
                <IconButton
                  draggable
                  className="size-7 shrink-0 cursor-grab text-muted-foreground active:cursor-grabbing"
                  tooltip={`Reorder ${preset.name}`}
                  ariaLabel={`Drag to reorder ${preset.name}`}
                  onDragStart={(event) => {
                    event.dataTransfer.effectAllowed = "move";
                    event.dataTransfer.setData(modelPresetDragType, preset.id);
                    setDraggedId(preset.id);
                  }}
                  onDragEnd={() => {
                    setDraggedId(undefined);
                    setDropTargetId(undefined);
                  }}
                >
                  <GripIcon />
                </IconButton>
                <div className="min-w-0">
                  <strong className="block truncate text-xs font-medium text-foreground">
                    {preset.name}
                  </strong>
                  {hasCustom && (
                    <small
                      className="block break-words text-xs text-muted-foreground"
                      title={preset.integration}
                    >
                      {modelEligibility(settings.catalog, preset.integration)}
                    </small>
                  )}
                  {(preset.modelId || hasCustom) && (
                    <small className="block truncate font-mono text-xs text-muted-foreground">
                      {preset.modelId
                        ? preset.integration && preset.integration !== "pi"
                          ? `${preset.provider}/${preset.modelId}`
                          : `${preset.provider}/${preset.modelId} · ${reasoningLabel(preset.thinkingLevel)}`
                        : "Integration default"}
                      {preset.fastMode ? " · Fast" : ""}
                    </small>
                  )}
                  {defaultStatus && !isDefault && (
                    <Badge
                      size="xs"
                      variant={defaultStatus.kind === "current" ? "accent" : "outline"}
                      className="mt-1"
                    >
                      {presetDefaultLabel(defaultStatus)}
                    </Badge>
                  )}
                  {hasCustom &&
                    preset.id !== settings.defaultPresetId &&
                    preset.id === permanentDefault && (
                      <Badge size="xs" className="mt-1">
                        Permanent chat default
                      </Badge>
                    )}
                  {unavailable && (
                    <Badge variant="destructive" size="xs" className="mt-1">
                      {unavailable}
                    </Badge>
                  )}
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1.5 text-xs">
                <Button
                  variant={isDefault ? "outline" : "ghost"}
                  size="sm"
                  className="rounded-sm"
                  aria-pressed={isDefault}
                  disabled={disabled}
                  title={
                    !hasCustom
                      ? "Use for new conversations"
                      : (preset.integration ?? "pi") === "pi"
                        ? "Use for new sessions and permanent chats"
                        : "Use for new sessions only"
                  }
                  onClick={() => void settings.setDefaultPreset(preset.id)}
                >
                  {isDefault ? "Default" : isGoTo ? "Switch back" : "Set default"}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  className="rounded-sm"
                  onClick={() => begin(preset)}
                >
                  Edit
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  className="rounded-sm"
                  disabled={disabled}
                  onClick={() => void settings.duplicatePreset(preset.id)}
                >
                  Duplicate
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  className="rounded-sm"
                  onClick={() => void settings.deletePreset(preset.id)}
                >
                  Delete
                </Button>
              </div>
            </article>
          );
        })}
      </div>
      <IntegrationDefaultScope settings={settings} />
      {editingId && (
        <form
          className="divide-y divide-border/60 rounded-lg border border-border/80 bg-card/50"
          onSubmit={submit}
        >
          <label className="flex items-center justify-between gap-4 px-3.5 py-2.5 text-sm">
            <span className="text-xs font-medium text-foreground">Name</span>
            <Input
              autoFocus
              className="h-8 w-64 rounded-sm text-xs"
              value={draft.name}
              maxLength={80}
              placeholder="e.g. Deep review"
              onChange={(event) => setDraft({ ...draft, name: event.target.value })}
            />
          </label>
          {(hasCustom || missingOwner(integration)) && (
            <div className="grid gap-1 px-3.5 py-2.5">
              <IntegrationChoice
                integrations={settings.catalog.integrations}
                value={integration}
                onChange={(next) => {
                  const { integration: _owner, options: _options, ...metadata } = draft;
                  setDraft({
                    ...metadata,
                    provider: "",
                    modelId: "",
                    thinkingLevel: "off",
                    fastMode: false,
                    ...(next === "pi" ? null : { integration: next }),
                  });
                }}
              />
              {hasCustom && (
                <small className="break-words text-xs text-muted-foreground" title={integration}>
                  {modelEligibility(settings.catalog, integration)}
                </small>
              )}
              {catalog?.error && (
                <ErrorNotice title="Could not load models" message={catalog.error} />
              )}
            </div>
          )}
          {(!plugin || (integrations.available(integration) && models.length > 0)) && (
            <div className="flex items-center justify-between gap-4 px-3.5 py-2.5 text-sm">
              <span className="text-xs font-medium text-foreground">
                {plugin ? "Model" : "Model & thinking"}
              </span>
              <ModelPicker
                key={integration}
                ariaLabel="Preset model"
                placeholder={plugin ? "Integration default" : "Choose model & thinking"}
                allowClear={plugin}
                onClear={() => {
                  const { options: _options, ...rest } = draft;
                  setDraft({
                    ...rest,
                    provider: "",
                    modelId: "",
                    thinkingLevel: "off",
                    fastMode: false,
                  });
                }}
                groups={() => groups}
                onOpen={() => void settings.catalog.revalidate()}
                currentModelName={
                  groups
                    .find((group) => group.id === draft.provider)
                    ?.models.find((model) => model.id === draft.modelId)?.name
                }
                integrationOptions={plugin}
                showFastMode
                value={
                  draft.provider && draft.modelId
                    ? {
                        provider: draft.provider,
                        modelId: draft.modelId,
                        thinkingLevel: draft.thinkingLevel,
                        fastMode: draft.fastMode,
                      }
                    : undefined
                }
                onSelect={({ provider, modelId, thinkingLevel, fastMode }) => {
                  const { options, ...rest } = draft;
                  setDraft({
                    ...rest,
                    ...(options && draft.provider === provider && draft.modelId === modelId
                      ? { options }
                      : null),
                    provider,
                    modelId,
                    thinkingLevel,
                    fastMode,
                  });
                }}
              />
            </div>
          )}
          {plugin && integrations.available(integration) && Boolean(fields?.length) && (
            <div className="grid gap-2 px-3.5 py-2.5">
              <IntegrationOptions
                fields={fields}
                options={draft.options}
                onChange={(options) => setDraft({ ...draft, options })}
              />
            </div>
          )}
          <div className="grid gap-1.5 px-3.5 py-2.5">
            {draft.promptFile && (
              <p className="break-all font-mono text-xs text-muted-foreground">
                {draft.promptFile}
              </p>
            )}
            <label htmlFor="model-preset-prompt" className="text-xs font-medium">
              Prompt (optional; shared/project instructions take precedence)
            </label>
            <Textarea
              id="model-preset-prompt"
              value={draft.prompt ?? ""}
              onChange={(event) => setDraft({ ...draft, prompt: event.target.value })}
              rows={4}
            />
          </div>
          <div className="flex justify-end gap-2 px-3.5 py-2.5">
            <Button
              variant="ghost"
              size="sm"
              className="rounded-sm"
              onClick={() => setEditingId(undefined)}
            >
              Cancel
            </Button>
            <Button size="sm" type="submit" className="rounded-sm" disabled={!canSave}>
              Save preset
            </Button>
          </div>
        </form>
      )}
    </section>
  );
});
