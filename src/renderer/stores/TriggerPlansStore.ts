import { Store } from "r-state-tree";
import type { Plan } from "../../contracts/triggers/trigger-data";
import { ClientContext } from "./context/ClientContext";

/** The plans whose limits a message or an automation can wait for. */
export class TriggerPlansStore extends Store {
  plans: readonly Plan[] = [];
  loaded = false;
  error: string | undefined;

  private get client() {
    return ClientContext.consume(this)!;
  }

  /** Read again for each form, because plans come and go with integrations and accounts. */
  async load() {
    try {
      const plans = await this.client.scheduledMessages.plans({ signal: this.signal });
      if (this.signal.aborted) return;
      this.plans = plans;
      this.error = undefined;
    } catch (error) {
      if (!this.signal.aborted) this.error = error instanceof Error ? error.message : String(error);
    } finally {
      if (!this.signal.aborted) this.loaded = true;
    }
  }
}
