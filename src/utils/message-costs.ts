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
export interface MessageCostRange {
  /** Context of the first step, in tokens: from `from`, up to but not including `to`. */
  readonly from: number;
  readonly to?: number;
  /** Absent when no message has such a context. */
  readonly costs?: MessageCostSummary;
}
export type MessageCostPart = keyof MessageUsage["costs"] | "other";
export interface MessageCostShare {
  readonly part: MessageCostPart;
  /** Of the average message. Absent when there is none. */
  readonly average?: { readonly costUsd: number; readonly share: number };
}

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

const knownParts = ["cacheRead", "cacheWrite", "output", "input"] as const;

/** What the average message spends on each kind of token, always in the same order. */
function averageParts(
  messages: readonly MessageUsage[],
  averageUsd: number | undefined,
): MessageCostShare[] {
  if (averageUsd === undefined) return knownParts.map((part) => ({ part }));
  const spent = (part: MessageCostPart, costUsd: number) => ({
    part,
    average: { costUsd, share: averageUsd > 0 ? costUsd / averageUsd : 0 },
  });
  const known = knownParts.map((part) =>
    spent(part, sumOf(messages.map(({ costs }) => costs[part])) / messages.length),
  );
  // Such as web searches, which are no tokens.
  const other = spent(
    "other",
    Math.max(0, averageUsd - sumOf(known.map(({ average }) => average.costUsd))),
  );
  return other.average.share >= 0.005 ? [...known, other] : known;
}

/**
 * What messages cost, by the size of their context. First messages and expired caches are apart.
 * The ranges and parts are the same with and without messages, so a view can draw them beforehand.
 */
export function messageCosts(cells: readonly TokenUsageCell[]) {
  const all = cells.flatMap(({ messages }) => messages ?? []);
  const ordinary = all.filter(({ exception }) => exception === undefined);
  const total = summary(ordinary);
  return {
    total,
    parts: averageParts(ordinary, total?.averageUsd),
    ranges: rangeStarts.map((from, index): MessageCostRange => {
      const to = rangeStarts[index + 1];
      const costs = summary(
        ordinary.filter(({ context }) => context >= from && (to === undefined || context < to)),
      );
      return { from, ...(to === undefined ? null : { to }), ...(costs ? { costs } : null) };
    }),
    first: summary(all.filter(({ exception }) => exception === "first")),
    expiredCache: summary(all.filter(({ exception }) => exception === "expired-cache")),
  };
}
export type MessageCosts = ReturnType<typeof messageCosts>;
