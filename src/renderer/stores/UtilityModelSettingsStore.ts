import { Store } from "r-state-tree";
import type {
  ApplicationState,
  ThinkingLevel,
  UtilityModel,
} from "../../contracts/conversations/session-contract";
import { ClientContext } from "./context/ClientContext";
import { describeError } from "../lib/error-details";

/** Owns optimistic, queued persistence of one model for small tasks. */
export class UtilityModelSettingsStore extends Store<{
  readonly setting: "utilityModel" | "memoryRecallModel";
}> {
  get workspaces() {
    return ClientContext.consume(this)!.workspaces;
  }

  model: UtilityModel | undefined;
  saving = false;
  error: string | undefined;
  errorDetails: string | undefined;
  private saveRevision = 0;
  private saveQueue: Promise<unknown> = Promise.resolve();
  private persistedModel: UtilityModel | undefined;
  private applicationRevision = -1;

  applyApplicationState(revision: number, state: ApplicationState) {
    if (revision <= this.applicationRevision) return;
    this.applicationRevision = revision;
    this.persistedModel = state[this.props.setting];
    if (!this.saving) this.model = this.persistedModel;
  }

  select(value: string, thinkingLevel?: ThinkingLevel) {
    const separator = value.indexOf("/");
    if (separator < 1) return Promise.resolve();
    return this.save({
      provider: value.slice(0, separator),
      modelId: value.slice(separator + 1),
      thinkingLevel: thinkingLevel ?? this.model?.thinkingLevel ?? "off",
    });
  }

  selectThinkingLevel(thinkingLevel: ThinkingLevel) {
    if (!this.model) return Promise.resolve();
    return this.save({ ...this.model, thinkingLevel });
  }

  clear() {
    return this.save(undefined);
  }

  private save(model: UtilityModel | undefined) {
    const revision = ++this.saveRevision;
    this.model = model;
    this.saving = true;
    this.error = undefined;
    this.errorDetails = undefined;
    const save = this.saveQueue
      .catch(() => undefined)
      .then(async () => {
        const baseRevision = this.applicationRevision;
        const options = { signal: this.signal };
        await (this.props.setting === "utilityModel"
          ? this.workspaces.setUtilityModel(model, options)
          : this.workspaces.setMemoryRecallModel(model, options));
        return baseRevision;
      })
      .then((baseRevision) => {
        if (this.signal.aborted) return;
        if (revision === this.saveRevision && this.applicationRevision > baseRevision)
          this.model = this.persistedModel;
      })
      .catch((error) => {
        if (this.signal.aborted || revision !== this.saveRevision) return;
        this.model = this.persistedModel;
        this.reportError(error);
      })
      .finally(() => {
        if (!this.signal.aborted && revision === this.saveRevision) this.saving = false;
      });
    this.saveQueue = save;
    return save;
  }

  private reportError(error: unknown) {
    const described = describeError(error);
    this.error = described.message;
    this.errorDetails = described.details;
  }
}
