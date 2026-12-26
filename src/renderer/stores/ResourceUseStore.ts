import { Store } from "r-state-tree";
import type { ResourceUse } from "../../contracts/application/resource-use";
import { describeError } from "../lib/error-details";
import { ClientContext } from "./context/ClientContext";

/** The backend's latest measurements of its own resource use. */
export class ResourceUseStore extends Store {
  reading: ResourceUse | undefined;
  busy = false;
  error: string | undefined;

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
}
