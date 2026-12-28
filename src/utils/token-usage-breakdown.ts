import type {
  TokenCounts,
  TokenUsageCell,
  TokenUsageDimension,
} from "../contracts/models/token-usage";

export type TokenUsageFilter = Partial<Record<TokenUsageDimension, string>>;

export interface TokenUsageSum {
  readonly sessions: number;
  readonly tokens: TokenCounts;
  /** Of the tokens with a known price. Absent if there are none. */
  readonly costUsd?: number;
  /** Tokens without a known price, which the cost leaves out. */
  readonly unpricedTokens: number;
}
export interface TokenUsageBreakdownRow extends TokenUsageSum {
  readonly values: TokenUsageFilter;
  /** Of the known cost of everything that passes the filter, from 0 to 1. */
  readonly share?: number;
}

export const totalTokens = ({ input, cacheWrite, cacheRead, output }: TokenCounts) =>
  input + cacheWrite + cacheRead + output;

function sum(cells: readonly TokenUsageCell[]): TokenUsageSum {
  const tokens = { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 };
  let costUsd: number | undefined;
  let unpricedTokens = 0;
  for (const cell of cells) {
    tokens.input += cell.tokens.input;
    tokens.cacheWrite += cell.tokens.cacheWrite;
    tokens.cacheRead += cell.tokens.cacheRead;
    tokens.output += cell.tokens.output;
    if (cell.costUsd === undefined) unpricedTokens += totalTokens(cell.tokens);
    else costUsd = (costUsd ?? 0) + cell.costUsd;
  }
  return {
    sessions: new Set(cells.map(({ sessionId }) => sessionId)).size,
    tokens,
    ...(costUsd === undefined ? null : { costUsd }),
    unpricedTokens,
  };
}

/** Adds up the cells that pass the filter, one row for each combination of `by`. */
export function tokenUsageBreakdown(
  cells: readonly TokenUsageCell[],
  by: readonly TokenUsageDimension[],
  filter: TokenUsageFilter = {},
) {
  const shown = cells.filter((cell) =>
    (["project", "kind", "model"] as const).every(
      (dimension) => filter[dimension] === undefined || cell[dimension] === filter[dimension],
    ),
  );
  const total = sum(shown);
  const groups = Map.groupBy(shown, (cell) =>
    JSON.stringify(by.map((dimension) => cell[dimension])),
  );
  const rows = Array.from(groups.values(), (group): TokenUsageBreakdownRow => {
    const part = sum(group);
    return {
      values: Object.fromEntries(by.map((dimension) => [dimension, group[0]?.[dimension]])),
      ...part,
      ...(part.costUsd !== undefined && total.costUsd
        ? { share: part.costUsd / total.costUsd }
        : null),
    };
  }).toSorted(
    (left, right) =>
      (right.costUsd ?? -1) - (left.costUsd ?? -1) ||
      totalTokens(right.tokens) - totalTokens(left.tokens),
  );
  return { total, rows, shown };
}
