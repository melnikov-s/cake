import { Store, computed } from "r-state-tree";
import type { ModelPreset } from "../../contracts/conversations/session-contract";
import { isPiSelection } from "../../contracts/model-presets/cake-model-selection";
import type { IntegrationIdentity } from "../../contracts/integrations/icons";
import { integrationLabel } from "../components/settings-model-eligibility";
import type { ChatConfigurationStore } from "./ChatConfigurationStore";
import { ModelCatalogContext } from "./context/ModelCatalogContext";

interface IntegrationOwner {
  readonly name: string;
  readonly identity?: IntegrationIdentity;
}

interface ModelBrowserStoreProps {
  /** Pi models this chat can already name, from its runtime or the shared directory. */
  piGroups(): ChatConfigurationStore["connectedModelsByProvider"];
  presets(): readonly ModelPreset[];
  /** Leave out options that hold a credential. */
  withholdSecrets?: boolean;
}

/**
 * What a picker lists: Pi's models and those of every integration that is turned on, together or
 * one integration at a time. Narrowing the list chooses nothing.
 */
export class ModelBrowserStore extends Store<ModelBrowserStoreProps> {
  /** Which integration the picker lists; empty for all of them. */
  integration = "";

  private get catalog() {
    return ModelCatalogContext.consume(this)!;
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

  nameOf(integration: string) {
    const { integrations } = this.catalog;
    return integrationLabel(integrations, integration, integrations.nameOf(integration));
  }

  /** Its name here also tells apart two integrations that share one. The identity, for
   * IntegrationIcon, stays undefined until the integrations are listed. */
  private describe(integration: string): IntegrationOwner {
    return {
      name: this.nameOf(integration),
      identity: this.catalog.integrations.identity(integration),
    };
  }

  /** What a listed model runs on. Pi is only worth naming beside something else. */
  readonly ownerOf = (integration: string): IntegrationOwner | undefined => {
    if (integration !== "pi") return this.describe(integration);
    return this.integrations.length ? { name: "Pi" } : undefined;
  };

  /** What the selector offers. An empty ID lists everything. */
  get choices(): readonly (IntegrationOwner & { readonly id: string })[] {
    return [
      { id: "", name: "All" },
      { id: "pi", name: "Pi" },
      ...this.integrations.map(({ id }) => ({ id, ...this.describe(id) })),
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
    const owner = this.describe(integration);
    return { ...owner, id: integration, name: `${owner.name} (unavailable)` };
  }

  @computed
  get groups() {
    return [
      ...(this.shows() ? this.props.piGroups() : []),
      ...this.integrations.filter(({ id }) => this.shows(id)).map(({ id }) => this.groupOf(id)),
    ];
  }

  groupOf(integration: string) {
    const group = {
      id: JSON.stringify([integration]),
      integration,
      ...this.describe(integration),
    };
    const problem = this.catalog.problem(integration);
    if (problem) return { ...group, problem, models: [] };
    const info = this.catalog.catalogs.find((entry) => entry.integration === integration);
    const offered = (options = info?.options) =>
      this.props.withholdSecrets ? options?.filter((option) => !option.secret) : options;
    const models = this.catalog.models.filter(
      (model) =>
        model.integration === integration && model.authenticated && model.available !== false,
    );
    const { provider, modelId } = info?.defaults ?? models[0]?.defaults ?? {};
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
          options: offered(),
        },
        ...models.map((model) => ({ ...model, options: offered(model.options) })),
      ],
    };
  }
}
