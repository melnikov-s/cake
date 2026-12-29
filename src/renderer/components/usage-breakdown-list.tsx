import type { TokenCounts } from "../../contracts/models/token-usage";
import {
  type TokenUsageBreakdownRow,
  type TokenUsageSum,
  totalTokens,
} from "../../utils/token-usage-breakdown";
import { counted, formatCost, formatShare, formatTokens } from "../lib/usage-format";
import { cn } from "../lib/utils";
import { ForwardIcon } from "./ui/icons";
import { usageCardClassName } from "./usage-section";

export type UsageMetric = "cost" | "tokens";

const countNames = [
  ["input", "New input"],
  ["cacheWrite", "Cache writes"],
  ["cacheRead", "Cache reads"],
  ["output", "Output"],
] as const satisfies readonly (readonly [keyof TokenCounts, string])[];

// One grid holds every row, so numbers line up. Below `@2xl`, a row has two lines instead.
const rowClassName =
  "col-span-full grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-y-0.5 px-4 @max-2xl:gap-x-4 @2xl:grid-cols-subgrid";
const wideCell = "text-right tabular-nums @2xl:row-start-1";

/** One row for each project, kind or model, with a total when the counts are shown. */
export function UsageBreakdownList({
  label,
  rows,
  total,
  metric,
  showsTokens,
  nameOf,
  onNarrow,
}: {
  label: string;
  rows: readonly { readonly value: string; readonly row: TokenUsageBreakdownRow }[];
  total: TokenUsageSum;
  metric: UsageMetric;
  showsTokens: boolean;
  nameOf: (value: string) => string;
  onNarrow: ((value: string) => void) | undefined;
}) {
  const other = metric === "cost" ? "Tokens" : "Cost";
  const columns = [
    label,
    ...(showsTokens ? countNames.map(([, name]) => name) : ["Sessions", other]),
    metric === "cost" ? "Cost" : "Tokens",
    "Share",
  ];
  const all = totalTokens(total.tokens);
  const shareOf = (row: TokenUsageBreakdownRow) =>
    metric === "cost" ? row.share : all ? totalTokens(row.tokens) / all : undefined;
  return (
    <div
      className={cn(
        usageCardClassName,
        "grid grid-cols-1 text-xs",
        showsTokens
          ? "@2xl:grid-cols-[minmax(0,1fr)_repeat(6,auto)] @2xl:gap-x-5"
          : "@2xl:grid-cols-[minmax(0,1fr)_repeat(4,auto)] @2xl:gap-x-10",
      )}
    >
      <div
        aria-hidden="true"
        className={cn(rowClassName, "hidden pt-3 pb-2 text-muted-foreground @2xl:grid")}
      >
        {columns.map((name) => (
          <span key={name} className="text-right first:text-left">
            {name}
          </span>
        ))}
      </div>
      <ul
        aria-label={`By ${label.toLowerCase()}`}
        className="col-span-full grid grid-cols-1 divide-y divide-border/60 @2xl:grid-cols-subgrid @2xl:border-t @2xl:border-border/60"
      >
        {rows.map(({ value, row }) => (
          <li key={value} className="col-span-full grid grid-cols-1 @2xl:grid-cols-subgrid">
            <UsageRow
              name={nameOf(value)}
              row={row}
              share={shareOf(row)}
              metric={metric}
              showsTokens={showsTokens}
              onNarrow={onNarrow && (() => onNarrow(value))}
            />
          </li>
        ))}
        {showsTokens && rows.length > 1 && (
          <li className="col-span-full grid grid-cols-1 font-medium @2xl:grid-cols-subgrid">
            <UsageRow
              name="All"
              row={{ ...total, unpricedTokens: 0 }}
              share={undefined}
              metric={metric}
              showsTokens
            />
          </li>
        )}
      </ul>
    </div>
  );
}

function UsageRow({
  name,
  row: { sessions, tokens, costUsd, unpricedTokens },
  share,
  metric,
  showsTokens,
  onNarrow,
}: {
  name: string;
  row: TokenUsageSum;
  share: number | undefined;
  metric: UsageMetric;
  showsTokens: boolean;
  onNarrow?: (() => void) | undefined;
}) {
  const cost = costUsd === undefined ? "Unknown" : formatCost(costUsd);
  const count = formatTokens(totalTokens(tokens));
  const content = (
    <>
      <span className="flex min-w-0 items-center gap-1 @2xl:col-start-1 @2xl:row-start-1">
        <span className="min-w-0 break-words">{name}</span>
        {onNarrow && (
          <span
            aria-hidden="true"
            className="shrink-0 text-muted-foreground transition-colors group-hover:text-foreground"
          >
            <ForwardIcon />
          </span>
        )}
      </span>
      <span
        className={cn(
          "col-start-1 row-start-2 flex min-w-0 gap-x-3 text-muted-foreground tabular-nums",
          !showsTokens && "@2xl:contents",
        )}
      >
        <span className={cn(!showsTokens && wideCell)}>
          {sessions.toLocaleString("en-US")}
          <span className={cn(!showsTokens && "@2xl:sr-only")}>
            {counted(sessions, "session").replace(/^\S+/, "")}
          </span>
        </span>
        <span className={cn(!showsTokens && wideCell)}>
          {metric === "cost" ? count : cost}
          {metric === "cost" && <span className={cn(!showsTokens && "@2xl:sr-only")}> tokens</span>}
        </span>
      </span>
      <span
        className={cn(
          "col-start-2 row-start-1 font-semibold @2xl:col-start-auto",
          showsTokens ? "@2xl:col-start-6" : "@2xl:col-start-4",
          wideCell,
        )}
      >
        {metric === "cost" ? cost : count}
      </span>
      <span
        className={cn(
          "col-start-2 row-start-2 text-muted-foreground",
          showsTokens ? "@2xl:col-start-7" : "@2xl:col-start-5",
          wideCell,
        )}
      >
        {share === undefined ? "" : formatShare(share)}
      </span>
      {showsTokens && (
        <span className="col-span-full grid grid-cols-2 gap-x-6 pt-1 text-muted-foreground @2xl:contents">
          {countNames.map(([kind, label]) => (
            <span
              key={kind}
              className={cn(
                "flex justify-between gap-2 @2xl:block",
                "@2xl:text-right @2xl:row-start-1",
              )}
            >
              <span className="@2xl:sr-only">{label} </span>
              <span className="tabular-nums">{formatTokens(tokens[kind])}</span>
            </span>
          ))}
        </span>
      )}
      {unpricedTokens > 0 && costUsd !== undefined && (
        <span className="col-span-full text-muted-foreground tabular-nums">
          Cost leaves out {formatTokens(unpricedTokens)} tokens without a known price
        </span>
      )}
    </>
  );
  if (!onNarrow) return <div className={cn(rowClassName, "py-2")}>{content}</div>;
  return (
    <button
      type="button"
      className={cn(
        rowClassName,
        "group cursor-pointer rounded-md py-2 text-left transition-colors outline-none hover:bg-muted/60 focus-visible:ring-3 focus-visible:ring-ring/25",
      )}
      onClick={onNarrow}
    >
      {content}
    </button>
  );
}
