import {
  coordinatorModelCatalog,
  isPiSelection,
} from "../../contracts/model-presets/cake-model-selection";
import { defaultPresetOrder, isActiveDefault } from "../../contracts/model-presets/default-presets";
import { Store, batch, observable, snapshot } from "r-state-tree";
import type {
  ApplicationState,
  ChatConfiguration,
  ModelPreset,
} from "../../contracts/conversations/session-contract";
import type { TemporaryModelDefault } from "../../contracts/application/application-data";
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
  readonly temporaryDefaults?: readonly TemporaryModelDefault[];
}

/** Where a preset stands among the defaults; undefined when it is not one of them. */
export type PresetDefaultStatus =
  /** New sessions use it now. `until` is missing for the go-to and for an open-ended default. */
  | { readonly kind: "current"; readonly goTo: boolean; readonly until?: string }
  /** Applies once the defaults before it have ended. */
  | { readonly kind: "next"; readonly until?: string }
  /** Ends before its turn comes, unless a default before it is removed. */
  | { readonly kind: "covered"; readonly until: string }
  /** The go-to, waiting for the temporary defaults to end. */
  | { readonly kind: "go-to" };

const samePresetProjection = (left: ModelPresetProjection, right: ModelPresetProjection): boolean =>
  left.defaultPresetId === right.defaultPresetId &&
  JSON.stringify(left.temporaryDefaults ?? []) === JSON.stringify(right.temporaryDefaults ?? []) &&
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
  /** The user's permanent default. {@link defaultPresetId} is the one that applies now. */
  goToPresetId: string | undefined;
  /** Newest first, and may include expired entries; read {@link activeTemporaryDefaults}. */
  private readonly temporaryDefaults: TemporaryModelDefault[] = observable([]);
  /** Moves only when a temporary default expires, so nothing recomputes in between. */
  private now = Date.now();
  @snapshot lastUsedConfiguration: ChatConfiguration | undefined;
  saving = false;
  sectionRequestRevision = 0;
  error: string | undefined;
  errorDetails: string | undefined;
  private commandRevision = 0;
  private commandQueue: Promise<unknown> = Promise.resolve();
  private persisted: ModelPresetProjection = { presets: [] };
  private applicationRevision = -1;
  private presetProjectionRevision = -1;
  private readonly authoritativeIds = observable(new Map<string, string>());
  private integrationDefaultCheck: { request: string; problem?: string } | undefined;

  constructor(props: ModelPresetSettingsStore["props"]) {
    super(props);
    // Compares wall-clock time each second: one long timer would run late after the Mac sleeps.
    this.effect(() => {
      const expiry = this.nextExpiry;
      if (expiry === undefined) return;
      const timer = setInterval(() => {
        if (Date.now() >= expiry) this.now = Date.now();
      }, 1_000);
      return () => clearInterval(timer);
    });
  }

  get client() {
    return ClientContext.consume(this)!;
  }

  get activeTemporaryDefaults() {
    return this.temporaryDefaults.filter((entry) => isActiveDefault(entry, this.now));
  }

  private get nextExpiry() {
    const times = this.activeTemporaryDefaults.flatMap(({ until }) =>
      until === undefined ? [] : [Date.parse(until)],
    );
    return times.length ? Math.min(...times) : undefined;
  }

  private get defaultOrder() {
    return defaultPresetOrder(
      { defaultPresetId: this.goToPresetId, temporaryDefaults: this.temporaryDefaults },
      this.now,
    );
  }

  /** The default that new sessions use now. */
  get defaultPresetId(): string | undefined {
    return this.defaultOrder[0];
  }

  defaultStatus(presetId: string): PresetDefaultStatus | undefined {
    const active = this.activeTemporaryDefaults;
    const index = active.findIndex((entry) => entry.presetId === presetId);
    const entry = active[index];
    if (!entry) {
      if (presetId !== this.goToPresetId) return undefined;
      return active.length ? { kind: "go-to" } : { kind: "current", goTo: true };
    }
    const { until } = entry;
    if (index === 0) return { kind: "current", goTo: false, ...(until ? { until } : null) };
    if (until === undefined) return { kind: "next" };
    const covered = active
      .slice(0, index)
      .some((before) => before.until && Date.parse(before.until) >= Date.parse(until));
    return covered ? { kind: "covered", until } : { kind: "next", until };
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
      temporaryDefaults: state.temporaryModelDefaults,
    };
    if (!samePresetProjection(projection, this.persisted)) this.presetProjectionRevision = revision;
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

  /** A default that Pi-only side chats and background work cannot use. */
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

  /** What a side chat of a session on another integration starts on. */
  get coordinatorCatalog() {
    return coordinatorModelCatalog({
      presets: this.presets,
      defaultPresetId: this.defaultPresetId,
      defaultPresetOrder: this.defaultOrder,
    });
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

  /** Settles once every change made so far is saved or has failed. */
  async flush() {
    await this.commandQueue;
  }

  /** Stays the same when a new preset gets its saved id, so its row keeps a press in progress. */
  rowKey(id: string) {
    for (const [optimisticId, savedId] of this.authoritativeIds)
      if (savedId === id) return optimisticId;
    return id;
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
    const revision = this.beginOptimistic({
      ...this.current,
      presets: [...this.presets, { ...configuration, id: optimisticId }],
      defaultPresetId: this.goToPresetId ?? optimisticId,
    });
    return this.enqueue(revision, async () => {
      const knownIds = new Set(this.persisted.presets.map((candidate) => candidate.id));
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
    const revision = this.beginOptimistic({
      ...this.current,
      presets: this.presets.map((current) => (current.id === preset.id ? configuration : current)),
    });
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
    const revision = this.beginOptimistic({ ...this.current, presets: reordered });
    return this.enqueue(revision, () =>
      this.client.modelPresets.reorder(
        { ids: reordered.map((preset) => this.resolveAuthoritativeId(preset.id)) },
        { signal: this.signal },
      ),
    );
  }

  deletePreset(id: string) {
    const remaining = this.presets.filter((preset) => preset.id !== id);
    const revision = this.beginOptimistic({
      presets: remaining,
      defaultPresetId: this.goToPresetId === id ? remaining[0]?.id : this.goToPresetId,
      temporaryDefaults: this.temporaryDefaults.filter((entry) => entry.presetId !== id),
    });
    return this.enqueue(revision, () =>
      this.client.modelPresets.remove(this.resolveAuthoritativeId(id), {
        signal: this.signal,
      }),
    );
  }

  /** Sets the go-to default, which applies right away: temporary defaults end. */
  setDefaultPreset(id: string | undefined) {
    const revision = this.beginOptimistic({ presets: this.presets, defaultPresetId: id });
    return this.enqueue(revision, () =>
      this.client.modelPresets.setDefault(
        id === undefined ? undefined : this.resolveAuthoritativeId(id),
        { signal: this.signal },
      ),
    );
  }

  /** Puts a preset before every other default. Without `until` it stays until it is removed. */
  useAsDefault(id: string, until?: string) {
    return this.setTemporaryDefaults([
      { presetId: id, ...(until ? { until } : null) },
      ...this.otherTemporaryDefaults(id),
    ]);
  }

  removeTemporaryDefault(id: string) {
    return this.setTemporaryDefaults(this.otherTemporaryDefaults(id));
  }

  private otherTemporaryDefaults(id: string) {
    return this.temporaryDefaults.filter(
      (entry) => entry.presetId !== id && isActiveDefault(entry, Date.now()),
    );
  }

  private setTemporaryDefaults(defaults: readonly TemporaryModelDefault[]) {
    const revision = this.beginOptimistic({ ...this.current, temporaryDefaults: defaults });
    return this.enqueue(revision, () =>
      this.client.modelPresets.setTemporaryDefaults(
        {
          defaults: defaults.map((entry) => ({
            ...entry,
            presetId: this.resolveAuthoritativeId(entry.presetId),
          })),
        },
        { signal: this.signal },
      ),
    );
  }

  private get current(): ModelPresetProjection {
    return {
      presets: this.presets,
      defaultPresetId: this.goToPresetId,
      temporaryDefaults: this.temporaryDefaults,
    };
  }

  private show({ presets, defaultPresetId, temporaryDefaults = [] }: ModelPresetProjection) {
    const nextPresets = presets.map((preset) => ({ ...preset }));
    const nextDefaults = temporaryDefaults.map((entry) => ({ ...entry }));
    this.presets.splice(0, this.presets.length, ...nextPresets);
    this.goToPresetId = defaultPresetId;
    this.temporaryDefaults.splice(0, this.temporaryDefaults.length, ...nextDefaults);
    this.now = Date.now();
  }

  private beginOptimistic(next: ModelPresetProjection) {
    const revision = ++this.commandRevision;
    batch(() => {
      this.show(next);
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
    this.persisted = state;
  }

  private resolveAuthoritativeId(id: string) {
    return this.authoritativeIds.get(id) ?? id;
  }

  private restorePersisted() {
    batch(() => this.show(this.persisted));
  }

  private setError(error: unknown) {
    const described = describeError(error);
    this.error = described.message;
    this.errorDetails = described.details;
  }
}
