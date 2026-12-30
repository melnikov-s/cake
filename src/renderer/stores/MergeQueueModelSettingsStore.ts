import { Store } from "r-state-tree";
import type { ApplicationState } from "../../contracts/conversations/session-contract";
import type { MergeQueueModelChoice } from "../../contracts/model-presets/cake-model-selection";
import { describeError } from "../lib/error-details";
import { ClientContext } from "./context/ClientContext";

/** The model for merge queues of all projects, with optimistic saves in order. */
export class MergeQueueModelSettingsStore extends Store {
  choice: MergeQueueModelChoice = { source: "default" };
  error: string | undefined;
  errorDetails: string | undefined;
  private saving = false;
  private persisted: MergeQueueModelChoice = this.choice;
  private revision = -1;
  private edit = 0;
  private saves: Promise<unknown> = Promise.resolve();

  applyApplicationState(revision: number, state: ApplicationState) {
    if (revision <= this.revision) return;
    this.revision = revision;
    this.persisted = state.mergeQueueModel ?? { source: "default" };
    if (!this.saving) this.choice = this.persisted;
  }

  choose(choice: MergeQueueModelChoice) {
    const edit = ++this.edit;
    this.choice = choice;
    this.saving = true;
    this.error = undefined;
    this.errorDetails = undefined;
    const save = this.saves
      .then(async () => {
        const state = await ClientContext.consume(this)!.workspaces.setMergeQueueModel(choice, {
          signal: this.signal,
        });
        if (this.signal.aborted) return;
        this.persisted = state.mergeQueueModel ?? { source: "default" };
      })
      .catch((error) => {
        if (this.signal.aborted || edit !== this.edit) return;
        const described = describeError(error);
        this.error = described.message;
        this.errorDetails = described.details;
      })
      .finally(() => {
        if (this.signal.aborted || edit !== this.edit) return;
        this.choice = this.persisted;
        this.saving = false;
      });
    this.saves = save;
    return save;
  }
}
