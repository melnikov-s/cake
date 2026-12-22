import { Store, computed } from "r-state-tree";
import type {
  ChatConfiguration,
  ModelPreset,
} from "../../contracts/conversations/session-contract";
import {
  isPiSelection,
  type ModelReferenceSelection,
} from "../../contracts/model-presets/cake-model-selection";
import type { IntegrationIdentity } from "../../contracts/integrations/icons";
import { modelReference } from "../../contracts/model-presets/model-reference";
import { integrationLabel } from "../components/settings-model-eligibility";
import type { ChatConfigurationStore } from "./ChatConfigurationStore";
import { ModelCatalogContext } from "./context/ModelCatalogContext";

interface IntegrationOwner {
  readonly name: string;
  readonly identity?: IntegrationIdentity;
}

interface ModelReferenceStoreProps {
  /** Pi models this chat can already name, from its runtime or the shared directory. */
  piGroups(): ChatConfigurationStore["connectedModelsByProvider"];
  loadPiModels(): void;
  presets(): readonly ModelPreset[];
}

/**
 * What a message can name: Pi's models, and those of every integration that is turned on. A
 * reference changes and starts nothing, so a chat that always runs on Pi offers integrations too.
 */
export class ModelReferenceStore extends Store<ModelReferenceStoreProps> {
  /** Which integration the picker lists; empty for all of them. */
  integration = "";

  private get catalog() {
    return ModelCatalogContext.consume(this)!;
  }

  /** A new reference starts from everything, an edit from the integration it names. */
  open(editing?: ModelReferenceSelection) {
    this.integration = editing ? (editing.integration ?? "pi") : "";
    this.props.loadPiModels();
    void this.catalog.ensureLoaded();
  }

  show(integration: string) {
    this.integration = integration;
  }

  private shows(integration = "pi") {
    return !this.integration || this.integration === integration;
  }

  private get integrations() {
    return this.catalog.integrations.selectable.filter((entry) => entry.id !== "pi");
  }

  /** Pi's models are usable meanwhile; an integration may have to start a program to list its own. */
  get loading() {
    const { integrations, loading } = this.catalog;
    return (
      loading && this.integration !== "pi" && (!integrations.loaded || this.integrations.length > 0)
    );
  }

  get error() {
    return this.catalog.error?.message;
  }

  get presets() {
    return this.props
      .presets()
      .filter(
        (preset) =>
          this.shows(preset.integration) &&
          (isPiSelection(preset) ||
            this.integrations.some((entry) => entry.id === preset.integration)),
      );
  }

  /** Always runs on Pi. */
  get offersUtilityModel() {
    return this.shows();
  }

  private nameOf(integration: string) {
    const { integrations } = this.catalog;
    return integrationLabel(integrations, integration, integrations.nameOf(integration));
  }

  /** Its name here also tells apart two integrations that share one. The identity, for
   * IntegrationIcon, stays undefined until the integrations are listed. */
  readonly ownerOf = (integration: string): IntegrationOwner => ({
    name: this.nameOf(integration),
    identity: this.catalog.integrations.identity(integration),
  });

  /** What the selector offers. An empty ID lists everything. */
  get choices(): readonly (IntegrationOwner & { readonly id: string })[] {
    return [
      { id: "", name: "All" },
      { id: "pi", name: "Pi" },
      ...this.integrations.map(({ id }) => ({ id, ...this.ownerOf(id) })),
    ];
  }

  /** The current choice, or undefined while there is nothing to choose between. */
  get selected() {
    const { integration } = this;
    const { loaded, error } = this.catalog.integrations;
    const known = this.choices.find((choice) => choice.id === integration);
    if (known) return this.integrations.length ? known : undefined;
    // A reference in the message can name one that is off or gone.
    if (!loaded && !error) return undefined;
    const owner = this.ownerOf(integration);
    return { ...owner, id: integration, name: `${owner.name} (unavailable)` };
  }

  @computed
  get groups() {
    return [
      ...(this.shows() ? this.props.piGroups() : []),
      ...this.integrations.filter(({ id }) => this.shows(id)).map(({ id }) => this.groupOf(id)),
    ];
  }

  private groupOf(integration: string) {
    const group = {
      id: JSON.stringify([integration]),
      integration,
      ...this.ownerOf(integration),
    };
    const problem = this.catalog.problem(integration);
    if (problem) return { ...group, problem, models: [] };
    const info = this.catalog.catalogs.find((entry) => entry.integration === integration);
    // Only users set credentials, and only where they stay out of message text.
    const open = (options = info?.options) => options?.filter((option) => !option.secret);
    const models = this.catalog.models.filter(
      (model) =>
        model.integration === integration && model.authenticated && model.available !== false,
    );
    const { provider, modelId } = info?.defaults ?? {};
    return {
      ...group,
      models: [
        {
          integration,
          provider: "",
          id: "",
          name: "Default model",
          detail:
            models.find((model) => model.provider === provider && model.id === modelId)?.name ??
            "Integration default",
          availableThinkingLevels: [],
          fastMode: false,
          options: open(),
        },
        ...models.map((model) => ({ ...model, options: open(model.options) })),
      ],
    };
  }

  /** Why a session could not start on a reference that is already in the message. */
  problem(reference: ModelReferenceSelection | undefined) {
    const { integrations } = this.catalog;
    if (
      !reference?.integration ||
      isPiSelection(reference) ||
      !integrations.loaded ||
      this.catalog.loading
    )
      return undefined;
    const { integration, provider, modelId } = reference;
    if (!integrations.available(integration)) return integrations.unavailableReason(integration);
    const problem = this.catalog.problem(integration);
    if (problem || !modelId) return problem;
    return this.groupOf(integration).models.some(
      (model) => model.provider === provider && model.id === modelId,
    )
      ? undefined
      : `${this.nameOf(integration)} does not offer ${provider}/${modelId}.`;
  }

  /** The reference for a choice in the picker. `previous` is the one being edited, if any. */
  describe(choice: ChatConfiguration, previous?: ModelReferenceSelection): ModelReferenceSelection {
    const { integration, preset } = choice;
    const edited = preset && previous?.preset?.id === preset.id ? previous : undefined;
    const presetName =
      edited?.presetName ?? this.props.presets().find((entry) => entry.id === preset?.id)?.name;
    const model = this.catalog.models.find(
      (entry) =>
        entry.integration === integration &&
        entry.provider === choice.provider &&
        entry.id === choice.modelId,
    );
    const reference = modelReference(
      choice,
      {
        ...(presetName ? { presetName } : null),
        ...(integration && integration !== "pi"
          ? { integrationName: this.nameOf(integration) }
          : null),
      },
      model?.options ??
        this.catalog.catalogs.find((entry) => entry.integration === integration)?.options,
    );
    // An edit starts from the message text, which never had the preset's credentials.
    return edited?.withheldOptions
      ? { ...reference, withheldOptions: edited.withheldOptions }
      : reference;
  }
}
