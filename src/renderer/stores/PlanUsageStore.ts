import { child, createStore, snapshot, Store } from "r-state-tree";
import type { PlanLimit, PlanUsage, PlanUsageSource } from "../../contracts/models/plan-usage";
import type { Client } from "../client/Client";
import { describeError } from "../lib/error-details";
import { TokenUsageStore } from "./TokenUsageStore";

/** A limit before its numbers are there. Without a name if this window never read it. */
export type PlanLimitFrame = Partial<PlanLimit>;
type NamedLimit = Pick<PlanLimit, "name" | "scope">;
/** Drawn for an agent that never answered in this window. */
const unnamedLimits: readonly PlanLimitFrame[] = [{}, {}];

/** Asks the backend when the user looks. The backend decides whether a recent answer will do. */
export class PlanUsageStore extends Store<{
  client: Client["planUsage"];
  tokenUsage: Client["tokenUsage"];
}> {
  view: "limits" | "tokens" = "limits";
  error: string | undefined;
  private sources: readonly PlanUsageSource[] | undefined;
  private usages: ReadonlyMap<string, PlanUsage> = new Map();
  private reading: ReadonlySet<string> = new Set();
  private listing = false;
  /**
   * The limits each agent named last time, so that the page can be drawn before it answers again.
   * Never numbers, nor whose account it is. Empty if it had no plan.
   */
  @snapshot private named: readonly (PlanUsageSource & {
    readonly limits: readonly NamedLimit[];
    readonly hasAccount: boolean;
  })[] = [];

  @child
  get tokenUsageStore(): TokenUsageStore {
    return createStore(TokenUsageStore, { client: this.props.tokenUsage });
  }

  get loading() {
    if (this.view === "tokens") return this.tokenUsageStore.loading;
    return this.listing || this.reading.size > 0;
  }

  /** Every agent to show, with its limits as far as they are known. One without a plan is left out. */
  get entries() {
    return (this.sources ?? this.named).flatMap(({ id, name, page }) => {
      const usage = this.usages.get(id);
      const named = this.named.find((source) => source.id === id);
      if (usage?.status === "none" || (!usage && named?.limits.length === 0)) return [];
      const limits: readonly PlanLimitFrame[] =
        usage?.status === "read" ? usage.limits : (named?.limits ?? unnamedLimits);
      const hasAccount = named?.hasAccount ?? false;
      return [{ id, name, page, usage, limits, hasAccount, reading: this.reading.has(id) }];
    });
  }

  open() {
    this.view = "limits";
    void this.load(false);
  }

  /** Reading limits goes on, so that opening again finds the answer. A scan for tokens stops. */
  close() {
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
    this.rememberLimits(id, usage);
    this.reading = new Set([...this.reading].filter((other) => other !== id));
  }

  private rememberLimits(id: string, usage: PlanUsage) {
    if (usage.status === "unavailable") return;
    const limits = usage.status === "none" ? [] : usage.limits;
    // In the order of the sources, so that the next page starts in the order it ends in.
    this.named = (this.sources ?? []).flatMap((source) => {
      if (source.id !== id) return this.named.filter((other) => other.id === source.id);
      return {
        ...source,
        limits: limits.map(({ name, scope }) => ({ name, ...(scope ? { scope } : null) })),
        hasAccount: usage.status === "read" && usage.account !== undefined,
      };
    });
  }
}
