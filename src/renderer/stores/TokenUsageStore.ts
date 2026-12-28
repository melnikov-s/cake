import { Store } from "r-state-tree";
import type {
  TokenUsageDimension,
  TokenUsagePeriod,
  TokenUsageReport,
} from "../../contracts/models/token-usage";
import { type TokenUsageFilter, tokenUsageBreakdown } from "../../utils/token-usage-breakdown";
import type { Client } from "../client/Client";
import { describeError } from "../lib/error-details";

export const tokenUsageDimensions = ["project", "kind", "model"] as const;

/** One scan answers every breakdown of a period, so only the period and Refresh ask again. */
export class TokenUsageStore extends Store<{ client: Client["tokenUsage"] }> {
  period: TokenUsagePeriod = "7-days";
  by: TokenUsageDimension = "project";
  filter: TokenUsageFilter = {};
  showsTokens = false;
  metric: "cost" | "tokens" = "cost";
  loading = false;
  error: string | undefined;
  report: TokenUsageReport | undefined;
  private request: AbortController | undefined;

  get breakdown() {
    return this.report && tokenUsageBreakdown(this.report.cells, [this.by], this.filter);
  }

  /** Whether a row can be opened: something else must be left to break it down by. */
  get canNarrow() {
    return this.nextDimension(this.by) !== undefined;
  }

  get projectNames() {
    return new Map(this.report?.projects.map(({ id, name }) => [id, name]));
  }

  setMetric(metric: "cost" | "tokens") {
    this.metric = metric;
  }

  setPeriod(period: TokenUsagePeriod) {
    if (period === this.period) return;
    this.period = period;
    void this.load();
  }

  setBreakdown(by: TokenUsageDimension) {
    this.by = by;
  }

  setShowsTokens(shows: boolean) {
    this.showsTokens = shows;
  }

  narrow(value: string) {
    const next = this.nextDimension(this.by);
    if (!next) return;
    this.filter = { ...this.filter, [this.by]: value };
    this.by = next;
  }

  widen(dimension: TokenUsageDimension) {
    this.filter = { ...this.filter, [dimension]: undefined };
  }

  /** Ends the scan, also on Cake's computer, and forgets its answer. */
  stop() {
    this.request?.abort();
    this.request = undefined;
    this.loading = false;
    this.error = undefined;
    this.report = undefined;
  }

  async load(refresh = false) {
    this.stop();
    const request = new AbortController();
    this.request = request;
    const signal = AbortSignal.any([request.signal, this.signal]);
    this.loading = true;
    try {
      const report = await this.props.client.read({ period: this.period, refresh }, { signal });
      if (!signal.aborted) this.report = report;
    } catch (error) {
      if (!signal.aborted) this.error = describeError(error).message;
    } finally {
      if (!signal.aborted) this.loading = false;
    }
  }

  private nextDimension(from: TokenUsageDimension) {
    return tokenUsageDimensions.find(
      (dimension) => dimension !== from && this.filter[dimension] === undefined,
    );
  }
}
