import { Store } from "r-state-tree";
import type { ApplicationState } from "../../contracts/application/application-data";
import type { ResourceUse } from "../../contracts/application/resource-use";
import { describeError } from "../lib/error-details";
import { ClientContext } from "./context/ClientContext";
import { ToastContext } from "./context/ToastContext";

/** The backend's latest measurements of its own resource use, and whether it alerts the user. */
export class ResourceUseStore extends Store<{ startSession(draft: string): void }> {
  reading: ResourceUse | undefined;
  busy = false;
  error: string | undefined;
  alerts = true;
  savingAlerts = false;

  applyApplicationState(state: ApplicationState) {
    this.alerts = state.resourceAlerts;
  }

  async load() {
    if (this.busy) return;
    this.busy = true;
    this.error = undefined;
    try {
      const reading = await ClientContext.consume(this)!.application.readResourceUse({
        signal: this.signal,
      });
      if (!this.signal.aborted) this.reading = reading;
    } catch (error) {
      if (!this.signal.aborted) this.error = describeError(error).message;
    } finally {
      if (!this.signal.aborted) this.busy = false;
    }
  }

  async setAlerts(enabled: boolean) {
    if (this.savingAlerts) return;
    this.savingAlerts = true;
    try {
      await ClientContext.consume(this)!.workspaces.setResourceAlerts(enabled, {
        signal: this.signal,
      });
    } catch (error) {
      this.report("Could not save the alert setting", error);
    } finally {
      if (!this.signal.aborted) this.savingAlerts = false;
    }
  }

  /** Fills a new session's composer with the recorded evidence. The user sends it. */
  async investigate(id: string) {
    try {
      const { prompt } = await ClientContext.consume(this)!.application.readResourceIncident(
        { id },
        { signal: this.signal },
      );
      if (!this.signal.aborted) this.props.startSession(prompt);
    } catch (error) {
      this.report("Could not open the recorded problem", error);
    }
  }

  private report(title: string, error: unknown) {
    if (!this.signal.aborted)
      ToastContext.consume(this)?.show({
        tone: "error",
        title,
        message: describeError(error).message,
      });
  }
}
