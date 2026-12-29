import type { ReactNode } from "react";
import type { TokenCounts } from "../../contracts/models/token-usage";
import {
  type TokenUsageBreakdownRow,
  type TokenUsageSum,
  totalTokens,
} from "../../utils/token-usage-breakdown";
import { formatCost, formatShare, formatTokens } from "../lib/usage-format";
import { cn } from "../lib/utils";
import type { UsageMetric } from "../stores/TokenUsageStore";
import { ForwardIcon } from "./ui/icons";
import { Meter } from "./ui/meter";
import { PendingValue } from "./ui/pending-value";

const countNames = [
  ["input", "New input"],
  ["cacheWrite", "Cache writes"],
  ["cacheRead", "Cache reads"],
  ["output", "Output"],
] as const satisfies readonly (readonly [keyof TokenCounts, string])[];

// One grid holds every row, so numbers line up. Below `@2xl`, a row has two lines instead.
const rowClassName =
  "col-span-full grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-y-0.5 px-5 phone:px-4 @max-2xl:gap-x-4 @2xl:grid-cols-subgrid @2xl:items-center";
const wideCell = "text-right tabular-nums @2xl:row-start-1";

/** How many rows are drawn before anyone knows. The list is last on its page, so it can grow. */
const pendingRows = Array.from({ length: 5 }, (_, index) => ({
  value: String(index),
  row: undefined,
}));
const nameWidths = ["w-24", "w-32", "w-20", "w-28", "w-24"];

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
  /** Absent while they are read. */
  rows: readonly { readonly value: string; readonly row: TokenUsageBreakdownRow }[] | undefined;
  total: TokenUsageSum | undefined;
  metric: UsageMetric;
  showsTokens: boolean;
  nameOf: (value: string) => string;
  onNarrow: ((value: string) => void) | undefined;
}) {
  const other = metric === "cost" ? "Tokens" : "Cost";
  const columns = [
    label,
    ...(showsTokens ? countNames.map(([, name]) => name) : ["", "Sessions", other]),
    metric === "cost" ? "Cost" : "Tokens",
    "Share",
  ];
  const all = total && totalTokens(total.tokens);
  const shareOf = (row: TokenUsageBreakdownRow) =>
    metric === "cost" ? row.share : all ? totalTokens(row.tokens) / all : undefined;
  return (
    <div
      className={cn(
        "-mx-5 mt-2 -mb-3 grid grid-cols-1 text-xs phone:-mx-4",
        showsTokens
          ? "@2xl:grid-cols-[minmax(0,1fr)_repeat(6,auto)] @2xl:gap-x-5"
          : "@2xl:grid-cols-[minmax(9rem,20rem)_minmax(5rem,1fr)_4rem_4.5rem_5.5rem_4.75rem] @2xl:gap-x-6",
      )}
    >
      <div
        aria-hidden="true"
        className={cn(rowClassName, "hidden pb-2 text-muted-foreground @2xl:grid")}
      >
        {columns.map((name, index) => (
          <span key={index} className="text-right first:text-left">
            {name}
          </span>
        ))}
      </div>
      <ul
        aria-label={`By ${label.toLowerCase()}`}
        className="col-span-full grid grid-cols-1 divide-y divide-border/60 @2xl:grid-cols-subgrid @2xl:border-t @2xl:border-border/60"
      >
        {(rows ?? pendingRows).map(({ value, row }, index) => (
          // By place, so that a bar moves on from where the one before it ended.
          <li key={index} className="col-span-full grid grid-cols-1 @2xl:grid-cols-subgrid">
            <UsageRow
              name={
                <PendingValue className={nameWidths[index % nameWidths.length] ?? "w-24"}>
                  {row && nameOf(value)}
                </PendingValue>
              }
              row={row}
              share={row && shareOf(row)}
              metric={metric}
              showsTokens={showsTokens}
              onNarrow={row && onNarrow && (() => onNarrow(value))}
            />
          </li>
        ))}
        {showsTokens && total && rows && rows.length > 1 && (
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
  row,
  share,
  metric,
  showsTokens,
  onNarrow,
}: {
  name: ReactNode;
  /** Absent while it is read. */
  row: TokenUsageSum | undefined;
  share: number | undefined;
  metric: UsageMetric;
  showsTokens: boolean;
  onNarrow?: (() => void) | undefined;
}) {
  const cost = row && (row.costUsd === undefined ? "Unknown" : formatCost(row.costUsd));
  const count = row && formatTokens(totalTokens(row.tokens));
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
      {!showsTokens && (
        <span className="@max-2xl:order-last @max-2xl:col-span-full @max-2xl:py-1 @2xl:col-start-2 @2xl:row-start-1 @2xl:self-center">
          <Meter value={share} />
        </span>
      )}
      <span
        className={cn(
          "col-start-1 row-start-2 flex min-w-0 gap-x-3 text-muted-foreground tabular-nums",
          !showsTokens && "@2xl:contents",
        )}
      >
        <span className={cn(!showsTokens && cn(wideCell, "@2xl:col-start-3"))}>
          <PendingValue className="w-5">{row?.sessions.toLocaleString("en-US")}</PendingValue>
          <span className={cn(!showsTokens && "@2xl:sr-only")}>
            {row?.sessions === 1 ? " session" : " sessions"}
          </span>
        </span>
        <span className={cn(!showsTokens && cn(wideCell, "@2xl:col-start-4"))}>
          <PendingValue className="w-12">{metric === "cost" ? count : cost}</PendingValue>
          {metric === "cost" && <span className={cn(!showsTokens && "@2xl:sr-only")}> tokens</span>}
        </span>
      </span>
      <span
        className={cn(
          "col-start-2 row-start-1 font-semibold @2xl:col-start-auto",
          showsTokens ? "@2xl:col-start-6" : "@2xl:col-start-5",
          wideCell,
        )}
      >
        <PendingValue className="w-14">{metric === "cost" ? cost : count}</PendingValue>
      </span>
      <span
        className={cn(
          "col-start-2 row-start-2 text-muted-foreground",
          showsTokens ? "@2xl:col-start-7" : "@2xl:col-start-6",
          wideCell,
        )}
      >
        <PendingValue className="w-9">
          {row && (share === undefined ? null : formatShare(share))}
        </PendingValue>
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
              <span className="tabular-nums">
                <PendingValue className="w-10">
                  {row && formatTokens(row.tokens[kind])}
                </PendingValue>
              </span>
            </span>
          ))}
        </span>
      )}
      {row && row.unpricedTokens > 0 && row.costUsd !== undefined && (
        <span className="col-span-full text-muted-foreground tabular-nums @max-2xl:order-last">
          Cost leaves out {formatTokens(row.unpricedTokens)} tokens without a known price
        </span>
      )}
    </>
  );
  if (!onNarrow) return <div className={cn(rowClassName, "py-2.5")}>{content}</div>;
  return (
    <button
      type="button"
      className={cn(
        rowClassName,
        "group cursor-pointer py-2.5 text-left transition-colors outline-none hover:bg-muted/60 focus-visible:ring-3 focus-visible:ring-ring/25 focus-visible:ring-inset",
      )}
      onClick={onNarrow}
    >
      {content}
    </button>
  );
}
