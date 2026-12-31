import { Store } from "r-state-tree";
import type { ApplicationState } from "../../contracts/conversations/session-contract";
import type {
  SpeechEndModel,
  SpeechEndProblem,
  SpeechEndStatus,
} from "../../contracts/dictation/speech-end";
import { describeError } from "../lib/error-details";
import { ClientContext } from "./context/ClientContext";
import { ModelCatalogContext } from "./context/ModelCatalogContext";

/** The model that judges in voice mode whether the user has finished. None means off. */
export class SpeechEndModelSettingsStore extends Store<{ visible(): boolean }> {
  model: SpeechEndModel | undefined;
  error: string | undefined;
  errorDetails: string | undefined;
  private status: SpeechEndStatus | undefined;
  private saving = false;
  private persisted: SpeechEndModel | undefined;
  private revision = -1;
  private edit = 0;
  private saves: Promise<unknown> = Promise.resolve();

  constructor(props: SpeechEndModelSettingsStore["props"]) {
    super(props);
    this.effect(() => {
      if (this.props.visible() && this.model) void this.loadStatus();
    });
  }

  private get workspaces() {
    return ClientContext.consume(this)!.workspaces;
  }
  private get catalog() {
    return ModelCatalogContext.consume(this)!;
  }

  /** Pi's classifiers that can be used now, by provider. */
  get classifiersByProvider() {
    return this.catalog.classifiersByProvider;
  }

  get modelName() {
    const { model } = this;
    if (!model) return undefined;
    const models =
      model.kind === "classifier"
        ? this.classifiersByProvider.flatMap((group) => group.models)
        : this.catalog.modelsByProvider.flatMap((group) => group.models);
    return models.find((item) => item.provider === model.provider && item.id === model.modelId)
      ?.name;
  }

  /** Why the model is not used now, although it is chosen. */
  get problem(): SpeechEndProblem | undefined {
    if (!this.model) return undefined;
    if (this.status?.paused) return this.status.paused;
    const { loading, error } = this.catalog;
    return !loading && !error && !this.modelName ? "model-missing" : undefined;
  }

  applyApplicationState(revision: number, state: ApplicationState) {
    if (revision <= this.revision) return;
    this.revision = revision;
    this.persisted = state.speechEndModel;
    if (!this.saving) this.model = this.persisted;
  }

  choose(model: SpeechEndModel | undefined) {
    const edit = ++this.edit;
    this.model = model;
    this.status = undefined;
    this.saving = true;
    this.error = undefined;
    this.errorDetails = undefined;
    const save = this.saves
      .then(async () => {
        const state = await this.workspaces.setSpeechEndModel(model, { signal: this.signal });
        if (!this.signal.aborted) this.persisted = state.speechEndModel;
      })
      .catch((error) => {
        if (this.signal.aborted || edit !== this.edit) return;
        const described = describeError(error);
        this.error = described.message;
        this.errorDetails = described.details;
      })
      .finally(() => {
        if (this.signal.aborted || edit !== this.edit) return;
        this.saving = false;
        this.model = this.persisted;
      });
    this.saves = save;
    return save;
  }

  private async loadStatus() {
    const { edit } = this;
    try {
      const status = await this.workspaces.speechEndStatus({ signal: this.signal });
      if (!this.signal.aborted && edit === this.edit) this.status = status;
    } catch {
      // Only the note about a failing model is missing then.
    }
  }
}
