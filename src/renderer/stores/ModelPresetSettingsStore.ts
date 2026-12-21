import {
  coordinatorModelCatalog,
  cakeDefaultModelConfiguration,
  isCoordinatorSelection,
  isPiSelection,
} from "../../contracts/model-presets/cake-model-selection";
import { Store, batch, observable, snapshot } from "r-state-tree";
import type {
  ApplicationState,
  ChatConfiguration,
  ModelPreset,
} from "../../contracts/conversations/session-contract";
import type {
  ModelPresetCreateInput,
  ModelPresetUpdateInput,
} from "../../contracts/model-presets/model-preset-data";
import { ClientError } from "../client/Client";
import { ClientContext } from "./context/ClientContext";
import { ModelCatalogContext } from "./context/ModelCatalogContext";
import { describeError } from "../lib/error-details";
import { integrationOff } from "../lib/integration-off";

interface ModelPresetProjection {
  readonly presets: readonly ModelPreset[];
  readonly defaultPresetId?: string;
}

const samePresetProjection = (left: ModelPresetProjection, right: ModelPresetProjection): boolean =>
  left.defaultPresetId === right.defaultPresetId &&
  left.presets.length === right.presets.length &&
  left.presets.every((preset, index) => {
    const candidate = right.presets[index];
    return (
      candidate !== undefined &&
      preset.id === candidate.id &&
      preset.name === candidate.name &&
      preset.integration === candidate.integration &&
      JSON.stringify(preset.options) === JSON.stringify(candidate.options) &&
      preset.provider === candidate.provider &&
      preset.modelId === candidate.modelId &&
      preset.thinkingLevel === candidate.thinkingLevel &&
      preset.fastMode === candidate.fastMode &&
      preset.promptFile === candidate.promptFile
    );
  });

/** What an owner was asked to run, so an answer never outlives an edit to the preset. */
const ownerRequest = ({ id, integration, options, provider, modelId }: ModelPreset) =>
  JSON.stringify([id, integration, options, provider, modelId]);

export type ModelPresetResolutionStatus =
  | "available"
  | "unknown"
  | "unauthenticated"
  | "unavailable"
  | "unsupported-thinking-level"
  | "unsupported-fast-mode";

/**
 * Owns the settings view of the authoritative model-preset projection and its
 * serialized optimistic command queue. Revisions update the rollback baseline
 * during a command without replacing the optimistic view; a newer preset
 * revision wins over a stale command response when the command settles.
 */
export class ModelPresetSettingsStore extends Store {
  readonly presets: ModelPreset[] = observable([]);
  defaultPresetId: string | undefined;
  @snapshot lastUsedConfiguration: ChatConfiguration | undefined;
  saving = false;
  sectionRequestRevision = 0;
  error: string | undefined;
  errorDetails: string | undefined;
  private commandRevision = 0;
  private commandQueue: Promise<unknown> = Promise.resolve();
  private persistedPresets: ModelPreset[] = [];
  private persistedDefaultPresetId: string | undefined;
  private applicationRevision = -1;
  private presetProjectionRevision = -1;
  private readonly authoritativeIds = observable(new Map<string, string>());
  private integrationDefaultCheck: { request: string; problem?: string } | undefined;

  get client() {
    return ClientContext.consume(this)!;
  }

  get catalog() {
    return ModelCatalogContext.consume(this)!;
  }

  applyApplicationState(revision: number, state: ApplicationState) {
    if (revision <= this.applicationRevision) return;
    this.applicationRevision = revision;
    const projection = {
      presets: state.modelPresets,
      defaultPresetId: state.defaultModelPresetId,
    };
    if (
      !samePresetProjection(projection, {
        presets: this.persistedPresets,
        defaultPresetId: this.persistedDefaultPresetId,
      })
    )
      this.presetProjectionRevision = revision;
    this.acceptAuthoritative(projection);
    if (!this.saving) this.restorePersisted();
  }

  resolutionStatus(preset: ModelPreset): ModelPresetResolutionStatus {
    const integration = preset.integration ?? "pi";
    if (this.catalog.integrations.unavailable(integration)) return "unavailable";
    if (integration !== "pi" && !preset.provider && !preset.modelId) return "available";
    const model = this.catalog.models.find(
      (candidate) =>
        (candidate.integration ?? "pi") === integration &&
        candidate.provider === preset.provider &&
        candidate.id === preset.modelId,
    );
    if (!model) return "unknown";
    if (!model.authenticated) return "unauthenticated";
    if (model.available === false) return "unavailable";
    if (integration !== "pi") return "available";
    if (
      model.availableThinkingLevels.length &&
      !model.availableThinkingLevels.includes(preset.thinkingLevel)
    )
      return "unsupported-thinking-level";
    if (preset.fastMode && !model.fastMode) return "unsupported-fast-mode";
    return "available";
  }

  /** A default that only sessions follow: Pi-only chats and background work cannot use it. */
  get integrationDefault() {
    const preset = this.presets.find((candidate) => candidate.id === this.defaultPresetId);
    return isPiSelection(preset) ? undefined : preset;
  }

  /** Why sessions cannot start on the default: its integration is off, or refused the model
   * when last asked about this exact preset. */
  get integrationDefaultProblem() {
    const preset = this.integrationDefault;
    if (!preset) return undefined;
    if (this.catalog.integrations.unavailable(preset.integration))
      return integrationOff(
        this.catalog.integrations,
        preset.integration,
        `The default preset “${preset.name}”`,
      );
    return this.integrationDefaultCheck?.request === ownerRequest(preset)
      ? this.integrationDefaultCheck.problem
      : undefined;
  }

  /** Ask the integration itself; its catalog may not list every model it accepts. */
  async checkIntegrationDefault() {
    // The backend answers for its saved preset, so let an edit still being saved finish first.
    await this.commandQueue;
    const preset = this.integrationDefault;
    if (!preset) return;
    const request = ownerRequest(preset);
    let problem: string | undefined;
    try {
      await this.client.modelPresets.resolve(preset.id, { signal: this.signal });
    } catch (error) {
      // A lost connection says nothing about the model. Starting the session checks again.
      if (!(error instanceof ClientError) || error.kind !== "rejected") return;
      problem = error.message;
    }
    if (this.signal.aborted || !this.integrationDefault) return;
    if (ownerRequest(this.integrationDefault) === request)
      this.integrationDefaultCheck = { request, ...(problem ? { problem } : null) };
  }

  get piPresets() {
    return this.presets.filter((preset) => (preset.integration ?? "pi") === "pi");
  }

  get coordinatorCatalog() {
    return coordinatorModelCatalog({
      presets: this.presets,
      defaultPresetId: this.defaultPresetId,
    });
  }

  get coordinatorDefaultConfiguration() {
    const selection =
      cakeDefaultModelConfiguration(this.coordinatorCatalog) ?? this.piDefaultConfiguration;
    return selection && isCoordinatorSelection(selection, this) ? selection : undefined;
  }

  get piDefaultConfiguration() {
    const selection = this.defaultConfiguration;
    return (selection?.integration ?? "pi") === "pi" ? selection : undefined;
  }

  get defaultConfiguration() {
    const preset = this.presets.find((candidate) => candidate.id === this.defaultPresetId);
    if (preset)
      return {
        ...(preset.integration ? { integration: preset.integration } : null),
        ...(preset.options ? { options: preset.options } : null),
        provider: preset.provider,
        modelId: preset.modelId,
        thinkingLevel: preset.thinkingLevel,
        fastMode: preset.fastMode,
        preset: {
          id: preset.id,
          ...(preset.promptFile === undefined ? null : { promptFile: preset.promptFile }),
        },
      } satisfies ChatConfiguration;
    return this.lastUsedConfiguration ? { ...this.lastUsedConfiguration } : undefined;
  }

  /** Records the configuration a chat is actually running with for the no-default fallback. */
  recordUsage(configuration: ChatConfiguration) {
    const current = this.lastUsedConfiguration;
    if (
      current &&
      current.integration === configuration.integration &&
      JSON.stringify(current.options) === JSON.stringify(configuration.options) &&
      current.provider === configuration.provider &&
      current.modelId === configuration.modelId &&
      current.thinkingLevel === configuration.thinkingLevel &&
      current.fastMode === configuration.fastMode &&
      current.preset?.id === configuration.preset?.id &&
      current.preset?.promptFile === configuration.preset?.promptFile
    )
      return;
    this.lastUsedConfiguration = { ...configuration };
  }

  requestSection() {
    this.sectionRequestRevision += 1;
  }

  async readPrompt(id: string) {
    this.error = undefined;
    this.errorDetails = undefined;
    try {
      return await this.client.modelPresets.readPrompt({ id }, { signal: this.signal });
    } catch (error) {
      this.setError(error);
      return undefined;
    }
  }

  createPreset(preset: ModelPresetCreateInput) {
    const configuration = { ...preset };
    delete configuration.prompt;
    const optimisticId = crypto.randomUUID();
    const revision = this.beginOptimistic(
      [...this.presets, { ...configuration, id: optimisticId }],
      this.defaultPresetId ?? optimisticId,
    );
    return this.enqueue(revision, async () => {
      const knownIds = new Set(this.persistedPresets.map((candidate) => candidate.id));
      const state = await this.client.modelPresets.create(preset, {
        signal: this.signal,
      });
      // Creation appends its result to the projection. Prefer the last new id so a
      // preset created by another window just before this command cannot capture
      // queued edits that still reference our optimistic id.
      const created = state.presets.findLast((candidate) => !knownIds.has(candidate.id));
      if (created) this.authoritativeIds.set(optimisticId, created.id);
      return state;
    });
  }

  updatePreset(preset: ModelPresetUpdateInput) {
    const configuration = { ...preset };
    delete configuration.prompt;
    const revision = this.beginOptimistic(
      this.presets.map((current) => (current.id === preset.id ? configuration : current)),
      this.defaultPresetId,
    );
    return this.enqueue(revision, () =>
      this.client.modelPresets.update(
        {
          ...preset,
          id: this.resolveAuthoritativeId(preset.id),
        },
        { signal: this.signal },
      ),
    );
  }

  async duplicatePreset(id: string) {
    const source = this.presets.find((preset) => preset.id === id);
    if (!source) return;
    const contents = source.promptFile ? await this.readPrompt(id) : { prompt: "" };
    if (!contents) return;
    return this.createPreset({
      name: `${source.name} copy`,
      ...(source.integration ? { integration: source.integration } : null),
      ...(source.options ? { options: source.options } : null),
      provider: source.provider,
      modelId: source.modelId,
      thinkingLevel: source.thinkingLevel,
      fastMode: source.fastMode,
      ...(source.promptFile ? { prompt: contents.prompt } : null),
    });
  }

  reorderPreset(id: string, targetId: string) {
    const sourceIndex = this.presets.findIndex((preset) => preset.id === id);
    const targetIndex = this.presets.findIndex((preset) => preset.id === targetId);
    if (sourceIndex < 0 || targetIndex < 0 || sourceIndex === targetIndex) return Promise.resolve();
    const reordered = [...this.presets];
    const [source] = reordered.splice(sourceIndex, 1);
    if (!source) return Promise.resolve();
    reordered.splice(targetIndex, 0, source);
    const revision = this.beginOptimistic(reordered, this.defaultPresetId);
    return this.enqueue(revision, () =>
      this.client.modelPresets.reorder(
        { ids: reordered.map((preset) => this.resolveAuthoritativeId(preset.id)) },
        { signal: this.signal },
      ),
    );
  }

  deletePreset(id: string) {
    const remaining = this.presets.filter((preset) => preset.id !== id);
    const revision = this.beginOptimistic(
      remaining,
      this.defaultPresetId === id ? remaining[0]?.id : this.defaultPresetId,
    );
    return this.enqueue(revision, () =>
      this.client.modelPresets.remove(this.resolveAuthoritativeId(id), {
        signal: this.signal,
      }),
    );
  }

  setDefaultPreset(id: string | undefined) {
    const revision = this.beginOptimistic(this.presets, id);
    return this.enqueue(revision, () =>
      this.client.modelPresets.setDefault(
        id === undefined ? undefined : this.resolveAuthoritativeId(id),
        { signal: this.signal },
      ),
    );
  }

  private beginOptimistic(presets: readonly ModelPreset[], defaultPresetId: string | undefined) {
    const revision = ++this.commandRevision;
    batch(() => {
      this.presets.splice(0, this.presets.length, ...presets.map((preset) => ({ ...preset })));
      this.defaultPresetId = defaultPresetId;
      this.saving = true;
      this.error = undefined;
      this.errorDetails = undefined;
    });
    return revision;
  }

  private enqueue(revision: number, command: () => Promise<ModelPresetProjection>) {
    const pending = this.commandQueue
      .catch(() => undefined)
      .then(async () => {
        const basePresetProjectionRevision = this.presetProjectionRevision;
        return { state: await command(), basePresetProjectionRevision };
      })
      .then(({ state, basePresetProjectionRevision }) => {
        if (this.signal.aborted) return;
        if (this.presetProjectionRevision === basePresetProjectionRevision)
          this.acceptAuthoritative(state);
        if (revision === this.commandRevision) this.restorePersisted();
      })
      .catch((error) => {
        if (this.signal.aborted || revision !== this.commandRevision) return;
        this.restorePersisted();
        this.setError(error);
      })
      .finally(() => {
        if (!this.signal.aborted && revision === this.commandRevision) this.saving = false;
      });
    this.commandQueue = pending;
    return pending;
  }

  private acceptAuthoritative(state: ModelPresetProjection) {
    this.persistedPresets = state.presets.map((preset) => ({ ...preset }));
    this.persistedDefaultPresetId = state.defaultPresetId;
  }

  private resolveAuthoritativeId(id: string) {
    return this.authoritativeIds.get(id) ?? id;
  }

  private restorePersisted() {
    batch(() => {
      this.presets.splice(
        0,
        this.presets.length,
        ...this.persistedPresets.map((preset) => ({ ...preset })),
      );
      this.defaultPresetId = this.persistedDefaultPresetId;
    });
  }

  private setError(error: unknown) {
    const described = describeError(error);
    this.error = described.message;
    this.errorDetails = described.details;
  }
}
