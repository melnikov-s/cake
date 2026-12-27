import { child, createStore, Store } from "r-state-tree";
import type { PlanUsage, PlanUsageSource } from "../../contracts/models/plan-usage";
import type { Client } from "../client/Client";
import { describeError } from "../lib/error-details";
import { TokenUsageStore } from "./TokenUsageStore";

/** Asks the backend when the user looks. The backend decides whether a recent answer will do. */
export class PlanUsageStore extends Store<{
  client: Client["planUsage"];
  tokenUsage: Client["tokenUsage"];
}> {
  visible = false;
  view: "limits" | "tokens" = "limits";
  error: string | undefined;
  private sources: readonly PlanUsageSource[] | undefined;
  private usages: ReadonlyMap<string, PlanUsage> = new Map();
  private reading: ReadonlySet<string> = new Set();
  private listing = false;

  @child
  get tokenUsageStore(): TokenUsageStore {
    return createStore(TokenUsageStore, { client: this.props.tokenUsage });
  }

  get loading() {
    if (this.view === "tokens") return this.tokenUsageStore.loading;
    return this.listing || this.reading.size > 0;
  }

  /** A source without a plan is left out as soon as it says so. */
  get entries() {
    return (this.sources ?? []).flatMap((source) => {
      const usage = this.usages.get(source.id);
      return usage?.status === "none"
        ? []
        : [{ ...source, usage, reading: this.reading.has(source.id) }];
    });
  }

  open() {
    this.visible = true;
    this.view = "limits";
    void this.load(false);
  }

  /** Reading limits goes on, so that opening again finds the answer. A scan for tokens stops. */
  close() {
    this.visible = false;
    this.tokenUsageStore.stop();
  }

  /** Looking at tokens starts the scan. Coming back from the limits doesn't start another. */
  show(view: "limits" | "tokens") {
    this.view = view;
    const { loading, report } = this.tokenUsageStore;
    if (view === "tokens" && !loading && !report) void this.tokenUsageStore.load();
  }

  refresh() {
    return this.view === "tokens" ? this.tokenUsageStore.load(true) : this.load(true);
  }

  private async load(refresh: boolean) {
    if (this.listing) return;
    this.listing = true;
    this.error = undefined;
    try {
      const sources = await this.props.client.list({ signal: this.signal });
      if (this.signal.aborted) return;
      this.sources = sources;
      for (const { id } of sources) void this.read(id, refresh);
    } catch (error) {
      if (!this.signal.aborted) this.error = describeError(error).message;
    } finally {
      if (!this.signal.aborted) this.listing = false;
    }
  }

  private async read(id: string, refresh: boolean) {
    if (this.reading.has(id)) return;
    this.reading = new Set([...this.reading, id]);
    let usage: PlanUsage;
    try {
      usage = await this.props.client.read({ id, refresh }, { signal: this.signal });
    } catch (error) {
      usage = { status: "unavailable", readAt: Date.now(), reason: describeError(error).message };
    }
    if (this.signal.aborted) return;
    this.usages = new Map([...this.usages, [id, usage]]);
    this.reading = new Set([...this.reading].filter((other) => other !== id));
  }
}
