import type { TokenUsageCell } from "../contracts/models/token-usage";
import { totalTokens } from "./token-usage-breakdown";

const bucket = (key: number) => ({ key, tokens: 0, cost: 0, unpriced: 0 });
export type UsageBucket = ReturnType<typeof bucket>;
const midnight = (at: number) => new Date(at).setHours(0, 0, 0, 0);

/** Local calendar dates (not 24-hour intervals), and totals by local clock hour. */
export function tokenUsageSeries(cells: readonly TokenUsageCell[], since: number, until: number) {
  const dates = new Map<number, UsageBucket>();
  const hours = Array.from({ length: 24 }, (_, hour) => bucket(hour));
  for (
    const day = new Date(midnight(since));
    day.getTime() < until;
    day.setDate(day.getDate() + 1)
  ) {
    dates.set(day.getTime(), bucket(day.getTime()));
  }
  let undated = 0;
  for (const { at, tokens, costUsd } of cells) {
    const count = totalTokens(tokens);
    if (at === undefined || at < since || at >= until) {
      undated += count;
      continue;
    }
    for (const point of [dates.get(midnight(at)), hours[new Date(at).getHours()]]) {
      if (!point) continue;
      point.tokens += count;
      if (costUsd === undefined) point.unpriced += count;
      else point.cost += costUsd;
    }
  }
  return { days: [...dates.values()], hours, undated };
}

/** A rounded step for four equal parts of an axis that reaches at least `peak`. */
export function axisStep(peak: number, smallest = 0) {
  const least = Math.max(peak / 4, smallest);
  if (least <= 0) return 0;
  const unit = 10 ** Math.floor(Math.log10(least));
  const factor = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8].find((size) => size * unit >= least);
  return (factor ?? 10) * unit;
}
