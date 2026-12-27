import { Store } from "r-state-tree";
import {
  noSourceUpdate,
  type InterruptedWork,
  type SourceUpdate,
  type SourceUpdateStatus,
} from "../../contracts/application/source-update";
import type { Client } from "../client/Client";
import type { ToastStore } from "./ToastStore";

/** A newer version in the checkout that Cake runs from. The backend owns the update itself, so
 * every window and page shows the same one. */
export class SourceUpdateStore extends Store<{
  client: Pick<Client["application"], "startSourceUpdate">;
  toasts: Pick<ToastStore, "show">;
}> {
  update: SourceUpdateStatus = noSourceUpdate.update;
  work: InterruptedWork = noSourceUpdate.work;
  private opened = false;

  get interrupts() {
    return this.work.sessions > 0 || this.work.backgroundCommands > 0;
  }

  get dialogOpen() {
    return this.opened && this.update.status !== "none";
  }

  /** Cake goes away for a moment and comes back by itself. */
  get restarting() {
    return this.update.status === "updating" && this.update.step === "restart";
  }

  apply({ update, work }: SourceUpdate) {
    const failed = update.status === "failed" && this.update.status !== "failed";
    this.update = update;
    this.work = work;
    if (update.status === "none") this.opened = false;
    if (failed && !this.opened)
      this.props.toasts.show({
        tone: "error",
        title: "Cake could not be updated",
        message: update.message,
        coalesceKey: "source-update",
        action: { label: "Show details", run: () => this.open() },
      });
  }

  /** Starts the update, unless there is something to know or decide first. */
  open() {
    if (this.update.status === "available" && !this.interrupts) void this.start();
    else this.opened = true;
  }

  close() {
    this.opened = false;
  }

  async start() {
    this.opened = false;
    try {
      await this.props.client.startSourceUpdate();
    } catch (error) {
      this.props.toasts.show({
        tone: "error",
        title: "Cake could not be updated",
        message: error instanceof Error ? error.message : String(error),
        coalesceKey: "source-update",
      });
    }
  }
}
