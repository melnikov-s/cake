import { Store, child, createStore } from "r-state-tree";
import type {
  ChatConfiguration,
  ModelPreset,
} from "../../contracts/conversations/session-contract";
import {
  isPiSelection,
  type ModelReferenceSelection,
} from "../../contracts/model-presets/cake-model-selection";
import { modelReference } from "../../contracts/model-presets/model-reference";
import type { ChatConfigurationStore } from "./ChatConfigurationStore";
import { ModelCatalogContext } from "./context/ModelCatalogContext";
import { ModelBrowserStore } from "./ModelBrowserStore";

interface ModelReferenceStoreProps {
  piGroups(): ChatConfigurationStore["connectedModelsByProvider"];
  loadPiModels(): void;
  presets(): readonly ModelPreset[];
}

/**
 * What a message can name. A reference changes and starts nothing, so a chat that always runs on
 * Pi offers integrations too.
 */
export class ModelReferenceStore extends Store<ModelReferenceStoreProps> {
  private get catalog() {
    return ModelCatalogContext.consume(this)!;
  }

  @child
  get browser(): ModelBrowserStore {
    return createStore(ModelBrowserStore, {
      piGroups: () => this.props.piGroups(),
      presets: () => this.props.presets(),
      // Only users set credentials, and only where they stay out of message text.
      withholdSecrets: true,
    });
  }

  /** A new reference starts from everything, an edit from the integration it names. */
  open(editing?: ModelReferenceSelection) {
    this.browser.show(editing ? (editing.integration ?? "pi") : "");
    this.props.loadPiModels();
    void this.catalog.ensureLoaded();
  }

  get error() {
    return this.catalog.error?.message;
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
    return this.browser
      .groupOf(integration)
      .models.some((model) => model.provider === provider && model.id === modelId)
      ? undefined
      : `${this.browser.nameOf(integration)} does not offer ${provider}/${modelId}.`;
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
          ? { integrationName: this.browser.nameOf(integration) }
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
