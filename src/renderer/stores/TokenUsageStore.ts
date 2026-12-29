import { Store } from "r-state-tree";
import type {
  TokenUsageDimension,
  TokenUsagePeriod,
  TokenUsageReport,
} from "../../contracts/models/token-usage";
import { type TokenUsageFilter, tokenUsageBreakdown } from "../../utils/token-usage-breakdown";
import { messageCosts } from "../../utils/message-costs";
import { startOfPeriod } from "../../utils/token-usage-period";
import type { Client } from "../client/Client";
import { describeError } from "../lib/error-details";

export const tokenUsageDimensions = ["project", "kind", "model"] as const;
export type UsageMetric = "cost" | "tokens";

/** One scan answers every breakdown of a period, so only the period and Refresh ask again. */
export class TokenUsageStore extends Store<{ client: Client["tokenUsage"] }> {
  period: TokenUsagePeriod = "7-days";
  by: TokenUsageDimension = "project";
  filter: TokenUsageFilter = {};
  showsTokens = false;
  metric: UsageMetric = "cost";
  loading = false;
  error: string | undefined;
  report: TokenUsageReport | undefined;
  /** What the report covers. Differs from `period` while another one is being read. */
  reportPeriod: TokenUsagePeriod | undefined;
  private askedAt = Date.now();
  private request: AbortController | undefined;

  /** What the view covers. Known before the report is, so that its axes can be drawn. */
  get range() {
    if (this.report && this.reportPeriod)
      return { period: this.reportPeriod, since: this.report.since, until: this.report.until };
    const { period, askedAt } = this;
    return { period, since: startOfPeriod(period, askedAt), until: askedAt };
  }

  get messageCosts() {
    return messageCosts(this.breakdown?.shown ?? []);
  }

  get breakdown() {
    return this.report && tokenUsageBreakdown(this.report.cells, [this.by], this.filter);
  }

  /** Without a known price, only tokens can be compared. */
  get shownMetric(): UsageMetric {
    const { breakdown } = this;
    return breakdown?.rows.length && breakdown.total.costUsd === undefined ? "tokens" : this.metric;
  }

  /** Whether a row can be opened: something else must be left to break it down by. */
  get canNarrow() {
    return this.nextDimension(this.by) !== undefined;
  }

  get projectNames() {
    return new Map(this.report?.projects.map(({ id, name }) => [id, name]));
  }

  setMetric(metric: UsageMetric) {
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
    this.reportPeriod = undefined;
  }

  /** The last numbers stay until new ones arrive. */
  async load(refresh = false) {
    this.request?.abort();
    this.error = undefined;
    const { period } = this;
    const request = new AbortController();
    this.request = request;
    const signal = AbortSignal.any([request.signal, this.signal]);
    this.askedAt = Date.now();
    this.loading = true;
    try {
      const report = await this.props.client.read({ period, refresh }, { signal });
      if (signal.aborted) return;
      this.report = report;
      this.reportPeriod = period;
    } catch (error) {
      if (signal.aborted) return;
      this.error = describeError(error).message;
      // Numbers of another period would look like those that failed.
      if (this.reportPeriod !== period) this.report = undefined;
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
