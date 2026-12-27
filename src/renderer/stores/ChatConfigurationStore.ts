import type { BackgroundWork } from "../../contracts/conversations/background-work";
import { isPiSelection } from "../../contracts/model-presets/cake-model-selection";
import { Store, child, computed, createStore } from "r-state-tree";
import type {
  ChatConfiguration,
  ModelOption,
  ModelPreset,
  ThinkingLevel,
} from "../../contracts/conversations/session-contract";
import type { Conversation } from "../models/Conversation";
import { ModelOption as RuntimeModelOption } from "../models/ModelOption";
import { describeError } from "../lib/error-details";
import { modelAcceptsImages } from "../../contracts/models/model-input";
import { ModelCatalogContext } from "./context/ModelCatalogContext";
import { UtilityModelContext } from "./context/UtilityModelContext";
import { PresetDefaultsContext } from "./context/PresetDefaultsContext";
import { ModelBrowserStore } from "./ModelBrowserStore";
import { ModelReferenceStore } from "./ModelReferenceStore";

export interface ChatConfigurationStoreProps {
  session(): Conversation | undefined;
  integration?(): string | undefined;
  allowIntegrationSelection?: boolean;
  canHandoff?(): boolean;
  handoff?(configuration: ChatConfiguration): Promise<void>;
  /** Another model or integration starts with the next message, so any can be chosen at any time.
   * Cake keeps the queue. */
  permanentChat?: boolean;
  operations: {
    start(owner?: string): string;
    finish(operationId: string): void;
    includes(operationId: string, owner?: string): boolean;
    active(owner?: string): string[];
    reset(owner?: string): void;
  };
  operationOwner?: string;
  presets(): readonly ModelPreset[];
  openPresetSettings?(): void;
  /** True while the chat is a deferred new session with no runtime yet. */
  deferredNewSession?(): boolean;
  needsModelSelection?(): boolean;
  /** Why an inherited default cannot start this chat. */
  modelProblem?(): string | undefined;
  /** The configuration the first prompt will carry (pending override or default preset). */
  effectiveConfiguration?(): ChatConfiguration | undefined;
  setPendingConfiguration?(configuration: ChatConfiguration): void;
  /** Answers with the work that this would stop, and changes nothing, unless `stopWork`. */
  setConfiguration(
    configuration: ChatConfiguration,
    stopWork?: true,
  ): Promise<BackgroundWork | void>;
  setModel(provider: string, modelId: string, stopWork?: true): Promise<BackgroundWork | void>;
  setThinkingLevel(level: ThinkingLevel): Promise<void>;
  setFastMode(enabled: boolean): Promise<void>;
}

/** Reasoning configuration using runtime capabilities or the shared deferred catalog. */
export class ChatConfigurationStore extends Store<ChatConfigurationStoreProps> {
  error: string | undefined;
  errorDetails: string | undefined;
  /** What the chosen model would stop. Nothing changes until the user answers. */
  workToStop: BackgroundWork | undefined;
  private repeatSwitch: (() => Promise<boolean>) | undefined;
  private fastModeOverride: boolean | undefined;
  choosingHandoff = false;
  pendingHandoff: ChatConfiguration | undefined;

  @computed
  get canHandoff() {
    return !this.deferred && Boolean(this.props.canHandoff?.()) && !this.activeOperations.length;
  }

  isHandoffTarget(integration = "pi") {
    if (integration === this.integration) return false;
    if (integration === "pi") return true;
    const entry = this.catalog.integrations.available(integration);
    return Boolean(entry && !entry.capabilities?.remoteWorkspace);
  }

  @computed
  get offersHandoff() {
    return (
      this.canHandoff &&
      (this.integration !== "pi" ||
        this.catalog.integrations.selectable.some(({ id }) => this.isHandoffTarget(id)))
    );
  }

  chooseHandoff() {
    if (!this.offersHandoff) return;
    this.browser.show("");
    void this.catalog.ensureLoaded();
    this.choosingHandoff = true;
  }

  cancelHandoff() {
    this.choosingHandoff = false;
    this.pendingHandoff = undefined;
  }

  requestHandoff(configuration: ChatConfiguration) {
    this.choosingHandoff = false;
    if (this.canHandoff && this.isHandoffTarget(configuration.integration))
      this.pendingHandoff = configuration;
    else this.reportError(new Error("This handoff is no longer available."));
  }

  async confirmHandoff() {
    const next = this.pendingHandoff;
    this.cancelHandoff();
    if (!next || !this.props.handoff) return;
    if (!this.canHandoff || !this.isHandoffTarget(next.integration)) {
      this.reportError(new Error("This handoff is no longer available."));
      return;
    }
    const handoff = this.props.handoff;
    await this.run(() => handoff(next));
  }

  get catalog() {
    return ModelCatalogContext.consume(this)!;
  }
  get permanentChat() {
    return this.props.permanentChat ?? false;
  }
  /** Pi's models, which a permanent chat lists without waiting for other integrations. */
  private get piDirectory() {
    return this.permanentChat ? this.catalog.coordinator : this.catalog;
  }
  private get offersIntegrations() {
    return this.permanentChat || Boolean(this.props.allowIntegrationSelection);
  }

  get ownerLabel() {
    // Surfaces that always run on Pi never consult plugin discovery here.
    if (!this.offersIntegrations || this.needsModelSelection) return undefined;
    if (this.integration === "pi") return this.catalog.integrations.hasCustom ? "Pi" : undefined;
    return this.catalog.integrations.nameOf(this.integration);
  }

  /** What the model button says a session runs on. No name means Pi. */
  get agentLabel() {
    return this.ownerLabel && this.integration !== "pi"
      ? this.catalog.integrations.agentOf(this.integration)
      : undefined;
  }

  get needsModelSelection() {
    return this.deferred && Boolean(this.props.needsModelSelection?.());
  }

  get modelProblem() {
    return this.needsModelSelection ? this.props.modelProblem?.() : undefined;
  }

  get integrationStatus() {
    if (this.integration === "pi") return undefined;
    const directory = this.catalog.integrations;
    // A live binding is authoritative. An unsent draft only names a prospective owner.
    if (this.deferred && this.canSelectIntegration && !directory.loaded)
      return directory.error ? "Not verified" : "Checking…";
    return directory.unavailable(this.integration) ? "Unavailable" : undefined;
  }

  get showIntegrationChoice() {
    return (
      this.canSelectIntegration &&
      (this.integration !== "pi" ||
        (this.catalog.integrations.hasCustom &&
          this.catalog.integrations.selectable.some((entry) => entry.id !== "pi")))
    );
  }

  get pickerError() {
    if (this.error) return this.error;
    if (this.integrationStatus === "Unavailable")
      return this.catalog.integrations.unavailableReason(this.integration);
    if (this.integrationStatus === "Not verified") return this.catalog.integrations.error?.message;
    if (this.integration !== "pi" && this.catalog.problem(this.integration))
      return this.catalog.problem(this.integration);
    return this.canSelectIntegration ? this.catalog.error?.message : undefined;
  }

  openModelPicker() {
    this.browser.show("");
    // A session whose model is unavailable has no runtime, and so no model list of its own.
    const listed = Boolean(this.runtimeModelOptions?.length);
    if (this.permanentChat && !listed) void this.piDirectory.ensureLoaded();
    if (this.deferred || this.permanentChat || this.integration !== "pi" || !listed)
      void this.catalog.ensureLoaded();
    else if (this.props.allowIntegrationSelection && !this.catalog.integrations.loaded)
      void this.catalog.integrations.load();
  }

  /** Lists every integration's models while a draft can still choose its integration. */
  @child
  get browser(): ModelBrowserStore {
    return createStore(ModelBrowserStore, {
      piGroups: () => this.piModelsByProvider,
      presets: () => this.props.presets(),
    });
  }

  @child
  get references(): ModelReferenceStore {
    return createStore(ModelReferenceStore, {
      piGroups: () => this.piModelsByProvider,
      loadPiModels: () => {
        if (this.permanentChat && !this.runtimeModelOptions?.length)
          void this.piDirectory.ensureLoaded();
      },
      presets: () => this.props.presets(),
    });
  }

  get session() {
    return this.props.session();
  }
  get currentConfiguration(): ChatConfiguration | undefined {
    const session = this.session;
    if (!session?.model) return this.effectiveConfiguration;
    return {
      ...(this.integration !== "pi" ? { integration: this.integration } : null),
      ...(session.options ? { options: session.options } : null),
      provider: session.model.provider,
      modelId: session.model.modelId,
      thinkingLevel: session.thinkingLevel,
      fastMode: this.fastMode,
      ...(session.preset ? { preset: session.preset } : null),
    };
  }
  get fastMode() {
    return this.fastModeOverride ?? this.session?.fastMode ?? false;
  }
  get integration() {
    return (
      (this.deferred
        ? this.effectiveConfiguration?.integration
        : (this.session?.integration ?? this.props.integration?.())) ?? "pi"
    );
  }

  get canSelectIntegration() {
    return this.permanentChat || (this.deferred && this.offersIntegrations);
  }

  get capabilities() {
    if (this.integration === "pi") return undefined;
    return (
      this.session?.integrationCapabilities ??
      this.catalog.integrations.available(this.integration)?.capabilities
    );
  }

  /** Cloud/remote agent: no local checkout, git, changes, Terminal or VS Code. */
  get remoteWorkspace() {
    return this.integration !== "pi" && this.capabilities?.remoteWorkspace === true;
  }

  get integrationName() {
    return this.catalog.integrations.nameOf(this.integration);
  }

  get supportsAttachments() {
    return this.integration === "pi" || Boolean(this.capabilities?.attachments);
  }

  /** Images also need the active custom-integration model to declare image input. */
  get supportsImageAttachments() {
    if (this.integration === "pi") return true;
    if (!this.supportsAttachments) return false;
    const integration = this.integration;
    const choice = this.deferred ? this.effectiveConfiguration : this.session?.model;
    const models = this.catalog.models.filter((model) => model.integration === integration);
    const defaults =
      this.catalog.catalogs.find((info) => info.integration === integration)?.defaults ??
      models[0]?.defaults;
    // Without a loaded catalog there is no evidence; the backend still enforces model input.
    return modelAcceptsImages({ models, defaults }, choice) ?? true;
  }

  get supportsQueue() {
    return this.integration === "pi" || this.permanentChat || Boolean(this.capabilities?.queue);
  }

  get supportsSteering() {
    return this.integration === "pi" || Boolean(this.capabilities?.steer);
  }

  get supportsToolPrune() {
    return this.integration === "pi" || Boolean(this.capabilities?.toolPrune);
  }

  get canConfigure() {
    return (
      this.deferred ||
      this.integration === "pi" ||
      this.permanentChat ||
      Boolean(this.capabilities?.configure)
    );
  }

  get presets() {
    if (this.integrationStatus) return [];
    return this.props
      .presets()
      .filter((preset) => (preset.integration ?? "pi") === this.integration);
  }
  get activePreset() {
    const id = this.deferred ? this.effectiveConfiguration?.preset?.id : this.session?.preset?.id;
    return this.presets.find((preset) => preset.id === id);
  }
  /** What new sessions start on, so the picker can make a preset the default. */
  get presetDefaults() {
    return PresetDefaultsContext.consume(this)?.();
  }
  /** Offered after the presets; choosing it applies the configuration to this chat only. */
  get utilityModel() {
    return this.integration === "pi" ? this.configuredUtilityModel : undefined;
  }
  /** Always a Pi model, so any chat can name it in a reference. */
  get configuredUtilityModel() {
    return UtilityModelContext.consume(this)?.();
  }
  get activeOperations() {
    return this.props.operations.active(this.props.operationOwner);
  }

  @computed
  get modelsByProvider() {
    return this.groupModels(false);
  }

  @computed
  get connectedModelsByProvider() {
    return this.groupModels(true);
  }

  /** Pi's models, also in a chat that runs on another integration. */
  @computed
  private get piModelsByProvider() {
    return this.integration === "pi"
      ? this.connectedModelsByProvider
      : this.groupByProvider(this.piDirectory.models.filter(isPiSelection), true);
  }

  @computed
  private get runtimeModelOptions() {
    return this.integration === "pi" ? this.session?.modelOptions : undefined;
  }

  private groupModels(connectedOnly: boolean) {
    const options = this.runtimeModelOptions;
    if (!options?.length && this.integrationStatus) return [];
    const models = options?.length
      ? options
      : (this.integration === "pi" ? this.piDirectory : this.catalog).models.filter(
          (model) => (model.integration ?? "pi") === this.integration,
        );
    return this.groupByProvider(models, connectedOnly);
  }

  private groupByProvider(
    models: readonly (ModelOption | RuntimeModelOption)[],
    connectedOnly: boolean,
  ) {
    const groups = new Map<
      string,
      { name: string; models: (ModelOption | RuntimeModelOption)[] }
    >();
    // Keep runtime references: search and configuration read labels and capabilities
    // separately, without making them dependencies of provider grouping.
    for (const model of models) {
      const runtime = model instanceof RuntimeModelOption;
      const provider = runtime
        ? connectedOnly
          ? model.connectedProvider
          : model.provider
        : connectedOnly && !model.authenticated
          ? undefined
          : model.provider;
      if (provider === undefined) continue;
      const group = groups.get(provider) ?? {
        name: runtime ? model.providerHeading : model.providerName,
        models: [],
      };
      group.models.push(model);
      groups.set(provider, group);
    }
    return [...groups.entries()].map(([id, group]) => ({ id, ...group }));
  }

  /** The name of a model that no session runs on yet. */
  catalogModelName(selected: { provider: string; modelId: string } | undefined) {
    return this.catalog.models.find(
      (model) =>
        (model.integration ?? "pi") === this.integration &&
        model.provider === selected?.provider &&
        model.id === selected.modelId,
    )?.name;
  }

  get deferred() {
    return this.props.deferredNewSession?.() ?? false;
  }

  get effectiveConfiguration() {
    return this.props.effectiveConfiguration?.();
  }

  async selectModel(value: string) {
    if (!this.canConfigure) {
      this.reportError(new Error("This integration does not support changing models."));
      return;
    }
    const separator = value.indexOf("/");
    if (separator < 1) return;
    const provider = value.slice(0, separator);
    const modelId = value.slice(separator + 1);
    // Deferred chats have no runtime. The owner keeps the choice for the first prompt.
    if (this.deferred) {
      const base = this.effectiveConfiguration;
      await this.writePendingConfiguration({
        ...(base?.integration ? { integration: base.integration } : null),
        thinkingLevel: base?.thinkingLevel ?? "off",
        fastMode: base?.fastMode ?? false,
        provider,
        modelId,
      });
      return;
    }
    await this.switchTo((stopWork) => this.props.setModel(provider, modelId, stopWork));
  }

  async selectConfiguration(configuration: ChatConfiguration) {
    if (
      !this.canConfigure ||
      (!this.canSelectIntegration && (configuration.integration ?? "pi") !== this.integration)
    ) {
      this.reportError(new Error("This session’s integration cannot be changed."));
      return;
    }
    if (this.deferred) {
      // Presets carry presentation fields; persist only the runtime contract.
      await this.writePendingConfiguration({
        ...(configuration.integration ? { integration: configuration.integration } : null),
        ...(configuration.options ? { options: configuration.options } : null),
        provider: configuration.provider,
        modelId: configuration.modelId,
        thinkingLevel: configuration.thinkingLevel,
        fastMode: configuration.fastMode,
        ...(configuration.preset ? { preset: configuration.preset } : null),
      });
      return;
    }
    this.fastModeOverride = configuration.fastMode;
    await this.switchTo((stopWork) => this.props.setConfiguration(configuration, stopWork));
    this.fastModeOverride = undefined;
  }

  async selectPreset(preset: ModelPreset) {
    await this.selectConfiguration({
      ...preset,
      preset: {
        id: preset.id,
        ...(preset.promptFile === undefined ? null : { promptFile: preset.promptFile }),
      },
    });
  }

  get canOpenPresetSettings() {
    return Boolean(this.props.openPresetSettings);
  }

  openPresetSettings() {
    this.props.openPresetSettings?.();
  }

  async selectThinkingLevel(level: ThinkingLevel) {
    if (this.deferred) {
      const base = this.effectiveConfiguration;
      if (base) await this.writePendingConfiguration({ ...base, thinkingLevel: level });
      return;
    }
    await this.run(() => this.props.setThinkingLevel(level));
  }

  async selectFastMode(enabled: boolean) {
    if (this.deferred) {
      const base = this.effectiveConfiguration;
      if (base) await this.writePendingConfiguration({ ...base, fastMode: enabled });
      return;
    }
    this.fastModeOverride = enabled;
    await this.run(() => this.props.setFastMode(enabled));
    this.fastModeOverride = undefined;
  }

  private async switchTo(change: (stopWork?: true) => Promise<BackgroundWork | void>) {
    this.keepModel();
    await this.run(async () => {
      const work = await change();
      if (!work || this.signal.aborted) return;
      this.workToStop = work;
      this.repeatSwitch = () => this.run(async () => void (await change(true)));
    });
  }

  async confirmSwitch() {
    const repeat = this.repeatSwitch;
    this.keepModel();
    await repeat?.();
  }

  keepModel() {
    this.workToStop = undefined;
    this.repeatSwitch = undefined;
  }

  private writePendingConfiguration(configuration: ChatConfiguration) {
    return this.run(async () => {
      await this.props.setPendingConfiguration?.(configuration);
    });
  }

  private async run(command: () => Promise<void>) {
    this.error = undefined;
    this.errorDetails = undefined;
    const operationId = this.props.operations.start(this.props.operationOwner);
    try {
      await command();
      return !this.signal.aborted;
    } catch (error) {
      if (!this.signal.aborted) this.reportError(error);
      return false;
    } finally {
      this.finish(operationId);
    }
  }

  private finish(operationId: string) {
    this.props.operations.finish(operationId);
  }

  private reportError(error: unknown) {
    const described = describeError(error);
    this.error = described.message;
    this.errorDetails = described.details;
  }
}
