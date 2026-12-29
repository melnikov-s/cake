import type { TokenUsagePeriod } from "../contracts/models/token-usage";

const day = 24 * 60 * 60_000;

/** The user's own midnight, or a number of whole days ago. */
export function startOfPeriod(period: TokenUsagePeriod, now: number) {
  if (period === "today") return new Date(now).setHours(0, 0, 0, 0);
  return now - (period === "7-days" ? 7 : 30) * day;
}
