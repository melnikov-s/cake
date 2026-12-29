import type { MessageUsage, TokenUsageCell } from "../contracts/models/token-usage";

const rangeStarts = [0, 50_000, 100_000, 200_000, 400_000] as const;

export interface MessageCostSummary {
  readonly messages: number;
  /** The median: half of the messages cost less. */
  readonly typicalUsd: number;
  readonly averageUsd: number;
  /** One in ten messages costs more. */
  readonly highUsd: number;
  readonly typicalSteps: number;
}
export interface MessageCostRange extends MessageCostSummary {
  /** Context of the first step, in tokens: from `from`, up to but not including `to`. */
  readonly from: number;
  readonly to?: number;
}
export type MessageCostPart = keyof MessageUsage["costs"] | "other";

/** The value below which a share of the sorted values lies, between two values if needed. */
function quantile(sorted: readonly number[], share: number) {
  const position = share * (sorted.length - 1);
  const below = sorted[Math.floor(position)] ?? 0;
  const above = sorted[Math.ceil(position)] ?? below;
  return below + (above - below) * (position - Math.floor(position));
}
const sumOf = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0);
const sorted = (values: readonly number[]) => values.toSorted((left, right) => left - right);

function summary(messages: readonly MessageUsage[]): MessageCostSummary | undefined {
  if (!messages.length) return undefined;
  const costs = sorted(messages.map(({ costUsd }) => costUsd));
  return {
    messages: costs.length,
    typicalUsd: quantile(costs, 0.5),
    averageUsd: sumOf(costs) / costs.length,
    highUsd: quantile(costs, 0.9),
    typicalSteps: quantile(sorted(messages.map(({ steps }) => steps)), 0.5),
  };
}

/** What the average message spends on each kind of token, most expensive first. */
function averageParts(messages: readonly MessageUsage[], averageUsd: number) {
  const average = (part: keyof MessageUsage["costs"]) => ({
    part,
    costUsd: sumOf(messages.map(({ costs }) => costs[part])) / messages.length,
  });
  const known = [average("cacheRead"), average("cacheWrite"), average("output"), average("input")];
  // Such as web searches, which are no tokens.
  const other = averageUsd - sumOf(known.map(({ costUsd }) => costUsd));
  return [...known, { part: "other" as const, costUsd: Math.max(0, other) }]
    .map((entry) => ({ ...entry, share: averageUsd > 0 ? entry.costUsd / averageUsd : 0 }))
    .filter(({ share }) => share >= 0.005)
    .toSorted((left, right) => right.share - left.share);
}

/** What messages cost, by the size of their context. First messages and expired caches are apart. */
export function messageCosts(cells: readonly TokenUsageCell[]) {
  const all = cells.flatMap(({ messages }) => messages ?? []);
  const ordinary = all.filter(({ exception }) => exception === undefined);
  const total = summary(ordinary);
  return {
    total,
    parts: total ? averageParts(ordinary, total.averageUsd) : [],
    ranges: rangeStarts.flatMap((from, index): MessageCostRange[] => {
      const to = rangeStarts[index + 1];
      const inRange = summary(
        ordinary.filter(({ context }) => context >= from && (to === undefined || context < to)),
      );
      return inRange ? [{ from, ...(to === undefined ? null : { to }), ...inRange }] : [];
    }),
    first: summary(all.filter(({ exception }) => exception === "first")),
    expiredCache: summary(all.filter(({ exception }) => exception === "expired-cache")),
  };
}
export type MessageCosts = ReturnType<typeof messageCosts>;
