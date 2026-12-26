import { Store } from "r-state-tree";
import type { ApplicationState } from "../../contracts/application/application-data";
import { describeError } from "../lib/error-details";
import { ClientContext } from "./context/ClientContext";
import { ToastContext } from "./context/ToastContext";

/** Follows the application state, so an agent's change shows in every window. */
export class KeepAwakeSettingsStore extends Store {
  enabled = true;
  saving = false;

  applyApplicationState(state: ApplicationState) {
    this.enabled = state.keepAwakeWhileAgentsWork;
  }

  async setEnabled(enabled: boolean) {
    if (this.saving) return;
    this.saving = true;
    try {
      await ClientContext.consume(this)!.workspaces.setKeepAwakeWhileAgentsWork(enabled, {
        signal: this.signal,
      });
    } catch (error) {
      if (!this.signal.aborted)
        ToastContext.consume(this)?.show({
          tone: "error",
          title: "Could not save the sleep setting",
          message: describeError(error).message,
        });
    } finally {
      if (!this.signal.aborted) this.saving = false;
    }
  }
}
